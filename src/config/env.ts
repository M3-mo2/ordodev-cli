/** The single place in the codebase that reads ORDODEV_* environment variables. */

export interface RawEnv {
  home: string | undefined;
  apiBase: string | undefined;
  token: string | undefined;
  debug: boolean;
  theme?: string;
  maxToolRounds?: number;
  daemonSocket?: string;
  noDaemon?: boolean;
  maxSessions?: number;
  keepSessions?: boolean;
  noUpdateCheck?: boolean;
  renderer?: string;
  tlsPins?: string[];
}

export function readEnv(): RawEnv {
  return {
    home: process.env.ORDODEV_HOME?.trim() || undefined,
    apiBase: process.env.ORDODEV_API_BASE?.trim() || undefined,
    token: process.env.ORDODEV_TOKEN?.trim() || undefined,
    debug: process.env.ORDODEV_DEBUG === '1' || process.env.ORDODEV_DEBUG === 'true',
    theme: process.env.ORDODEV_THEME?.trim() || undefined,
    maxToolRounds: parseNonNegativeInt(process.env.ORDODEV_MAX_TOOL_ROUNDS),
    daemonSocket: process.env.ORDODEV_DAEMON_SOCKET?.trim() || undefined,
    noDaemon: process.env.ORDODEV_NO_DAEMON === '1' || process.env.ORDODEV_NO_DAEMON === 'true',
    maxSessions: parsePositiveInt(process.env.ORDODEV_MAX_SESSIONS),
    keepSessions:
      process.env.ORDODEV_KEEP_SESSIONS === '1' || process.env.ORDODEV_KEEP_SESSIONS === 'true',
    noUpdateCheck:
      process.env.ORDODEV_NO_UPDATE_CHECK === '1' || process.env.ORDODEV_NO_UPDATE_CHECK === 'true',
    renderer: process.env.ORDODEV_RENDERER?.trim() || undefined,
    tlsPins: parseList(process.env.ORDODEV_TLS_PINS),
  };
}

function parseNonNegativeInt(value: string | undefined): number {
  if (!value) return 0;
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function parseList(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function parsePositiveInt(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}
