/** Resolves all on-disk locations for OrdoDev state under ~/.ordodev or ORDODEV_HOME. */

import { homedir, userInfo } from 'node:os';
import { resolve, join } from 'node:path';
import { readEnv } from './env.js';

export interface AppPaths {
  home: string;
  configFile: string;
  credentialsFile: string;
  sessionsDir: string;
  deviceKeyFile: string;
  historyFile: string;
}

export function resolvePaths(env = readEnv()): AppPaths {
  const home = env.home ? resolve(env.home) : join(homedir(), '.ordodev');
  return {
    home,
    configFile: join(home, 'config.json'),
    credentialsFile: join(home, 'credentials.json'),
    sessionsDir: join(home, 'sessions'),
    deviceKeyFile: join(home, 'device.key'),
    historyFile: join(home, 'history.json'),
  };
}

export interface DaemonPaths {
  socketPath: string;
  pidFile: string;
  versionFile: string;
  stateFile: string;
  lockFile: string;
  daemonFile: string;
  logFile: string;
}

/** Conservative Unix domain socket path budget (Linux sun_path is 108 bytes incl. NUL). */
export const MAX_UNIX_SOCKET_PATH = 103;

export function isTermuxEnv(env: NodeJS.ProcessEnv): boolean {
  const prefix = env.PREFIX?.trim() ?? '';
  const tmpdir = env.TMPDIR?.trim() ?? '';
  const home = env.HOME?.trim() ?? '';
  return (
    /com\.termux/iu.test(prefix) ||
    /com\.termux/iu.test(tmpdir) ||
    /com\.termux/iu.test(home) ||
    /termux/iu.test(prefix) ||
    /termux/iu.test(tmpdir)
  );
}

function unixSocketPathCandidates(
  home: string,
  processEnv: NodeJS.ProcessEnv,
): string[] {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'user';
  const name = `ordodev-${uid}.sock`;
  const candidates: string[] = [];
  const termux = isTermuxEnv(processEnv);
  if (termux) {
    const tmpdir = processEnv.TMPDIR?.trim();
    const prefix = processEnv.PREFIX?.trim();
    if (tmpdir) candidates.push(join(tmpdir, name));
    if (prefix) candidates.push(join(prefix, 'tmp', name));
    candidates.push(join(home, 'daemon.sock'));
  } else {
    const runtime = processEnv.XDG_RUNTIME_DIR?.trim();
    if (runtime) candidates.push(join(runtime, name));
    candidates.push(join(home, 'daemon.sock'));
    const tmpdir = processEnv.TMPDIR?.trim();
    if (tmpdir) candidates.push(join(tmpdir, name));
  }
  candidates.push(join('/tmp', name));
  return candidates;
}

export function resolveDaemonPaths(
  env = readEnv(),
  appPaths: AppPaths = resolvePaths(env),
  platform: NodeJS.Platform = process.platform,
  processEnv: NodeJS.ProcessEnv = process.env,
): DaemonPaths {
  const home = appPaths.home;
  const extraEnv = env as unknown as Record<string, string | undefined>;
  const mergedEnv: NodeJS.ProcessEnv = {
    ...processEnv,
    ...(extraEnv.PREFIX ?? extraEnv.prefix ? { PREFIX: extraEnv.PREFIX ?? extraEnv.prefix } : {}),
    ...(extraEnv.TMPDIR ?? extraEnv.tmpdir ? { TMPDIR: extraEnv.TMPDIR ?? extraEnv.tmpdir } : {}),
    ...(extraEnv.XDG_RUNTIME_DIR ?? extraEnv.xdgRuntimeDir
      ? { XDG_RUNTIME_DIR: extraEnv.XDG_RUNTIME_DIR ?? extraEnv.xdgRuntimeDir }
      : {}),
  };
  let socketPath: string;
  if (env.daemonSocket) {
    socketPath = env.daemonSocket;
  } else if (platform === 'win32') {
    const username = safeUsername();
    socketPath = `\\\\.\\pipe\\ordodev-${username}`;
  } else {
    const candidates = unixSocketPathCandidates(home, mergedEnv);
    const fits = candidates.find((candidate) => candidate.length <= MAX_UNIX_SOCKET_PATH);
    const fallbackName = `ordodev-${typeof process.getuid === 'function' ? process.getuid() : 'u'}.sock`;
    socketPath = fits ?? join(home, fallbackName);
    if (socketPath.length > MAX_UNIX_SOCKET_PATH) {
      // Last resort: a very short relative-looking path is invalid, so use a symlink-free short dir.
      socketPath = `/tmp/od-${typeof process.getuid === 'function' ? process.getuid() : 'u'}.sock`;
    }
  }
  return {
    socketPath,
    pidFile: join(home, 'daemon.pid'),
    versionFile: join(home, 'daemon.version'),
    stateFile: join(home, 'daemon-state.json'),
    lockFile: join(home, 'daemon.lock'),
    daemonFile: join(home, 'daemon.json'),
    logFile: join(home, 'daemon.log'),
  };
}

function safeUsername(): string {
  try {
    const name = userInfo().username;
    if (name) return name.replace(/[^A-Za-z0-9._-]/g, '_');
  } catch {
    // Fall through.
  }
  return process.env.USERNAME?.replace(/[^A-Za-z0-9._-]/g, '_') || 'user';
}
