/**
 * Best-effort reset of Ink's cached static output when the screen is cleared
 * (/new or width resize). Uses Ink's internal instance registry when resolvable;
 * safe no-op if Ink internals are unavailable.
 */

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

type InkInstanceLike = { fullStaticOutput?: string; lastOutput?: string };
let instances: WeakMap<object, InkInstanceLike> | null = null;
let loading: Promise<void> | null = null;

export function preloadInkInstances(): Promise<void> {
  if (instances) return Promise.resolve();
  if (!loading) {
    loading = (async () => {
      try {
        const require = createRequire(import.meta.url);
        const entry = require.resolve('ink');
        const instancesPath = join(dirname(entry), 'instances.js');
        const mod = (await import(pathToFileURL(instancesPath).href)) as {
          default?: WeakMap<object, InkInstanceLike>;
        };
        if (mod.default) instances = mod.default;
      } catch {
        instances = null;
      }
    })();
  }
  return loading;
}

export function resetInkStaticOutput(stdout: unknown): void {
  if (!instances || !stdout || typeof stdout !== 'object') return;
  const instance = instances.get(stdout as object);
  if (!instance) return;
  try {
    if ('fullStaticOutput' in instance) instance.fullStaticOutput = '';
    if ('lastOutput' in instance) instance.lastOutput = '';
  } catch {
    // Ignore internal layout differences across Ink versions.
  }
}

void preloadInkInstances();
