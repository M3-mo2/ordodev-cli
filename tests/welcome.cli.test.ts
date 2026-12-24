import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
import { AuthError, NetworkError } from '../src/core/errors.js';
import { runCli } from '../src/cli/program.js';
import type { CliIO, CliServices } from '../src/cli/context.js';
import { FileCredentialStore } from '../src/credentials/fileCredentialStore.js';
import { NodeFileSystem } from '../src/system/nodeFs.js';
import { FixedKeyProvider, makeTempDir } from './helpers/fakes.js';
import { WELCOME_CANCELLED, WELCOME_REFRESH_LINE } from '../src/ui/welcomeView.js';
import { TerminalModel } from './helpers/terminalModel.js';

const runInkAppMock = vi.hoisted(() => vi.fn());

vi.mock('../src/ui/render.js', () => ({
  runInkApp: runInkAppMock,
}));

const LINK = 'https://t.me/OrdoLabsBot?start=dev_mock-welcome-code';

const stripAnsi = (text: string) =>
  text
    .replace(/\x1b\]8;;[^\x07]*\x07/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b]8;;\x07/g, '');

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await wait(5);
  }
}

class ManualClock implements Clock {
  current = new Date('2026-01-01T00:00:00.000Z');
  private waiters: Array<{ ms: number; resolve: () => void }> = [];
  released = 0;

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
    this.released += 1;
    this.current = new Date(this.current.getTime() + waiter.ms);
    waiter.resolve();
  }
}

class WelcomeApi implements ApiClient {
  currentToken: string | null = null;
  starts: DeviceStartResponse[] = [];
  polls: Array<TokenPollResult | Error> = [];
  startRequests: DeviceStartRequest[] = [];
  pollCodes: string[] = [];
  expiredTokens = new Set<string>();
  missingSecretTokens = new Set<string>();
  meCalls = 0;

  async startDeviceAuth(request: DeviceStartRequest): Promise<DeviceStartResponse> {
    this.startRequests.push(request);
    const next = this.starts.shift();
    if (!next) throw new Error('no scripted device start');
    return next;
  }
  async pollDeviceToken(deviceCode: string): Promise<TokenPollResult> {
    this.pollCodes.push(deviceCode);
    const next = this.polls.shift();
    if (!next) return { status: 'pending' };
    if (next instanceof Error) throw next;
    return next;
  }
  async me(): Promise<MeResponse> {
    this.meCalls += 1;
    const token = this.currentToken;
    if (token && this.missingSecretTokens.has(token)) {
      throw new AuthError('This login is missing its device secret. Run `ordo login` to sign in again.', {
        code: 'missing_device_secret',
      });
    }
    if (token && this.expiredTokens.has(token)) {
      throw new AuthError('Your Ordo token is invalid or expired. Run `ordo login` to sign in again.');
    }
    return {
      user: { telegram_id: 42, username: 'newuser' },
      balance_credits: 50,
      currency: 'USD',
    };
  }
  async logout(): Promise<void> {}
  async chat(_request: ChatRequest, _handlers: ChatStreamHandlers): Promise<void> {}
}

class FakeController implements AgentController {
  state: AgentState = {
    status: 'idle',
    sessionId: 'sess-1',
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
  submitted: string[] = [];
  quitCalls = 0;
  async submit(text: string): Promise<void> {
    this.submitted.push(text);
  }
  approve(): void {}
  interrupt(): void {}
  async newSession(): Promise<void> {}
  quit(): void {
    this.quitCalls += 1;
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
  stdin: NodeJS.ReadStream & EventEmitter;
  stdout: NodeJS.WriteStream & EventEmitter;
  rawModes: boolean[];
  emitInput(data: string): void;
  setSize(columns: number, rows: number): void;
}

function fakeTty(columns = 80, rows = 24): FakeTty {
  const stdin = new EventEmitter() as unknown as NodeJS.ReadStream & EventEmitter;
  Object.defineProperty(stdin, 'isTTY', { value: true, configurable: true });
  const rawModes: boolean[] = [];
  (stdin as unknown as { setRawMode: (mode: boolean) => void }).setRawMode = (mode: boolean) => {
    rawModes.push(mode);
  };
  (stdin as unknown as { resume: () => void }).resume = () => undefined;
  (stdin as unknown as { pause: () => void }).pause = () => undefined;
  const stdout = new EventEmitter() as unknown as NodeJS.WriteStream & EventEmitter;
  Object.defineProperty(stdout, 'isTTY', { value: true, configurable: true });
  stdout.columns = columns;
  stdout.rows = rows;
  stdout.write = (() => true) as unknown as NodeJS.WriteStream['write'];
  return {
    stdin,
    stdout,
    rawModes,
    emitInput: (data: string) => stdin.emit('data', Buffer.from(data)),
    setSize: (nextColumns: number, nextRows: number) => {
      stdout.columns = nextColumns;
      stdout.rows = nextRows;
      stdout.emit('resize');
    },
  };
}

interface HarnessOptions {
  credentials?: (store: FileCredentialStore) => Promise<void>;
  tty?: FakeTty | null;
}

async function createHarness(api: WelcomeApi, options: HarnessOptions = {}) {
  const temp = await makeTempDir('welcome-cli-');
  const fs = new NodeFileSystem();
  const credentials = new FileCredentialStore(
    join(temp.dir, 'credentials.json'),
    fs,
    new FixedKeyProvider(),
  );
  if (options.credentials) await options.credentials(credentials);
  const clock = new ManualClock();
  const tty = options.tty === undefined ? fakeTty() : options.tty;
  const io: CliIO & { out: string; err: string } = {
    out: '',
    err: '',
    outLine(text) {
      io.out += `${text}\n`;
    },
    errLine(text) {
      io.err += `${text}\n`;
    },
    writeOut(text) {
      io.out += text;
    },
    writeErr(text) {
      io.err += text;
    },
  };
  const created: Array<{ token: string; controller: FakeController }> = [];
  const services: CliServices = {
    version: '0.15.0',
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
    api: (token) => {
      api.currentToken = token;
      return api;
    },
    sessions: {} as CliServices['sessions'],
    clock,
    makeController: (controllerOptions) => {
      const controller = new FakeController();
      created.push({ token: controllerOptions.token, controller });
      return controller;
    },
    getConfig: async () => undefined,
    setConfig: async () => undefined,
    listConfig: async () => ({}),
    terminal: tty
      ? {
          stdin: tty.stdin,
          stdout: tty.stdout,
          env: { TERM: 'xterm-256color', COLORTERM: 'truecolor' },
          isTTY: true,
        }
      : { isTTY: false, env: { NO_COLOR: '1' } },
  };
  return {
    services,
    io,
    tty,
    clock,
    credentials,
    created,
    cleanup: temp.cleanup,
    text: () => stripAnsi(io.out),
    errText: () => stripAnsi(io.err),
  };
}

function scriptSuccess(api: WelcomeApi): void {
  api.starts.push({ device_code: 'welcome-code', verification_url: LINK, expires_in: 600 });
  api.polls.push({ status: 'pending' });
  api.polls.push({
    status: 'ok',
    token: 'new-token',
    user: { telegram_id: 42, username: 'newuser' },
    deviceId: 'new-device',
    deviceSecret: 'new-device-secret',
  });
}

beforeEach(() => {
  runInkAppMock.mockReset();
  runInkAppMock.mockResolvedValue({ type: 'quit' });
});

describe('ordo first-run welcome flow', () => {
  it('renders banner + link + waiting frame, signs in, saves device creds and launches the TUI once without a second banner', async () => {
    const api = new WelcomeApi();
    scriptSuccess(api);
    const h = await createHarness(api);
    try {
      const pending = runCli([], h.services);
      await waitFor(() => h.text().includes('Waiting for you to approve in Telegram'));
      const during = h.text();
      expect(during).toContain('OrdoDev');
      expect(during).toContain('██████╗');
      expect(during).toContain(LINK);
      expect(during).toContain('Open the link in Telegram and press Start');
      expect(during).toContain('ordo login');
      expect(during).toContain('Sign in to OrdoDev');
      expect(during).toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Waiting for you to approve in Telegram/);
      expect(during).not.toContain('You are not logged in. Run `ordo login` to sign in.');

      h.clock.releaseOne();
      const code = await pending;
      expect(code).toBe(0);
      expect(await h.credentials.getToken()).toBe('new-token');
      expect(await h.credentials.getDeviceCredentials()).toEqual({
        deviceId: 'new-device',
        deviceSecret: 'new-device-secret',
      });
      const final = h.text();
      expect(final).toContain('Signed in as @newuser · 50.00 cr');
      expect(final).not.toContain('You are not logged in. Run `ordo login` to sign in.');
      expect(runInkAppMock).toHaveBeenCalledTimes(1);
      const [controller, options] = runInkAppMock.mock.calls[0]!;
      expect(controller).toBe(h.created[0]!.controller);
      expect(h.created[0]!.token).toBe('new-token');
      expect(options.showBanner).toBe(true);
      expect(h.io.out).toContain('\x1b[3J');
      expect(options.stdout).toBe(h.tty!.stdout);
      expect(h.tty!.rawModes).toEqual([true, false]);
    } finally {
      await h.cleanup();
    }
  });

  it.each([
    ['Ctrl+C', '\x03'],
    ['Esc', '\x1b'],
  ])('%s during waiting exits 0 with a goodbye line and restores the terminal', async (_label, key) => {
    const api = new WelcomeApi();
    scriptSuccess(api);
    const h = await createHarness(api);
    try {
      const pending = runCli([], h.services);
      await waitFor(() => h.text().includes('Waiting for you to approve in Telegram'));
      h.tty!.emitInput(key);
      const code = await pending;
      expect(code).toBe(0);
      expect(h.text()).toContain(WELCOME_CANCELLED);
      expect(h.tty!.rawModes).toEqual([true, false]);
      expect(runInkAppMock).not.toHaveBeenCalled();
      expect(await h.credentials.getToken()).toBeNull();
      await wait(60);
      // Timer has stopped: no further writes after cancellation.
      const length = h.io.out.length;
      await wait(80);
      expect(h.io.out.length).toBe(length);
    } finally {
      await h.cleanup();
    }
  });

  it('routes legacy credentials without a device secret to the same welcome screen with the refresh line', async () => {
    const api = new WelcomeApi();
    scriptSuccess(api);
    const h = await createHarness(api, {
      credentials: async (store) => {
        await store.setToken('legacy-token');
      },
    });
    try {
      const pending = runCli([], h.services);
      await waitFor(() => h.text().includes('Waiting for you to approve in Telegram'));
      expect(h.text()).toContain(WELCOME_REFRESH_LINE);
      expect(h.text()).toContain('OrdoDev');
      h.clock.releaseOne();
      const code = await pending;
      expect(code).toBe(0);
      expect(await h.credentials.getToken()).toBe('new-token');
      expect(await h.credentials.getDeviceCredentials()).toEqual({
        deviceId: 'new-device',
        deviceSecret: 'new-device-secret',
      });
      expect(h.text()).toContain('Signed in as @newuser · 50.00 cr');
      expect(runInkAppMock).toHaveBeenCalledTimes(1);
      expect(runInkAppMock.mock.calls[0]![1].showBanner).toBe(true);
    } finally {
      await h.cleanup();
    }
  });

  it('routes 401 rejected credentials to the welcome screen with the refresh line', async () => {
    const api = new WelcomeApi();
    api.expiredTokens.add('expired-token');
    scriptSuccess(api);
    const h = await createHarness(api, {
      credentials: async (store) => {
        await store.setCredentials({
          token: 'expired-token',
          deviceId: 'old-device',
          deviceSecret: 'old-secret',
        });
      },
    });
    try {
      const pending = runCli([], h.services);
      await waitFor(() => h.text().includes('Waiting for you to approve in Telegram'));
      expect(h.text()).toContain(WELCOME_REFRESH_LINE);
      expect(api.meCalls).toBeGreaterThanOrEqual(1);
      h.clock.releaseOne();
      expect(await pending).toBe(0);
      expect(await h.credentials.getToken()).toBe('new-token');
      expect(runInkAppMock).toHaveBeenCalledTimes(1);
    } finally {
      await h.cleanup();
    }
  });

  it('shows a fresh link automatically when the device code expires and the network retry notice while recovering', async () => {
    const api = new WelcomeApi();
    const freshLink = 'https://t.me/OrdoLabsBot?start=dev_fresh_welcome_code';
    api.starts.push({ device_code: 'old-code', verification_url: LINK, expires_in: 600 });
    api.starts.push({ device_code: 'fresh-code', verification_url: freshLink, expires_in: 600 });
    api.polls.push({ status: 'expired' });
    api.polls.push(new NetworkError('fetch failed'));
    api.polls.push({ status: 'pending' });
    api.polls.push({
      status: 'ok',
      token: 'fresh-token',
      user: { telegram_id: 42, username: 'newuser' },
      deviceId: 'fresh-device',
      deviceSecret: 'fresh-device-secret',
    });
    const h = await createHarness(api);
    try {
      const pending = runCli([], h.services);
      await waitFor(() => h.text().includes('Connection problem — retrying…'));
      const screenModel = new TerminalModel({ columns: 80, rows: 24 });
      screenModel.write(h.io.out);
      expect(screenModel.text()).toContain(freshLink);
      expect(screenModel.text()).not.toContain(LINK);
      expect(screenModel.text()).toContain('Connection problem — retrying…');
      expect(api.startRequests).toHaveLength(2);
      h.clock.releaseOne();
      await waitFor(() => api.pollCodes.length >= 3);
      await wait(15);
      h.clock.releaseOne();
      const code = await pending;
      expect(code).toBe(0);
      expect(await h.credentials.getToken()).toBe('fresh-token');
      expect(h.text()).toContain('Signed in as @newuser · 50.00 cr');
      expect(runInkAppMock).toHaveBeenCalledTimes(1);
    } finally {
      await h.cleanup();
    }
  });

  it('non-TTY `ordo` prints the sign-in link and exits 1 with a one-line message, without polling', async () => {
    const api = new WelcomeApi();
    api.starts.push({ device_code: 'non-tty-code', verification_url: LINK, expires_in: 600 });
    const h = await createHarness(api, { tty: null });
    try {
      const code = await runCli([], h.services);
      expect(code).toBe(1);
      expect(h.io.out).toContain(LINK);
      expect(h.io.err.trim().split('\n')).toHaveLength(1);
      expect(h.io.err).toContain('ordo login');
      expect(api.pollCodes).toEqual([]);
      expect(h.io.err).not.toContain('You are not logged in');
    } finally {
      await h.cleanup();
    }
  });

  it('non-TTY `ordo -p` prints the sign-in link and exits 1 instead of the old line', async () => {
    const api = new WelcomeApi();
    api.starts.push({ device_code: 'print-code', verification_url: LINK, expires_in: 600 });
    const h = await createHarness(api, { tty: null });
    try {
      const code = await runCli(['-p', 'hello'], h.services);
      expect(code).toBe(1);
      expect(h.io.out).toContain(LINK);
      expect(h.io.err).toContain('ordo login');
      expect(h.io.err).not.toContain('You are not logged in');
      expect(api.pollCodes).toEqual([]);
    } finally {
      await h.cleanup();
    }
  });
});
