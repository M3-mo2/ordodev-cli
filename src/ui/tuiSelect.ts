/** Runtime TUI selection: OpenTUI by default on capable desktops, Ink fallback everywhere else. */

export type TuiKind = 'opentui' | 'ink';

export interface TuiRuntimeInfo {
  tui: TuiKind;
  reason: string;
  requested: 'opentui' | 'ink' | null;
  nodeVersion: string;
  nodeSupported: boolean;
  nativeAvailable: boolean;
  nativeError?: string;
}

export interface SelectTuiInput {
  env?: NodeJS.ProcessEnv;
  isTTY: boolean;
  nodeVersion?: string;
  nativeAvailable?: boolean;
  nativeError?: string;
  platform?: NodeJS.Platform;
}

export const OPENTUI_MIN_NODE = '26.4.0';
export const OPENTUI_MIN_NODE_MAJOR = 26;
export const OPENTUI_MIN_NODE_MINOR = 4;

export function parseNodeVersion(version: string): { major: number; minor: number; patch: number } {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return { major: 0, minor: 0, patch: 0 };
  return {
    major: Number.parseInt(match[1]!, 10),
    minor: Number.parseInt(match[2]!, 10),
    patch: Number.parseInt(match[3]!, 10),
  };
}

export function nodeSupportsOpenTui(version: string): boolean {
  const parsed = parseNodeVersion(version);
  if (parsed.major > OPENTUI_MIN_NODE_MAJOR) return true;
  if (parsed.major < OPENTUI_MIN_NODE_MAJOR) return false;
  return parsed.minor >= OPENTUI_MIN_NODE_MINOR;
}

function parseRequested(env: NodeJS.ProcessEnv): 'opentui' | 'ink' | null {
  const raw = (env.ORDODEV_TUI ?? '').trim().toLowerCase();
  if (raw === 'opentui') return 'opentui';
  if (raw === 'ink') return 'ink';
  return null;
}

function isCi(env: NodeJS.ProcessEnv): boolean {
  const raw = (env.CI ?? '').trim().toLowerCase();
  return raw !== '' && raw !== 'false' && raw !== '0';
}

function isTermux(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): boolean {
  if (platform === 'android') return true;
  if (env.TERMUX_VERSION) return true;
  return /com\.termux/i.test(env.PREFIX ?? '');
}

export function selectTui(input: SelectTuiInput): TuiRuntimeInfo {
  const env = input.env ?? process.env;
  const nodeVersion = input.nodeVersion ?? process.versions.node ?? process.version;
  const nodeSupported = nodeSupportsOpenTui(nodeVersion);
  const nativeAvailable = input.nativeAvailable === true;
  const requested = parseRequested(env);
  const base = {
    requested,
    nodeVersion,
    nodeSupported,
    nativeAvailable,
    ...(input.nativeError ? { nativeError: input.nativeError } : {}),
  } as const;
  const platform = input.platform ?? process.platform;

  if (requested === 'ink') {
    return { ...base, tui: 'ink', reason: 'ORDODEV_TUI=ink' };
  }
  if (!input.isTTY) {
    return { ...base, tui: 'ink', reason: requested === 'opentui' ? 'fallback: non-tty (ORDODEV_TUI=opentui)' : 'non-tty' };
  }
  if (isCi(env)) {
    return { ...base, tui: 'ink', reason: 'fallback: CI environment' };
  }
  if (isTermux(env, platform)) {
    return { ...base, tui: 'ink', reason: 'fallback: Termux/Android (no native OpenTUI binary)' };
  }
  if (!nodeSupported) {
    return {
      ...base,
      tui: 'ink',
      reason: `fallback: Node ${nodeVersion} < ${OPENTUI_MIN_NODE} required by @opentui/core`,
    };
  }
  if (!nativeAvailable) {
    return {
      ...base,
      tui: 'ink',
      reason: `fallback: @opentui/core native binary unavailable${input.nativeError ? ` (${input.nativeError})` : ''}`,
    };
  }
  return {
    ...base,
    tui: 'opentui',
    reason: requested === 'opentui' ? 'ORDODEV_TUI=opentui' : `default (Node ${nodeVersion} >= ${OPENTUI_MIN_NODE}, native binary loaded)`,
  };
}

export async function probeOpenTuiNative(): Promise<{ available: boolean; error?: string }> {
  try {
    // @opentui/core is an optional native dependency (installed on Node >= 26.4).
    // Keep the specifier non-literal so root typecheck passes on Node 20/22 where
    // the package is absent; runtime gating still happens in detectTuiRuntime.
    const moduleName: string = '@opentui/core';
    const mod = (await import(moduleName)) as { createCliRenderer?: unknown };
    if (typeof mod.createCliRenderer !== 'function') {
      return { available: false, error: 'createCliRenderer export missing' };
    }
    return { available: true };
  } catch (error) {
    return {
      available: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface DetectTuiOptions {
  env?: NodeJS.ProcessEnv;
  isTTY: boolean;
  nodeVersion?: string;
  platform?: NodeJS.Platform;
  probeNative?: () => Promise<{ available: boolean; error?: string }>;
}

export async function detectTuiRuntime(options: DetectTuiOptions): Promise<TuiRuntimeInfo> {
  const env = options.env ?? process.env;
  const nodeVersion = options.nodeVersion ?? process.versions.node ?? process.version;
  const requested = parseRequested(env);
  // Skip the native import entirely for explicit Ink, non-TTY, CI, Termux or old Node.
  const nodeSupported = nodeSupportsOpenTui(nodeVersion);
  const platform = options.platform ?? process.platform;
  if (
    requested === 'ink' ||
    !options.isTTY ||
    isCi(env) ||
    isTermux(env, platform) ||
    !nodeSupported
  ) {
    return selectTui({
      env,
      isTTY: options.isTTY,
      nodeVersion,
      nativeAvailable: false,
      platform,
    });
  }
  const probe = await (options.probeNative ?? probeOpenTuiNative)();
  return selectTui({
    env,
    isTTY: options.isTTY,
    nodeVersion,
    nativeAvailable: probe.available,
    ...(probe.error ? { nativeError: probe.error } : {}),
    platform,
  });
}

/** Format the doctor line for the active TUI and fallback reason. */
export function formatTuiDoctorDetail(info: TuiRuntimeInfo): string {
  const native = info.nativeAvailable ? 'loaded' : info.nativeError ? `unavailable (${info.nativeError})` : 'not loaded';
  const label = info.tui === 'opentui' ? 'opentui (active)' : 'ink (fallback)';
  return `${label} · reason: ${info.reason} · node ${info.nodeVersion} · native binary ${native}`;
}
