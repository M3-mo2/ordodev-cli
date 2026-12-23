/** Daemon IPC clients and the AgentController adapter used by the TUI. */

import net from 'node:net';
import { randomUUID } from 'node:crypto';
import type {
  AgentController,
  AgentState,
  ApprovalDecision,
  TranscriptEntry,
} from '../core/types.js';
import {
  DaemonRpcError,
  JsonLineDecoder,
  encodeMessage,
  isDaemonPush,
  isDaemonResponse,
  type DaemonPush,
  type DaemonSessionEvent,
  type DaemonSessionState,
  type LiveSessionSummary,
  type SubscribeResult,
} from './protocol.js';
import type { DaemonCore } from './core.js';

export interface DaemonClientLike {
  request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  onPush(listener: (push: DaemonPush) => void): () => void;
  onOpen?(listener: () => void): () => void;
  close(): void;
}

export interface DaemonClientOptions {
  autoReconnect?: boolean;
  requestTimeoutMs?: number;
}

export class DaemonClient implements DaemonClientLike {
  readonly socketPath: string;
  private socket: net.Socket | undefined;
  private decoder = new JsonLineDecoder<unknown>();
  private readonly pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private readonly pushListeners = new Set<(push: DaemonPush) => void>();
  private readonly openListeners = new Set<() => void>();
  private closedByUser = false;
  private reconnecting = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly autoReconnect: boolean;
  private readonly requestTimeoutMs: number;
  private everOpened = false;

  constructor(socketPath: string, options: DaemonClientOptions = {}) {
    this.socketPath = socketPath;
    this.autoReconnect = options.autoReconnect !== false;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15000;
  }

  static async connect(socketPath: string, options: DaemonClientOptions = {}): Promise<DaemonClient> {
    const client = new DaemonClient(socketPath, options);
    await client.open();
    return client;
  }

  private open(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const socket = net.createConnection(this.socketPath);
      this.socket = socket;
      this.decoder = new JsonLineDecoder<unknown>();
      const onConnect = () => {
        if (settled) return;
        settled = true;
        socket.off('error', onError);
        resolve();
      };
      const onError = (error: Error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      socket.once('connect', onConnect);
      socket.once('error', onError);
      socket.on('data', (chunk: Buffer | string) => {
        let messages: unknown[];
        try {
          messages = this.decoder.feed(chunk);
        } catch {
          socket.destroy();
          return;
        }
        for (const message of messages) this.handleMessage(message);
      });
      socket.on('close', () => {
        this.socket = undefined;
        this.rejectPending(new DaemonRpcError('disconnected', 'Lost connection to the OrdoDev daemon.'));
        if (!this.closedByUser && this.autoReconnect) this.scheduleReconnect();
      });
    });
  }

  private handleMessage(message: unknown): void {
    if (isDaemonResponse(message)) {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.ok) {
        entry.resolve(message.result);
      } else {
        entry.reject(new DaemonRpcError(message.error.code, message.error.message));
      }
      return;
    }
    if (isDaemonPush(message)) {
      for (const listener of this.pushListeners) listener(message);
    }
  }

  private rejectPending(error: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    const socket = this.socket;
    if (!socket || socket.destroyed || !socket.writable) {
      return Promise.reject(
        new DaemonRpcError(
          'disconnected',
          'Not connected to the OrdoDev daemon. Run `ordo daemon status` or start `ordo` again.',
        ),
      );
    }
    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new DaemonRpcError('timeout', `Daemon request timed out: ${method}`));
      }, this.requestTimeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      try {
        socket.write(encodeMessage({ id, method, params }));
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  onPush(listener: (push: DaemonPush) => void): () => void {
    this.pushListeners.add(listener);
    return () => {
      this.pushListeners.delete(listener);
    };
  }

  onOpen(listener: () => void): () => void {
    this.openListeners.add(listener);
    return () => {
      this.openListeners.delete(listener);
    };
  }

  private scheduleReconnect(): void {
    if (this.reconnecting || this.closedByUser) return;
    this.reconnecting = true;
    const attempt = () => {
      if (this.closedByUser) return;
      const socket = net.createConnection(this.socketPath);
      let failed = false;
      socket.once('error', () => {
        failed = true;
        socket.destroy();
        this.reconnectTimer = setTimeout(attempt, 250);
        if (typeof this.reconnectTimer.unref === 'function') this.reconnectTimer.unref();
      });
      socket.once('connect', () => {
        if (failed) return;
        this.reconnecting = false;
        this.socket = socket;
        this.decoder = new JsonLineDecoder<unknown>();
        socket.on('data', (chunk: Buffer | string) => {
          let messages: unknown[];
          try {
            messages = this.decoder.feed(chunk);
          } catch {
            socket.destroy();
            return;
          }
          for (const message of messages) this.handleMessage(message);
        });
        socket.on('close', () => {
          this.socket = undefined;
          this.rejectPending(new DaemonRpcError('disconnected', 'Lost connection to the OrdoDev daemon.'));
          if (!this.closedByUser && this.autoReconnect) {
            this.reconnecting = false;
            this.scheduleReconnect();
          }
        });
        this.everOpened = true;
        for (const listener of this.openListeners) listener();
      });
    };
    this.reconnectTimer = setTimeout(attempt, 100);
    if (typeof this.reconnectTimer.unref === 'function') this.reconnectTimer.unref();
  }

  get connected(): boolean {
    return Boolean(this.socket && !this.socket.destroyed);
  }

  close(): void {
    this.closedByUser = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.rejectPending(new DaemonRpcError('disconnected', 'Daemon client closed.'));
    this.socket?.destroy();
    this.socket = undefined;
  }

  get openedBefore(): boolean {
    return this.everOpened;
  }
}

/** In-process daemon client used by tests and embedded harnesses (no sockets/network). */
export class InProcessDaemonClient implements DaemonClientLike {
  private readonly listeners = new Set<(push: DaemonPush) => void>();
  private readonly pushFn = (push: DaemonPush): void => {
    for (const listener of this.listeners) listener(push);
  };

  constructor(public readonly core: DaemonCore) {}

  async request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    const result = await this.core.handle({ id: randomUUID(), method, params }, this.pushFn);
    return result as T;
  }

  onPush(listener: (push: DaemonPush) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  close(): void {
    this.core.detachClient(this.pushFn);
  }
}

export interface DaemonSessionControllerOptions {
  cwd?: string;
  yolo?: boolean;
  autoApprove?: string[];
}

export interface MultiSessionController extends AgentController {
  readonly multiSession: true;
  listSessions(): Promise<LiveSessionSummary[]>;
  subscribeSessions(listener: (sessions: LiveSessionSummary[]) => void): () => void;
  attachSession(sessionId: string): Promise<void>;
  readonly attachedSessionId: string;
  detach(): void;
}

export class DaemonSessionController implements MultiSessionController {
  readonly multiSession = true as const;
  private state: AgentState;
  private readonly listeners = new Set<(state: AgentState) => void>();
  private readonly sessionListeners = new Set<(sessions: LiveSessionSummary[]) => void>();
  private sessionId = '';
  private subscriptionId: string | null = null;
  private lastSeq = 0;
  private detached = false;
  private sessionsCache: LiveSessionSummary[] = [];
  private watched = false;
  private readonly offPush: () => void;
  private readonly offOpen: (() => void) | undefined;
  private resubscribeChain: Promise<void> = Promise.resolve();

  private constructor(
    private readonly client: DaemonClientLike,
    private readonly createOptions: DaemonSessionControllerOptions,
  ) {
    this.state = baseAgentState(createOptions.cwd ?? process.cwd());
    this.offPush = client.onPush((push) => this.handlePush(push));
    this.offOpen = client.onOpen?.(() => {
      if (this.detached) return;
      void this.handleReconnect();
    });
  }

  static async attach(
    client: DaemonClientLike,
    sessionId: string,
    options: DaemonSessionControllerOptions = {},
  ): Promise<DaemonSessionController> {
    const controller = new DaemonSessionController(client, options);
    await controller.ensureWatch();
    await controller.attachSession(sessionId);
    await controller.refreshSessions();
    return controller;
  }

  static async createAndAttach(
    client: DaemonClientLike,
    options: DaemonSessionControllerOptions & { cwd: string },
  ): Promise<DaemonSessionController> {
    const controller = new DaemonSessionController(client, options);
    await controller.ensureWatch();
    const created = await client.request<{ id: string }>('create', {
      cwd: options.cwd,
      ...(options.yolo ? { yolo: true } : {}),
      ...(options.autoApprove?.length ? { approve: options.autoApprove } : {}),
    });
    await controller.attachSession(created.id);
    await controller.refreshSessions();
    return controller;
  }

  get attachedSessionId(): string {
    return this.sessionId;
  }

  getState(): AgentState {
    return this.state;
  }

  subscribe(listener: (state: AgentState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribeSessions(listener: (sessions: LiveSessionSummary[]) => void): () => void {
    this.sessionListeners.add(listener);
    if (this.sessionsCache.length > 0) listener(this.sessionsCache);
    void this.refreshSessions();
    return () => {
      this.sessionListeners.delete(listener);
    };
  }

  async listSessions(): Promise<LiveSessionSummary[]> {
    return this.refreshSessions();
  }

  private async refreshSessions(): Promise<LiveSessionSummary[]> {
    try {
      const result = await this.client.request<{ sessions: LiveSessionSummary[] }>('list');
      this.sessionsCache = result.sessions;
      for (const listener of this.sessionListeners) listener(result.sessions);
      return result.sessions;
    } catch {
      return this.sessionsCache;
    }
  }

  private async ensureWatch(): Promise<void> {
    if (this.watched) return;
    this.watched = true;
    try {
      await this.client.request('watch');
    } catch {
      // Older daemons or reconnecting clients will retry on next open.
    }
  }

  async attachSession(sessionId: string): Promise<void> {
    if (this.detached) return;
    const previous = this.subscriptionId;
    if (previous) {
      this.subscriptionId = null;
      try {
        await this.client.request('unsubscribe', { subscriptionId: previous });
      } catch {
        // ignore
      }
    }
    this.sessionId = sessionId;
    this.lastSeq = 0;
    this.state = baseAgentState(this.createOptions.cwd ?? process.cwd(), sessionId);
    this.notify();
    const result = await this.client.request<SubscribeResult>('subscribe', {
      sessionId,
      sinceSeq: 0,
    });
    if (this.sessionId !== sessionId) return;
    this.subscriptionId = result.subscriptionId;
    this.applyEvents(result.events, false);
    this.notify();
  }

  private async resubscribeCurrent(): Promise<void> {
    if (this.detached || !this.sessionId) return;
    await this.ensureWatch();
    const sessionId = this.sessionId;
    const result = await this.client.request<SubscribeResult>('subscribe', {
      sessionId,
      sinceSeq: 0,
    });
    if (this.sessionId !== sessionId) return;
    this.subscriptionId = result.subscriptionId;
    // Replay from the beginning of the daemon's log (including snapshot) to
    // recover cleanly even if the daemon restarted and reset sequence numbers.
    this.lastSeq = 0;
    this.applyEvents(result.events, true);
  }

  private handleReconnect(): void {
    this.resubscribeChain = this.resubscribeChain
      .then(() => this.resubscribeCurrent())
      .catch(() => undefined);
  }

  async newSession(): Promise<void> {
    const currentCwd = this.state.cwd || this.createOptions.cwd || process.cwd();
    const created = await this.client.request<{ id: string }>('create', {
      cwd: currentCwd,
      ...(this.createOptions.yolo ? { yolo: true } : {}),
      ...(this.createOptions.autoApprove?.length ? { approve: this.createOptions.autoApprove } : {}),
    });
    await this.attachSession(created.id);
    await this.refreshSessions();
  }

  async submit(text: string): Promise<void> {
    if (!this.sessionId) return;
    try {
      await this.client.request('send', { sessionId: this.sessionId, text });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const entry: TranscriptEntry = {
        id: `daemon-local-error-${Date.now()}`,
        kind: 'error',
        text: message,
      };
      this.state = { ...this.state, status: 'error', error: message, transcript: [...this.state.transcript, entry] };
      this.notify();
    }
  }

  approve(id: string, decision: ApprovalDecision): void {
    if (!this.sessionId) return;
    void this.client
      .request('approve', { sessionId: this.sessionId, callId: id, decision })
      .catch(() => undefined);
  }

  interrupt(): void {
    if (!this.sessionId) return;
    void this.client.request('cancel', { sessionId: this.sessionId }).catch(() => undefined);
  }

  detach(): void {
    if (this.detached) return;
    this.detached = true;
    const sub = this.subscriptionId;
    this.subscriptionId = null;
    if (sub) {
      void this.client.request('unsubscribe', { subscriptionId: sub }).catch(() => undefined);
    }
    this.offOpen?.();
    this.state = { ...this.state, status: 'exited' };
    this.notify();
  }

  quit(): void {
    this.detach();
  }

  dispose(): void {
    this.offPush();
    this.offOpen?.();
  }

  private handlePush(push: DaemonPush): void {
    if (this.detached) return;
    if (push.type === 'sessions') {
      this.sessionsCache = push.sessions;
      for (const listener of this.sessionListeners) listener(push.sessions);
      return;
    }
    if (push.type !== 'event') return;
    if (push.sessionId !== this.sessionId) return;
    if (this.applyEvent(push.event)) this.notify();
  }

  private applyEvents(events: readonly DaemonSessionEvent[], notify: boolean): void {
    let changed = false;
    for (const event of events) {
      if (this.applyEvent(event)) changed = true;
    }
    if (changed && notify) this.notify();
  }

  private applyEvent(event: DaemonSessionEvent): boolean {
    switch (event.type) {
      case 'snapshot': {
        this.state = cloneAgentState(event.state);
        this.lastSeq = event.seq;
        return true;
      }
      case 'transcript': {
        if (event.seq <= this.lastSeq) return false;
        this.lastSeq = event.seq;
        this.state = { ...this.state, transcript: event.entries.map(cloneEntry) };
        return true;
      }
      case 'entry': {
        if (event.seq <= this.lastSeq) return false;
        this.lastSeq = event.seq;
        const existing = this.state.transcript.findIndex((entry) => entry.id === event.entry.id);
        if (existing === -1) {
          this.state = { ...this.state, transcript: [...this.state.transcript, cloneEntry(event.entry)] };
        } else {
          this.state = this.replaceEntry(existing, cloneEntry(event.entry));
        }
        return true;
      }
      case 'entry-update': {
        if (event.seq <= this.lastSeq) return false;
        this.lastSeq = event.seq;
        const existing = this.state.transcript.findIndex((entry) => entry.id === event.entry.id);
        if (existing === -1) {
          this.state = { ...this.state, transcript: [...this.state.transcript, cloneEntry(event.entry)] };
        } else {
          this.state = this.replaceEntry(existing, cloneEntry(event.entry));
        }
        return true;
      }
      case 'delta': {
        if (event.seq <= this.lastSeq) return false;
        this.lastSeq = event.seq;
        const index = this.state.transcript.findIndex((entry) => entry.id === event.id);
        if (index === -1) return true;
        const transcript = this.state.transcript.slice();
        const existing = transcript[index]!;
        transcript[index] = { ...existing, text: existing.text + event.text };
        this.state = { ...this.state, transcript };
        return true;
      }
      case 'status': {
        if (event.seq <= this.lastSeq && event.type !== 'status') return false;
        if (event.seq <= this.lastSeq) return false;
        this.lastSeq = event.seq;
        this.state = { ...this.state, ...event.patch };
        return true;
      }
      default:
        return false;
    }
  }

  private replaceEntry(index: number, entry: TranscriptEntry): AgentState {
    const transcript = this.state.transcript.slice();
    transcript[index] = entry;
    return { ...this.state, transcript };
  }

  private notify(): void {
    for (const listener of this.listeners) listener(this.state);
  }
}

function baseAgentState(cwd: string, sessionId = ''): AgentState {
  return {
    status: 'idle',
    sessionId,
    cwd,
    model: '',
    balanceCents: null,
    promptTokens: 0,
    completionTokens: 0,
    lastPromptTokens: 0,
    lastCompletionTokens: 0,
    contextWindow: null,
    transcript: [],
    pendingApproval: null,
    error: null,
  };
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

function cloneAgentState(state: AgentState): AgentState {
  return {
    ...state,
    transcript: state.transcript.map(cloneEntry),
    pendingApproval: state.pendingApproval
      ? { ...state.pendingApproval, arguments: state.pendingApproval.arguments }
      : null,
  };
}

export function isMultiSessionController(
  controller: AgentController | MultiSessionController,
): controller is MultiSessionController {
  return (
    typeof (controller as MultiSessionController).listSessions === 'function' &&
    typeof (controller as MultiSessionController).subscribeSessions === 'function' &&
    typeof (controller as MultiSessionController).attachSession === 'function'
  );
}

export type { DaemonSessionState };
