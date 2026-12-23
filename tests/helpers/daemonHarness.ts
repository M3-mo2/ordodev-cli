/** In-process daemon test harness with a controllable fake chat provider. */

import { join } from 'node:path';
import type {
  ApiClient,
  SessionStore,
  ToolExecutor,
  CredentialStore,
} from '../../src/core/interfaces.js';
import type {
  ChatRequest,
  ChatStreamHandlers,
  DeviceStartRequest,
  DeviceStartResponse,
  MeResponse,
  ServerEvent,
  JsonValue,
  TokenPollResult,
  ApprovalDecision,
  SessionRecord,
  Permission,
} from '../../src/core/types.js';
import { AbortedError } from '../../src/core/errors.js';
import { resolvePaths, resolveDaemonPaths, type DaemonPaths, type AppPaths } from '../../src/config/paths.js';
import { DaemonCore } from '../../src/daemon/core.js';
import { InProcessDaemonClient, type DaemonClientLike } from '../../src/daemon/client.js';
import type { DaemonPush, DaemonSessionEvent, SubscribeResult } from '../../src/daemon/protocol.js';
import { OrdoAgentController } from '../../src/engine/agentController.js';
import { EncryptedFileSessionStore } from '../../src/session/encryptedFileSessionStore.js';
import { NodeFileSystem } from '../../src/system/nodeFs.js';
import { FakeClock, FixedKeyProvider, fakeToolExecutor, makeTempDir } from './fakes.js';

export class Deferred<T = void> {
  readonly promise: Promise<T>;
  resolve!: (value: T | PromiseLike<T>) => void;
  reject!: (reason?: unknown) => void;
  constructor() {
    this.promise = new Promise<T>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
}

export interface ChatBehaviorContext {
  request: ChatRequest;
  handlers: ChatStreamHandlers;
  signal?: AbortSignal;
}

export type ChatBehavior = (ctx: ChatBehaviorContext) => Promise<void>;

export class ControllableApi implements ApiClient {
  readonly behaviors = new Map<string, ChatBehavior[]>();
  readonly chatRequests: ChatRequest[] = [];
  meResponse: MeResponse = {
    user: { telegram_id: 1, username: 'tester', first_name: 'Test' },
    balance_cents: 500,
    currency: 'USD',
  };

  enqueue(prompt: string, ...behaviors: ChatBehavior[]): void {
    const queue = this.behaviors.get(prompt) ?? [];
    queue.push(...behaviors);
    this.behaviors.set(prompt, queue);
  }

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

  async chat(request: ChatRequest, handlers: ChatStreamHandlers, signal?: AbortSignal): Promise<void> {
    this.chatRequests.push(request);
    if (signal?.aborted) throw new AbortedError();
    const lastUser = [...request.messages].reverse().find((message) => message.role === 'user');
    const prompt = lastUser?.content ?? '';
    const queue = this.behaviors.get(prompt);
    const behavior = queue?.shift();
    if (behavior) {
      await behavior({ request, handlers, signal });
      return;
    }
    await streamingBehavior([`reply:${prompt}`])({ request, handlers, signal });
  }
}

export function waitOrAbort(promise: Promise<unknown>, signal?: AbortSignal): Promise<void> {
  if (!signal) return promise.then(() => undefined);
  if (signal.aborted) return Promise.reject(new AbortedError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(new AbortedError());
    };
    const cleanup = () => signal.removeEventListener('abort', onAbort);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      () => {
        cleanup();
        resolve();
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
}

export function sleepOrAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AbortedError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AbortedError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function streamingBehavior(
  chunks: string[],
  options: { gate?: Promise<unknown>; splitAt?: number; delayMs?: number; model?: string } = {},
): ChatBehavior {
  return async ({ request, handlers, signal }) => {
    if (signal?.aborted) throw new AbortedError();
    handlers.onEvent({
      type: 'started',
      session_id: request.session_id,
      model: options.model ?? 'mock-model',
      context_window: 128000,
    });
    const splitAt = options.splitAt ?? 0;
    for (let index = 0; index < chunks.length; index += 1) {
      if (options.gate && index === splitAt) {
        await waitOrAbort(options.gate, signal);
      }
      if (signal?.aborted) throw new AbortedError();
      handlers.onEvent({ type: 'delta', text: chunks[index]! });
      if (options.delayMs) await sleepOrAbort(options.delayMs, signal);
    }
    if (signal?.aborted) throw new AbortedError();
    handlers.onEvent({
      type: 'usage',
      prompt_tokens: 10,
      completion_tokens: chunks.join('').length,
      cost_cents: 1,
      balance_cents: 500,
    });
    handlers.onEvent({ type: 'done', finish_reason: 'stop' });
  };
}

export function toolCallBehavior(
  calls: Array<{ id: string; name: string; arguments: JsonValue }>,
): ChatBehavior {
  return async ({ request, handlers, signal }) => {
    if (signal?.aborted) throw new AbortedError();
    handlers.onEvent({
      type: 'started',
      session_id: request.session_id,
      model: 'mock-model',
      context_window: 128000,
    });
    handlers.onEvent({ type: 'tool_calls', calls });
    handlers.onEvent({ type: 'done', finish_reason: 'tool_calls' });
  };
}

export interface DaemonHarnessOptions {
  version?: string;
  maxSessions?: number;
  token?: string | null;
  toolExecute?: ToolExecutor['execute'];
}

export interface DaemonHarness {
  dir: string;
  home: string;
  paths: AppPaths;
  daemonPaths: DaemonPaths;
  sessions: EncryptedFileSessionStore;
  clock: FakeClock;
  api: ControllableApi;
  tools: ReturnType<typeof fakeToolExecutor>;
  core: DaemonCore;
  client: DaemonClientLike;
  cleanup: () => Promise<void>;
  makeCore: (overrides?: { version?: string; maxSessions?: number }) => Promise<DaemonCore>;
}

export async function createDaemonHarness(options: DaemonHarnessOptions = {}): Promise<DaemonHarness> {
  const temp = await makeTempDir('ordodev-daemon-');
  const dir = temp.dir;
  const env = { home: dir, apiBase: undefined, token: undefined, debug: false };
  const paths = resolvePaths(env);
  const fs = new NodeFileSystem();
  await fs.mkdir(paths.home, { recursive: true, mode: 0o700 });
  const daemonPaths = resolveDaemonPaths(
    { ...env, daemonSocket: join(dir, 'daemon.sock') },
    paths,
    'linux',
  );
  const sessions = new EncryptedFileSessionStore({
    sessionsDir: paths.sessionsDir,
    fs,
    keyProvider: new FixedKeyProvider(),
  });
  const clock = new FakeClock();
  const api = new ControllableApi();
  const toolNames: string[] = [];
  const tools = fakeToolExecutor({
    permissionOf: (name) =>
      name === 'write_file' || name === 'edit_file'
        ? 'write'
        : name === 'run_command'
          ? 'exec'
          : 'read',
    execute:
      options.toolExecute ??
      (async (call) => {
        toolNames.push(call.name);
        return { ok: true, content: `ok: ${call.name}` };
      }),
  });
  const token = options.token === undefined ? 'test-token' : options.token;
  const credentialStore: Pick<CredentialStore, 'getToken'> = {
    getToken: async () => token,
  };

  const makeController = (opts: {
    token: string;
    record?: SessionRecord | null;
    cwd: string;
    approvalMode: 'interactive' | 'noninteractive';
    yolo?: boolean;
    autoApprove?: Permission[];
  }) =>
    new OrdoAgentController({
      api,
      tools,
      sessions,
      clock,
      cwd: opts.cwd,
      approvalMode: opts.approvalMode,
      yolo: opts.yolo,
      autoApprove: opts.autoApprove,
      record: opts.record ?? null,
    });

  const makeCore = (overrides: { version?: string; maxSessions?: number } = {}) =>
    DaemonCore.create({
      version: overrides.version ?? options.version ?? '0.9.0',
      paths: daemonPaths,
      sessions,
      clock,
      credentials: credentialStore,
      makeController,
      maxSessions: overrides.maxSessions ?? options.maxSessions ?? 8,
    });

  const core = await makeCore();
  const client = new InProcessDaemonClient(core);
  return {
    dir,
    home: paths.home,
    paths,
    daemonPaths,
    sessions,
    clock,
    api,
    tools,
    core,
    client,
    makeCore,
    cleanup: async () => {
      client.close();
      try {
        await core.shutdown();
      } catch {
        // ignore
      }
      await core.flushMeta().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 5));
      await temp.cleanup();
    },
  };
}

export async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  for (;;) {
    if (await predicate()) return;
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export interface RawSubscription {
  subscriptionId: string;
  events: DaemonSessionEvent[];
  unsubscribe: () => Promise<void>;
  latestSeq: () => number;
}

export async function rawSubscribe(
  client: DaemonClientLike,
  sessionId: string,
  sinceSeq = 0,
): Promise<RawSubscription> {
  const pending: DaemonPush[] = [];
  let subscriptionId = '';
  const off = client.onPush((push) => {
    if (push.type !== 'event') return;
    if (push.sessionId !== sessionId) return;
    if (subscriptionId && push.subscriptionId !== subscriptionId) return;
    pending.push(push);
  });
  const result = await client.request<SubscribeResult>('subscribe', { sessionId, sinceSeq });
  subscriptionId = result.subscriptionId;
  const events: DaemonSessionEvent[] = [...result.events];
  const drain = () => {
    for (const push of pending.splice(0)) {
      if (push.type !== 'event') continue;
      if (push.sessionId !== sessionId || push.subscriptionId !== subscriptionId) continue;
      const event = push.event;
      if (events.some((existing) => existing.seq === event.seq)) continue;
      events.push(event);
    }
    events.sort((a, b) => a.seq - b.seq);
  };
  drain();
  const timer = setInterval(drain, 5);
  if (typeof timer.unref === 'function') timer.unref();
  return {
    subscriptionId,
    events,
    latestSeq: () => events[events.length - 1]?.seq ?? 0,
    unsubscribe: async () => {
      clearInterval(timer);
      off();
      await client.request('unsubscribe', { subscriptionId }).catch(() => undefined);
    },
  };
}
