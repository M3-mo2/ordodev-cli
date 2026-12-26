/** CLI glue: choose OpenTUI vs Ink, lazily load the built bundle, fall back silently to Ink. */

import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AgentController, SessionRecord } from '../core/types.js';
import type { CommandDispatcher } from '../cli/commands/types.js';
import type { HistoryStore } from '../cli/history.js';
import type { CliServices, CliTerminal } from '../cli/context.js';
import type { WelcomeReason } from './welcomeView.js';
import { WELCOME_CANCELLED } from './welcomeView.js';
import type { ThemeMode } from './theme.js';
import { detectTuiRuntime, type TuiRuntimeInfo } from './tuiSelect.js';
import type {
  DeviceLoginFailure,
  DeviceLoginSuccess,
} from '../cli/deviceLogin.js';

export type TuiOutcome = { type: 'quit' } | { type: 'resume'; record: SessionRecord };

export type OpenTuiWelcomeOutcome =
  | { status: 'approved'; result: DeviceLoginSuccess; successLine: string }
  | { status: 'cancelled' }
  | { status: 'failed'; failure?: DeviceLoginFailure; message?: string };

export interface OpenTuiAppOptions {
  controller: AgentController;
  dispatcher: CommandDispatcher;
  version: string;
  history?: HistoryStore;
  theme?: ThemeMode;
  showBanner?: boolean;
  updateCheck?: () => Promise<string | null>;
  env?: NodeJS.ProcessEnv;
  autoApprove?: boolean;
}

interface OpenTuiBundleModule {
  runOpenTuiApp(options: OpenTuiAppOptions): Promise<TuiOutcome>;
  runOpenTuiWelcome(options: {
    services: CliServices;
    reason: WelcomeReason;
    terminal?: CliTerminal;
  }): Promise<OpenTuiWelcomeOutcome>;
}

/** True only when the real process stdio is a TTY (fake test streams stay on Ink). */
export function cliIsInteractiveTty(services?: CliServices): boolean {
  const terminal = services?.terminal;
  if (terminal?.isTTY === false) return false;
  const stdin = terminal?.stdin ?? process.stdin;
  const stdout = terminal?.stdout ?? process.stdout;
  const streamTty = Boolean(
    (stdin as unknown as { isTTY?: boolean }).isTTY &&
      (stdout as unknown as { isTTY?: boolean }).isTTY,
  );
  return streamTty && Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

export async function resolveCliTuiRuntime(services: CliServices): Promise<TuiRuntimeInfo> {
  const env = services.terminal?.env ?? process.env;
  return detectTuiRuntime({
    env,
    isTTY: cliIsInteractiveTty(services),
    nodeVersion: process.versions.node ?? process.version,
    platform: process.platform,
  });
}

export function resolveOpenTuiBundlePath(): string | null {
  const override = process.env.ORDODEV_OPENTUI_BUNDLE?.trim();
  if (override && existsSync(override)) return resolve(override);
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, 'opentui', 'app.mjs'),
    join(here, '..', 'opentui', 'app.mjs'),
    join(here, '..', '..', 'dist', 'opentui', 'app.mjs'),
    join(here, '..', '..', '..', 'dist', 'opentui', 'app.mjs'),
  ];
  const argv1 = process.argv[1] ? dirname(resolve(process.argv[1])) : '';
  if (argv1) {
    candidates.push(join(argv1, 'opentui', 'app.mjs'));
    candidates.push(join(argv1, '..', 'dist', 'opentui', 'app.mjs'));
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

let bundlePromise: Promise<OpenTuiBundleModule> | null = null;

export async function loadOpenTuiBundle(): Promise<OpenTuiBundleModule> {
  if (!bundlePromise) {
    bundlePromise = (async () => {
      const path = resolveOpenTuiBundlePath();
      if (!path) {
        throw new Error('OpenTUI bundle not found (run `npm run build` to create dist/opentui/app.mjs)');
      }
      const mod = (await import(pathToFileURL(path).href)) as Partial<OpenTuiBundleModule>;
      if (typeof mod.runOpenTuiApp !== 'function' || typeof mod.runOpenTuiWelcome !== 'function') {
        throw new Error('OpenTUI bundle is missing runOpenTuiApp/runOpenTuiWelcome exports');
      }
      return mod as OpenTuiBundleModule;
    })().catch((error) => {
      bundlePromise = null;
      throw error;
    });
  }
  return bundlePromise;
}

function logFallback(services: CliServices, message: string, error?: unknown): void {
  const detail = error instanceof Error ? error.message : error !== undefined ? String(error) : '';
  services.logger?.debug(`${message}${detail ? `: ${detail}` : ''}`);
}

export async function maybeRunOpenTuiApp(
  services: CliServices,
  options: OpenTuiAppOptions,
): Promise<TuiOutcome | null> {
  const info = await resolveCliTuiRuntime(services);
  if (info.tui !== 'opentui') return null;
  try {
    const bundle = await loadOpenTuiBundle();
    return await bundle.runOpenTuiApp(options);
  } catch (error) {
    logFallback(services, 'OpenTUI failed to start; falling back to Ink', error);
    return null;
  }
}

export async function maybeRunOpenTuiWelcome(
  services: CliServices,
  options: { reason: WelcomeReason; terminal?: CliTerminal },
): Promise<OpenTuiWelcomeOutcome | null> {
  const info = await resolveCliTuiRuntime(services);
  if (info.tui !== 'opentui') return null;
  try {
    const bundle = await loadOpenTuiBundle();
    const outcome = await bundle.runOpenTuiWelcome({
      services,
      reason: options.reason,
      terminal: options.terminal ?? services.terminal,
    });
    if (outcome.status === 'approved') {
      services.io.outLine(outcome.successLine);
    } else if (outcome.status === 'cancelled') {
      services.io.outLine(WELCOME_CANCELLED);
    } else {
      services.io.errLine(outcome.message ?? outcome.failure?.message ?? 'Login failed.');
    }
    return outcome;
  } catch (error) {
    logFallback(services, 'OpenTUI welcome failed; falling back to Ink welcome', error);
    return null;
  }
}
