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

const PKG_VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

const LINK = 'https://t.me/OrdoLabsBot?start=dev_mock-transition-code';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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
    return new Promise((resolve) => {
      this.waiters.push({ ms, resolve });
    });
  }
  releaseOne(): void {
    const waiter = this.waiters.shift();
    if (!waiter) return;
    this.current = new Date(this.current.getTime() + waiter.ms);
    waiter.resolve();
  }
}

class TransitionApi implements ApiClient {
  private starts: DeviceStartResponse[] = [
    { device_code: 'welcome-code', verification_url: LINK, expires_in: 600 },
  ];
  private polls: Array<TokenPollResult> = [
    { status: 'pending' },
    {
      status: 'ok',
      token: 'new-token',
      user: { telegram_id: 42, username: 'newuser' },
      deviceId: 'new-device',
      deviceSecret: 'new-device-secret',
    },
  ];
  async startDeviceAuth(_request: DeviceStartRequest): Promise<DeviceStartResponse> {
    const next = this.starts.shift();
    if (!next) throw new Error('no device start');
    return next;
  }
  async pollDeviceToken(_deviceCode: string): Promise<TokenPollResult> {
    return this.polls.shift() ?? { status: 'pending' };
  }
  async me(): Promise<MeResponse> {
    return {
      user: { telegram_id: 42, username: 'newuser' },
      balance_credits: 50,
      currency: 'USD',
    };
  }
  async logout(): Promise<void> {}
  async chat(_request: ChatRequest, _handlers: ChatStreamHandlers): Promise<void> {}
}

class IdleController implements AgentController {
  state: AgentState = {
    status: 'idle',
    sessionId: 'sess-transition',
    cwd: '/work/project',
    model: 'Ordo',
    balanceCredits: 50,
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
  };
  async submit(): Promise<void> {}
  approve(): void {}
  interrupt(): void {}
  async newSession(): Promise<void> {}
  quit(): void {
    this.state = { ...this.state, status: 'exited' };
  }
  getState(): AgentState {
    return this.state;
  }
  subscribe(): () => void {
    return () => undefined;
  }
}

interface FakeTty {
  stdin: NodeJS.ReadStream & EventEmitter & { setEncoding: (encoding: string) => void };
  stdout: NodeJS.WriteStream & EventEmitter;
  rawModes: boolean[];
}

function fakeTty(writes: string[], columns = 80, rows = 24): FakeTty {
  const stdin = new EventEmitter() as FakeTty['stdin'];
  Object.defineProperty(stdin, 'isTTY', { value: true, configurable: true });
  const rawModes: boolean[] = [];
  stdin.setRawMode = (mode: boolean) => {
    rawModes.push(mode);
    return stdin;
  };
  stdin.setEncoding = () => stdin;
  stdin.resume = () => stdin;
  stdin.pause = () => stdin;
  stdin.ref = () => stdin;
  stdin.unref = () => stdin;
  const stdout = new EventEmitter() as FakeTty['stdout'];
  Object.defineProperty(stdout, 'isTTY', { value: true, configurable: true });
  stdout.columns = columns;
  stdout.rows = rows;
  stdout.write = ((data: string | Uint8Array) => {
    writes.push(typeof data === 'string' ? data : Buffer.from(data).toString('utf8'));
    return true;
  }) as unknown as NodeJS.WriteStream['write'];
  return { stdin, stdout, rawModes };
}

describe('post-login hand-off', () => {
  it('clears the sign-in screen and launches the normal animated banner + TUI with no leftovers', async () => {
    const temp = await makeTempDir('welcome-transition-');
    try {
      const writes: string[] = [];
      const tty = fakeTty(writes);
      const fs = new NodeFileSystem();
      const credentials = new FileCredentialStore(
        join(temp.dir, 'credentials.json'),
        fs,
        new FixedKeyProvider(),
      );
      const clock = new ManualClock();
      const io: CliIO = {
        outLine: (text) => {
          writes.push(`${text}\n`);
        },
        errLine: (text) => {
          writes.push(`${text}\n`);
        },
        writeOut: (text) => {
          writes.push(text);
        },
        writeErr: (text) => {
          writes.push(text);
        },
      };
      const services: CliServices = {
        version: PKG_VERSION,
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
        config: {
          apiBase: 'http://127.0.0.1:1',
          tlsPins: [],
          theme: 'vivid',
        } as unknown as CliServices['config'],
        io,
        credentials,
        api: () => new TransitionApi() as unknown as ApiClient,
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
          },
          isTTY: true,
        },
      };
      const pending = runCli([], services);
      await waitFor(() => stripAnsi(writes.join('')).includes('Waiting for you to approve in Telegram'));
      const signInRaw = writes.join('');
      expect(signInRaw).toContain(LINK);
      expect(signInRaw).toContain('Sign in to OrdoDev');

      clock.releaseOne();
      await waitFor(() => writes.some((write) => write.includes('\x1b[2J\x1b[3J\x1b[H')));
      const clearIndex = writes.findIndex((write) => write.includes('\x1b[2J\x1b[3J\x1b[H'));
      expect(clearIndex).toBeGreaterThan(0);
      const afterClear = () => writes.slice(clearIndex + 1);
      await waitFor(() =>
        afterClear().some((write) => /[\u2588\u2591\u2592\u2593]/.test(stripAnsi(write))),
      );
      const animationWrites = afterClear().map((write) => stripAnsi(write));
      await waitFor(() => stripAnsi(afterClear().join('')).includes(`OrdoDev ${PKG_VERSION}`));
      await waitFor(() => {
        const text = stripAnsi(afterClear().join(''));
        return text.includes('Welcome to OrdoDev') && text.includes('Ask OrdoDev to do anything');
      });
      const settledText = stripAnsi(afterClear().join(''));
      expect(settledText).toContain('Welcome to OrdoDev');
      expect(settledText).toContain('Ask OrdoDev to do anything');
      expect(new Set(afterClear().filter((write) => write.length > 0)).size).toBeGreaterThan(2);
      expect(writes.join('')).not.toContain('Starting OrdoDev');

      tty.stdin.emit('data', Buffer.from('\x11'));
      const code = await Promise.race([
        pending,
        wait(3000).then(() => {
          throw new Error('runCli did not exit after Ctrl+Q');
        }),
      ]);
      expect(code).toBe(0);

      const postClearWrites = afterClear();
      const postClearSettled = stripAnsi(postClearWrites.join(''));
      expect(postClearSettled).toContain(`OrdoDev ${PKG_VERSION}`);
      expect(postClearSettled).toContain('Welcome to OrdoDev');
      expect(postClearSettled).toContain('Ask OrdoDev to do anything');
      expect(postClearSettled.split(`OrdoDev ${PKG_VERSION}`).length - 1).toBe(1);
      expect(postClearSettled.split('╭─ Welcome to OrdoDev').length - 1).toBe(1);
      expect(postClearSettled).not.toContain('Sign in to OrdoDev');
      expect(postClearSettled).not.toContain('Waiting for you to approve');
      expect(postClearSettled).not.toContain('Open the link in Telegram');
      expect(postClearSettled).not.toContain(LINK);
      expect(postClearSettled).not.toContain('Starting OrdoDev');
    } finally {
      await temp.cleanup();
    }
  }, 15000);
});
