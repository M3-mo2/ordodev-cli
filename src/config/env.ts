/** The single place in the codebase that reads ORDODEV_* environment variables. */

export interface RawEnv {
  home: string | undefined;
  apiBase: string | undefined;
  token: string | undefined;
  debug: boolean;
  theme?: string;
  maxToolRounds?: number;
}

export function readEnv(): RawEnv {
  return {
    home: process.env.ORDODEV_HOME?.trim() || undefined,
    apiBase: process.env.ORDODEV_API_BASE?.trim() || undefined,
    token: process.env.ORDODEV_TOKEN?.trim() || undefined,
    debug: process.env.ORDODEV_DEBUG === '1' || process.env.ORDODEV_DEBUG === 'true',
    theme: process.env.ORDODEV_THEME?.trim() || undefined,
    maxToolRounds: parseNonNegativeInt(process.env.ORDODEV_MAX_TOOL_ROUNDS),
  };
}

function parseNonNegativeInt(value: string | undefined): number {
  if (!value) return 0;
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}
