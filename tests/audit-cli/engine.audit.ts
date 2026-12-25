import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiClient } from '../../src/core/interfaces.js';
import type { ChatRequest, ChatStreamHandlers, DeviceStartRequest, DeviceStartResponse, MeResponse, TokenPollResult, AgentState } from '../../src/core/types.js';
import { AbortedError } from '../../src/core/errors.js';
import { OrdoAgentController } from '../../src/engine/agentController.js';
import { runTurn } from '../../src/engine/turnLoop.js';
import { SessionApprover } from '../../src/engine/approval.js';
import { runOneShot } from '../../src/cli/oneShot.js';
import { HttpApiClient } from '../../src/server/httpApiClient.js';
import type { CliServices } from '../../src/cli/context.js';
import { EncryptedFileSessionStore } from '../../src/session/encryptedFileSessionStore.js';
import { NodeFileSystem } from '../../src/system/nodeFs.js';
import {
  FakeClock,
  FixedKeyProvider,
  MemoryCredentialStore,
  ScriptedApiClient,
  fakeToolExecutor,
  makeTempDir,
} from '../helpers/fakes.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

class GatedAbortApi implements ApiClient {
  private startedResolve: (() => void) | null = null;
  readonly started = new Promise<void>((resolve) => {
    this.startedResolve = resolve;
  });
  async startDeviceAuth(_request: DeviceStartRequest): Promise<DeviceStartResponse> {
    throw new Error('unused');
  }
  async pollDeviceToken(): Promise<TokenPollResult> {
    return { status: 'pending' };
  }
  async me(): Promise<MeResponse> {
    return { user: { telegram_id: 1 }, balance_cents: 3, currency: 'USD' };
  }
  async logout(): Promise<void> {}
  async chat(_request: ChatRequest, _handlers: ChatStreamHandlers, signal?: AbortSignal): Promise<void> {
    this.startedResolve?.();
    await new Promise<never>((_resolve, reject) => {
      if (signal?.aborted) {
        reject(new AbortedError());
        return;
      }
      signal?.addEventListener('abort', () => reject(new AbortedError()), { once: true });
    });
  }
}

describe('[AUDIT] engine / controller findings', () => {
  it('A-QUIT-DROPS-STEER: quitting while a steered message is pending drops it from the persisted record', async () => {
    const temp = await makeTempDir('ordodev-audit-quit-');
    cleanups.push(temp.cleanup);
    const sessions = new EncryptedFileSessionStore({
      sessionsDir: join(temp.dir, 'sessions'),
      fs: new NodeFileSystem(),
      keyProvider: new FixedKeyProvider(),
    });
    const api = new GatedAbortApi();
    const controller = new OrdoAgentController({
      api,
      tools: fakeToolExecutor(),
      sessions,
      clock: new FakeClock(),
      cwd: temp.dir,
      approvalMode: 'noninteractive',
      generateId: () => 'quit-steer-session',
    });
    const submitPromise = controller.submit('old prompt');
    await api.started;
    expect(controller.steer('steered while running')).toBe(true);
    controller.quit();
    await controller.shutdown();
    await submitPromise.catch(() => undefined);
    const saved = await sessions.load('quit-steer-session');
    expect(saved).not.toBeNull();
    expect(saved!.messages.some((message) => message.content === 'old prompt')).toBe(true);
    expect(saved!.messages.some((message) => message.content === 'steered while running')).toBe(false);
    expect(controller.getState().transcript.some((entry) => entry.text === 'steered while running')).toBe(true);
  });

  it('A-STOP-DROPS-TOOLS: finish_reason=stop with a complete tool_calls event silently drops the tool call', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        {
          type: 'tool_calls',
          calls: [{ id: 'c1', name: 'read_file', arguments: { path: 'a.txt' } }],
        },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    let executed = 0;
    const tools = fakeToolExecutor({
      permissionOf: () => 'read',
      execute: async () => {
        executed += 1;
        return { ok: true, content: 'ok: read' };
      },
    });
    const messages = [{ role: 'user' as const, content: 'read a.txt' }];
    await runTurn({
      api,
      tools,
      approver: new SessionApprover({ mode: 'noninteractive' }),
      messages,
      sessionId: 's',
      cwd: '/tmp',
    });
    expect(executed).toBe(0);
    expect(api.chatRequests).toHaveLength(1);
    expect(messages[1]).toEqual({ role: 'assistant', content: '' });
  });

  it('A-TOOLCALLS-EMPTY-LOOP: finish_reason=tool_calls with zero calls re-POSTs history forever unless capped', async () => {
    const api = new ScriptedApiClient();
    for (let i = 0; i < 2; i += 1) {
      api.enqueueChat({
        events: [
          { type: 'tool_calls', calls: [] },
          { type: 'done', finish_reason: 'tool_calls' },
        ],
      });
    }
    await expect(
      runTurn({
        api,
        tools: fakeToolExecutor(),
        approver: new SessionApprover({ mode: 'noninteractive' }),
        messages: [{ role: 'user', content: 'x' }],
        sessionId: 's',
        cwd: '/tmp',
        maxToolRounds: 2,
      }),
    ).rejects.toMatchObject({ code: 'too_many_rounds' });
    expect(api.chatRequests).toHaveLength(2);
  });

  it('A-ONE-SHOT-EMPTY: runOneShot returns exit 0 with no output for an empty prompt', async () => {
    const temp = await makeTempDir('ordodev-audit-oneshot-');
    cleanups.push(temp.cleanup);
    const sessions = new EncryptedFileSessionStore({
      sessionsDir: join(temp.dir, 'sessions'),
      fs: new NodeFileSystem(),
      keyProvider: new FixedKeyProvider(),
    });
    const api = new ScriptedApiClient();
    let out = '';
    let err = '';
    const services = {
      version: '0.17.1',
      paths: { home: temp.dir },
      cwd: temp.dir,
      debug: false,
      config: { apiBase: 'http://localhost', theme: 'vivid', debug: false, tokenOverride: null, raw: {} },
      io: {
        outLine: (text: string) => {
          out += `${text}\n`;
        },
        errLine: (text: string) => {
          err += `${text}\n`;
        },
        writeOut: (text: string) => {
          out += text;
        },
        writeErr: (text: string) => {
          err += text;
        },
      },
      credentials: new MemoryCredentialStore('token'),
      api: () => api,
      sessions,
      clock: new FakeClock(),
      makeController: (options: Parameters<CliServices['makeController']>[0]) =>
        new OrdoAgentController({
          api,
          tools: fakeToolExecutor(),
          sessions,
          clock: new FakeClock(),
          cwd: options.cwd,
          approvalMode: options.approvalMode,
        }),
      getConfig: async () => undefined,
      setConfig: async () => undefined,
      listConfig: async () => ({}),
    } as unknown as CliServices;
    const code = await runOneShot(services, { prompt: '   ' });
    expect(code).toBe(0);
    expect(out).toBe('');
    expect(err).toBe('');
    expect(api.chatRequests).toHaveLength(0);
  });

  it('A-APPROVAL-ALWAYS-TOOL: "always" for run_command auto-approves every later command without prompting', async () => {
    const prompts: string[] = [];
    const approver = new SessionApprover({
      mode: 'interactive',
      prompt: async (request) => {
        prompts.push(`${request.tool}:${request.target}`);
        return 'always';
      },
    });
    expect(
      await approver.requestApproval({
        id: '1',
        tool: 'run_command',
        permission: 'exec',
        target: 'ls',
        arguments: { command: 'ls' },
      }),
    ).toBe('always');
    expect(
      await approver.requestApproval({
        id: '2',
        tool: 'run_command',
        permission: 'exec',
        target: 'rm -rf build',
        arguments: { command: 'rm -rf build' },
      }),
    ).toBe('once');
    expect(prompts).toEqual(['run_command:ls']);
  });

  it('A-DOUBLE-RETRY: controller retries 4x on top of HttpApiClient 4x retries (16 fetch attempts)', async () => {
    const temp = await makeTempDir('ordodev-audit-retry-');
    cleanups.push(temp.cleanup);
    const sessions = new EncryptedFileSessionStore({
      sessionsDir: join(temp.dir, 'sessions'),
      fs: new NodeFileSystem(),
      keyProvider: new FixedKeyProvider(),
    });
    let fetchCalls = 0;
    const api = new HttpApiClient({
      baseUrl: 'https://api.ordodev.test',
      token: 'token',
      deviceCredentials: { deviceId: 'device', deviceSecret: 'secret' },
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new TypeError('fetch failed');
      },
      retryDelaysMs: [1, 1, 1],
      sleep: async () => undefined,
    });
    const controller = new OrdoAgentController({
      api,
      tools: fakeToolExecutor(),
      sessions,
      clock: new FakeClock(),
      cwd: temp.dir,
      approvalMode: 'noninteractive',
    });
    await controller.submit('offline');
    expect(fetchCalls).toBe(16);
    expect(controller.getState().status).toBe('error');
  });
});
