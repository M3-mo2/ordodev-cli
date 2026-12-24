import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ApiClient, Clock, CredentialStore } from '../src/core/interfaces.js';
import type {
  AgentController,
  AgentState,
  ChatRequest,
  ChatStreamHandlers,
  DeviceStartRequest,
  DeviceStartResponse,
  MeResponse,
  TokenPollResult,
} from '../src/core/types.js';
import { runCli } from '../src/cli/program.js';
import type { CliIO, CliServices } from '../src/cli/context.js';
import { FileCredentialStore } from '../src/credentials/fileCredentialStore.js';
import { NodeFileSystem } from '../src/system/nodeFs.js';
import { FixedKeyProvider, makeTempDir } from './helpers/fakes.js';
import { ensureYoga } from '../src/ui2/layout.js';
import { parseScreen } from './helpers/fakeTerminal.js';

const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
const LINK = 'https://t.me/OrdoLabsBot?start=dev_v2-flow';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await wait(10);
  }
}
const stripAnsi = (text: string) =>
  text
    .replace(/\x1b\]8;;[^\x07]*\x07/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b]8;;\x07/g, '');

class ManualClock implements Clock {
  current = new Date('2026-01-01T00:00:00.000Z');
  private waiters: Array<{ ms: number; resolve: () => void }> = [];
  now(): Date {
    return new Date(this.current);
  }
  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => this.waiters.push({ ms, resolve }));
  }
  releaseOne(): void {
    const waiter = this.waiters.shift();
    if (!waiter) return;
    this.current = new Date(this.current.getTime() + waiter.ms);
    waiter.resolve();
  }
}

class FlowApi implements ApiClient {
  private starts: DeviceStartResponse[] = [
    { device_code: 'code', verification_url: LINK, expires_in: 600 },
  ];
  private polls: TokenPollResult[] = [
    { status: 'pending' },
    {
      status: 'ok',
      token: 'token',
      user: { telegram_id: 1, username: 'tester' },
      deviceId: 'device',
      deviceSecret: 'secret',
    },
  ];
  async startDeviceAuth(_request: DeviceStartRequest): Promise<DeviceStartResponse> {
    return this.starts.shift() ?? { device_code: 'x', verification_url: LINK, expires_in: 600 };
  }
  async pollDeviceToken(): Promise<TokenPollResult> {
    return this.polls.shift() ?? { status: 'pending' };
  }
  async me(): Promise<MeResponse> {
    return { user: { telegram_id: 1, username: 'tester' }, balance_credits: 50, currency: 'USD' };
  }
  async logout(): Promise<void> {}
  async chat(_request: ChatRequest, _handlers: ChatStreamHandlers): Promise<void> {}
}

class IdleController implements AgentController {
  state: AgentState = {
    status: 'idle',
    sessionId: 'sess-flow',
    cwd: '/work/project',
    model: 'Ordo',
    balanceCredits: 50,
    costCredits: 0,
    promptTokens: 0,
    completionTokens: 0,
    lastPromptTokens: 0,
    lastCompletionTokens: 0,
    contextWindow: null,
    transcript: [],
    pendingApproval: null,
    error: null,
  };
  async submit(): Promise<void> {}
  approve(): void {}
  interrupt(): void {}
  async newSession(): Promise<void> {}
  quit(): void {}
  getState(): AgentState {
    return this.state;
  }
  subscribe(): () => void {
    return () => undefined;
  }
}

interface FakeTty {
  stdin: NodeJS.ReadStream & EventEmitter;
  stdout: NodeJS.WriteStream & EventEmitter;
}

function fakeTty(writes: string[], columns = 80, rows = 24): FakeTty {
  const stdin = new EventEmitter() as FakeTty['stdin'];
  Object.defineProperty(stdin, 'isTTY', { value: true, configurable: true });
  stdin.setRawMode = (() => stdin) as unknown as NodeJS.ReadStream['setRawMode'];
  stdin.setEncoding = (() => stdin) as unknown as NodeJS.ReadStream['setEncoding'];
  stdin.resume = (() => stdin) as unknown as NodeJS.ReadStream['resume'];
  stdin.pause = (() => stdin) as unknown as NodeJS.ReadStream['pause'];
  stdin.ref = (() => stdin) as unknown as NodeJS.ReadStream['ref'];
  stdin.unref = (() => stdin) as unknown as NodeJS.ReadStream['unref'];
  (stdin as unknown as { read: () => string | null }).read = () => null;
  const stdout = new EventEmitter() as FakeTty['stdout'];
  Object.defineProperty(stdout, 'isTTY', { value: true, configurable: true });
  stdout.columns = columns;
  stdout.rows = rows;
  stdout.write = ((data: string | Uint8Array) => {
    writes.push(typeof data === 'string' ? data : Buffer.from(data).toString('utf8'));
    return true;
  }) as unknown as NodeJS.WriteStream['write'];
  return { stdin, stdout };
}

describe('engine2 end-to-end sign-in to TUI flow', () => {
  it('runs no-creds sign-in -> approved -> TUI on ORDODEV_RENDERER=v2 and exits with Ctrl+Q', async () => {
    await ensureYoga();
    const temp = await makeTempDir('engine2-flow-');
    try {
      const writes: string[] = [];
      const tty = fakeTty(writes);
      const fs = new NodeFileSystem();
      const credentials = new FileCredentialStore(join(temp.dir, 'credentials.json'), fs, new FixedKeyProvider());
      const clock = new ManualClock();
      const io: CliIO = {
        outLine: (text) => writes.push(`${text}\n`),
        errLine: (text) => writes.push(`${text}\n`),
        writeOut: (text) => writes.push(text),
        writeErr: (text) => writes.push(text),
      };
      const services: CliServices = {
        version: VERSION,
        paths: {
          home: temp.dir,
          credentialsFile: join(temp.dir, 'credentials.json'),
          deviceKeyFile: join(temp.dir, 'device.key'),
          sessionsDir: join(temp.dir, 'sessions'),
          historyFile: join(temp.dir, 'history.json'),
          configFile: join(temp.dir, 'config.json'),
        } as CliServices['paths'],
        cwd: temp.dir,
        debug: false,
        config: { apiBase: 'http://127.0.0.1:1', tlsPins: [], theme: 'vivid' } as unknown as CliServices['config'],
        io,
        credentials,
        api: () => new FlowApi() as unknown as ApiClient,
        sessions: {} as CliServices['sessions'],
        clock,
        makeController: () => new IdleController(),
        getConfig: async () => undefined,
        setConfig: async () => undefined,
        listConfig: async () => ({}),
        useDaemon: false,
        terminal: {
          stdin: tty.stdin,
          stdout: tty.stdout,
          env: {
            TERM: 'xterm-256color',
            COLORTERM: 'truecolor',
            ORDODEV_STICKY: '0',
            ORDODEV_BIDI: 'off',
            ORDODEV_NO_ANIMATION: '1',
            ORDODEV_SYNC_OUTPUT: '0',
            ORDODEV_RENDERER: 'v2',
          },
          isTTY: true,
        },
      } as CliServices;
      const pending = runCli([], services);
      await waitFor(() => stripAnsi(writes.join('')).includes('Waiting for you to approve in Telegram'));
      expect(stripAnsi(writes.join(''))).toContain('Sign in to OrdoDev');
      clock.releaseOne();
      await waitFor(() => stripAnsi(writes.join('')).includes(`OrdoDev ${VERSION}`));
      await waitFor(() => stripAnsi(writes.join('')).includes('Ask OrdoDev to do anything'));
      const clearIndex = writes.findIndex((write) => write.includes('\x1b[2J\x1b[3J\x1b[H'));
      const afterClear = clearIndex >= 0 ? writes.slice(clearIndex + 1) : writes;
      const text = stripAnsi(afterClear.join(''));
      expect(text).toContain('Welcome to OrdoDev');
      expect(text).not.toContain('Waiting for you to approve');
      const screen = parseScreen(afterClear, 80, 24).join('\n');
      expect(screen).toContain(`OrdoDev ${VERSION}`);
      expect(screen).toContain('Ask OrdoDev to do anything');
      tty.stdin.emit('data', Buffer.from('\x11'));
      const code = await Promise.race([
        pending,
        wait(3000).then(() => {
          throw new Error('runCli did not exit after Ctrl+Q');
        }),
      ]);
      expect(code).toBe(0);
    } finally {
      await temp.cleanup();
    }
  }, 20000);
});
