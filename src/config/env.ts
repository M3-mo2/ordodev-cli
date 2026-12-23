/** The single place in the codebase that reads ORDODEV_* environment variables. */

export interface RawEnv {
  home: string | undefined;
  apiBase: string | undefined;
  token: string | undefined;
  debug: boolean;
  theme?: string;
}

export function readEnv(): RawEnv {
  return {
    home: process.env.ORDODEV_HOME?.trim() || undefined,
    apiBase: process.env.ORDODEV_API_BASE?.trim() || undefined,
    token: process.env.ORDODEV_TOKEN?.trim() || undefined,
    debug: process.env.ORDODEV_DEBUG === '1' || process.env.ORDODEV_DEBUG === 'true',
    theme: process.env.ORDODEV_THEME?.trim() || undefined,
  };
}
