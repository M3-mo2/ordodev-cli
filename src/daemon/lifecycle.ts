/** Daemon process lifecycle: detached spawn, race-safe lazy start, PID/lock cleanup, handshake. */

import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, statSync, promises as fsp } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DaemonClient, type DaemonClientLike } from './client.js';
import {
  DaemonRpcError,
  type HelloResult,
  type LiveSessionSummary,
} from './protocol.js';

export interface DaemonStartProgress {
  phase: 'connecting' | 'starting' | 'waiting' | 'retrying' | 'ready';
  elapsedMs: number;
  attempt: number;
  maxAttempts: number;
  timeoutMs: number;
  message: string;
}

export interface EnsureDaemonOptions {
  socketPath: string;
  lockFile: string;
  clientVersion: string;
  spawnDaemon: () => void | ChildProcess;
  connect?: (socketPath: string) => Promise<DaemonClient>;
  isProcessAlive?: (pid: number) => boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
  pollMs?: number;
  platform?: NodeJS.Platform;
  pidFile?: string;
  logFile?: string;
  maxSpawnAttempts?: number;
  onProgress?: (progress: DaemonStartProgress) => void;
}

export interface LockHandle {
  lockFile: string;
  pid: number;
  token: string;
  release: () => Promise<void>;
}

export const DEFAULT_START_TIMEOUT_MS = 20000;
export const DEFAULT_POLL_MS = 50;
export const DEFAULT_SPAWN_ATTEMPTS = 2;
export const DAEMON_START_MESSAGE = 'Starting OrdoDev…';
export const MAX_DAEMON_LOG_TAIL_BYTES = 4000;

export function resolveDaemonStartTimeoutMs(
  env: NodeJS.ProcessEnv = process.env,
  fallback: number = DEFAULT_START_TIMEOUT_MS,
): number {
  const raw = env.ORDODEV_DAEMON_START_TIMEOUT_MS?.trim();
  if (raw) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed > 0) return Math.max(500, parsed);
  }
  return fallback;
}

export function defaultDaemonLogFile(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.ORDODEV_HOME?.trim() || join(homedir(), '.ordodev');
  return join(home, 'daemon.log');
}

export function readDaemonLogTail(logFile?: string, maxBytes = MAX_DAEMON_LOG_TAIL_BYTES): string {
  const file = logFile ?? defaultDaemonLogFile();
  try {
    const stats = statSync(file);
    if (!stats.isFile() || stats.size === 0) return '';
    const start = Math.max(0, stats.size - maxBytes);
    const buffer = readFileSync(file);
    const slice = buffer.subarray(start);
    const text = slice.toString('utf8').trim();
    if (text === '') return '';
    // Drop a possibly partial first line when we started mid-file.
    if (start > 0 && text.includes('\n')) {
      const lines = text.split('\n');
      lines.shift();
      return lines.join('\n').trim();
    }
    return text;
  } catch {
    return '';
  }
}

function daemonFailureMessage(
  base: string,
  logFile?: string,
): string {
  const file = logFile ?? defaultDaemonLogFile();
  const tail = readDaemonLogTail(file);
  if (!tail) return base;
  return `${base}\nDaemon log (${file}):\n${tail}`;
}

export async function cleanupStalePidFile(
  pidFile: string,
  alive: (pid: number) => boolean = isProcessAlive,
  killAlive = false,
): Promise<boolean> {
  let raw: string;
  try {
    raw = await fsp.readFile(pidFile, 'utf8');
  } catch {
    return false;
  }
  const pid = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(pid) || pid <= 0) {
    await fsp.unlink(pidFile).catch(() => undefined);
    return true;
  }
  if (alive(pid)) {
    if (killAlive && pid !== process.pid) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // Best effort; process may have exited between the liveness check and kill.
      }
    }
    return false;
  }
  await fsp.unlink(pidFile).catch(() => undefined);
  return true;
}

async function cleanupDaemonArtifacts(options: {
  socketPath: string;
  pidFile?: string;
  alive: (pid: number) => boolean;
  platform?: NodeJS.Platform;
  killPid: boolean;
}): Promise<void> {
  if (options.pidFile) {
    await cleanupStalePidFile(options.pidFile, options.alive, options.killPid);
  }
  await cleanupStaleSocket(options.socketPath, options.platform);
}

export async function connectDaemonClient(
  socketPath: string,
  options: { autoReconnect?: boolean; requestTimeoutMs?: number } = {},
): Promise<DaemonClient> {
  return DaemonClient.connect(socketPath, options);
}

export async function tryConnectDaemon(
  socketPath: string,
  options: { autoReconnect?: boolean; requestTimeoutMs?: number } = {},
): Promise<DaemonClient | null> {
  try {
    const client = await DaemonClient.connect(socketPath, {
      autoReconnect: options.autoReconnect ?? false,
      requestTimeoutMs: options.requestTimeoutMs ?? 3000,
    });
    return client;
  } catch {
    return null;
  }
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'EPERM';
  }
}

export async function acquireDaemonLock(lockFile: string): Promise<LockHandle | null> {
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await fsp.mkdir(dirname(lockFile), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await fsp.open(lockFile, 'wx', 0o600);
      try {
        await handle.writeFile(
          JSON.stringify({ pid: process.pid, token, createdAt: new Date().toISOString() }),
          'utf8',
        );
      } finally {
        await handle.close();
      }
      return {
        lockFile,
        pid: process.pid,
        token,
        release: async () => {
          try {
            const raw = await fsp.readFile(lockFile, 'utf8');
            const parsed = JSON.parse(raw) as { token?: string };
            if (parsed.token === token) await fsp.unlink(lockFile).catch(() => undefined);
          } catch {
            // Already removed or corrupt.
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const stale = await readLockInfo(lockFile);
      if (stale.state === 'stale') {
        await fsp.unlink(lockFile).catch(() => undefined);
        continue;
      }
      return null;
    }
  }
  return null;
}

export async function readLockInfo(
  lockFile: string,
): Promise<{ state: 'missing' | 'live' | 'stale'; pid?: number }> {
  let raw: string;
  let stat;
  try {
    raw = await fsp.readFile(lockFile, 'utf8');
    stat = await fsp.stat(lockFile);
  } catch {
    return { state: 'missing' };
  }
  if (raw.trim() === '') {
    return Date.now() - stat.mtimeMs < 2000 ? { state: 'live' } : { state: 'stale' };
  }
  try {
    const parsed = JSON.parse(raw) as { pid?: unknown };
    const pid = typeof parsed.pid === 'number' ? parsed.pid : Number.NaN;
    if (!Number.isFinite(pid)) return { state: 'stale' };
    return isProcessAlive(pid) ? { state: 'live', pid } : { state: 'stale', pid };
  } catch {
    return Date.now() - stat.mtimeMs < 2000 ? { state: 'live' } : { state: 'stale' };
  }
}

export async function cleanupStaleSocket(
  socketPath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  if (platform === 'win32') return false;
  let exists = true;
  try {
    await fsp.lstat(socketPath);
  } catch {
    exists = false;
  }
  if (!exists) return false;
  const { isSocketAlive } = await import('./server.js');
  if (await isSocketAlive(socketPath, 150)) return false;
  try {
    await fsp.unlink(socketPath);
    return true;
  } catch {
    return false;
  }
}

export async function negotiateVersion(
  client: DaemonClient,
  hello: HelloResult,
  clientVersion: string,
): Promise<{ ok: true } | { ok: false; mismatch: true }> {
  if (hello.version === clientVersion) return { ok: true };
  return { ok: false, mismatch: true };
}

export function versionMismatchMessage(hello: HelloResult, clientVersion: string): string {
  if (hello.activeSessions > 0) {
    return `OrdoDev daemon ${hello.version} (pid ${hello.pid}) has ${hello.activeSessions} active session(s), but this CLI is ${clientVersion}. Finish or stop them, then run \`ordo daemon restart\` (this interrupts active sessions).`;
  }
  return `OrdoDev daemon ${hello.version} (pid ${hello.pid}) does not match CLI ${clientVersion}. Run \`ordo daemon restart\` to reload it.`;
}

export async function resolveVersionHandshake(options: {
  hello: HelloResult;
  clientVersion: string;
  stopDaemon: () => Promise<void>;
  restartAllowed?: boolean;
}): Promise<{ action: 'use' } | { action: 'restarted' }> {
  if (options.hello.version === options.clientVersion) return { action: 'use' };
  if (options.hello.activeSessions > 0) {
    throw new DaemonRpcError('version_mismatch', versionMismatchMessage(options.hello, options.clientVersion));
  }
  if (options.restartAllowed === false) {
    throw new DaemonRpcError('version_mismatch', versionMismatchMessage(options.hello, options.clientVersion));
  }
  await options.stopDaemon();
  return { action: 'restarted' };
}

export async function ensureDaemon(options: EnsureDaemonOptions): Promise<DaemonClient> {
  const timeoutMs = Math.max(1, options.timeoutMs ?? resolveDaemonStartTimeoutMs());
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const now = options.now ?? (() => Date.now());
  const startTime = now();
  const deadline = startTime + timeoutMs;
  const maxSpawnAttempts = Math.max(1, Math.floor(options.maxSpawnAttempts ?? DEFAULT_SPAWN_ATTEMPTS));
  const connect =
    options.connect ?? ((socketPath: string) => DaemonClient.connect(socketPath, { autoReconnect: false }));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const alive = options.isProcessAlive ?? isProcessAlive;
  const logFile = options.logFile ?? defaultDaemonLogFile();
  let restartedForVersion = false;
  let lock: LockHandle | null = null;
  let attempt = 0;
  let lastExitDescription: string | null = null;
  let progressBucket = -1;
  let readyReported = false;

  const report = (phase: DaemonStartProgress['phase'], message: string, attemptNumber = attempt): void => {
    if (!options.onProgress) return;
    options.onProgress({
      phase,
      elapsedMs: Math.max(0, now() - startTime),
      attempt: Math.max(0, attemptNumber),
      maxAttempts: maxSpawnAttempts,
      timeoutMs,
      message,
    });
  };
  const reportWaiting = (): void => {
    const elapsed = Math.max(0, now() - startTime);
    const bucket = Math.floor(elapsed / 1000);
    if (bucket === progressBucket) return;
    progressBucket = bucket;
    report('waiting', `${DAEMON_START_MESSAGE} (${bucket}s)`, Math.max(1, attempt));
  };
  const unreachable = (detail?: string): DaemonRpcError => {
    const base =
      detail ??
      `The OrdoDev daemon did not start within ${timeoutMs}ms. Run \`ordo daemon status\` or start it manually with \`ordo daemon run\`.`;
    return new DaemonRpcError('daemon_unreachable', daemonFailureMessage(base, logFile));
  };

  report('connecting', 'Connecting to OrdoDev…', 0);

  try {
    for (;;) {
      const existing = await tryConnectConfigured(connect, options.socketPath);
      if (existing) {
        const negotiated = await negotiateExisting(existing, options, alive, sleep);
        if (negotiated) {
          if (!readyReported) {
            readyReported = true;
            report('ready', 'Connected to OrdoDev daemon.', Math.max(1, attempt));
          }
          return negotiated;
        }
        restartedForVersion = true;
        continue;
      }
      if (now() >= deadline) {
        throw unreachable(lastExitDescription ?? undefined);
      }
      if (lock) {
        await lock.release();
        lock = null;
      }
      lock = await acquireDaemonLockWithAlive(options.lockFile, alive);
      if (lock) {
        try {
          // Another starter may have finished while we acquired the lock.
          const raced = await tryConnectConfigured(connect, options.socketPath);
          if (raced) {
            const negotiated = await negotiateExisting(raced, options, alive, sleep);
            if (negotiated) {
              if (!readyReported) {
                readyReported = true;
                report('ready', 'Connected to OrdoDev daemon.', Math.max(1, attempt));
              }
              return negotiated;
            }
            restartedForVersion = true;
            continue;
          }
          let started: DaemonClient | null = null;
          while (attempt < maxSpawnAttempts && now() < deadline) {
            attempt += 1;
            await cleanupDaemonArtifacts({
              socketPath: options.socketPath,
              pidFile: options.pidFile,
              alive,
              platform: options.platform,
              killPid: attempt > 1,
            });
            if (attempt === 1) {
              report('starting', DAEMON_START_MESSAGE, attempt);
            } else {
              report(
                'retrying',
                `${DAEMON_START_MESSAGE} retry ${attempt}/${maxSpawnAttempts} after early exit…`,
                attempt,
              );
            }
            let childState: { exited: boolean; description: string } | null = null;
            try {
              const child = options.spawnDaemon();
              if (child && typeof child === 'object') {
                const state = { exited: false, description: '' };
                childState = state;
                const recordExit = (code: number | null, signal: NodeJS.Signals | null): void => {
                  state.exited = true;
                  state.description = `The OrdoDev daemon exited before becoming ready (code ${
                    code ?? 'null'
                  }${signal ? `, signal ${signal}` : ''}). Run \`ordo daemon status\` or start it manually with \`ordo daemon run\`.`;
                };
                if (typeof child.once === 'function') {
                  child.once('exit', recordExit);
                  child.once('error', (error: Error) => {
                    state.exited = true;
                    state.description = `The OrdoDev daemon failed to spawn: ${error.message}`;
                  });
                }
                const maybeExited = child as unknown as { exitCode?: number | null; signalCode?: NodeJS.Signals | null };
                if (maybeExited.exitCode !== undefined && maybeExited.exitCode !== null) {
                  recordExit(maybeExited.exitCode, maybeExited.signalCode ?? null);
                }
              }
            } catch (error) {
              childState = {
                exited: true,
                description: `The OrdoDev daemon could not be spawned: ${
                  error instanceof Error ? error.message : String(error)
                }`,
              };
            }

            let connected: DaemonClient | null = null;
            for (;;) {
              connected = await tryConnectConfigured(connect, options.socketPath);
              if (connected) break;
              if (childState?.exited) break;
              if (now() >= deadline) break;
              reportWaiting();
              await sleep(pollMs);
            }
            if (connected) {
              started = connected;
              break;
            }
            if (childState?.exited) {
              lastExitDescription = childState.description;
              if (attempt < maxSpawnAttempts && now() < deadline) {
                report(
                  'retrying',
                  `Daemon exited early; cleaning up stale socket/pid and retrying (attempt ${attempt + 1}/${maxSpawnAttempts})…`,
                  attempt + 1,
                );
                await sleep(Math.min(pollMs, 50));
                continue;
              }
              throw unreachable(childState.description);
            }
            if (now() >= deadline) {
              throw unreachable();
            }
          }
          if (!started) {
            throw unreachable(lastExitDescription ?? undefined);
          }
          const negotiated = await negotiateExisting(started, options, alive, sleep);
          if (negotiated) {
            if (!readyReported) {
              readyReported = true;
              report('ready', 'Connected to OrdoDev daemon.', Math.max(1, attempt));
            }
            return negotiated;
          }
          restartedForVersion = true;
          continue;
        } finally {
          if (lock) {
            await lock.release();
            lock = null;
          }
        }
      }
      // Another client holds the start lock; wait briefly for it to come up.
      const remaining = deadline - now();
      if (remaining <= 0) continue;
      const waited = await waitForSocket(
        connect,
        options.socketPath,
        Math.min(remaining, Math.max(pollMs * 10, 250)),
        pollMs,
        sleep,
      );
      if (waited) {
        const negotiated = await negotiateExisting(waited, options, alive, sleep);
        if (negotiated) {
          if (!readyReported) {
            readyReported = true;
            report('ready', 'Connected to OrdoDev daemon.', Math.max(1, attempt));
          }
          return negotiated;
        }
        restartedForVersion = true;
        continue;
      }
      const info = await readLockInfoWithAlive(options.lockFile, alive);
      if (info.state === 'stale') {
        await fsp.unlink(options.lockFile).catch(() => undefined);
      } else if (info.state === 'missing') {
        // Loop and try to acquire.
      }
      reportWaiting();
      await sleep(pollMs);
    }
  } finally {
    if (lock) await lock.release();
  }

  async function negotiateExisting(
    client: DaemonClient,
    opts: EnsureDaemonOptions,
    processAlive: (pid: number) => boolean,
    nap: (ms: number) => Promise<void>,
  ): Promise<DaemonClient | null> {
    let hello: HelloResult;
    try {
      hello = await client.request<HelloResult>('hello', { version: opts.clientVersion });
    } catch (error) {
      client.close();
      throw new DaemonRpcError(
        'daemon_unreachable',
        daemonFailureMessage(
          `The OrdoDev daemon at ${opts.socketPath} did not respond to the version handshake: ${
            error instanceof Error ? error.message : String(error)
          }`,
          logFile,
        ),
      );
    }
    if (hello.version === opts.clientVersion) return client;
    if (hello.activeSessions > 0) {
      client.close();
      throw new DaemonRpcError('version_mismatch', versionMismatchMessage(hello, opts.clientVersion));
    }
    if (restartedForVersion) {
      client.close();
      throw new DaemonRpcError('version_mismatch', versionMismatchMessage(hello, opts.clientVersion));
    }
    try {
      await client.request('shutdown');
    } catch {
      // Best effort; still destroy the socket so a new daemon can start.
    }
    client.close();
    await waitUntilSocketDown(connect, opts.socketPath, 2000, 25, nap);
    return null;
  }

  async function acquireDaemonLockWithAlive(
    lockFile: string,
    processAlive: (pid: number) => boolean,
  ): Promise<LockHandle | null> {
    const initial = await acquireDaemonLock(lockFile);
    if (initial) return initial;
    const info = await readLockInfoWithAlive(lockFile, processAlive);
    if (info.state === 'stale') {
      await fsp.unlink(lockFile).catch(() => undefined);
      return acquireDaemonLock(lockFile);
    }
    return null;
  }
}

async function readLockInfoWithAlive(
  lockFile: string,
  processAlive: (pid: number) => boolean,
): Promise<{ state: 'missing' | 'live' | 'stale'; pid?: number }> {
  const info = await readLockInfo(lockFile);
  if (info.state === 'missing') return info;
  if (info.pid !== undefined && !processAlive(info.pid)) return { state: 'stale', pid: info.pid };
  if (info.pid !== undefined && processAlive(info.pid)) return { state: 'live', pid: info.pid };
  return info;
}

async function tryConnectConfigured(
  connect: (socketPath: string) => Promise<DaemonClient>,
  socketPath: string,
): Promise<DaemonClient | null> {
  try {
    return await connect(socketPath);
  } catch {
    return null;
  }
}

async function waitForSocket(
  connect: (socketPath: string) => Promise<DaemonClient>,
  socketPath: string,
  timeoutMs: number,
  pollMs: number,
  sleep: (ms: number) => Promise<void>,
): Promise<DaemonClient | null> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  for (;;) {
    const client = await tryConnectConfigured(connect, socketPath);
    if (client) return client;
    if (Date.now() >= deadline) return null;
    await sleep(pollMs);
  }
}

async function waitUntilSocketDown(
  connect: (socketPath: string) => Promise<DaemonClient>,
  socketPath: string,
  timeoutMs: number,
  pollMs: number,
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const client = await tryConnectConfigured(connect, socketPath);
    if (!client) return;
    client.close();
    if (Date.now() >= deadline) return;
    await sleep(pollMs);
  }
}

export function daemonSpawnArgs(entry = process.argv[1] ?? '', platform: NodeJS.Platform = process.platform): string[] {
  void platform;
  if (/\.(?:ts|tsx|mts|cts)$/u.test(entry)) {
    return ['--experimental-strip-types', entry, 'daemon', 'run', '--foreground'];
  }
  return [entry, 'daemon', 'run', '--foreground'];
}

export function daemonSpawnOptions(
  platform: NodeJS.Platform = process.platform,
  logFd?: number,
): SpawnOptions {
  // On Windows Node maps detached+windowsHide to DETACHED_PROCESS with no
  // inherited console; on POSIX detached creates a new session (setsid) so the
  // daemon survives the TUI exiting and the shell closing.
  void platform;
  return {
    detached: true,
    stdio: logFd !== undefined ? ['ignore', logFd, logFd] : 'ignore',
    windowsHide: true,
    env: { ...process.env, ORDODEV_DAEMON_DETACHED: '1' },
  };
}

export interface SpawnDetachedDaemonOptions {
  logFile?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

export function spawnDetachedDaemon(
  entry = process.argv[1] ?? '',
  options: SpawnDetachedDaemonOptions = {},
): ChildProcess {
  const platform = options.platform ?? process.platform;
  const logFile = options.logFile ?? defaultDaemonLogFile(options.env ?? process.env);
  let logFd: number | undefined;
  try {
    mkdirSync(dirname(logFile), { recursive: true, mode: 0o700 });
    logFd = openSync(logFile, 'a', 0o600);
  } catch {
    logFd = undefined;
  }
  const spawnOptions = daemonSpawnOptions(platform, logFd);
  if (options.env) {
    spawnOptions.env = { ...options.env, ORDODEV_DAEMON_DETACHED: '1' };
  }
  let child: ChildProcess;
  try {
    child = spawn(process.execPath, daemonSpawnArgs(entry, platform), spawnOptions);
  } finally {
    if (logFd !== undefined) {
      try {
        closeSync(logFd);
      } catch {
        // Parent copy already handed to the child; ignore close errors.
      }
    }
  }
  child.unref();
  return child;
}

export interface DaemonStatusResult {
  pid: number;
  version: string;
  instanceId: string;
  startedAt: string;
  uptimeMs: number;
  maxSessions: number;
  liveSessions: number;
  activeSessions: number;
  sessionCount: number;
  sessions: LiveSessionSummary[];
  recoveredInterrupted: LiveSessionSummary[];
}

export async function getDaemonStatus(socketPath: string): Promise<DaemonStatusResult | null> {
  const client = await tryConnectDaemon(socketPath, { requestTimeoutMs: 2000 });
  if (!client) return null;
  try {
    return await client.request<DaemonStatusResult>('status');
  } finally {
    client.close();
  }
}

export async function stopDaemonProcess(
  socketPath: string,
): Promise<{ interrupted: LiveSessionSummary[] } | null> {
  const client = await tryConnectDaemon(socketPath, { requestTimeoutMs: 3000 });
  if (!client) return null;
  try {
    const result = await client.request<{ interrupted: LiveSessionSummary[] }>('shutdown');
    client.close();
    await waitForSocketClosed(socketPath, 2000);
    return result;
  } catch {
    client.close();
    return null;
  }
}

async function waitForSocketClosed(socketPath: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const client = await tryConnectDaemon(socketPath, { requestTimeoutMs: 300 });
    if (!client) return;
    client.close();
    if (Date.now() >= deadline) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
