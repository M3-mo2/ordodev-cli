import React from 'react';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { ApiClient, Clock, SessionStore } from '../src/core/interfaces.js';
import type {
  AgentController,
  AgentState,
  ChatRequest,
  ChatStreamHandlers,
  DeviceStartRequest,
  DeviceStartResponse,
  MeResponse,
  ServerEvent,
  SessionRecord,
  TokenPollResult,
  TranscriptEntry,
} from '../src/core/types.js';
import { NetworkError } from '../src/core/errors.js';
import { OrdoAgentController } from '../src/engine/agentController.js';
import { EncryptedFileSessionStore } from '../src/session/encryptedFileSessionStore.js';
import { NodeFileSystem } from '../src/system/nodeFs.js';
import { DaemonSessionController, type DaemonClientLike } from '../src/daemon/client.js';
import { DaemonRpcError, type DaemonPush, type LiveSessionSummary } from '../src/daemon/protocol.js';
import { App } from '../src/ui/app.js';
import { resolveTheme } from '../src/ui/theme.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { FakeClock, FixedKeyProvider, ScriptedApiClient, fakeToolExecutor, makeTempDir } from './helpers/fakes.js';

const plain = resolveTheme({ NO_COLOR: '1' }, true);

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 2500): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await predicate()) return;
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

class ThrowingChatApi implements ApiClient {
  chatRequests = 0;
  meResponse: MeResponse = {
    user: { telegram_id: 1, username: 'tester', first_name: 'Test' },
    balance_cents: 500,
    currency: 'USD',
  };
  constructor(
    private readonly behavior: (handlers: ChatStreamHandlers, signal?: AbortSignal, attempt?: number) => Promise<void>,
  ) {}
  async startDeviceAuth(_request: DeviceStartRequest): Promise<DeviceStartResponse> {
    return { device_code: 'dev', verification_url: 'https://t.me/x?start=1', expires_in: 60 };
  }
  async pollDeviceToken(_deviceCode: string): Promise<TokenPollResult> {
    return { status: 'pending' };
  }
  async me(): Promise<MeResponse> {
    return this.meResponse;
  }
  async logout(): Promise<void> {}
  async chat(_request: ChatRequest, handlers: ChatStreamHandlers, signal?: AbortSignal): Promise<void> {
    this.chatRequests += 1;
    await this.behavior(handlers, signal, this.chatRequests);
  }
}

class FakeDaemonClient implements DaemonClientLike {
  entries: TranscriptEntry[] = [];
  listError: Error | null = null;
  cursor = 1;
  private readonly pushListeners = new Set<(push: DaemonPush) => void>();
  private readonly openListeners = new Set<() => void>();
  private readonly disconnectListeners = new Set<() => void>();
  private readonly reconnectListeners = new Set<(attempt: number) => void>();
  closed = false;

  async request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    if (method === 'list') {
      if (this.listError) throw this.listError;
      return { sessions: [] } as T;
    }
    if (method === 'watch') return { ok: true } as T;
    if (method === 'unsubscribe') return { ok: true } as T;
    if (method === 'subscribe') {
      const sessionId = String(params?.sessionId ?? 'sess-old');
      const state: AgentState = {
        status: 'idle',
        sessionId,
        cwd: '/work/project',
        model: '',
        balanceCredits: 14,
        costCredits: 0,
        promptTokens: 0,
        completionTokens: 0,
        lastPromptTokens: 0,
        lastCompletionTokens: 0,
        contextWindow: null,
        transcript: this.entries.map((entry) => ({ ...entry })),
        pendingApproval: null,
        error: null,
      };
      return {
        subscriptionId: 'sub-1',
        events: [
          {
            type: 'snapshot',
            seq: this.cursor,
            state,
            daemonState: 'idle',
            updatedAt: new Date().toISOString(),
          },
        ],
        latestSeq: this.cursor,
      } as T;
    }
    return { ok: true } as T;
  }
  onPush(listener: (push: DaemonPush) => void): () => void {
    this.pushListeners.add(listener);
    return () => this.pushListeners.delete(listener);
  }
  onOpen(listener: () => void): () => void {
    this.openListeners.add(listener);
    return () => this.openListeners.delete(listener);
  }
  onDisconnect(listener: () => void): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }
  onReconnectAttempt(listener: (attempt: number) => void): () => void {
    this.reconnectListeners.add(listener);
    return () => this.reconnectListeners.delete(listener);
  }
  close(): void {
    this.closed = true;
  }
  emitDisconnect(): void {
    for (const listener of this.disconnectListeners) listener();
  }
  emitReconnectAttempt(attempt: number): void {
    for (const listener of this.reconnectListeners) listener(attempt);
  }
  emitOpen(): void {
    for (const listener of this.openListeners) listener();
  }
  emitPush(push: DaemonPush): void {
    for (const listener of this.pushListeners) listener(push);
  }
}

class NoopDispatcher implements CommandDispatcher {
  async dispatch(_invocation: SlashInvocation): Promise<CommandResult> {
    return { lines: [] };
  }
}

describe('network resilience (controller + UI)', () => {
  let dir: string;
  let cleanupDir: () => Promise<void>;
  let sessions: EncryptedFileSessionStore;
  let clock: FakeClock;

  beforeEach(async () => {
    const temp = await makeTempDir();
    dir = temp.dir;
    cleanupDir = temp.cleanup;
    sessions = new EncryptedFileSessionStore({
      sessionsDir: join(dir, 'sessions'),
      fs: new NodeFileSystem(),
      keyProvider: new FixedKeyProvider(),
    });
    clock = new FakeClock();
  });

  afterEach(async () => {
    cleanup();
    await cleanupDir();
  });

  function makeController(api: ApiClient, controllerClock: Clock = clock): OrdoAgentController {
    return new OrdoAgentController({
      api,
      tools: fakeToolExecutor(),
      sessions,
      clock: controllerClock,
      cwd: dir,
      approvalMode: 'noninteractive',
      generateId: () => 'net-session',
    });
  }

  it('retries before the first byte with 1s/2s backoff, then keeps partial retries state and succeeds', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({ error: new NetworkError('fetch failed') });
    api.enqueueChat({ error: new NetworkError('fetch failed') });
    api.enqueueChat({
      events: [
        { type: 'started', session_id: 'net-session', model: 'mock-model' },
        { type: 'delta', text: 'recovered reply' },
        { type: 'usage', prompt_tokens: 4, completion_tokens: 2, balance_cents: 100 },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    const controller = makeController(api);
    const activities: string[] = [];
    controller.subscribe((state) => {
      if (state.activity && activities[activities.length - 1] !== state.activity) {
        activities.push(state.activity);
      }
    });
    const startedAt = clock.now().getTime();
    await controller.submit('hello weak network');
    const elapsed = clock.now().getTime() - startedAt;
    expect(api.chatRequests).toHaveLength(3);
    expect(elapsed).toBe(3000);
    expect(activities).toContain('Connecting…');
    expect(activities).toContain('Reconnecting… (attempt 1/3)');
    expect(activities).toContain('Reconnecting… (attempt 2/3)');
    const state = controller.getState();
    expect(state.status).toBe('idle');
    expect(state.activity).toBeNull();
    expect(state.transcript.some((entry) => entry.kind === 'assistant' && entry.text.includes('recovered reply'))).toBe(true);
    expect(state.transcript.some((entry) => entry.id.startsWith('network-'))).toBe(false);
  });

  it('exhausts three retries and shows an inline error entry with a retry path', async () => {
    const api = new ScriptedApiClient();
    for (let index = 0; index < 4; index += 1) api.enqueueChat({ error: new NetworkError('fetch failed') });
    const controller = makeController(api);
    const startedAt = clock.now().getTime();
    await controller.submit('hello offline');
    const elapsed = clock.now().getTime() - startedAt;
    expect(api.chatRequests).toHaveLength(4);
    expect(elapsed).toBe(7000);
    const state = controller.getState();
    expect(state.status).toBe('error');
    expect(state.activity).toBeNull();
    expect(state.transcript.some((entry) => entry.kind === 'user' && entry.text === 'hello offline')).toBe(true);
    const errorEntry = state.transcript.find((entry) => entry.id.startsWith('network-'));
    expect(errorEntry).toBeDefined();
    expect(errorEntry!.text).toContain('Could not complete the request after 3 retries');
    expect(errorEntry!.text).toContain('press Enter on an empty composer to retry');
    expect(state.error).toContain('retries');
  });

  it('cancels an in-flight retry backoff with Esc/interrupt', async () => {
    const api = new ThrowingChatApi(async () => {
      throw new NetworkError('fetch failed');
    });
    const stalledClock: Clock = {
      now: () => new Date('2026-01-01T00:00:00.000Z'),
      sleep: () => new Promise<void>(() => undefined),
    };
    const controller = makeController(api, stalledClock);
    const pending = controller.submit('cancel retry');
    await waitFor(() => controller.getState().activity?.includes('Reconnecting…') === true);
    controller.interrupt();
    await pending;
    expect(api.chatRequests).toBe(1);
    const state = controller.getState();
    expect(state.status).toBe('idle');
    expect(state.activity).toBeNull();
    expect(state.transcript[state.transcript.length - 1]).toMatchObject({ kind: 'system', text: 'Interrupted.' });
  });

  it('keeps partial text and marks it interrupted when the stream drops after tokens', async () => {
    const api = new ThrowingChatApi(async (handlers, signal) => {
      handlers.onEvent({ type: 'started', session_id: 'net-session', model: 'mock-model' });
      handlers.onEvent({ type: 'delta', text: 'partial reply text' });
      if (signal?.aborted) throw new Error('Aborted');
      throw new NetworkError('socket hang up');
    });
    const controller = makeController(api);
    await controller.submit('stream drops mid-way');
    expect(api.chatRequests).toBe(1);
    const state = controller.getState();
    expect(state.status).toBe('error');
    expect(state.transcript.some((entry) => entry.kind === 'assistant' && entry.text.includes('partial reply text'))).toBe(true);
    const partial = state.transcript.find((entry) => entry.kind === 'assistant')!;
    expect(partial.text).toContain('interrupted (connection lost)');
    const notice = state.transcript.find((entry) => entry.id.startsWith('network-'));
    expect(notice?.text).toContain('partial reply was kept');
    expect(notice?.text).toMatch(/Enter.*resend/i);
  });

  it('treats an SSE stream ending without done as a stream interruption and does not auto-retry', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        { type: 'started', session_id: 'net-session', model: 'mock-model' },
        { type: 'delta', text: 'cut off reply' },
      ],
    });
    const controller = makeController(api);
    await controller.submit('dropped sse');
    expect(api.chatRequests).toHaveLength(1);
    const state = controller.getState();
    expect(state.status).toBe('error');
    const assistant = state.transcript.find((entry) => entry.kind === 'assistant')!;
    expect(assistant.text).toContain('cut off reply');
    expect(assistant.text).toContain('interrupted (connection lost)');
  });

  it('re-sends the last prompt on Enter when the composer is empty and the last turn failed', async () => {
    const controller = {
      state: {
        status: 'idle',
        sessionId: 'sess-1',
        cwd: '/work',
        model: '',
        balanceCredits: null,
        costCredits: 0,
        promptTokens: 0,
        completionTokens: 0,
        lastPromptTokens: 0,
        lastCompletionTokens: 0,
        contextWindow: null,
        transcript: [],
        pendingApproval: null,
        error: null,
      } as AgentState,
      submitted: [] as string[],
      listeners: new Set<(state: AgentState) => void>(),
      getState() {
        return this.state;
      },
      subscribe(listener: (state: AgentState) => void) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
      async submit(text: string) {
        this.submitted.push(text);
      },
      approve() {},
      interrupt() {},
      async newSession() {},
      quit() {},
      setState(patch: Partial<AgentState>) {
        this.state = { ...this.state, ...patch };
        for (const listener of this.listeners) listener(this.state);
      },
    };
    const view = render(
      <App
        controller={controller as unknown as AgentController}
        dispatcher={new NoopDispatcher()}
        version="0.11.1"
        theme={plain}
        mode="fullscreen"
        size={{ columns: 80, rows: 24 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await waitFor(() => stripContaining(view, 'Ask OrdoDev'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    view.stdin.write('try this prompt');
    await waitFor(() => stripContaining(view, 'try this prompt'));
    view.stdin.write('\r');
    await waitFor(() => controller.submitted.length === 1);
    controller.setState({
      status: 'error',
      error: 'network lost',
      transcript: [
        { id: 'u1', kind: 'user', text: 'try this prompt' },
        { id: 'err', kind: 'error', text: 'Connection lost — press Enter on an empty composer to retry.' },
      ],
    });
    await waitFor(() => stripContaining(view, 'Enter resend'));
    view.stdin.write('\r');
    await waitFor(() => controller.submitted.length === 2);
    expect(controller.submitted).toEqual(['try this prompt', 'try this prompt']);
    view.unmount();
  });

  it('shows an inline notice and keeps the transcript when balance refresh fails', async () => {
    const api = new ScriptedApiClient();
    api.me = async () => {
      throw new NetworkError('fetch failed');
    };
    const record: SessionRecord = {
      id: 'net-session',
      cwd: dir,
      title: 'Existing',
      createdAt: clock.now().toISOString(),
      updatedAt: clock.now().toISOString(),
      messages: [
        { role: 'user', content: 'old question' },
        { role: 'assistant', content: 'old answer' },
      ],
      usage: { promptTokens: 1, completionTokens: 1, costCredits: 0 },
    };
    const controller = makeController(api, clock);
    await controller.submit('new question');
    await sessions.save(record);
    const resumed = new OrdoAgentController({
      api,
      tools: fakeToolExecutor(),
      sessions,
      clock,
      cwd: dir,
      approvalMode: 'noninteractive',
      record,
      generateId: () => 'x',
    });
    await waitFor(() => resumed.getState().transcript.some((entry) => entry.id === 'balance-notice'));
    const notice = resumed.getState().transcript.find((entry) => entry.id === 'balance-notice')!;
    expect(notice.text).toContain('Balance could not be refreshed');
    expect(resumed.getState().transcript.some((entry) => entry.text === 'old answer')).toBe(true);
    const view = render(
      <App
        controller={resumed}
        dispatcher={new NoopDispatcher()}
        version="0.11.1"
        theme={plain}
        mode="fullscreen"
        size={{ columns: 80, rows: 24 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await waitFor(() => stripContaining(view, 'Balance could not be refreshed'));
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('old answer');
    expect(frame).toContain('Ask OrdoDev to do anything');
    expect(frame).toContain('? for shortcuts');
    view.unmount();
  });

  it('shows a daemon sessions-list failure as an inline notice without blanking', async () => {
    const client = new FakeDaemonClient();
    client.entries = [
      { id: 'u1', kind: 'user', text: 'existing transcript line' },
      { id: 'a1', kind: 'assistant', text: 'existing reply' },
    ];
    const controller = await DaemonSessionController.attach(client, 'sess-old', { cwd: '/work/project' });
    client.listError = new DaemonRpcError('disconnected', 'Lost connection to the OrdoDev daemon.');
    await expect(controller.listSessions()).rejects.toMatchObject({ code: 'list_failed' });
    const state = controller.getState();
    const notice = state.transcript.find((entry) => entry.id.includes('sessions-list-error'));
    expect(notice?.text).toContain('Could not list sessions');
    expect(notice?.text).toContain('ordo daemon status');
    expect(state.transcript.some((entry) => entry.text === 'existing reply')).toBe(true);
    const view = render(
      <App
        controller={controller}
        dispatcher={new NoopDispatcher()}
        version="0.11.1"
        theme={plain}
        mode="fullscreen"
        size={{ columns: 80, rows: 24 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await waitFor(() => stripContaining(view, 'Could not list sessions'));
    expect(stripContaining(view, 'existing reply')).toBe(true);
    expect(stripContaining(view, 'Ask OrdoDev to do anything')).toBe(true);
    view.unmount();
    controller.dispose();
  });

  it('shows daemon unreachable while reconnecting and replays without blanking the frame', async () => {
    const client = new FakeDaemonClient();
    client.entries = [
      { id: 'u1', kind: 'user', text: 'daemon old prompt' },
      { id: 'a1', kind: 'assistant', text: 'daemon old reply' },
    ];
    const controller = await DaemonSessionController.attach(client, 'sess-old', { cwd: '/work/project' });
    const view = render(
      <App
        controller={controller}
        dispatcher={new NoopDispatcher()}
        version="0.11.1"
        theme={plain}
        mode="fullscreen"
        size={{ columns: 80, rows: 24 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await waitFor(() => stripContaining(view, 'daemon old reply'));

    client.emitDisconnect();
    await waitFor(() => stripContaining(view, 'daemon unreachable'));
    let frame = stripAnsi(view.lastFrame() ?? '');
    expect(frame).toContain('daemon old prompt');
    expect(frame).toContain('daemon old reply');
    expect(frame).toContain('daemon unreachable — retrying…');
    expect(frame).toContain('Ask OrdoDev to do anything');
    expect(frame).toContain('? for shortcuts');

    client.emitReconnectAttempt(2);
    await waitFor(() => stripContaining(view, 'attempt 2'));
    expect(stripContaining(view, 'daemon old reply')).toBe(true);

    client.entries = [
      ...client.entries,
      { id: 'a2', kind: 'assistant', text: 'replayed after reconnect' },
    ];
    client.emitOpen();
    await waitFor(() => controller.getState().activity === null);
    await waitFor(() => stripContaining(view, 'replayed after reconnect'));
    frame = stripAnsi(view.lastFrame() ?? '');
    expect(frame).toContain('daemon old prompt');
    expect(frame).toContain('daemon old reply');
    expect(frame).toContain('replayed after reconnect');
    expect(frame).toContain('Ask OrdoDev to do anything');
    expect(frame).toContain('? for shortcuts');
    view.unmount();
    controller.dispose();
  });

  it('dedupes daemon unreachable notices across repeated retry attempts and reconnect replay', async () => {
    const client = new FakeDaemonClient();
    client.entries = [
      { id: 'u1', kind: 'user', text: 'keep this prompt' },
      { id: 'a1', kind: 'assistant', text: 'keep this reply' },
    ];
    const controller = await DaemonSessionController.attach(client, 'sess-old', { cwd: '/work/project' });
    client.emitDisconnect();
    client.emitReconnectAttempt(1);
    client.emitReconnectAttempt(2);
    client.emitReconnectAttempt(3);
    client.emitReconnectAttempt(4);
    await waitFor(() =>
      controller.getState().transcript.some((entry) => entry.text.includes('Daemon unreachable')),
    );
    const unreachableCount = () =>
      controller
        .getState()
        .transcript.filter((entry) => /Daemon unreachable/i.test(entry.text)).length;
    expect(unreachableCount()).toBe(1);
    client.emitOpen();
    await waitFor(() => controller.getState().activity === null);
    expect(unreachableCount()).toBeLessThanOrEqual(1);
    client.emitDisconnect();
    client.emitReconnectAttempt(3);
    client.emitReconnectAttempt(4);
    await waitFor(() => controller.getState().activity?.includes('attempt 4') === true);
    expect(unreachableCount()).toBe(1);
    expect(
      controller.getState().transcript.filter((entry) => entry.kind === 'user' && entry.text === 'keep this prompt'),
    ).toHaveLength(1);
    controller.dispose();
  });

  it('shows a clear daemon gone error with the status hint while keeping the last transcript', async () => {
    const client = new FakeDaemonClient();
    client.entries = [
      { id: 'u1', kind: 'user', text: 'keep this prompt' },
      { id: 'a1', kind: 'assistant', text: 'keep this reply' },
    ];
    const controller = await DaemonSessionController.attach(client, 'sess-old', { cwd: '/work/project' });
    client.emitDisconnect();
    client.emitReconnectAttempt(1);
    client.emitReconnectAttempt(2);
    client.emitReconnectAttempt(3);
    await waitFor(() => controller.getState().transcript.some((entry) => entry.text.includes('ordo daemon status')));
    const state = controller.getState();
    expect(state.transcript.some((entry) => entry.text.includes('keep this reply'))).toBe(true);
    expect(state.transcript.some((entry) => entry.text.includes('Daemon unreachable'))).toBe(true);
    expect(state.activity).toContain('daemon unreachable');
    const view = render(
      <App
        controller={controller}
        dispatcher={new NoopDispatcher()}
        version="0.11.1"
        theme={plain}
        mode="fullscreen"
        size={{ columns: 80, rows: 24 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await waitFor(() => stripContaining(view, 'keep this reply'));
    const frame = stripAnsi(view.lastFrame() ?? '');
    expect(frame).toContain('keep this prompt');
    expect(frame).toContain('keep this reply');
    expect(frame).toContain('Ask OrdoDev to do anything');
    expect(frame).toContain('? for shortcuts');
    view.unmount();
    controller.dispose();
  });
});

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

function stripContaining(view: { lastFrame: () => string | undefined }, text: string): boolean {
  return stripAnsi(view.lastFrame() ?? '').includes(text);
}
