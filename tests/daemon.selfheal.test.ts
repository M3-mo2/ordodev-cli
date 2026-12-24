import { EventEmitter } from 'node:events';
import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentController, AgentState } from '../src/core/types.js';
import type { CliIO, CliServices } from '../src/cli/context.js';
import { startDaemonInteractive } from '../src/cli/daemonCommands.js';
import { resolveDaemonPaths, resolvePaths } from '../src/config/paths.js';
import { resolveConfig } from '../src/config/config.js';
import {
  DEFAULT_START_TIMEOUT_MS,
  ensureDaemon,
  readDaemonLogTail,
  resolveDaemonStartTimeoutMs,
  spawnDetachedDaemon,
} from '../src/daemon/lifecycle.js';
import { DaemonServer } from '../src/daemon/server.js';
import type { HelloResult } from '../src/daemon/protocol.js';
import { MemoryCredentialStore, makeTempDir } from './helpers/fakes.js';
import { createDaemonHarness, type DaemonHarness } from './helpers/daemonHarness.js';

const runInkAppMock = vi.hoisted(() => vi.fn());
vi.mock('../src/ui/render.js', () => ({
  runInkApp: runInkAppMock,
}));

class FakeChild extends EventEmitter {
  pid = 4242;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  kill = vi.fn(() => true);
  unref = vi.fn();
  emitExit(code = 1): void {
    this.exitCode = code;
    this.emit('exit', code, null);
  }
}

class LocalController implements AgentController {
  state: AgentState = {
    status: 'idle',
    sessionId: 'local-sess',
    cwd: '/tmp',
    model: 'Ordo',
    balanceCredits: 10,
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
  async submit(text: string): Promise<void> {
    this.submitted.push(text);
  }
  steer(): boolean {
    return false;
  }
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

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
  delete process.env.ORDODEV_DAEMON_START_TIMEOUT_MS;
  delete process.env.ORDODEV_DAEMON_SOCKET;
  delete process.env.PREFIX;
  delete process.env.TMPDIR;
  delete process.env.XDG_RUNTIME_DIR;
});

beforeEach(() => {
  runInkAppMock.mockReset();
  runInkAppMock.mockResolvedValue({ type: 'quit' });
});

async function harness(): Promise<DaemonHarness> {
  const h = await createDaemonHarness({ version: '0.15.1' });
  cleanups.push(h.cleanup);
  return h;
}

async function makeServices(
  h: DaemonHarness,
  overrides: Partial<CliServices> & { failMakeController?: boolean } = {},
): Promise<{ services: CliServices; out: () => string; err: () => string; controllers: LocalController[] }> {
  const ioState = { out: '', err: '' };
  const io: CliIO = {
    outLine: (text) => {
      ioState.out += `${text}\n`;
    },
    errLine: (text) => {
      ioState.err += `${text}\n`;
    },
    writeOut: (text) => {
      ioState.out += text;
    },
    writeErr: (text) => {
      ioState.err += text;
    },
  };
  const config = await resolveConfig(
    { home: h.home, apiBase: undefined, token: undefined, debug: false },
    h.paths,
  );
  const controllers: LocalController[] = [];
  const services: CliServices = {
    version: '0.15.1',
    paths: h.paths,
    cwd: h.dir,
    debug: false,
    config,
    io,
    credentials: new MemoryCredentialStore('test-token'),
    api: () => h.api,
    sessions: h.sessions,
    clock: h.clock,
    makeController: (options) => {
      if (overrides.failMakeController) throw new Error('local controller failed to start');
      const controller = new LocalController();
      controller.state = { ...controller.state, cwd: options.cwd };
      controllers.push(controller);
      return controller;
    },
    getConfig: async () => undefined,
    setConfig: async () => undefined,
    listConfig: async () => ({}),
    useDaemon: true,
    terminal: {
      isTTY: true,
      env: { TERM: 'xterm-256color' },
    },
    ...overrides,
  };
  return { services, out: () => ioState.out, err: () => ioState.err, controllers };
}

describe('daemon startup self-healing and Termux paths', () => {
  it('resolves short, valid Termux socket paths without relying on XDG_RUNTIME_DIR', () => {
    const previous = {
      PREFIX: process.env.PREFIX,
      TMPDIR: process.env.TMPDIR,
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
    };
    try {
      const paths = resolvePaths({ home: '/data/data/com.termux/files/home/.ordodev', apiBase: undefined, token: undefined, debug: false });
      process.env.PREFIX = '/data/data/com.termux/files/usr';
      process.env.TMPDIR = '/data/data/com.termux/files/usr/tmp';
      process.env.XDG_RUNTIME_DIR = '/nonexistent/very/long/and/invalid/android/runtime/directory/that/should/not/be/used';
      const resolved = resolveDaemonPaths(
        { home: paths.home, apiBase: undefined, token: undefined, debug: false },
        paths,
        'linux',
      );
      expect(resolved.socketPath).toBe(
        join('/data/data/com.termux/files/usr/tmp', `ordodev-${process.getuid?.() ?? 'user'}.sock`),
      );
      expect(resolved.socketPath.length).toBeLessThanOrEqual(103);
      expect(resolved.socketPath).not.toContain('XDG');
      expect(resolved.logFile).toBe(join(paths.home, 'daemon.log'));

      // Without TMPDIR, $PREFIX/tmp is used.
      delete process.env.TMPDIR;
      const prefixOnly = resolveDaemonPaths(
        { home: paths.home, apiBase: undefined, token: undefined, debug: false },
        paths,
        'linux',
      );
      expect(prefixOnly.socketPath).toBe(
        join('/data/data/com.termux/files/usr/tmp', `ordodev-${process.getuid?.() ?? 'user'}.sock`),
      );

      // Overlong home paths fall back to a short socket path.
      const longHome = `/data/data/com.termux/files/home/${'nested/'.repeat(12)}.ordodev`;
      const longPaths = resolvePaths({ home: longHome, apiBase: undefined, token: undefined, debug: false });
      process.env.TMPDIR = '/data/data/com.termux/files/usr/tmp';
      const shortened = resolveDaemonPaths(
        { home: longHome, apiBase: undefined, token: undefined, debug: false },
        longPaths,
        'linux',
      );
      expect(shortened.socketPath.length).toBeLessThanOrEqual(103);
      expect(resolved.logFile.length).toBeGreaterThan(0);
    } finally {
      for (const key of ['PREFIX', 'TMPDIR', 'XDG_RUNTIME_DIR'] as const) {
        const value = previous[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('adaptive timeout default is ~20s and can be overridden for slow phones', () => {
    expect(DEFAULT_START_TIMEOUT_MS).toBeGreaterThanOrEqual(15000);
    expect(resolveDaemonStartTimeoutMs({})).toBe(DEFAULT_START_TIMEOUT_MS);
    expect(resolveDaemonStartTimeoutMs({ ORDODEV_DAEMON_START_TIMEOUT_MS: '9000' })).toBe(9000);
    expect(resolveDaemonStartTimeoutMs({ ORDODEV_DAEMON_START_TIMEOUT_MS: 'bogus' })).toBe(
      DEFAULT_START_TIMEOUT_MS,
    );
  });

  it('cleans stale socket/pid and retries exactly once when the spawned daemon exits immediately', async () => {
    const h = await harness();
    await fsp.writeFile(h.daemonPaths.socketPath, 'stale-socket');
    await fsp.writeFile(
      h.daemonPaths.pidFile,
      JSON.stringify({ pid: 999999 }) + '\n',
    ).catch(async () => {
      await fsp.mkdir(h.paths.home, { recursive: true });
      await fsp.writeFile(h.daemonPaths.pidFile, '999999\n');
    });
    await fsp.writeFile(join(h.paths.home, 'daemon.log'), '');
    let spawns = 0;
    let server: DaemonServer | undefined;
    const client = await ensureDaemon({
      socketPath: h.daemonPaths.socketPath,
      lockFile: h.daemonPaths.lockFile,
      pidFile: h.daemonPaths.pidFile,
      logFile: join(h.paths.home, 'daemon.log'),
      clientVersion: '0.15.1',
      timeoutMs: 3000,
      pollMs: 10,
      spawnDaemon: () => {
        spawns += 1;
        if (spawns === 1) {
          const child = new FakeChild();
          setTimeout(() => child.emitExit(1), 10);
          return child as unknown as ReturnType<typeof spawnDetachedDaemon>;
        }
        const started = new FakeChild();
        void DaemonServer.start(
          // start the prepared core under the new version
          h.core,
        ).then((srv) => {
          server = srv;
        });
        return started as unknown as ReturnType<typeof spawnDetachedDaemon>;
      },
    });
    cleanups.push(async () => {
      client.close();
      await server?.close().catch(() => undefined);
    });
    const hello = await client.request<HelloResult>('hello', { version: '0.15.1' });
    expect(hello.version).toBe('0.15.1');
    expect(spawns).toBe(2);
    // Stale pid file was cleaned before the successful retry (server rewrites its own pid).
    const pidRaw = await fsp.readFile(h.daemonPaths.pidFile, 'utf8').catch(() => '');
    expect(pidRaw.trim()).not.toBe('999999');
  });

  it('slow start at 8s succeeds with progress frames', async () => {
    const h = await harness();
    let simulated = 0;
    let spawns = 0;
    let server: DaemonServer | undefined;
    const progress: Array<{ phase: string; elapsedMs: number; message: string }> = [];
    const client = await ensureDaemon({
      socketPath: h.daemonPaths.socketPath,
      lockFile: h.daemonPaths.lockFile,
      clientVersion: '0.15.1',
      timeoutMs: 20000,
      pollMs: 250,
      now: () => simulated,
      sleep: async (ms) => {
        simulated += ms;
        if (spawns === 1 && !server && simulated >= 8000) {
          server = await DaemonServer.start(h.core);
        }
      },
      spawnDaemon: () => {
        spawns += 1;
        return undefined;
      },
      onProgress: (info) => progress.push({ phase: info.phase, elapsedMs: info.elapsedMs, message: info.message }),
    });
    cleanups.push(async () => {
      client.close();
      await server?.close().catch(() => undefined);
    });
    const hello = await client.request<HelloResult>('hello');
    expect(hello.version).toBe('0.15.1');
    expect(spawns).toBe(1);
    const waiting = progress.filter((item) => item.phase === 'waiting');
    expect(waiting.length).toBeGreaterThanOrEqual(7);
    expect(waiting.some((item) => item.message.includes('Waiting for the OrdoDev daemon'))).toBe(true);
    expect(progress.every((item) => !item.message.includes('Starting OrdoDev'))).toBe(true);
    expect(progress.some((item) => item.phase === 'starting')).toBe(true);
    expect(progress.some((item) => item.phase === 'ready')).toBe(true);
  });

  it('includes the daemon log tail in the error when both daemon start and local fallback fail', async () => {
    const h = await harness();
    const logFile = join(h.paths.home, 'daemon.log');
    await fsp.writeFile(logFile, `earlier line\nFATAL_TERMUX_TAIL_MARKER\n`);
    expect(readDaemonLogTail(logFile)).toContain('FATAL_TERMUX_TAIL_MARKER');
    process.env.ORDODEV_DAEMON_SOCKET = join(h.dir, 'termux.sock');
    const ctx = await makeServices(h, { failMakeController: true });
    ctx.services.spawnDaemon = () => {
      const child = new FakeChild();
      setTimeout(() => child.emitExit(1), 5);
      return child as unknown as ReturnType<typeof spawnDetachedDaemon>;
    };
    // Write the expected log file for this service home.
    await fsp.writeFile(join(h.paths.home, 'daemon.log'), `earlier line\nFATAL_TERMUX_TAIL_MARKER\n`);
    const code = await startDaemonInteractive(ctx.services, {
      cwd: h.dir,
      timeoutMs: 300,
      token: 'test-token',
    });
    expect(code).toBe(1);
    const err = ctx.err();
    expect(err).toContain('OrdoDev daemon unavailable');
    expect(err).toContain('FATAL_TERMUX_TAIL_MARKER');
    expect(err).toContain('local controller failed to start');
    expect(runInkAppMock).not.toHaveBeenCalled();
  });

  it('falls back automatically to local TUI mode when the daemon never becomes ready', async () => {
    const h = await harness();
    process.env.ORDODEV_DAEMON_SOCKET = join(h.dir, 'never-ready.sock');
    const ctx = await makeServices(h);
    let spawns = 0;
    ctx.services.spawnDaemon = () => {
      spawns += 1;
      // A child that never exits and never listens on the socket.
      return new FakeChild() as unknown as ReturnType<typeof spawnDetachedDaemon>;
    };
    runInkAppMock.mockImplementation(async (controller: AgentController) => {
      await controller.submit('hello from local fallback');
      return { type: 'quit' };
    });
    const code = await startDaemonInteractive(ctx.services, {
      cwd: h.dir,
      timeoutMs: 160,
      token: 'test-token',
      showBanner: false,
    });
    expect(code).toBe(0);
    expect(spawns).toBe(1);
    expect(ctx.err()).not.toContain('Starting OrdoDev');
    expect(ctx.err()).toContain('continuing in local mode');
    expect(ctx.controllers).toHaveLength(1);
    expect(ctx.controllers[0]!.submitted).toEqual(['hello from local fallback']);
    expect(runInkAppMock).toHaveBeenCalledTimes(1);
    expect(runInkAppMock.mock.calls[0]![1].showBanner).toBe(false);
  });
});
