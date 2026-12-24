import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { ApiClient, Clock } from '../src/core/interfaces.js';
import type {
  ChatRequest,
  ChatStreamHandlers,
  DeviceStartRequest,
  DeviceStartResponse,
  MeResponse,
  TokenPollResult,
} from '../src/core/types.js';
import { AuthError, NetworkError } from '../src/core/errors.js';
import { FileCredentialStore } from '../src/credentials/fileCredentialStore.js';
import { NodeFileSystem } from '../src/system/nodeFs.js';
import { FixedKeyProvider } from './helpers/fakes.js';
import { makeTempDir } from './helpers/fakes.js';
import type { CliServices } from '../src/cli/context.js';
import {
  createDeviceLoginFlow,
  formatSignedInLine,
  type DeviceLoginState,
} from '../src/cli/deviceLogin.js';
import { resolveTheme } from '../src/ui/theme.js';
import {
  buildWelcomeScreen,
  formatWelcomeText,
  welcomeLineText,
  welcomeLineWidth,
  WELCOME_REFRESH_LINE,
  type WelcomeFlowView,
} from '../src/ui/welcomeView.js';
import { WelcomeScreen } from '../src/ui/welcomeScreen.js';
import { logoRevealFrames } from '../src/ui/logo.js';
import { displayWidth } from '../src/ui/width.js';
import { TerminalModel } from './helpers/terminalModel.js';

const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);
const plain = resolveTheme({ NO_COLOR: '1' }, false);
const ascii = resolveTheme({ ORDODEV_ASCII: '1', NO_COLOR: '1' }, false);

const URL = 'https://t.me/OrdoLabsBot?start=dev_mock-device-1-abcdefghijklmnop';

function waiting(overrides: Partial<WelcomeFlowView> = {}): WelcomeFlowView {
  return {
    phase: 'waiting',
    verificationUrl: URL,
    deviceCode: 'mock-device-1',
    ...overrides,
  };
}

function clearUrlChunks(lines: ReturnType<typeof buildWelcomeScreen>): string {
  return lines
    .flatMap((line) => line.segments)
    .filter((seg) => seg.href === URL)
    .map((seg) => seg.text)
    .join('');
}

function borderLines(lines: ReturnType<typeof buildWelcomeScreen>) {
  return lines.filter((line) => /[╭╮╰╯│]/.test(welcomeLineText(line)));
}

function screenRows(model: TerminalModel): string[] {
  return Array.from({ length: model.rows }, (_, index) => model.row(index));
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class FakeDeviceApi implements ApiClient {
  starts: DeviceStartResponse[] = [];
  polls: Array<TokenPollResult | Error> = [];
  meResponses: MeResponse[] = [];
  startCalls: DeviceStartRequest[] = [];
  pollCodes: string[] = [];
  meCalls = 0;

  async startDeviceAuth(request: DeviceStartRequest): Promise<DeviceStartResponse> {
    this.startCalls.push(request);
    const next = this.starts.shift();
    if (!next) throw new Error('FakeDeviceApi: no start scripted');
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
    return (
      this.meResponses.shift() ?? {
        user: { telegram_id: 1, username: 'tester' },
        balance_credits: 50,
        currency: 'USD',
      }
    );
  }
  async logout(): Promise<void> {}
  async chat(_request: ChatRequest, _handlers: ChatStreamHandlers): Promise<void> {}
}

class ManualClock implements Clock {
  current = new Date('2026-01-01T00:00:00.000Z');
  private waiters: Array<{ ms: number; resolve: () => void }> = [];
  private advancesOnSleep: boolean;

  constructor(advancesOnSleep = true) {
    this.advancesOnSleep = advancesOnSleep;
  }

  now(): Date {
    return new Date(this.current);
  }

  sleep(ms: number): Promise<void> {
    if (this.advancesOnSleep) {
      this.current = new Date(this.current.getTime() + ms);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.waiters.push({ ms, resolve });
    });
  }

  releaseAll(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) {
      this.current = new Date(this.current.getTime() + waiter.ms);
      waiter.resolve();
    }
  }

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

async function makeServices(options: {
  api: FakeDeviceApi;
  clock?: Clock;
  credentials?: FileCredentialStore;
}): Promise<{
  services: CliServices;
  credentials: FileCredentialStore;
  cleanup: () => Promise<void>;
}> {
  const temp = await makeTempDir('welcome-flow-');
  const fs = new NodeFileSystem();
  const credentials =
    options.credentials ??
    new FileCredentialStore(`${temp.dir}/credentials.json`, fs, new FixedKeyProvider());
  const services = {
    version: '0.15.0',
    paths: {
      home: temp.dir,
      credentialsFile: `${temp.dir}/credentials.json`,
      deviceKeyFile: `${temp.dir}/device.key`,
      sessionsDir: `${temp.dir}/sessions`,
      historyFile: `${temp.dir}/history.json`,
    },
    cwd: temp.dir,
    debug: false,
    config: { apiBase: 'http://127.0.0.1:1', tlsPins: [], theme: 'vivid' },
    io: {
      outLine: () => undefined,
      errLine: () => undefined,
      writeOut: () => undefined,
      writeErr: () => undefined,
    },
    credentials,
    api: () => options.api as unknown as ApiClient,
    sessions: {} as CliServices['sessions'],
    clock: options.clock ?? new ManualClock(true),
    makeController: () => {
      throw new Error('not used');
    },
    getConfig: async () => undefined,
    setConfig: async () => undefined,
    listConfig: async () => ({}),
  } as unknown as CliServices;
  return { services, credentials, cleanup: temp.cleanup };
}

function fakeTty(columns = 80, rows = 24) {
  const stdout = new EventEmitter() as unknown as NodeJS.WriteStream & EventEmitter;
  Object.defineProperty(stdout, 'isTTY', { value: true, configurable: true });
  stdout.columns = columns;
  stdout.rows = rows;
  stdout.write = (() => true) as unknown as NodeJS.WriteStream['write'];
  const stdin = new EventEmitter() as unknown as NodeJS.ReadStream & EventEmitter;
  Object.defineProperty(stdin, 'isTTY', { value: true, configurable: true });
  const rawModes: boolean[] = [];
  (stdin as unknown as { setRawMode: (mode: boolean) => void }).setRawMode = (mode: boolean) => {
    rawModes.push(mode);
  };
  (stdin as unknown as { resume: () => void }).resume = () => undefined;
  (stdin as unknown as { pause: () => void }).pause = () => undefined;
  return { stdout, stdin, rawModes };
}

describe('welcome sign-in screen layout', () => {
  it.each([
    [120, 40],
    [80, 24],
    [60, 20],
    [40, 20],
    [30, 12],
  ])('fits every line and the full sign-in link on %ix%i', (width, height) => {
    const lines = buildWelcomeScreen({
      width,
      height,
      theme: vivid,
      flow: waiting(),
      elapsedMs: 12_000,
    });
    expect(lines.length).toBeLessThanOrEqual(height);
    for (const line of lines) {
      expect(welcomeLineWidth(line)).toBeLessThanOrEqual(width);
    }
    const text = formatWelcomeText(lines);
    expect(text).toContain('OrdoDev');
    expect(text).toContain('Sign in to OrdoDev');
    expect(clearUrlChunks(lines)).toBe(URL);
    expect(text).toContain('Waiting');
    expect(text).toMatch(/\(\d+s\)|Waiting/);

    const borders = borderLines(lines);
    if (width >= 30) {
      expect(borders.length).toBeGreaterThan(1);
      const widths = new Set(borders.map((line) => welcomeLineWidth(line)));
      expect(widths.size).toBe(1);
      expect(Math.max(...widths)).toBeLessThanOrEqual(width);
    }
  });

  it('uses ANSI Shadow at 120, compact at 60, and the plain wordmark below 50', () => {
    const wide = formatWelcomeText(
      buildWelcomeScreen({ width: 120, height: 40, theme: vivid, flow: waiting() }),
    );
    expect(wide).toContain('██████╗');
    expect(wide).toContain('OrdoDev');

    const medium = formatWelcomeText(
      buildWelcomeScreen({ width: 60, height: 20, theme: vivid, flow: waiting() }),
    );
    expect(medium).not.toContain('██████╗');
    expect(medium).toContain('OrdoDev');

    for (const width of [40, 30]) {
      const narrow = formatWelcomeText(
        buildWelcomeScreen({ width, height: width === 40 ? 20 : 12, theme: vivid, flow: waiting() }),
      );
      expect(narrow).toContain('OrdoDev');
      expect(narrow).not.toContain('██████╗');
      expect(narrow).not.toContain('▰');
    }
  });

  it('shows the waiting spinner, elapsed seconds and hint, and the retry notice', () => {
    const waitingLines = buildWelcomeScreen({
      width: 80,
      height: 24,
      theme: vivid,
      flow: waiting(),
      elapsedMs: 12_000,
    });
    const waitingText = formatWelcomeText(waitingLines);
    expect(waitingText).toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Waiting for you to approve in Telegram… \(12s\)/);
    expect(waitingText).toContain('Open the link in Telegram and press Start');
    expect(waitingText).toContain('ordo login');

    const retryText = formatWelcomeText(
      buildWelcomeScreen({
        width: 80,
        height: 24,
        theme: vivid,
        flow: waiting({ phase: 'retrying' }),
      }),
    );
    expect(retryText).toContain('Connection problem — retrying…');
    expect(clearUrlChunks(buildWelcomeScreen({ width: 80, height: 24, theme: vivid, flow: waiting({ phase: 'retrying' }) }))).toBe(URL);
  });

  it('shows the refresh explanation for legacy or rejected credentials', () => {
    const text = formatWelcomeText(
      buildWelcomeScreen({
        width: 80,
        height: 24,
        theme: vivid,
        flow: waiting({ phase: 'requesting', verificationUrl: undefined, deviceCode: undefined }),
        reason: 'refresh',
      }),
    );
    expect(text).toContain(WELCOME_REFRESH_LINE);
    expect(text).toContain('OrdoDev');
  });

  it('renders a plain wordmark, ASCII glyphs and the link under NO_COLOR/ASCII', () => {
    const lines = buildWelcomeScreen({
      width: 40,
      height: 20,
      theme: ascii,
      flow: waiting(),
      elapsedMs: 1000,
    });
    const text = formatWelcomeText(lines);
    expect(text).toContain('OrdoDev');
    expect(text).not.toMatch(/[█╭╮╰╯│─•—…⠋]/);
    expect(text).toContain('+');
    expect(clearUrlChunks(lines)).toBe(URL);
    for (const line of lines) {
      for (const seg of line.segments) {
        expect(seg.color).toBeUndefined();
      }
    }
    const noColor = buildWelcomeScreen({ width: 80, height: 24, theme: plain, flow: waiting() });
    for (const line of noColor) {
      for (const seg of line.segments) expect(seg.color).toBeUndefined();
    }
  });
});

describe('welcome sign-in structural centering', () => {
  it.each([
    [40, 20],
    [60, 20],
    [80, 24],
    [120, 40],
    [41, 20],
  ])('centers every banner/subtitle/card line with equal margins at %ix%i (LTR and RTL content)', (width, height) => {
    const variants = [
      {
        flow: waiting(),
        logoLines: undefined,
      },
      {
        flow: {
          phase: 'requesting' as const,
          message: 'مرحبا بك في أوردر — بانتظار الموافقة',
          verificationUrl: URL,
          deviceCode: 'mock-device-1',
        },
        logoLines: [{ segments: [{ text: 'أوردر ديف', bold: true }] }],
      },
    ];
    for (const variant of variants) {
      const lines = buildWelcomeScreen({
        width,
        height,
        theme: vivid,
        flow: variant.flow,
        elapsedMs: 12_000,
        ...(variant.logoLines ? { logoLines: variant.logoLines } : {}),
      });
      expect(lines.length).toBeGreaterThan(3);
      for (const line of lines) {
        const text = welcomeLineText(line);
        if (text.trim() === '') continue;
        const leading = text.length - text.replace(/^ +/, '').length;
        const right = width - displayWidth(text);
        expect(right).toBeGreaterThanOrEqual(0);
        expect(Math.abs(leading - right)).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('welcome terminal painter', () => {
  it('animates in a TTY, coalesces resizes, stays valid in a resize storm and restores cursor/raw mode', async () => {
    vi.useFakeTimers();
    try {
      const tty = fakeTty(120, 40);
      const writes: string[] = [];
      const theme = vivid;
      const frames = logoRevealFrames(120, theme);
      const screen = new WelcomeScreen({
        write: (data) => {
          writes.push(data);
          tty.stdout.write(data);
        },
        stdin: tty.stdin,
        stdout: tty.stdout,
        env: { TERM: 'xterm-256color' },
        theme,
        now: () => 0,
        onCancel: () => undefined,
        render: (info) => {
          const widthFrames = logoRevealFrames(info.width, theme);
          const frame = widthFrames[Math.min(info.frameIndex, widthFrames.length - 1)];
          return buildWelcomeScreen({
            width: info.width,
            height: info.height,
            theme,
            flow: waiting(),
            elapsedMs: info.elapsedMs,
            logoLines: frame,
          });
        },
      });
      void frames;
      screen.start();
      expect(writes.join('')).toContain('\x1b[?25l');
      await vi.advanceTimersByTimeAsync(60);
      expect(writes.join('')).toContain('\x1b]8;;');
      expect(writes.join('')).toContain(URL.slice(0, 8));

      const model = new TerminalModel({ columns: 120, rows: 40 });
      // Re-feed into a model to validate the storm screen only.
      for (const data of writes) model.write(data);

      const storm: Array<[number, number]> = [
        [40, 20],
        [30, 12],
        [80, 24],
        [120, 40],
        [40, 20],
        [120, 40],
      ];
      for (const [columns, rows] of storm) {
        const before = writes.length;
        tty.stdout.columns = columns;
        tty.stdout.rows = rows;
        model.resize(columns, rows);
        tty.stdout.emit('resize');
        tty.stdout.emit('resize');
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(1);
        for (let index = before; index < writes.length; index += 1) model.write(writes[index]!);
        expect(model.rows).toBe(rows);
        expect(model.row(rows - 1).length).toBeLessThanOrEqual(columns);
        const visible = model.text();
        expect(visible).toContain('OrdoDev');
        expect(visible).toContain('Waiting');
        for (let row = 0; row < rows; row += 1) {
          expect(model.row(row).length).toBeLessThanOrEqual(columns);
        }
        // No duplicate old folded frames remain in scrollback after resize clears.
        const linkRows = model.screen.filter((row) => {
          const text = row.join('');
          return text.includes('https://t.me/OrdoLabsBot');
        });
        expect(linkRows.length).toBeLessThanOrEqual(2);
      }

      // After shrinking/growing back to 120x40 the screen matches a fresh 120x40 frame exactly.
      const expected = formatWelcomeText(
        buildWelcomeScreen({
          width: 120,
          height: 40,
          theme,
          flow: waiting(),
          elapsedMs: 0,
          logoLines: frames[0],
        }),
      )
        .split('\n')
        .map((line) => line.trimEnd());
      const actual = screenRows(model).slice(0, expected.length).map((row) => row.trimEnd());
      expect(actual).toEqual(expected);
      expect(screenRows(model).slice(expected.length).every((row) => row.trim() === '')).toBe(true);

      tty.stdin.emit('data', Buffer.from('\x03'));
      screen.stop();
      expect(writes.join('')).toContain('\x1b[?25h');
      expect(tty.rawModes).toEqual([true, false]);
      expect(screen.size).toEqual({ width: 120, height: 40 });
      expect(tty.stdin.listenerCount('data')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels on Esc and restores the terminal', () => {
    const tty = fakeTty(80, 24);
    const onCancel = vi.fn();
    const writes: string[] = [];
    const screen = new WelcomeScreen({
      write: (data) => writes.push(data),
      stdin: tty.stdin,
      stdout: tty.stdout,
      env: { TERM: 'xterm-256color' },
      theme: plain,
      onCancel,
      render: () => buildWelcomeScreen({ width: 80, height: 24, theme: plain, flow: waiting() }),
    });
    screen.start();
    tty.stdin.emit('data', Buffer.from('\x1b'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    screen.stop();
    expect(writes.join('')).toContain('\x1b[?25h');
    expect(tty.rawModes).toEqual([true, false]);
    // Stop is idempotent.
    screen.stop();
    expect(tty.stdin.listenerCount('data')).toBe(0);
  });
});

describe('shared device login flow', () => {
  it('polls pending -> approved, persists token + device credentials, and formats the success line', async () => {
    const api = new FakeDeviceApi();
    api.starts.push({
      device_code: 'dev-1',
      verification_url: URL,
      expires_in: 600,
    });
    api.polls.push({ status: 'pending' });
    api.polls.push({
      status: 'ok',
      token: 'tok-new',
      user: { telegram_id: 7, username: 'alice' },
      deviceId: 'device-new',
      deviceSecret: 'secret-new',
    });
    api.meResponses.push({
      user: { telegram_id: 7, username: 'alice' },
      balance_credits: 50,
      currency: 'USD',
    });
    const h = await makeServices({ api });
    const signedDevices: Array<{ deviceId: string; deviceSecret: string } | null> = [];
    const baseMe = api.me.bind(api);
    api.me = async () => {
      signedDevices.push(await h.credentials.getDeviceCredentials());
      return baseMe();
    };
    try {
      const flow = createDeviceLoginFlow(h.services, { renewOnExpiry: true, fetchBalance: true, openUrl: false });
      const states: DeviceLoginState[] = [];
      flow.subscribe((state) => states.push(state));
      const outcome = await flow.run();
      expect(outcome).toMatchObject({ token: 'tok-new', deviceId: 'device-new', deviceSecret: 'secret-new' });
      expect(states.some((state) => state.phase === 'waiting')).toBe(true);
      expect(states.at(-1)?.phase).toBe('approved');
      expect(await h.credentials.getToken()).toBe('tok-new');
      expect(await h.credentials.getDeviceCredentials()).toEqual({
        deviceId: 'device-new',
        deviceSecret: 'secret-new',
      });
      expect(formatSignedInLine(outcome as never)).toBe('Signed in as @alice · 50.00 cr');
      // The profile/billing request after approval already had the new device secret available.
      expect(signedDevices).toEqual([{ deviceId: 'device-new', deviceSecret: 'secret-new' }]);
    } finally {
      await h.cleanup();
    }
  });

  it('automatically requests a fresh code and link when the device code expires', async () => {
    const api = new FakeDeviceApi();
    api.starts.push({ device_code: 'dev-1', verification_url: URL, expires_in: 600 });
    api.starts.push({
      device_code: 'dev-2',
      verification_url: 'https://t.me/OrdoLabsBot?start=dev_fresh_code',
      expires_in: 600,
    });
    api.polls.push({ status: 'expired' });
    api.polls.push({ status: 'pending' });
    api.polls.push({
      status: 'ok',
      token: 'tok-renewed',
      user: { telegram_id: 7, username: 'alice' },
      deviceId: 'device-new',
      deviceSecret: 'secret-new',
    });
    const h = await makeServices({ api });
    try {
      const flow = createDeviceLoginFlow(h.services, { renewOnExpiry: true, openUrl: false });
      const codes: string[] = [];
      flow.subscribe((state) => {
        if (state.phase === 'waiting') codes.push(state.code.verificationUrl);
      });
      const outcome = await flow.run();
      expect(outcome).toMatchObject({ token: 'tok-renewed' });
      expect(api.startCalls).toHaveLength(2);
      expect(codes).toEqual([URL, 'https://t.me/OrdoLabsBot?start=dev_fresh_code']);
    } finally {
      await h.cleanup();
    }
  });

  it('keeps retrying on network errors with a retry notice and recovers', async () => {
    const api = new FakeDeviceApi();
    api.starts.push({ device_code: 'dev-1', verification_url: URL, expires_in: 600 });
    api.polls.push(new NetworkError('fetch failed'));
    api.polls.push(new NetworkError('fetch failed'));
    api.polls.push({
      status: 'ok',
      token: 'tok-recovered',
      user: { telegram_id: 8, username: 'bob' },
      deviceId: 'device-b',
      deviceSecret: 'secret-b',
    });
    const h = await makeServices({ api });
    try {
      const flow = createDeviceLoginFlow(h.services, { renewOnExpiry: true, openUrl: false });
      const states: DeviceLoginState[] = [];
      flow.subscribe((state) => states.push(state));
      const outcome = await flow.run();
      expect(outcome).toMatchObject({ token: 'tok-recovered' });
      const retry = states.find((state) => state.phase === 'retrying');
      expect(retry).toMatchObject({
        phase: 'retrying',
        message: 'Connection problem — retrying…',
      });
      expect(states.at(-1)?.phase).toBe('approved');
      expect(await h.credentials.getToken()).toBe('tok-recovered');
      expect(api.pollCodes.length).toBeGreaterThanOrEqual(3);
    } finally {
      await h.cleanup();
    }
  });

  it('cancels cleanly during waiting without storing credentials', async () => {
    const api = new FakeDeviceApi();
    api.starts.push({ device_code: 'dev-1', verification_url: URL, expires_in: 600 });
    const clock = new ManualClock(false);
    const h = await makeServices({ api, clock });
    try {
      const flow = createDeviceLoginFlow(h.services, { renewOnExpiry: true, openUrl: false });
      let cancelled = false;
      flow.subscribe((state) => {
        if (state.phase === 'waiting' && !cancelled) {
          cancelled = true;
          flow.cancel();
        }
      });
      const outcome = await flow.run();
      expect(outcome).toBe('cancelled');
      expect(flow.getState().phase).toBe('cancelled');
      expect(await h.credentials.getToken()).toBeNull();
    } finally {
      await h.cleanup();
    }
  });
});
