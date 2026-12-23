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
}

export function resolveDaemonPaths(
  env = readEnv(),
  appPaths: AppPaths = resolvePaths(env),
  platform: NodeJS.Platform = process.platform,
): DaemonPaths {
  const home = appPaths.home;
  let socketPath: string;
  if (env.daemonSocket) {
    socketPath = env.daemonSocket;
  } else if (platform === 'win32') {
    const username = safeUsername();
    socketPath = `\\\\.\\pipe\\ordodev-${username}`;
  } else {
    const runtime = process.env.XDG_RUNTIME_DIR?.trim();
    const uid = typeof process.getuid === 'function' ? process.getuid() : 'user';
    socketPath = runtime ? join(runtime, `ordodev-${uid}.sock`) : join(home, 'daemon.sock');
  }
  return {
    socketPath,
    pidFile: join(home, 'daemon.pid'),
    versionFile: join(home, 'daemon.version'),
    stateFile: join(home, 'daemon-state.json'),
    lockFile: join(home, 'daemon.lock'),
    daemonFile: join(home, 'daemon.json'),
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
