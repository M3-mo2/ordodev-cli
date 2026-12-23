/** Lightweight terminal capability detection (no UI/React imports). */

export interface StickySupportInput {
  env?: NodeJS.ProcessEnv;
  isTTY?: boolean;
  platform?: NodeJS.Platform;
  term?: string;
}

/** Decide whether the scroll-region sticky footer is safe to use on this terminal. */
export function resolveStickyFooter(input: StickySupportInput = {}): boolean {
  const env = input.env ?? process.env;
  const isTTY = input.isTTY ?? Boolean(process.stdout.isTTY);
  const platform = input.platform ?? process.platform;
  const term = (input.term ?? env.TERM ?? '').toLowerCase();
  const toggle = (env.ORDODEV_STICKY ?? '').trim().toLowerCase();
  if (toggle === '0' || toggle === 'false' || toggle === 'off') return false;
  if (toggle === '1' || toggle === 'true' || toggle === 'on') return isTTY;
  if (!isTTY) return false;
  if (env.CI === '1' || env.CI === 'true') return false;
  if (term === 'dumb' || term === 'unknown' || term === '') return false;
  if (platform === 'win32' && !env.WT_SESSION) return false;
  return true;
}
