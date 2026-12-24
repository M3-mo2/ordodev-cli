/**
 * Daily non-blocking update notice. Reads/updates ~/.ordodev/update-check.json,
 * compares the CLI version with npm `ordodev` dist-tags.latest in the
 * background (~3 s timeout), and returns a single line for interactive TTYs.
 */

import { promises as fsp } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FetchLike } from '../server/httpApiClient.js';

export const UPDATE_CHECK_TTL_MS = 24 * 60 * 60 * 1000;
export const UPDATE_CHECK_TIMEOUT_MS = 3000;
export const NPM_PACKAGE_URL = 'https://registry.npmjs.org/ordodev';

export interface UpdateCheckOptions {
  currentVersion: string;
  home: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: FetchLike;
  now?: () => Date;
  timeoutMs?: number;
  cacheFile?: string;
  isTTY?: boolean;
  oneShot?: boolean;
}

export interface UpdateCache {
  checkedAt: number;
  latestVersion?: string;
}

export function resolveUpdateCacheFile(home: string): string {
  return join(home, 'update-check.json');
}

export function shouldCheckForUpdates(
  options: Pick<UpdateCheckOptions, 'env' | 'isTTY' | 'oneShot'>,
): boolean {
  if (options.oneShot === true) return false;
  if (options.isTTY !== true) return false;
  const env = options.env ?? process.env;
  const disabled = (env.ORDODEV_NO_UPDATE_CHECK ?? '').trim().toLowerCase();
  if (disabled === '1' || disabled === 'true') return false;
  return true;
}

export function parseVersion(version: string): {
  major: number;
  minor: number;
  patch: number;
  prerelease: string;
} | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version.trim());
  if (!match) return null;
  return {
    major: Number.parseInt(match[1]!, 10),
    minor: Number.parseInt(match[2]!, 10),
    patch: Number.parseInt(match[3]!, 10),
    prerelease: match[4] ?? '',
  };
}

export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return 0;
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  if (left.patch !== right.patch) return left.patch - right.patch;
  if (left.prerelease === right.prerelease) return 0;
  if (left.prerelease === '') return 1;
  if (right.prerelease === '') return -1;
  return left.prerelease < right.prerelease ? -1 : 1;
}

export function isNewerVersion(latest: string, current: string): boolean {
  if (!parseVersion(latest) || !parseVersion(current)) return false;
  return compareVersions(latest, current) > 0;
}

export function formatUpdateNotice(currentVersion: string, latestVersion: string): string | null {
  if (!isNewerVersion(latestVersion, currentVersion)) return null;
  return `Update available ${currentVersion} → ${latestVersion} · npm i -g ordodev@latest`;
}

export async function readUpdateCache(cacheFile: string): Promise<UpdateCache | null> {
  try {
    const raw = await fsp.readFile(cacheFile, 'utf8');
    const parsed = JSON.parse(raw) as {
      checkedAt?: unknown;
      latestVersion?: unknown;
      lastChecked?: unknown;
      latest?: unknown;
    };
    if (parsed === null || typeof parsed !== 'object') return null;
    const checkedAt =
      typeof parsed.checkedAt === 'number' && Number.isFinite(parsed.checkedAt)
        ? parsed.checkedAt
        : typeof parsed.lastChecked === 'number' && Number.isFinite(parsed.lastChecked)
          ? parsed.lastChecked
          : typeof parsed.lastChecked === 'string'
            ? Date.parse(parsed.lastChecked)
            : Number.NaN;
    if (!Number.isFinite(checkedAt)) return null;
    const latestRaw = parsed.latestVersion ?? parsed.latest;
    const latestVersion =
      typeof latestRaw === 'string' && parseVersion(latestRaw) ? latestRaw : undefined;
    return { checkedAt, ...(latestVersion ? { latestVersion } : {}) };
  } catch {
    return null;
  }
}

export async function writeUpdateCache(cacheFile: string, cache: UpdateCache): Promise<void> {
  try {
    await fsp.mkdir(dirname(cacheFile), { recursive: true, mode: 0o700 });
    const temp = `${cacheFile}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await fsp.writeFile(temp, `${JSON.stringify(cache, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    await fsp.rename(temp, cacheFile);
    try {
      await fsp.chmod(cacheFile, 0o600);
    } catch {
      // Best effort.
    }
  } catch {
    // Cache writes are best effort; never break startup.
  }
}

function extractLatest(body: unknown): string | null {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
  const record = body as {
    'dist-tags'?: { latest?: unknown };
    version?: unknown;
  };
  const fromTags = record['dist-tags']?.latest;
  const candidate = typeof fromTags === 'string' ? fromTags : typeof record.version === 'string' ? record.version : null;
  if (!candidate || !parseVersion(candidate)) return null;
  return candidate;
}

export async function checkForUpdate(options: UpdateCheckOptions): Promise<string | null> {
  if (!shouldCheckForUpdates(options)) return null;
  const { currentVersion, home } = options;
  const env = options.env ?? process.env;
  const nowMs = (options.now ?? (() => new Date()))().getTime();
  const cacheFile = options.cacheFile ?? resolveUpdateCacheFile(home);

  const cached = await readUpdateCache(cacheFile);
  if (cached) {
    const age = nowMs - cached.checkedAt;
    if (age >= 0 && age < UPDATE_CHECK_TTL_MS) {
      return cached.latestVersion ? formatUpdateNotice(currentVersion, cached.latestVersion) : null;
    }
  }

  const fetchImpl = options.fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init));
  const timeoutMs = Math.max(50, options.timeoutMs ?? UPDATE_CHECK_TIMEOUT_MS);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const response = await fetchImpl(NPM_PACKAGE_URL, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) {
      try {
        await response.body?.cancel();
      } catch {
        // Ignore body cleanup failures.
      }
      await writeUpdateCache(cacheFile, { checkedAt: nowMs });
      return null;
    }
    const body: unknown = await response.json();
    const latest = extractLatest(body);
    if (!latest) {
      await writeUpdateCache(cacheFile, { checkedAt: nowMs });
      return null;
    }
    await writeUpdateCache(cacheFile, { checkedAt: nowMs, latestVersion: latest });
    return formatUpdateNotice(currentVersion, latest);
  } catch {
    await writeUpdateCache(cacheFile, { checkedAt: nowMs });
    return null;
  } finally {
    clearTimeout(timer);
    void env;
  }
}

/**
 * Returns a lazily-started checker suitable for the interactive UI. It never
 * throws and resolves to null when checks are disabled, cached-negative, or
 * offline. Calling the returned function does not block the caller.
 */
export function createUpdateChecker(
  options: UpdateCheckOptions,
): () => Promise<string | null> {
  if (!shouldCheckForUpdates(options)) return () => Promise.resolve(null);
  let pending: Promise<string | null> | null = null;
  return () => {
    if (!pending) {
      pending = checkForUpdate(options).catch(() => null);
    }
    return pending;
  };
}
