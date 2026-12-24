import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NPM_PACKAGE_URL,
  checkForUpdate,
  createUpdateChecker,
  formatUpdateNotice,
  isNewerVersion,
  resolveUpdateCacheFile,
  shouldCheckForUpdates,
} from '../src/cli/updateNotice.js';
import { makeTempDir } from './helpers/fakes.js';

function registryResponse(latest: string): Response {
  return new Response(JSON.stringify({ 'dist-tags': { latest } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('daily update notice', () => {
  let dir: string;
  let cleanup: () => Promise<void>;

  beforeEach(async () => {
    const temp = await makeTempDir('ordodev-update-');
    dir = temp.dir;
    cleanup = temp.cleanup;
  });

  afterEach(async () => {
    await cleanup();
  });

  it('compares versions and formats the single notice line', () => {
    expect(isNewerVersion('0.18.0', '0.17.0')).toBe(true);
    expect(isNewerVersion('0.17.0', '0.17.0')).toBe(false);
    expect(isNewerVersion('0.16.9', '0.17.0')).toBe(false);
    expect(formatUpdateNotice('0.16.0', '0.17.0')).toBe(
      'Update available 0.16.0 → 0.17.0 · npm i -g ordodev@latest',
    );
    expect(formatUpdateNotice('0.17.0', '0.17.0')).toBeNull();
  });

  it('fetches npm dist-tags.latest, caches for a day, and avoids a second network call', async () => {
    const now = new Date('2026-06-01T00:00:00.000Z');
    let calls = 0;
    const fetchImpl = vi.fn(async (url: string) => {
      calls += 1;
      expect(url).toBe(NPM_PACKAGE_URL);
      return registryResponse('0.18.0');
    });
    const notice = await checkForUpdate({
      currentVersion: '0.17.0',
      home: dir,
      isTTY: true,
      env: {},
      now: () => now,
      fetchImpl,
    });
    expect(notice).toBe('Update available 0.17.0 → 0.18.0 · npm i -g ordodev@latest');
    expect(calls).toBe(1);

    const cachePath = resolveUpdateCacheFile(dir);
    const cached = JSON.parse(await fsp.readFile(cachePath, 'utf8')) as {
      checkedAt: number;
      latestVersion: string;
    };
    expect(cached.latestVersion).toBe('0.18.0');
    const failing = vi.fn(async () => {
      throw new Error('should not be called');
    });
    const sameDay = await checkForUpdate({
      currentVersion: '0.17.0',
      home: dir,
      isTTY: true,
      env: {},
      now: () => new Date(now.getTime() + 23 * 60 * 60 * 1000),
      fetchImpl: failing,
    });
    expect(sameDay).toBe(notice);
    expect(failing).not.toHaveBeenCalled();

    const nextDay = await checkForUpdate({
      currentVersion: '0.17.0',
      home: dir,
      isTTY: true,
      env: {},
      now: () => new Date(now.getTime() + 25 * 60 * 60 * 1000),
      fetchImpl: failing,
    });
    expect(nextDay).toBeNull();
  });

  it('is silent on network failure and timeouts, and never throws', async () => {
    const failing = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    expect(
      await checkForUpdate({
        currentVersion: '0.17.0',
        home: dir,
        isTTY: true,
        env: {},
        fetchImpl: failing,
      }),
    ).toBeNull();

    const hanging = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    });
    const slowHome = join(dir, 'slow');
    const started = Date.now();
    expect(
      await checkForUpdate({
        currentVersion: '0.17.0',
        home: slowHome,
        isTTY: true,
        env: {},
        fetchImpl: hanging,
        timeoutMs: 30,
      }),
    ).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('skips non-TTY, one-shot, and ORDODEV_NO_UPDATE_CHECK runs', async () => {
    const fetchImpl = vi.fn(async () => registryResponse('9.9.9'));
    for (const options of [
      { isTTY: false, oneShot: false, env: {} },
      { isTTY: true, oneShot: true, env: {} },
      { isTTY: true, oneShot: false, env: { ORDODEV_NO_UPDATE_CHECK: '1' } },
    ]) {
      expect(shouldCheckForUpdates(options)).toBe(false);
      const result = await checkForUpdate({
        currentVersion: '0.17.0',
        home: join(dir, 'skipped'),
        fetchImpl,
        ...options,
      });
      expect(result).toBeNull();
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('creates a background-safe checker that resolves once and returns cached notice', async () => {
    const fetchImpl = vi.fn(async () => registryResponse('0.19.0'));
    const checker = createUpdateChecker({
      currentVersion: '0.17.0',
      home: dir,
      isTTY: true,
      env: {},
      fetchImpl,
    });
    const [first, second] = await Promise.all([checker(), checker()]);
    expect(first).toBe('Update available 0.17.0 → 0.19.0 · npm i -g ordodev@latest');
    expect(second).toBe(first);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
