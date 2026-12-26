/** UI-agnostic AgentController implementation: owns state, history, approval and turn loop. */

import { traceEnd, traceStart } from '../system/perfTrace.js';
import { recordAction } from '../system/actionLog.js';
import {
  AbortedError,
  isTransientNetworkError,
  networkFailureMessage,
  OrdoError,
} from '../core/errors.js';
import { resolveCredits } from '../core/credits.js';
import { sanitizeModelText } from '../core/modelLabel.js';
import {
  appendNoticeToRecord,
  collapseAdjacentNoticeEntries,
  nextNoticeKey,
  normalizeSessionRecord,
  noticeKeyForText,
  sameNoticeText,
} from '../core/transcript.js';
import type { ApiClient, Clock, SessionStore, ToolExecutor } from '../core/interfaces.js';
import { deriveSessionTitle } from '../core/title.js';
import {
  deriveTodosFromMessages,
  isTodoReminderMessage,
  parseTodosLoose,
  validateTodoArguments,
} from '../core/todo.js';
import type {
  AgentController,
  AgentState,
  ApprovalDecision,
  ApprovalRequest,
  ContextBreakdown,
  Message,
  Permission,
  QuitOptions,
  ServerEvent,
  SessionRecord,
  SubmitOptions,
  TodoAccess,
  TodoItem,
  TranscriptEntry,
  Usage,
} from '../core/types.js';
import { SessionApprover, type ApprovalMode } from './approval.js';
import { runTurn, type ToolUpdate } from './turnLoop.js';

const DELTA_FLUSH_MS = 30;
const BACKGROUND_SAVE_MS = 1500;
const MAX_NETWORK_RETRIES = 3;
const NETWORK_RETRY_DELAYS_MS = [1000, 2000, 4000] as const;

export const CLIENT_EXIT_NOTICE =
  'Interrupted: the OrdoDev client exited while this session was running. Send a new message to continue.';

export interface AgentControllerOptions {
  api: ApiClient;
  tools: ToolExecutor;
  sessions: SessionStore;
  clock: Clock;
  cwd: string;
  approvalMode: ApprovalMode;
  yolo?: boolean;
  autoApprove?: Permission[];
  record?: SessionRecord | null;
  generateId?: () => string;
  maxToolRounds?: number;
}

export class OrdoAgentController implements AgentController {
  private readonly api: ApiClient;
  private readonly tools: ToolExecutor;
  private readonly sessions: SessionStore;
  private readonly clock: Clock;
  private readonly approver: SessionApprover;
  private readonly generateId: () => string;
  private readonly maxToolRounds: number | undefined;
  private readonly listeners = new Set<(state: AgentState) => void>();
  private record: SessionRecord | null;
  private entryCounter = 0;
  private activeAssistantId: string | null = null;
  private activeAssistantText = '';
  private activeAssistantLength = 0;
  private activeReasoningId: string | null = null;
  private pendingLiveId: string | null = null;
  private pendingLiveKind: 'assistant' | 'reasoning' | null = null;
  private pendingChunks: string[] = [];
  private deltaTimer: ReturnType<typeof setTimeout> | null = null;
  private lastDeltaFlush = 0;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private saveChain: Promise<void> = Promise.resolve();
  private currentAbort: AbortController | null = null;
  private streamAbort: (() => void) | null = null;
  private pendingSteers: string[] = [];
  private pendingResolve: ((decision: ApprovalDecision) => void) | null = null;
  private quitSavePromise: Promise<void> | null = null;
  private state: AgentState;

  constructor(options: AgentControllerOptions) {
    this.api = options.api;
    this.tools = options.tools;
    this.sessions = options.sessions;
    this.clock = options.clock;
    this.generateId = options.generateId ?? (() => globalThis.crypto.randomUUID());
    this.maxToolRounds = options.maxToolRounds;
    this.record = options.record ?? null;
    this.approver = new SessionApprover({
      mode: options.approvalMode,
      yolo: options.yolo,
      autoApprove: options.autoApprove,
      prompt: (request) => this.promptApproval(request),
    });

    const normalized = this.record ? normalizeSessionRecord(this.record) : null;
    if (normalized) this.record = normalized.record;
    if (this.record) this.hydrateLegacyRecordCredits(this.record);
    const id = this.record?.id ?? this.generateId();
    const cwd = this.record?.cwd ?? options.cwd;
    if (this.record?.notices?.length && !this.record.noticeAnchors) {
      this.record.noticeAnchors = this.record.notices.map(() => this.record!.messages.length);
    }
    const initialTodos = this.record
      ? this.record.todos !== undefined
        ? parseTodosLoose(this.record.todos)
        : deriveTodosFromMessages(this.record.messages)
      : [];
    if (this.record) {
      if (this.record.todos !== undefined || initialTodos.length > 0) {
        this.record.todos = initialTodos;
      }
    }
    const transcript = this.record
      ? this.reconstructTranscript(this.record.messages, this.record.notices, this.record.noticeAnchors)
      : [];
    this.state = {
      status: 'idle',
      sessionId: id,
      cwd,
      model: '',
      promptTokens: this.record?.usage.promptTokens ?? 0,
      completionTokens: this.record?.usage.completionTokens ?? 0,
      lastPromptTokens: this.record?.lastPromptTokens ?? this.record?.usage.promptTokens ?? 0,
      lastCompletionTokens: this.record?.lastCompletionTokens ?? this.record?.usage.completionTokens ?? 0,
      contextWindow: this.record?.contextWindow ?? null,
      context: this.record?.context ?? null,
      transcript,
      pendingApproval: null,
      error: null,
      todos: initialTodos,
      balanceCredits:
        typeof this.record?.balanceCredits === 'number' ? this.record.balanceCredits : null,
      costCredits: this.record?.usage.costCredits ?? 0,
    };
    if (this.record && normalized?.changed) {
      void this.queueSave(this.record).catch(() => undefined);
    }
    if (
      this.record &&
      this.record.messages.length > 0 &&
      (this.record.balanceCredits === undefined || this.record.balanceCredits === null)
    ) {
      void this.refreshBalance();
    }
  }

  private hydrateLegacyRecordCredits(record: SessionRecord): void {
    const legacy = record as SessionRecord & {
      balanceCents?: number | null;
      usage: SessionRecord['usage'] & { costCents?: number };
    };
    const costCredits =
      resolveCredits(legacy.usage?.costCredits, legacy.usage?.costCents) ?? 0;
    legacy.usage.costCredits = costCredits;
    if (legacy.balanceCredits === undefined) {
      const balance = resolveCredits(undefined, legacy.balanceCents);
      if (balance !== undefined) legacy.balanceCredits = balance;
    }
  }

  private async refreshBalance(): Promise<void> {
    if (this.state.balanceCredits !== null) return;
    try {
      const me = await this.api.me();
      const balanceCredits = resolveCredits(me.balance_credits, me.balance_cents);
      if (
        this.state.status !== 'exited' &&
        this.state.balanceCredits === null &&
        balanceCredits !== undefined
      ) {
        this.setState({ balanceCredits });
        if (this.record) this.record.balanceCredits = balanceCredits;
      }
    } catch (error) {
      if (this.state.status === 'exited') return;
      if (this.state.transcript.some((entry) => entry.id === 'balance-notice')) return;
      const detail = sanitizeModelText(networkFailureMessage(error), [this.state.model]);
      this.appendEntry({
        id: 'balance-notice',
        kind: 'system',
        noticeKey: 'balance-notice',
        text: `${detail} Balance could not be refreshed — keep using the last known balance. Check your connection and run \`ordo whoami\` to retry.`,
      });
    }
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

  async submit(text: string, options: SubmitOptions = {}): Promise<void> {
    if (text.trim() === '') return;
    recordAction('turn submit');
    if (this.state.status === 'streaming' || this.state.status === 'awaiting_approval') {
      this.steer(text, options);
      return;
    }

    const now = this.clock.now().toISOString();
    if (!this.record) {
      this.record = {
        id: this.state.sessionId,
        cwd: this.state.cwd,
        title: deriveSessionTitle(text),
        createdAt: now,
        updatedAt: now,
        messages: [],
        usage: { promptTokens: 0, completionTokens: 0, costCredits: 0 },
      };
    } else if (!this.record.messages.some((message) => message.role === 'user')) {
      this.record.title = deriveSessionTitle(text);
    }
    const record = this.record;
    record.messages.push({ role: 'user', content: text });
    record.updatedAt = now;

    this.cancelTimers();
    this.activeAssistantId = null;
    this.activeAssistantText = '';
    this.activeAssistantLength = 0;
    this.activeReasoningId = null;
    this.pendingLiveId = null;
    this.pendingLiveKind = null;
    this.pendingChunks = [];

    const userEntry: TranscriptEntry = {
      id: this.makeId('user'),
      kind: 'user',
      text,
      ...(options.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
    };
    const retryEntryId = `network-${userEntry.id}`;
    let turnHadOutput = false;
    this.setState({
      status: 'streaming',
      error: null,
      pendingApproval: null,
      activity: 'Connecting…',
      sessionId: record.id,
      cwd: record.cwd,
      lastPromptTokens: 0,
      lastCompletionTokens: 0,
      contextWindow: null,
      context: null,
      transcript: [...this.state.transcript, userEntry],
    });

    // Persist the user message immediately so a crash mid-turn still leaves a recoverable record.
    void this.queueSave(record).catch(() => undefined);

    const abort = new AbortController();
    this.currentAbort = abort;
    const markOutput = () => {
      turnHadOutput = true;
      this.clearActivity();
    };
    try {
      for (let attempt = 0; ; attempt += 1) {
        try {
          await runTurn(
            {
              api: this.api,
              tools: this.tools,
              approver: this.approver,
              messages: record.messages,
              sessionId: record.id,
              cwd: record.cwd,
              signal: abort.signal,
              maxToolRounds: this.maxToolRounds,
              todos: this.todoAccess(record),
              remindUnfinishedTodos: true,
              steering: {
                take: () => {
                  if (this.pendingSteers.length === 0) return [];
                  const next = this.pendingSteers.splice(0);
                  record.updatedAt = this.clock.now().toISOString();
                  queueMicrotask(() => {
                    void this.queueSave(record).catch(() => undefined);
                  });
                  return next;
                },
                registerModelAbort: (abortStream) => {
                  this.streamAbort = abortStream;
                },
              },
            },
            {
              onRoundRestart: () => {
                this.resetLiveRound();
              },
              onEvent: (event) => {
                if (
                  event.type === 'delta' ||
                  event.type === 'reasoning' ||
                  event.type === 'tool_calls' ||
                  event.type === 'usage' ||
                  event.type === 'context'
                ) {
                  markOutput();
                }
                this.handleEvent(event);
              },
              onAssistantMessage: (message) => {
                markOutput();
                this.handleAssistantMessage(message);
              },
              onToolUpdate: (update) => {
                markOutput();
                this.handleToolUpdate(update);
              },
              onUsage: (usage) => {
                markOutput();
                this.handleUsage(usage, record);
              },
            },
          );
          break;
        } catch (error) {
          if (abort.signal.aborted && !(error instanceof AbortedError)) {
            throw new AbortedError();
          }
          if (
            isTransientNetworkError(error) &&
            !turnHadOutput &&
            attempt < MAX_NETWORK_RETRIES &&
            !abort.signal.aborted
          ) {
            this.flushLivePending();
            const retryNumber = attempt + 1;
            const delay = NETWORK_RETRY_DELAYS_MS[Math.min(attempt, NETWORK_RETRY_DELAYS_MS.length - 1)]!;
            const detail = networkFailureMessage(error);
            this.setActivity(`Reconnecting… (attempt ${retryNumber}/${MAX_NETWORK_RETRIES})`);
            this.upsertRetryNotice(
              retryEntryId,
              `${detail} Retrying (attempt ${retryNumber}/${MAX_NETWORK_RETRIES})… Press Esc to cancel.`,
            );
            await this.sleepUnlessAborted(delay, abort.signal);
            if (abort.signal.aborted) throw new AbortedError();
            this.setActivity('Connecting…');
            continue;
          }
          throw error;
        }
      }
      this.removeEntry(retryEntryId);
      this.flushLivePending();
      this.clearDeltaTimer();
      this.flushPendingSteers(record);
      record.updatedAt = this.clock.now().toISOString();
      const saveError = await this.trySave(record);
      if (saveError) {
        this.appendEntry({ id: this.makeId('error'), kind: 'error', text: saveError });
        this.setState({ status: 'error', error: saveError, pendingApproval: null, activity: null });
      } else {
        this.setState({ status: 'idle', pendingApproval: null, activity: null });
      }
    } catch (error) {
      if (this.state.status === 'exited') return;
      if (error instanceof AbortedError) {
        this.flushLivePending();
        this.flushPendingSteers(record);
        this.appendEntry({ id: this.makeId('system'), kind: 'system', text: 'Interrupted.' });
        record.updatedAt = this.clock.now().toISOString();
        await this.trySave(record);
        this.setState({ status: 'idle', pendingApproval: null, activity: null });
      } else if (isTransientNetworkError(error)) {
        this.flushLivePending();
        this.flushPendingSteers(record);
        const detail = networkFailureMessage(error);
        let message: string;
        if (turnHadOutput) {
          this.markPartialInterrupted();
          message = `${detail} The partial reply was kept and marked interrupted (connection lost). Press Enter on an empty composer to resend, or type a new prompt.`;
          this.upsertRetryNotice(retryEntryId, message);
        } else {
          message = `${detail} Could not complete the request after ${MAX_NETWORK_RETRIES} retries. Check your network connection and press Enter on an empty composer to retry, or run \`ordo daemon status\` if using the daemon.`;
          this.upsertRetryNotice(retryEntryId, message);
        }
        record.updatedAt = this.clock.now().toISOString();
        await this.trySave(record);
        this.setState({
          status: 'error',
          pendingApproval: null,
          error: message,
          activity: null,
        });
      } else {
        this.flushLivePending();
        this.flushPendingSteers(record);
        this.removeEntry(retryEntryId);
        const message = sanitizeModelText(errorMessage(error), [this.state.model]);
        const balanceCredits =
          error instanceof OrdoError && error.balanceCredits !== undefined
            ? error.balanceCredits
            : this.state.balanceCredits;
        this.appendEntry({ id: this.makeId('error'), kind: 'error', text: message });
        if (typeof balanceCredits === 'number') record.balanceCredits = balanceCredits;
        record.updatedAt = this.clock.now().toISOString();
        await this.trySave(record);
        this.setState({
          status: 'error',
          pendingApproval: null,
          error: message,
          balanceCredits,
          activity: null,
        });
      }
    } finally {
      this.clearDeltaTimer();
      this.cancelSaveTimer();
      if (this.currentAbort === abort) this.currentAbort = null;
      this.streamAbort = null;
      this.pendingSteers = [];
      this.pendingResolve = null;
    }
  }

  steer(text: string, options: SubmitOptions = {}): boolean {
    if (text.trim() === '') return false;
    if (this.state.status !== 'streaming' && this.state.status !== 'awaiting_approval') return false;
    const userEntry: TranscriptEntry = {
      id: this.makeId('user'),
      kind: 'user',
      text,
      ...(options.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
    };
    this.pendingSteers.push(text);
    this.setState({ transcript: [...this.state.transcript, userEntry] });
    const abortStream = this.streamAbort;
    if (abortStream) abortStream();
    return true;
  }

  private flushPendingSteers(record: SessionRecord | null): void {
    if (!record || this.pendingSteers.length === 0) return;
    const pending = this.pendingSteers.splice(0);
    for (const text of pending) {
      record.messages.push({ role: 'user', content: text });
    }
    record.updatedAt = this.clock.now().toISOString();
  }

  private resetLiveRound(): void {
    this.flushLivePending();
    this.clearDeltaTimer();
    this.pendingLiveId = null;
    this.pendingLiveKind = null;
    this.pendingChunks = [];
    this.activeAssistantId = null;
    this.activeAssistantText = '';
    this.activeAssistantLength = 0;
    this.activeReasoningId = null;
  }

  private setActivity(activity: string | null): void {
    if ((this.state.activity ?? null) === activity) return;
    this.setState({ activity });
  }

  private clearActivity(): void {
    if (this.state.activity !== undefined && this.state.activity !== null) {
      this.setState({ activity: null });
    }
  }

  private upsertRetryNotice(id: string, text: string): void {
    const safeText = sanitizeModelText(text, [this.state.model]);
    const transcript = this.state.transcript.slice();
    const index = transcript.findIndex((entry) => entry.id === id);
    if (index === -1) {
      this.setState({
        transcript: [...transcript, { id, kind: 'error', text: safeText, noticeKey: id }],
      });
      return;
    }
    transcript[index] = { ...transcript[index]!, kind: 'error', text: safeText, noticeKey: id };
    this.setState({ transcript });
  }

  private removeEntry(id: string): void {
    if (!this.state.transcript.some((entry) => entry.id === id)) return;
    this.setState({ transcript: this.state.transcript.filter((entry) => entry.id !== id) });
  }

  private markPartialInterrupted(): void {
    const transcript = this.state.transcript.slice();
    for (let index = transcript.length - 1; index >= 0; index -= 1) {
      const entry = transcript[index]!;
      if (
        (entry.kind === 'assistant' || entry.kind === 'reasoning') &&
        entry.text !== '' &&
        !entry.text.includes('interrupted (connection lost)')
      ) {
        transcript[index] = {
          ...entry,
          text: `${entry.text}\n\ninterrupted (connection lost)`,
        };
        this.setState({ transcript });
        return;
      }
    }
  }

  private sleepUnlessAborted(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new AbortedError());
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        reject(new AbortedError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.clock.sleep(ms).then(
        () => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
        (error: unknown) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }

  approve(id: string, decision: ApprovalDecision): void {
    if (!this.state.pendingApproval || this.state.pendingApproval.id !== id) return;
    const resolve = this.pendingResolve;
    this.pendingResolve = null;
    this.setState({ status: 'streaming', pendingApproval: null });
    resolve?.(decision);
  }

  interrupt(): void {
    this.currentAbort?.abort();
    if (this.pendingResolve) {
      const resolve = this.pendingResolve;
      this.pendingResolve = null;
      this.setState({ status: 'streaming', pendingApproval: null });
      resolve('deny');
    }
  }

  async newSession(): Promise<void> {
    this.interrupt();
    this.cancelTimers();
    await this.tools.cleanupOutputs?.().catch(() => undefined);
    if (this.record && this.record.messages.length > 0) {
      await this.trySave(this.record);
    }
    this.pendingLiveId = null;
    this.pendingLiveKind = null;
    this.pendingChunks = [];
    this.pendingSteers = [];
    this.streamAbort = null;
    this.record = null;
    this.activeAssistantId = null;
    this.activeAssistantText = '';
    this.activeAssistantLength = 0;
    this.activeReasoningId = null;
    this.entryCounter = 0;
    const cwd = this.state.cwd;
    const sessionId = this.generateId();
    this.setState({
      status: 'idle',
      sessionId,
      cwd,
      model: '',
      balanceCredits: null,
      costCredits: 0,
      promptTokens: 0,
      completionTokens: 0,
      lastPromptTokens: 0,
      lastCompletionTokens: 0,
      contextWindow: null,
      context: null,
      transcript: [],
      pendingApproval: null,
      error: null,
      todos: [],
      activity: null,
      loading: false,
    });
  }

  quit(options: QuitOptions = {}): void {
    const active = this.state.status === 'streaming' || this.state.status === 'awaiting_approval';
    this.currentAbort?.abort();
    if (this.pendingResolve) {
      const resolve = this.pendingResolve;
      this.pendingResolve = null;
      resolve('deny');
    }
    this.cancelTimers();
    void this.tools.cleanupOutputs?.().catch(() => undefined);
    if (active && this.record) {
      const notice = options.notice === undefined ? CLIENT_EXIT_NOTICE : options.notice;
      if (notice !== null && notice !== '') {
        const last = this.state.transcript[this.state.transcript.length - 1];
        appendNoticeToRecord(this.record, notice, {
          ...(last ? { lastTranscriptEntry: last } : {}),
        });
        this.record.updatedAt = this.clock.now().toISOString();
        const lastIsNotice =
          last !== undefined &&
          (last.kind === 'system' || last.kind === 'error') &&
          (sameNoticeText(last.text, notice) ||
            (last.noticeKey !== undefined && last.noticeKey === noticeKeyForText(notice)));
        if (!lastIsNotice) {
          const noticeKey = nextNoticeKey(notice, this.state.transcript);
          this.appendEntry({
            id: `notice:${noticeKey}`,
            kind: 'system',
            text: notice,
            noticeKey,
          });
        }
      }
      this.quitSavePromise = this.queueSave(this.record).catch(() => undefined);
    } else {
      this.quitSavePromise = this.saveChain;
    }
    this.setState({ status: 'exited', pendingApproval: null, activity: null });
  }

  shutdown(): Promise<void> {
    return this.quitSavePromise ?? this.saveChain;
  }

  private todoAccess(record: SessionRecord): TodoAccess {
    return {
      read: () => (record.todos ?? []).map((todo) => ({ ...todo })),
      write: (todos) => this.applyTodos(record, todos),
    };
  }

  private applyTodos(record: SessionRecord | null, todos: readonly TodoItem[]): void {
    const clean = parseTodosLoose(todos);
    const current = this.state.todos ?? [];
    if (record) {
      record.todos = clean;
      record.updatedAt = this.clock.now().toISOString();
    }
    if (JSON.stringify(current) !== JSON.stringify(clean)) {
      this.setState({ todos: clean });
    }
    if (record) {
      void this.queueSave(record).catch(() => undefined);
    }
  }

  private setState(patch: Partial<AgentState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }

  private appendEntry(entry: TranscriptEntry): void {
    const existing = this.state.transcript.findIndex((item) => item.id === entry.id);
    if (existing === -1) {
      this.setState({ transcript: [...this.state.transcript, entry] });
      return;
    }
    const transcript = this.state.transcript.slice();
    transcript[existing] = entry;
    this.setState({ transcript });
  }

  private handleEvent(event: ServerEvent): void {
    switch (event.type) {
      case 'started':
        this.clearActivity();
        this.flushLivePending();
        this.clearDeltaTimer();
        this.pendingLiveId = null;
        this.pendingLiveKind = null;
        this.pendingChunks = [];
        this.activeAssistantId = null;
        this.activeAssistantText = '';
        this.activeAssistantLength = 0;
        this.activeReasoningId = null;
        const contextWindow =
          typeof event.context_window === 'number' &&
          Number.isFinite(event.context_window) &&
          event.context_window > 0
            ? event.context_window
            : null;
        this.setState({
          ...(event.model ? { model: event.model } : {}),
          contextWindow,
        });
        if (this.record && contextWindow !== null) this.record.contextWindow = contextWindow;
        break;
      case 'delta':
        this.clearActivity();
        this.appendAssistantDelta(event.text);
        break;
      case 'reasoning':
        this.clearActivity();
        if (event.text) this.appendReasoningDelta(event.text);
        break;
      case 'context':
        this.handleContextEvent(event);
        break;
      default:
        break;
    }
  }

  private handleContextEvent(event: Extract<ServerEvent, { type: 'context' }>): void {
    const nonNegative = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
    const window = nonNegative(event.window) ?? this.state.contextWindow ?? 0;
    if (!(window > 0)) return;
    let systemPrompt = nonNegative(event.system_prompt) ?? 0;
    let tools = nonNegative(event.tools) ?? 0;
    let messages = nonNegative(event.messages) ?? 0;
    const providedTotal = nonNegative(event.total);
    if (providedTotal === undefined && systemPrompt + tools + messages === 0) return;
    if (providedTotal !== undefined && systemPrompt + tools + messages === 0) {
      messages = providedTotal;
    }
    const total = providedTotal ?? systemPrompt + tools + messages;
    if (!Number.isFinite(systemPrompt)) systemPrompt = 0;
    if (!Number.isFinite(tools)) tools = 0;
    if (!Number.isFinite(messages)) messages = 0;
    const context: ContextBreakdown = {
      window,
      systemPrompt,
      tools,
      messages,
      total,
    };
    this.setState({ context });
    if (this.record) this.record.context = context;
  }

  private handleAssistantMessage(message: Message): void {
    this.clearActivity();
    this.flushLivePending();
    if (message.role !== 'assistant' || !message.content) return;
    if (this.activeAssistantLength > 0) return;
    if (this.activeAssistantId) return;
    const id = this.makeId('assistant');
    this.activeAssistantId = id;
    this.activeAssistantText = message.content;
    this.appendEntry({ id, kind: 'assistant', text: message.content });
  }

  private handleToolUpdate(update: ToolUpdate): void {
    this.clearActivity();
    this.flushLivePending();
    if (update.call.name === 'todowrite' && update.status === 'done') {
      let args: unknown = update.call.arguments;
      if (typeof args === 'string') {
        try {
          args = JSON.parse(args);
        } catch {
          args = null;
        }
      }
      if (args && typeof args === 'object' && !Array.isArray(args)) {
        const parsed = validateTodoArguments(args as Record<string, unknown>);
        if (parsed.ok) this.applyTodos(this.record, parsed.todos);
      }
    }
    const entryId = `tool:${update.id}`;
    const existingIndex = this.state.transcript.findIndex((entry) => entry.id === entryId);
    if (existingIndex === -1) {
      const entry: TranscriptEntry = {
        id: entryId,
        kind: 'tool',
        text: update.call.name,
        tool: {
          name: update.call.name,
          arguments: update.call.arguments,
          status: update.status,
          result: update.result,
        },
      };
      this.setState({ transcript: [...this.state.transcript, entry] });
      return;
    }
    const existing = this.state.transcript[existingIndex]!;
    if (!existing.tool) return;
    const transcript = this.state.transcript.slice();
    transcript[existingIndex] = {
      ...existing,
      text: update.call.name,
      tool: {
        name: update.call.name,
        arguments: update.call.arguments,
        status: update.status,
        result: update.result ?? existing.tool.result,
      },
    };
    this.setState({ transcript });
  }

  private handleUsage(usage: Usage, record: SessionRecord): void {
    const promptTokens = usage.prompt_tokens ?? 0;
    const completionTokens = usage.completion_tokens ?? 0;
    record.usage.promptTokens += promptTokens;
    record.usage.completionTokens += completionTokens;
    record.usage.costCredits += resolveCredits(usage.cost_credits, usage.cost_cents) ?? 0;
    record.lastPromptTokens = promptTokens;
    record.lastCompletionTokens = completionTokens;
    record.contextWindow = this.state.contextWindow;
    const balanceCredits =
      resolveCredits(usage.balance_credits, usage.balance_cents) ?? this.state.balanceCredits;
    if (typeof balanceCredits === 'number') record.balanceCredits = balanceCredits;
    this.setState({
      promptTokens: record.usage.promptTokens,
      completionTokens: record.usage.completionTokens,
      lastPromptTokens: promptTokens,
      lastCompletionTokens: completionTokens,
      costCredits: record.usage.costCredits,
      balanceCredits,
    });
  }

  private appendAssistantDelta(text: string): void {
    if (!text) return;
    this.activeAssistantText += text;
    this.activeAssistantLength += text.length;
    this.enqueueDelta('assistant', text);
  }

  private appendReasoningDelta(text: string): void {
    if (!text) return;
    this.enqueueDelta('reasoning', text);
  }

  private enqueueDelta(kind: 'assistant' | 'reasoning', text: string): void {
    if (this.pendingLiveKind !== null && this.pendingLiveKind !== kind) {
      this.flushLivePending();
      this.pendingLiveId = null;
      this.pendingLiveKind = null;
      this.pendingChunks = [];
    }
    let created = false;
    if (this.pendingLiveId === null) {
      const id =
        kind === 'assistant'
          ? this.activeAssistantId ?? this.makeId('assistant')
          : this.activeReasoningId ?? this.makeId('reasoning');
      if (kind === 'assistant') this.activeAssistantId = id;
      else this.activeReasoningId = id;
      this.pendingLiveId = id;
      this.pendingLiveKind = kind;
      this.pendingChunks = [];
      created = true;
    }
    this.pendingChunks.push(text);
    const now = Date.now();
    if (created || now - this.lastDeltaFlush >= DELTA_FLUSH_MS) {
      this.flushLivePending();
    } else {
      this.scheduleDeltaFlush();
    }
    this.scheduleBackgroundSave();
  }

  private scheduleDeltaFlush(): void {
    if (this.deltaTimer !== null) return;
    this.deltaTimer = setTimeout(() => {
      this.deltaTimer = null;
      this.flushLivePending();
    }, DELTA_FLUSH_MS);
    if (typeof this.deltaTimer.unref === 'function') this.deltaTimer.unref();
  }

  private clearDeltaTimer(): void {
    if (this.deltaTimer !== null) {
      clearTimeout(this.deltaTimer);
      this.deltaTimer = null;
    }
  }

  private flushLivePending(): void {
    if (this.pendingLiveId === null || this.pendingChunks.length === 0) return;
    const trace = traceStart();
    const id = this.pendingLiveId;
    const kind = this.pendingLiveKind ?? 'assistant';
    const appended = this.pendingChunks.join('');
    this.pendingChunks = [];
    this.lastDeltaFlush = Date.now();
    const index = this.state.transcript.findIndex((entry) => entry.id === id);
    if (index === -1) {
      this.setState({
        transcript: [...this.state.transcript, { id, kind, text: appended }],
      });
      traceEnd(trace, 'controller.flushDelta', {
        kind,
        appended: appended.length,
        transcript: this.state.transcript.length,
      });
      return;
    }
    const transcript = this.state.transcript.slice();
    const existing = transcript[index]!;
    transcript[index] = { ...existing, text: existing.text + appended };
    this.setState({ transcript });
    traceEnd(trace, 'controller.flushDelta', {
      kind,
      appended: appended.length,
      transcript: this.state.transcript.length,
      chars: transcript[index]!.text.length,
    });
  }

  private scheduleBackgroundSave(): void {
    if (this.saveTimer !== null || !this.record) return;
    const record = this.record;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      if (this.state.status !== 'streaming' && this.state.status !== 'awaiting_approval') return;
      const snapshot: SessionRecord = {
        ...record,
        messages: [...record.messages],
        usage: { ...record.usage },
      };
      void this.queueSave(snapshot).catch(() => undefined);
    }, BACKGROUND_SAVE_MS);
    if (typeof this.saveTimer.unref === 'function') this.saveTimer.unref();
  }

  private cancelSaveTimer(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
  }

  private cancelTimers(): void {
    this.clearDeltaTimer();
    this.cancelSaveTimer();
  }

  private promptApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    return new Promise<ApprovalDecision>((resolve) => {
      this.pendingResolve = resolve;
      this.setState({ status: 'awaiting_approval', pendingApproval: request });
    });
  }

  private queueSave(record: SessionRecord): Promise<void> {
    const snapshot: SessionRecord = {
      ...record,
      messages: [...record.messages],
      usage: { ...record.usage },
    };
    const task = this.saveChain.then(() => this.sessions.save(snapshot));
    this.saveChain = task.catch(() => undefined);
    return task;
  }

  private async trySave(record: SessionRecord): Promise<string | null> {
    try {
      await this.queueSave(record);
      return null;
    } catch (error) {
      return sanitizeModelText(`Could not save session: ${errorMessage(error)}`, [this.state.model]);
    }
  }

  private makeId(prefix: string): string {
    this.entryCounter += 1;
    return `${prefix}-${this.entryCounter}`;
  }

  private reconstructTranscript(
    messages: Message[],
    notices?: readonly string[],
    anchors?: readonly number[],
  ): TranscriptEntry[] {
    const entries: TranscriptEntry[] = [];
    const toolEntryByCallId = new Map<string, string>();
    const noticesByAnchor = new Map<number, string[]>();
    if (notices) {
      notices.forEach((notice, index) => {
        const rawAnchor =
          anchors && anchors.length === notices.length ? anchors[index] : messages.length;
        const anchor = Math.max(
          0,
          Math.min(messages.length, typeof rawAnchor === 'number' ? Math.floor(rawAnchor) : messages.length),
        );
        const bucket = noticesByAnchor.get(anchor) ?? [];
        bucket.push(notice);
        noticesByAnchor.set(anchor, bucket);
      });
    }
    const pushNoticesAt = (anchor: number): void => {
      const bucket = noticesByAnchor.get(anchor);
      if (!bucket) return;
      noticesByAnchor.delete(anchor);
      for (const notice of bucket) {
        const noticeKey = nextNoticeKey(notice, entries);
        entries.push({
          id: `notice:${noticeKey}`,
          kind: 'system',
          text: notice,
          noticeKey,
        });
      }
    };
    for (let messageIndex = 0; messageIndex < messages.length; messageIndex += 1) {
      pushNoticesAt(messageIndex);
      const message = messages[messageIndex]!;
      if (message.role === 'system') {
        entries.push({ id: this.makeId('system'), kind: 'system', text: message.content });
      } else if (message.role === 'user') {
        if (isTodoReminderMessage(message.content)) continue;
        entries.push({ id: this.makeId('user'), kind: 'user', text: message.content });
      } else if (message.role === 'assistant') {
        if (message.content) {
          entries.push({ id: this.makeId('assistant'), kind: 'assistant', text: message.content });
        }
        for (const call of message.tool_calls ?? []) {
          const id = `tool:${call.id}`;
          toolEntryByCallId.set(call.id, id);
          entries.push({
            id,
            kind: 'tool',
            text: call.name,
            tool: { name: call.name, arguments: call.arguments, status: 'done' },
          });
        }
      } else if (message.role === 'tool') {
        const entryId = message.tool_call_id ? toolEntryByCallId.get(message.tool_call_id) : undefined;
        const isError = message.content.startsWith('error:');
        if (entryId) {
          const index = entries.findIndex((entry) => entry.id === entryId);
          const existing = index === -1 ? undefined : entries[index];
          if (existing?.tool) {
            entries[index] = {
              ...existing,
              tool: {
                ...existing.tool,
                status: isError ? 'error' : 'done',
                result: message.content,
              },
            };
          }
        } else {
          entries.push({
            id: `tool:${message.tool_call_id ?? this.makeId('call')}`,
            kind: 'tool',
            text: message.tool_name ?? 'tool',
            tool: {
              name: message.tool_name ?? 'tool',
              arguments: {},
              status: isError ? 'error' : 'done',
              result: message.content,
            },
          });
        }
      }
    }
    for (const anchor of [...noticesByAnchor.keys()].sort((a, b) => a - b)) {
      pushNoticesAt(anchor);
    }
    return collapseAdjacentNoticeEntries(entries);
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
