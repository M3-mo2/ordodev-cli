/** Resolves all on-disk locations for OrdoDev state under ~/.ordodev or ORDODEV_HOME. */

import { homedir } from 'node:os';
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
