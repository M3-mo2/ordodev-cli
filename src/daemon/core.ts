/** In-process daemon core: owns N live sessions and their event logs. */

import { randomUUID } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { dirname } from 'node:path';
import type { Clock, CredentialStore, SessionStore } from '../core/interfaces.js';
import type {
  AgentController,
  AgentState,
  AgentStatus,
  ApprovalDecision,
  Message,
  Permission,
  SessionRecord,
  SessionSummary,
  TranscriptEntry,
} from '../core/types.js';
import type { DaemonPaths } from '../config/paths.js';
import { deriveSessionTitle } from '../core/title.js';
import {
  appendNoticeToRecord,
  normalizeSessionRecord,
} from '../core/transcript.js';
import {
  DaemonRpcError,
  DEFAULT_MAX_SESSIONS,
  PROTOCOL_VERSION,
  type DaemonPush,
  type DaemonRequest,
  type DaemonSessionEvent,
  type DaemonSessionState,
  type HelloResult,
  type LiveSessionSummary,
  type SubscribeResult,
} from './protocol.js';
import { traceEnd, traceStart } from '../system/perfTrace.js';
import { CLIENT_EXIT_NOTICE } from '../engine/agentController.js';

export interface DaemonCoreOptions {
  version: string;
  paths: DaemonPaths;
  sessions: SessionStore;
  clock: Clock;
  credentials?: Pick<CredentialStore, 'getToken'>;
  getToken?: () => Promise<string | null>;
  makeController(options: {
    token: string;
    record?: SessionRecord | null;
    cwd: string;
    approvalMode: 'interactive' | 'noninteractive';
    yolo?: boolean;
    autoApprove?: Permission[];
  }): AgentController;
  maxSessions?: number;
  pid?: number;
  instanceId?: string;
}

interface MetaState {
  version: 1;
  sessions: Record<string, { state: DaemonSessionState; updatedAt: string }>;
}

interface Subscription {
  id: string;
  sessionId: string;
  send: (push: DaemonPush) => void;
  lastSentSeq: number;
}

interface ClientState {
  attached: boolean;
  sessions: Set<string>;
}

interface InternalSession {
  id: string;
  controller: AgentController;
  record: SessionRecord;
  title: string;
  cwd: string;
  state: DaemonSessionState;
  pendingApproval: AgentState['pendingApproval'];
  createdAt: string;
  updatedAt: string;
  events: DaemonSessionEvent[];
  seq: number;
  unsubscribeController: () => void;
  queue: string[];
  inflight: boolean;
  lastState: AgentState;
  signature: string;
  turnPromise: Promise<void> | null;
}

type WithoutSeq<T> = T extends { seq: number } ? Omit<T, 'seq'> : never;

export const INTERRUPTED_NOTICE =
  'Interrupted: the OrdoDev daemon stopped while this session was running. Send a new message to continue.';

export class DaemonCore {
  readonly version: string;
  readonly paths: DaemonPaths;
  readonly pid: number;
  readonly instanceId: string;
  readonly startedAt: string;
  readonly maxSessions: number;
  private readonly sessionsStore: SessionStore;
  private readonly clock: Clock;
  private readonly getToken: () => Promise<string | null>;
  private readonly makeController: DaemonCoreOptions['makeController'];
  private readonly live = new Map<string, InternalSession>();
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly watchers = new Set<(push: DaemonPush) => void>();
  private meta: MetaState = { version: 1, sessions: {} };
  private metaWrites: Promise<void> = Promise.resolve();
  private recoveredInterrupted: LiveSessionSummary[] = [];
  private shutdownHook: (() => void) | undefined;
  private shuttingDown = false;
  private readonly clients = new Map<(push: DaemonPush) => void, ClientState>();

  private constructor(options: DaemonCoreOptions) {
    this.version = options.version;
    this.paths = options.paths;
    this.sessionsStore = options.sessions;
    this.clock = options.clock;
    this.getToken =
      options.getToken ??
      (async () => {
        if (!options.credentials) throw new DaemonRpcError('unauthorized', 'You are not logged in. Run `ordo login` to sign in.');
        return options.credentials.getToken();
      });
    this.makeController = options.makeController;
    this.maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
    this.pid = options.pid ?? process.pid;
    this.instanceId = options.instanceId ?? randomUUID();
    this.startedAt = this.clock.now().toISOString();
  }

  static async create(options: DaemonCoreOptions): Promise<DaemonCore> {
    const core = new DaemonCore(options);
    await core.recover();
    return core;
  }

  setShutdownHook(hook: () => void): void {
    this.shutdownHook = hook;
  }

  clockNow(): string {
    return this.clock.now().toISOString();
  }

  get recoveredInterruptedSessions(): readonly LiveSessionSummary[] {
    return this.recoveredInterrupted;
  }

  private async recover(): Promise<void> {
    this.meta = await this.readMeta();
    const interrupted: LiveSessionSummary[] = [];
    let changed = false;
    for (const [id, entry] of Object.entries(this.meta.sessions)) {
      if (entry.state !== 'running' && entry.state !== 'waiting_approval') continue;
      let record: SessionRecord | null = null;
      try {
        record = await this.sessionsStore.load(id);
      } catch {
        record = null;
      }
      if (record) {
        record = normalizeSessionRecord(record).record;
        appendNoticeToRecord(record, INTERRUPTED_NOTICE);
        record.updatedAt = this.clock.now().toISOString();
        try {
          await this.sessionsStore.save(record);
        } catch {
          // Best effort: the session will still be marked interrupted in memory.
        }
        interrupted.push(summaryFromRecord(record, 'idle'));
      }
      this.meta.sessions[id] = { state: 'idle', updatedAt: this.clock.now().toISOString() };
      changed = true;
    }
    for (const [id, entry] of Object.entries(this.meta.sessions)) {
      if (entry.state === 'error') {
        this.meta.sessions[id] = { state: 'idle', updatedAt: entry.updatedAt };
        changed = true;
      }
    }
    if (changed) await this.writeMeta();
    this.recoveredInterrupted = interrupted;
  }

  private async readMeta(): Promise<MetaState> {
    try {
      const text = await fsp.readFile(this.paths.stateFile, 'utf8');
      const parsed = JSON.parse(text) as unknown;
      if (
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        'sessions' in parsed &&
        typeof (parsed as { sessions?: unknown }).sessions === 'object'
      ) {
        const sessions = (parsed as { sessions: Record<string, unknown> }).sessions;
        const clean: MetaState = { version: 1, sessions: {} };
        for (const [id, value] of Object.entries(sessions)) {
          if (!value || typeof value !== 'object') continue;
          const state = (value as { state?: unknown }).state;
          const updatedAt = (value as { updatedAt?: unknown }).updatedAt;
          if (
            state === 'idle' ||
            state === 'running' ||
            state === 'waiting_approval' ||
            state === 'error'
          ) {
            clean.sessions[id] = {
              state,
              updatedAt: typeof updatedAt === 'string' ? updatedAt : this.clock.now().toISOString(),
            };
          }
        }
        return clean;
      }
    } catch {
      // Missing or corrupt state file: start with no persisted live states.
    }
    return { version: 1, sessions: {} };
  }

  private async writeMeta(): Promise<void> {
    const snapshot = JSON.stringify(this.meta);
    const target = this.paths.stateFile;
    const temp = `${target}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      await fsp.mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await fsp.writeFile(temp, snapshot, { mode: 0o600 });
      await fsp.rename(temp, target);
    } catch {
      try {
        await fsp.unlink(temp);
      } catch {
        // ignore
      }
    }
  }

  private persistState(sessionId: string, state: DaemonSessionState): void {
    this.meta.sessions[sessionId] = {
      state,
      updatedAt: this.clock.now().toISOString(),
    };
    this.metaWrites = this.metaWrites.then(() => this.writeMeta()).catch(() => undefined);
  }

  async flushMeta(): Promise<void> {
    await this.metaWrites;
  }

  async handle(request: DaemonRequest, sendToClient?: (push: DaemonPush) => void): Promise<unknown> {
    const params = request.params ?? {};
    switch (request.method) {
      case 'hello':
        return this.hello();
      case 'ping':
        return { pong: true, version: this.version, pid: this.pid };
      case 'status':
        return this.status();
      case 'list':
        return { sessions: await this.listSummaries() };
      case 'create':
        return this.create(params, sendToClient);
      case 'send':
        return this.send(params, sendToClient);
      case 'cancel':
        return this.cancel(params);
      case 'approve':
        return this.approve(params);
      case 'subscribe':
        return this.subscribe(params, sendToClient);
      case 'unsubscribe':
        return this.unsubscribe(params);
      case 'rename':
        return this.rename(params);
      case 'delete':
        return this.deleteSession(params);
      case 'get':
        return this.getSession(params);
      case 'watch':
        return this.watch(sendToClient);
      case 'leave':
        return this.leave(params, sendToClient);
      case 'shutdown':
        return this.shutdown();
      default:
        throw new DaemonRpcError('unknown_method', `Unknown daemon method: ${request.method}`);
    }
  }

  private hello(): HelloResult {
    return {
      version: this.version,
      pid: this.pid,
      instanceId: this.instanceId,
      protocol: PROTOCOL_VERSION,
      activeSessions: this.activeSessionCount(),
      maxSessions: this.maxSessions,
      recoveredInterrupted: [...this.recoveredInterrupted],
    };
  }

  private async status(): Promise<Record<string, unknown>> {
    const sessions = await this.listSummaries();
    return {
      running: !this.shuttingDown,
      pid: this.pid,
      version: this.version,
      instanceId: this.instanceId,
      startedAt: this.startedAt,
      uptimeMs: Math.max(0, this.clock.now().getTime() - Date.parse(this.startedAt)),
      maxSessions: this.maxSessions,
      liveSessions: this.live.size,
      activeSessions: this.activeSessionCount(),
      sessionCount: sessions.length,
      recoveredInterrupted: [...this.recoveredInterrupted],
      sessions,
    };
  }

  private activeSessionCount(): number {
    let count = 0;
    for (const session of this.live.values()) {
      if (session.state === 'running' || session.state === 'waiting_approval') count += 1;
    }
    return count;
  }

  private async listSummaries(): Promise<LiveSessionSummary[]> {
    const trace = traceStart();
    const summaries = new Map<string, LiveSessionSummary>();
    for (const session of this.live.values()) {
      summaries.set(session.id, this.summaryOf(session));
    }
    let storedCount = 0;
    if (this.sessionsStore.listRecords) {
      let records: SessionRecord[] = [];
      try {
        records = await this.sessionsStore.listRecords();
      } catch {
        records = [];
      }
      storedCount = records.length;
      for (const record of records) {
        if (summaries.has(record.id)) continue;
        summaries.set(record.id, summaryFromRecord(record, 'idle'));
      }
    } else {
      let stored: SessionSummary[] = [];
      try {
        stored = await this.sessionsStore.list();
      } catch {
        stored = [];
      }
      storedCount = stored.length;
      for (const item of stored) {
        if (summaries.has(item.id)) continue;
        let record: SessionRecord | null = null;
        try {
          record = await this.sessionsStore.load(item.id);
        } catch {
          record = null;
        }
        if (record) {
          summaries.set(record.id, summaryFromRecord(record, 'idle'));
        } else {
          summaries.set(item.id, {
            id: item.id,
            title: item.title,
            updatedAt: item.updatedAt,
            messageCount: item.messageCount,
            cwd: '',
            state: 'idle',
            createdAt: item.updatedAt,
            lastActivity: item.updatedAt,
            promptTokens: 0,
            completionTokens: 0,
            lastPromptTokens: 0,
            lastCompletionTokens: 0,
            contextWindow: null,
            balanceCredits: null,
            costCredits: item.costCredits ?? 0,
          });
        }
      }
    }
    traceEnd(trace, 'daemon.listSummaries', {
      live: this.live.size,
      stored: storedCount,
      result: summaries.size,
    });
    return [...summaries.values()].sort((a, b) =>
      a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0,
    );
  }

  private summaryOf(session: InternalSession): LiveSessionSummary {
    const state = session.lastState;
    return {
      id: session.id,
      title: session.title,
      updatedAt: session.updatedAt,
      messageCount: session.record.messages.length,
      cwd: session.cwd,
      state: session.state,
      ...(session.pendingApproval ? { pendingApproval: session.pendingApproval } : {}),
      createdAt: session.createdAt,
      lastActivity: session.updatedAt,
      promptTokens: state.promptTokens,
      completionTokens: state.completionTokens,
      lastPromptTokens: state.lastPromptTokens,
      lastCompletionTokens: state.lastCompletionTokens,
      contextWindow: state.contextWindow,
      balanceCredits: state.balanceCredits,
      costCredits: state.costCredits,
      live: true,
    };
  }

  private async create(
    params: Record<string, unknown>,
    sendToClient?: (push: DaemonPush) => void,
  ): Promise<{ id: string; session: LiveSessionSummary }> {
    if (this.live.size >= this.maxSessions) {
      throw new DaemonRpcError(
        'session_limit',
        `Session limit reached (${this.maxSessions}/${this.maxSessions} live sessions). Finish or delete a session, or raise ORDODEV_MAX_SESSIONS.`,
      );
    }
    const cwd = typeof params.cwd === 'string' && params.cwd.trim() !== '' ? params.cwd : '.';
    const token = await this.requireToken();
    const id = randomUUID();
    const now = this.clock.now().toISOString();
    const record: SessionRecord = {
      id,
      cwd,
      title: 'New session',
      createdAt: now,
      updatedAt: now,
      messages: [],
      usage: { promptTokens: 0, completionTokens: 0, costCredits: 0 },
    };
    await this.sessionsStore.save(record);
    const yolo = params.yolo === true;
    const autoApprove = Array.isArray(params.approve)
      ? params.approve.filter((value): value is Permission => value === 'read' || value === 'write' || value === 'exec')
      : [];
    const controller = this.makeController({
      token,
      record,
      cwd,
      approvalMode: 'interactive',
      yolo,
      autoApprove,
    });
    const session = this.register(controller, record);
    this.noteClientSession(sendToClient, id);
    this.persistState(id, session.state);
    await this.flushMeta();
    this.broadcastSessions();
    return { id, session: this.summaryOf(session) };
  }

  private async requireToken(): Promise<string> {
    const token = await this.getToken();
    if (!token) {
      throw new DaemonRpcError('unauthorized', 'You are not logged in. Run `ordo login` to sign in.');
    }
    return token;
  }

  private register(controller: AgentController, record: SessionRecord): InternalSession {
    const initialState = controller.getState();
    const now = this.clock.now().toISOString();
    const session: InternalSession = {
      id: record.id,
      controller,
      record,
      title: record.title || 'New session',
      cwd: record.cwd,
      state: mapStatus(initialState.status),
      pendingApproval: initialState.pendingApproval,
      createdAt: record.createdAt || now,
      updatedAt: record.updatedAt || now,
      events: [],
      seq: 0,
      unsubscribeController: () => undefined,
      queue: [],
      inflight: false,
      lastState: initialState,
      signature: '',
      turnPromise: null,
    };
    this.live.set(record.id, session);
    this.pushEvent(session, {
      type: 'snapshot',
      state: cloneState(initialState),
      daemonState: session.state,
      updatedAt: session.updatedAt,
    });
    session.signature = signatureOf(this.summaryOf(session));
    session.unsubscribeController = controller.subscribe((next) => {
      this.onControllerState(session, next);
    });
    return session;
  }

  private async ensureLive(sessionId: string): Promise<InternalSession> {
    const existing = this.live.get(sessionId);
    if (existing) return existing;
    if (this.live.size >= this.maxSessions) {
      throw new DaemonRpcError(
        'session_limit',
        `Session limit reached (${this.maxSessions}/${this.maxSessions} live sessions). Finish or delete a session, or raise ORDODEV_MAX_SESSIONS.`,
      );
    }
    let record: SessionRecord | null;
    try {
      record = await this.sessionsStore.load(sessionId);
    } catch (error) {
      throw new DaemonRpcError(
        'session_corrupt',
        `Could not load session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!record) throw new DaemonRpcError('not_found', `Session not found: ${sessionId}`);
    record = normalizeSessionRecord(record).record;
    const token = await this.requireToken();
    const controller = this.makeController({
      token,
      record,
      cwd: record.cwd,
      approvalMode: 'interactive',
    });
    const session = this.register(controller, record);
    this.persistState(session.id, session.state);
    this.broadcastSessions();
    return session;
  }

  private requireSessionId(params: Record<string, unknown>): string {
    const id = params.sessionId;
    if (typeof id !== 'string' || id.trim() === '') {
      throw new DaemonRpcError('invalid_params', 'sessionId is required.');
    }
    return id;
  }

  private async send(
    params: Record<string, unknown>,
    sendToClient?: (push: DaemonPush) => void,
  ): Promise<{ queued: boolean; steered?: boolean }> {
    const sessionId = this.requireSessionId(params);
    const text = params.text;
    if (typeof text !== 'string' || text.trim() === '') {
      throw new DaemonRpcError('invalid_params', 'text is required.');
    }
    const clientMessageId =
      typeof params.clientMessageId === 'string' && params.clientMessageId !== ''
        ? params.clientMessageId
        : undefined;
    const hold = params.hold === true;
    const session = await this.ensureLive(sessionId);
    this.noteClientSession(sendToClient, sessionId);
    const active =
      session.inflight ||
      session.state === 'running' ||
      session.state === 'waiting_approval' ||
      session.controller.getState().status === 'streaming' ||
      session.controller.getState().status === 'awaiting_approval';
    if (active) {
      if (!hold && typeof session.controller.steer === 'function') {
        if (session.controller.steer(text, clientMessageId ? { clientMessageId } : undefined)) {
          await this.flushMeta();
          return { queued: false, steered: true };
        }
        const nowStatus = session.controller.getState().status;
        if (nowStatus !== 'streaming' && nowStatus !== 'awaiting_approval' && !session.inflight) {
          this.startTurn(session, text, clientMessageId);
          await this.flushMeta();
          return { queued: false };
        }
      }
      session.queue.push(text);
      return { queued: true };
    }
    this.startTurn(session, text, clientMessageId);
    await this.flushMeta();
    return { queued: false };
  }

  private startTurn(session: InternalSession, text: string, clientMessageId?: string): void {
    if (!this.live.has(session.id)) return;
    session.inflight = true;
    let result: Promise<void>;
    try {
      result = Promise.resolve(
        session.controller.submit(text, clientMessageId ? { clientMessageId } : undefined),
      );
    } catch (error) {
      session.inflight = false;
      this.appendDaemonError(session, error);
      return;
    }
    const settled = result
      .catch((error: unknown) => {
        this.appendDaemonError(session, error);
      })
      .finally(() => {
        session.inflight = false;
        session.turnPromise = null;
        this.scheduleDrain(session);
      });
    session.turnPromise = settled;
  }

  private appendDaemonError(session: InternalSession, error: unknown): void {
    if (!this.live.has(session.id)) return;
    const message = error instanceof Error ? error.message : String(error);
    const entry: TranscriptEntry = { id: `daemon-error-${Date.now()}`, kind: 'error', text: message };
    const next: AgentState = {
      ...session.lastState,
      status: 'error',
      error: message,
      transcript: [...session.lastState.transcript, entry],
    };
    this.onControllerState(session, next);
  }

  private scheduleDrain(session: InternalSession): void {
    if (!this.live.has(session.id)) return;
    queueMicrotask(() => {
      if (!this.live.has(session.id) || session.inflight) return;
      const status = session.controller.getState().status;
      if (status === 'streaming' || status === 'awaiting_approval') return;
      const next = session.queue.shift();
      if (next === undefined) return;
      this.startTurn(session, next);
    });
  }

  private async cancel(params: Record<string, unknown>): Promise<{ ok: true }> {
    const sessionId = this.requireSessionId(params);
    const session = await this.ensureLive(sessionId);
    session.queue = [];
    session.controller.interrupt();
    return { ok: true };
  }

  private async approve(params: Record<string, unknown>): Promise<{ ok: true }> {
    const sessionId = this.requireSessionId(params);
    const callId = params.callId;
    const decision = params.decision;
    if (typeof callId !== 'string' || callId === '') {
      throw new DaemonRpcError('invalid_params', 'callId is required.');
    }
    if (decision !== 'once' && decision !== 'always' && decision !== 'deny') {
      throw new DaemonRpcError('invalid_params', 'decision must be once, always or deny.');
    }
    const session = await this.ensureLive(sessionId);
    const pending = session.pendingApproval;
    if (!pending || pending.id !== callId) {
      throw new DaemonRpcError('stale_approval', 'No pending approval matches that callId.');
    }
    session.controller.approve(callId, decision as ApprovalDecision);
    return { ok: true };
  }

  private async subscribe(
    params: Record<string, unknown>,
    sendToClient?: (push: DaemonPush) => void,
  ): Promise<SubscribeResult> {
    const trace = traceStart();
    const sessionId = this.requireSessionId(params);
    const sinceRaw = params.sinceSeq;
    const sinceSeq =
      typeof sinceRaw === 'number' && Number.isFinite(sinceRaw) ? Math.max(0, Math.floor(sinceRaw)) : 0;
    const session = await this.ensureLive(sessionId);
    this.noteClientSession(sendToClient, sessionId);
    if (sendToClient) this.clientState(sendToClient).attached = true;
    const subscriptionId = randomUUID();
    const send = sendToClient ?? ((): void => undefined);
    const subscription: Subscription = {
      id: subscriptionId,
      sessionId,
      send,
      lastSentSeq: session.seq,
    };
    this.subscriptions.set(subscriptionId, subscription);
    const events = session.events.filter((event) => event.seq > sinceSeq);
    if (events.length > 0) {
      subscription.lastSentSeq = events[events.length - 1]!.seq;
    }
    traceEnd(trace, 'daemon.subscribe', {
      sessionId,
      sinceSeq,
      events: events.length,
      logSize: session.events.length,
      replayBytes: trace !== null ? JSON.stringify(events).length : undefined,
    });
    return { subscriptionId, events, latestSeq: session.seq };
  }

  private unsubscribe(params: Record<string, unknown>): { ok: true } {
    const id = params.subscriptionId;
    if (typeof id === 'string') this.subscriptions.delete(id);
    return { ok: true };
  }

  private watch(sendToClient?: (push: DaemonPush) => void): { ok: true } {
    if (!sendToClient) return { ok: true };
    this.watchers.add(sendToClient);
    const client = this.clientState(sendToClient);
    client.attached = true;
    return { ok: true };
  }

  private clientState(send: (push: DaemonPush) => void): ClientState {
    let client = this.clients.get(send);
    if (!client) {
      client = { attached: false, sessions: new Set() };
      this.clients.set(send, client);
    }
    return client;
  }

  private noteClientSession(
    send: ((push: DaemonPush) => void) | undefined,
    sessionId: string,
  ): void {
    if (!send) return;
    this.clientState(send).sessions.add(sessionId);
  }

  private removeClient(send: (push: DaemonPush) => void): void {
    this.watchers.delete(send);
    this.clients.delete(send);
    for (const [id, subscription] of this.subscriptions) {
      if (subscription.send === send) this.subscriptions.delete(id);
    }
  }

  private attachedClientCount(): number {
    let count = 0;
    for (const client of this.clients.values()) {
      if (client.attached) count += 1;
    }
    return count;
  }

  private otherClientTracksSession(sessionId: string, except: ((push: DaemonPush) => void) | undefined): boolean {
    for (const [send, client] of this.clients) {
      if (send === except) continue;
      if (client.sessions.has(sessionId)) return true;
    }
    return false;
  }

  private async leave(
    params: Record<string, unknown>,
    sendToClient?: (push: DaemonPush) => void,
  ): Promise<{ ok: true }> {
    const keepSessions = params.keepSessions === true;
    const sessionIds = new Set<string>();
    if (sendToClient) {
      const client = this.clients.get(sendToClient);
      if (client) {
        for (const id of client.sessions) sessionIds.add(id);
      }
      this.removeClient(sendToClient);
    } else if (typeof params.sessionId === 'string' && params.sessionId !== '') {
      sessionIds.add(params.sessionId);
    }
    if (typeof params.sessionId === 'string' && params.sessionId !== '') {
      sessionIds.add(params.sessionId);
    }
    if (keepSessions) return { ok: true };
    for (const sessionId of sessionIds) {
      const session = this.live.get(sessionId);
      if (!session) continue;
      if (this.otherClientTracksSession(sessionId, sendToClient)) continue;
      await this.stopSessionTurn(session, CLIENT_EXIT_NOTICE);
    }
    if (this.attachedClientCount() === 0) {
      for (const session of this.live.values()) {
        await this.stopSessionTurn(session, CLIENT_EXIT_NOTICE);
      }
      await this.shutdown();
    }
    return { ok: true };
  }

  private async stopSessionTurn(session: InternalSession, notice: string | null): Promise<boolean> {
    const state = session.controller.getState();
    const active =
      session.inflight ||
      session.queue.length > 0 ||
      session.state === 'running' ||
      session.state === 'waiting_approval' ||
      state.status === 'streaming' ||
      state.status === 'awaiting_approval';
    session.queue = [];
    if (!active) return false;
    if (notice) {
      const last = state.transcript[state.transcript.length - 1];
      const added = appendNoticeToRecord(session.record, notice, {
        ...(last ? { lastTranscriptEntry: last } : {}),
      });
      if (added) {
        session.record.updatedAt = this.clock.now().toISOString();
      }
    }
    const turn = session.turnPromise;
    try {
      session.controller.interrupt();
    } catch {
      // ignore
    }
    if (turn) await turn.catch(() => undefined);
    try {
      await this.sessionsStore.save(session.record);
    } catch {
      // best effort
    }
    await this.flushMeta();
    return true;
  }

  unwatch(send: (push: DaemonPush) => void): void {
    this.watchers.delete(send);
  }

  detachClient(send: (push: DaemonPush) => void): void {
    this.removeClient(send);
  }

  private async rename(params: Record<string, unknown>): Promise<{ ok: true; title: string }> {
    const sessionId = this.requireSessionId(params);
    const title = params.title;
    if (typeof title !== 'string' || title.trim() === '') {
      throw new DaemonRpcError('invalid_params', 'title is required.');
    }
    const clean = title.trim().slice(0, 120);
    const live = this.live.get(sessionId);
    if (live) {
      live.record.title = clean;
      live.record.updatedAt = this.clock.now().toISOString();
      live.title = clean;
      live.updatedAt = live.record.updatedAt;
      try {
        await this.sessionsStore.save(live.record);
      } catch {
        // Keep the in-memory rename even if the write fails.
      }
      this.broadcastSessions();
      return { ok: true, title: clean };
    }
    const record = await this.sessionsStore.load(sessionId).catch(() => null);
    if (!record) throw new DaemonRpcError('not_found', `Session not found: ${sessionId}`);
    record.title = clean;
    record.updatedAt = this.clock.now().toISOString();
    await this.sessionsStore.save(record);
    this.broadcastSessions();
    return { ok: true, title: clean };
  }

  private async deleteSession(params: Record<string, unknown>): Promise<{ ok: true }> {
    const sessionId = this.requireSessionId(params);
    const live = this.live.get(sessionId);
    if (live) {
      this.live.delete(sessionId);
      live.unsubscribeController();
      try {
        live.controller.quit();
      } catch {
        // ignore
      }
      for (const [subId, sub] of this.subscriptions) {
        if (sub.sessionId === sessionId) this.subscriptions.delete(subId);
      }
    }
    if (this.sessionsStore.delete) {
      await this.sessionsStore.delete(sessionId);
    }
    delete this.meta.sessions[sessionId];
    this.metaWrites = this.metaWrites.then(() => this.writeMeta()).catch(() => undefined);
    this.broadcastSessions();
    return { ok: true };
  }

  private async getSession(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const sessionId = this.requireSessionId(params);
    const session = await this.ensureLive(sessionId);
    return {
      summary: this.summaryOf(session),
      state: cloneState(session.lastState),
      record: session.record,
      latestSeq: session.seq,
    };
  }

  async shutdown(): Promise<{ interrupted: LiveSessionSummary[] }> {
    if (this.shuttingDown) return { interrupted: [] };
    this.shuttingDown = true;
    const interrupted: LiveSessionSummary[] = [];
    for (const session of this.live.values()) {
      const active =
        session.state === 'running' || session.state === 'waiting_approval' || session.inflight;
      if (active) {
        const last = session.lastState.transcript[session.lastState.transcript.length - 1];
        const added = appendNoticeToRecord(session.record, INTERRUPTED_NOTICE, {
          ...(last ? { lastTranscriptEntry: last } : {}),
        });
        if (added) session.record.updatedAt = this.clock.now().toISOString();
        interrupted.push(this.summaryOf(session));
      }
      session.unsubscribeController();
      try {
        session.controller.quit({ notice: null });
      } catch {
        // ignore
      }
      try {
        await this.sessionsStore.save(session.record);
      } catch {
        // best effort
      }
    }
    this.subscriptions.clear();
    await this.flushMeta();
    const hook = this.shutdownHook;
    this.shutdownHook = undefined;
    hook?.();
    return { interrupted };
  }

  private onControllerState(session: InternalSession, next: AgentState): void {
    if (!this.live.has(session.id) || this.shuttingDown) return;
    const trace = traceStart();
    const previous = session.lastState;
    if (previous === next) return;
    const now = this.clock.now().toISOString();
    session.lastState = next;
    const daemonState = mapStatus(next.status);
    const previousDaemonState = session.state;
    session.state = daemonState;
    session.pendingApproval = next.pendingApproval;
    session.cwd = next.cwd;
    session.updatedAt = now;

    const recordTitle = session.record.title;
    if (recordTitle && recordTitle !== 'New session') {
      session.title = recordTitle;
    } else {
      const firstUser = session.record.messages.find((message) => message.role === 'user');
      if (firstUser) session.title = deriveSessionTitle(firstUser.content);
    }

    const patch = statePatch(previous, next);
    if (Object.keys(patch).length > 0) {
      this.pushEvent(session, {
        type: 'status',
        patch,
        daemonState,
        updatedAt: now,
      });
    }
    this.emitTranscriptDiff(session, previous.transcript, next.transcript);

    if (previousDaemonState !== daemonState || previous.status !== next.status) {
      this.persistState(session.id, daemonState);
    }
    const summary = this.summaryOf(session);
    const signature = signatureOf(summary);
    if (signature !== session.signature) {
      session.signature = signature;
      this.broadcastSessions(session);
    }
    traceEnd(trace, 'daemon.onControllerState', {
      sessionId: session.id,
      transcript: next.transcript.length,
      daemonState,
      logSize: session.events.length,
    });
  }

  private emitTranscriptDiff(
    session: InternalSession,
    previous: readonly TranscriptEntry[],
    next: readonly TranscriptEntry[],
  ): void {
    const minLength = Math.min(previous.length, next.length);
    let reset = next.length < previous.length;
    for (let index = 0; index < minLength && !reset; index += 1) {
      if (previous[index]!.id !== next[index]!.id) reset = true;
    }
    if (reset) {
      this.pushEvent(session, {
        type: 'transcript',
        entries: next.map(cloneEntry),
      });
      return;
    }
    for (let index = 0; index < minLength; index += 1) {
      const prevEntry = previous[index]!;
      const nextEntry = next[index]!;
      if (prevEntry === nextEntry) continue;
      if (isEntryEqual(prevEntry, nextEntry)) continue;
      if (
        prevEntry.kind === nextEntry.kind &&
        prevEntry.id === nextEntry.id &&
        nextEntry.text.startsWith(prevEntry.text) &&
        prevEntry.tool === undefined &&
        nextEntry.tool === undefined
      ) {
        const appended = nextEntry.text.slice(prevEntry.text.length);
        if (appended.length > 0) {
          this.pushEvent(session, { type: 'delta', id: nextEntry.id, text: appended });
          continue;
        }
      }
      this.pushEvent(session, { type: 'entry-update', entry: cloneEntry(nextEntry) });
    }
    for (let index = minLength; index < next.length; index += 1) {
      this.pushEvent(session, { type: 'entry', entry: cloneEntry(next[index]!) });
    }
  }

  private pushEvent(session: InternalSession, partial: WithoutSeq<DaemonSessionEvent>): void {
    session.seq += 1;
    const event = { ...partial, seq: session.seq } as DaemonSessionEvent;
    session.events.push(event);
    this.emitEvent(session.id, event);
  }

  private emitEvent(sessionId: string, event: DaemonSessionEvent): void {
    for (const subscription of this.subscriptions.values()) {
      if (subscription.sessionId !== sessionId) continue;
      if (event.seq <= subscription.lastSentSeq) continue;
      subscription.lastSentSeq = event.seq;
      try {
        subscription.send({
          type: 'event',
          subscriptionId: subscription.id,
          sessionId,
          event,
        });
      } catch {
        // client disconnected; server cleanup removes the subscription
      }
    }
  }

  private broadcastSessions(changed?: InternalSession): void {
    if (this.watchers.size === 0) return;
    void this.listSummaries()
      .then((sessions) => {
        for (const watcher of this.watchers) {
          try {
            watcher({ type: 'sessions', sessions });
          } catch {
            // ignore disconnected watcher
          }
        }
      })
      .catch(() => undefined);
    void changed;
  }

  /** Test/in-process helper: wait until a session's current turn is idle. */
  async waitForIdle(sessionId: string, timeoutMs = 2000): Promise<void> {
    const start = Date.now();
    for (;;) {
      const session = this.live.get(sessionId);
      if (!session) return;
      const status = session.controller.getState().status;
      if (!session.inflight && status !== 'streaming' && status !== 'awaiting_approval') return;
      if (Date.now() - start > timeoutMs) throw new Error(`waitForIdle timed out for ${sessionId}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
}

function mapStatus(status: AgentStatus): DaemonSessionState {
  switch (status) {
    case 'streaming':
      return 'running';
    case 'awaiting_approval':
      return 'waiting_approval';
    case 'error':
      return 'error';
    default:
      return 'idle';
  }
}

function statePatch(previous: AgentState, next: AgentState): Partial<AgentState> {
  const patch: Partial<AgentState> = {};
  if (previous.status !== next.status) patch.status = next.status;
  if (previous.sessionId !== next.sessionId) patch.sessionId = next.sessionId;
  if (previous.cwd !== next.cwd) patch.cwd = next.cwd;
  if (previous.model !== next.model) patch.model = next.model;
  if (previous.balanceCredits !== next.balanceCredits) patch.balanceCredits = next.balanceCredits;
  if (previous.costCredits !== next.costCredits) patch.costCredits = next.costCredits;
  if (previous.promptTokens !== next.promptTokens) patch.promptTokens = next.promptTokens;
  if (previous.completionTokens !== next.completionTokens) patch.completionTokens = next.completionTokens;
  if (previous.lastPromptTokens !== next.lastPromptTokens) patch.lastPromptTokens = next.lastPromptTokens;
  if (previous.lastCompletionTokens !== next.lastCompletionTokens)
    patch.lastCompletionTokens = next.lastCompletionTokens;
  if (previous.contextWindow !== next.contextWindow) patch.contextWindow = next.contextWindow;
  if (previous.context !== next.context) patch.context = next.context ?? null;
  if (previous.pendingApproval !== next.pendingApproval) patch.pendingApproval = next.pendingApproval;
  if (previous.error !== next.error) patch.error = next.error;
  if (previous.activity !== next.activity) patch.activity = next.activity ?? null;
  if (previous.loading !== next.loading) patch.loading = next.loading ?? false;
  if (JSON.stringify(previous.todos ?? []) !== JSON.stringify(next.todos ?? [])) {
    patch.todos = next.todos ?? [];
  }
  return patch;
}

function isEntryEqual(a: TranscriptEntry, b: TranscriptEntry): boolean {
  if (a.id !== b.id || a.kind !== b.kind || a.text !== b.text) return false;
  if (a.tool === b.tool) return true;
  if (!a.tool || !b.tool) return false;
  return a.tool.name === b.tool.name && a.tool.status === b.tool.status && a.tool.result === b.tool.result;
}

function cloneEntry(entry: TranscriptEntry): TranscriptEntry {
  return {
    ...entry,
    ...(entry.tool
      ? {
          tool: {
            ...entry.tool,
            arguments: entry.tool.arguments,
          },
        }
      : {}),
  };
}

function cloneState(state: AgentState): AgentState {
  return {
    ...state,
    transcript: state.transcript.map(cloneEntry),
    pendingApproval: state.pendingApproval
      ? { ...state.pendingApproval, arguments: state.pendingApproval.arguments }
      : null,
  };
}

function summaryFromRecord(record: SessionRecord, state: DaemonSessionState): LiveSessionSummary {
  return {
    id: record.id,
    title: record.title,
    updatedAt: record.updatedAt,
    messageCount: record.messages.length,
    cwd: record.cwd,
    state,
    createdAt: record.createdAt,
    lastActivity: record.updatedAt,
    promptTokens: record.usage.promptTokens,
    completionTokens: record.usage.completionTokens,
    lastPromptTokens: record.lastPromptTokens ?? record.usage.promptTokens,
    lastCompletionTokens: record.lastCompletionTokens ?? record.usage.completionTokens,
    contextWindow: record.contextWindow ?? null,
    balanceCredits: typeof record.balanceCredits === 'number' ? record.balanceCredits : null,
    costCredits: record.usage.costCredits ?? 0,
  };
}

function signatureOf(summary: LiveSessionSummary): string {
  return JSON.stringify({
    id: summary.id,
    title: summary.title,
    cwd: summary.cwd,
    state: summary.state,
    pendingApprovalId: summary.pendingApproval?.id ?? null,
    messageCount: summary.messageCount,
    promptTokens: summary.promptTokens,
    completionTokens: summary.completionTokens,
    lastPromptTokens: summary.lastPromptTokens,
    lastCompletionTokens: summary.lastCompletionTokens,
    contextWindow: summary.contextWindow,
    balanceCredits: summary.balanceCredits,
    costCredits: summary.costCredits ?? 0,
  });
}

export function isDaemonState(value: unknown): value is DaemonSessionState {
  return value === 'idle' || value === 'running' || value === 'waiting_approval' || value === 'error';
}

export type { Message };
