/**
 * `ordo doctor`: local diagnostic checklist (Node, platform/Termux, config dir,
 * credentials presence, daemon socket, terminal, server reachability, latest
 * local error log). Never prints tokens, secrets, hostnames or API base URLs.
 */

import { promises as fsp } from 'node:fs';
import { arch, platform, release } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_API_BASE } from '../config/config.js';
import { readEnv } from '../config/env.js';
import { isTermuxEnv, resolveDaemonPaths } from '../config/paths.js';
import { Keychain } from '../credentials/keychain.js';
import { redactString } from '../core/redact.js';
import { displayModel } from '../core/modelLabel.js';
import { resolveShellCandidates } from '../system/nodeProcessRunner.js';
import { resolveTempDir } from '../tools/toolOutput.js';
import { resolveStickyFooter } from '../ui/terminalSupport.js';
import { resolveTextRenderPolicy } from '../ui/textLayout.js';
import { detectTuiRuntime, formatTuiDoctorDetail } from '../ui/tuiSelect.js';
import type { CliServices } from './context.js';
import type { HandlerResult } from './commands/handlers.js';

export type DoctorStatus = 'OK' | 'WARN' | 'FAIL';

export interface DoctorCheck {
  name: string;
  status: DoctorStatus;
  detail: string;
}

export interface DoctorOptions {
  report?: boolean;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  ok: boolean;
  fails: number;
  warns: number;
  verdict: string;
}

const DEFAULT_NETWORK_TIMEOUT_MS = 1200;

function parseMajor(version: string): number {
  const match = /^v?(\d+)/.exec(version.trim());
  return match ? Number.parseInt(match[1]!, 10) : 0;
}

function colorDepth(env: NodeJS.ProcessEnv): string {
  if (env.NO_COLOR === '1' || env.NO_COLOR === 'true') return 'no color (NO_COLOR)';
  const colorterm = (env.COLORTERM ?? '').toLowerCase();
  if (colorterm === 'truecolor' || colorterm === '24bit') return 'truecolor (24-bit)';
  const term = (env.TERM ?? '').toLowerCase();
  if (term.includes('truecolor') || term.includes('24bit') || term.includes('direct')) {
    return 'truecolor (24-bit)';
  }
  if (term.includes('256color')) return '256-color';
  if (env.CI === '1' || env.CI === 'true' || term === '' || term === 'dumb') return 'monochrome';
  return 'basic (16-color)';
}

async function exists(path: string): Promise<boolean> {
  try {
    await fsp.access(path);
    return true;
  } catch {
    return false;
  }
}

async function checkConfigDir(home: string): Promise<DoctorCheck> {
  if (!home) return { name: 'config dir', status: 'FAIL', detail: 'home directory could not be resolved' };
  try {
    const stats = await fsp.stat(home);
    if (!stats.isDirectory()) {
      return { name: 'config dir', status: 'FAIL', detail: `${home} is not a directory` };
    }
    const mode = stats.mode & 0o777;
    if ((mode & 0o077) !== 0) {
      return {
        name: 'config dir',
        status: 'WARN',
        detail: `${home} (mode ${mode.toString(8)} — recommend 700)`,
      };
    }
    return { name: 'config dir', status: 'OK', detail: `${home} (mode ${mode.toString(8)})` };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { name: 'config dir', status: 'WARN', detail: `${home} (not created yet)` };
    }
    return {
      name: 'config dir',
      status: 'FAIL',
      detail: `${home} (cannot inspect: ${redactString(errorMessage(error))})`,
    };
  }
}

async function checkCredentials(services: CliServices): Promise<DoctorCheck> {
  if (!services.credentials) {
    return { name: 'credentials', status: 'WARN', detail: 'credential store not available in this context' };
  }
  try {
    const token = await services.credentials.getToken();
    const device = services.credentials.getDeviceCredentials
      ? await services.credentials.getDeviceCredentials()
      : null;
    const hasToken = typeof token === 'string' && token.trim().length > 0;
    const hasSecret = Boolean(device && device.deviceId && device.deviceSecret);
    if (hasToken && hasSecret) {
      if (/\s/.test(token!)) {
        return { name: 'credentials', status: 'WARN', detail: 'signed in, but token looks malformed — run `ordo login`' };
      }
      return { name: 'credentials', status: 'OK', detail: 'signed in (token present, device secret present)' };
    }
    if (hasToken && !hasSecret) {
      return {
        name: 'credentials',
        status: 'WARN',
        detail: 'token present, device secret missing — run `ordo login` to refresh',
      };
    }
    return { name: 'credentials', status: 'WARN', detail: 'not signed in — run `ordo login`' };
  } catch (error) {
    return {
      name: 'credentials',
      status: 'FAIL',
      detail: `credential store unreadable (${redactString(errorMessage(error))}) — run \`ordo login\``,
    };
  }
}

async function checkCredentialsFileMode(services: CliServices): Promise<DoctorCheck | null> {
  const file = services.paths?.credentialsFile;
  if (!file || !(await exists(file))) return null;
  try {
    const stats = await fsp.stat(file);
    const mode = stats.mode & 0o777;
    if ((mode & 0o077) !== 0) {
      return {
        name: 'credentials file',
        status: 'WARN',
        detail: `mode ${mode.toString(8)} (recommend 600) — run \`chmod 600\` on the credentials file`,
      };
    }
    return { name: 'credentials file', status: 'OK', detail: `mode ${mode.toString(8)}` };
  } catch {
    return null;
  }
}

async function checkDaemon(services: CliServices, env: NodeJS.ProcessEnv): Promise<DoctorCheck> {
  try {
    const rawEnv = readEnv();
    const paths = resolveDaemonPaths(rawEnv, services.paths);
    const socketExists = await exists(paths.socketPath);
    let pid: number | null = null;
    try {
      const rawPid = await fsp.readFile(paths.pidFile, 'utf8');
      const parsed = Number.parseInt(rawPid.trim(), 10);
      if (Number.isFinite(parsed) && parsed > 0) pid = parsed;
    } catch {
      // No pid file yet.
    }
    let alive = false;
    if (pid !== null) {
      try {
        process.kill(pid, 0);
        alive = true;
      } catch (error) {
        alive = (error as NodeJS.ErrnoException).code === 'EPERM';
      }
    }
    if (socketExists && alive) {
      return { name: 'daemon', status: 'OK', detail: `running (pid ${pid}, socket present)` };
    }
    if (socketExists && !alive) {
      return {
        name: 'daemon',
        status: 'WARN',
        detail: 'socket present but no live daemon (stale?) — run `ordo daemon restart`',
      };
    }
    if (!socketExists && alive) {
      return {
        name: 'daemon',
        status: 'WARN',
        detail: `pid ${pid} is running but the socket is absent — run \`ordo daemon status\``,
      };
    }
    return { name: 'daemon', status: 'WARN', detail: 'not running (socket absent; starts on demand)' };
  } catch (error) {
    void env;
    return {
      name: 'daemon',
      status: 'WARN',
      detail: `state unavailable (${redactString(errorMessage(error))})`,
    };
  }
}

async function checkNetwork(
  services: CliServices,
  options: DoctorOptions,
): Promise<DoctorCheck> {
  const base = services.config?.apiBase || readEnv().apiBase || DEFAULT_API_BASE;
  if (!base) return { name: 'network', status: 'WARN', detail: 'unreachable' };
  const fetchImpl =
    options.fetchImpl ??
    ((input: string, init?: RequestInit) => fetch(input, init));
  const timeoutMs = Math.max(50, options.timeoutMs ?? DEFAULT_NETWORK_TIMEOUT_MS);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const response = await fetchImpl(base, {
      method: 'GET',
      signal: controller.signal,
      headers: { 'X-Ordo-Client-Version': services.version, Accept: 'application/json' },
    });
    try {
      await response.body?.cancel();
    } catch {
      // Ignore body cleanup failures.
    }
    return { name: 'network', status: 'OK', detail: 'reachable' };
  } catch {
    return { name: 'network', status: 'WARN', detail: 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

async function checkLatestErrorLog(home: string): Promise<DoctorCheck> {
  const logsDir = join(home, 'logs');
  try {
    const entries = await fsp.readdir(logsDir);
    const logs = entries.filter((name) => /^error-.*\.log$/.test(name)).sort();
    const latest = logs[logs.length - 1];
    if (!latest) return { name: 'error log', status: 'OK', detail: 'none yet' };
    return { name: 'error log', status: 'OK', detail: join(logsDir, latest) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { name: 'error log', status: 'OK', detail: 'none yet' };
    }
    return {
      name: 'error log',
      status: 'WARN',
      detail: `logs unavailable (${redactString(errorMessage(error))})`,
    };
  }
}

export async function buildDoctorReport(
  services: CliServices,
  options: DoctorOptions = {},
): Promise<DoctorReport> {
  const env = options.env ?? process.env;
  const nodeVersion = process.version;
  const nodeMajor = parseMajor(nodeVersion);
  const prefix = env.PREFIX?.trim();
  const termux = platform() === 'android' || isTermuxEnv(env) || Boolean(prefix && /termux/i.test(prefix));
  const term = env.TERM?.trim() || '(unset)';
  const shells = resolveShellCandidates({ platform: process.platform, env })
    .map((candidate) => candidate.command)
    .join(' → ');
  const keychain = await Keychain.open();
  const sticky = resolveStickyFooter({
    env,
    isTTY: Boolean(process.stdout.isTTY),
    platform: process.platform,
  });
  const home = services.paths?.home ?? '';
  const checks: DoctorCheck[] = [];

  checks.push({
    name: 'node',
    status: nodeMajor >= 20 ? 'OK' : 'FAIL',
    detail:
      nodeMajor >= 20
        ? `${nodeVersion} (>=20 supported)`
        : `${nodeVersion} (Node.js >=20 is required)`,
  });

  checks.push({
    name: 'platform',
    status: termux && !prefix ? 'WARN' : 'OK',
    detail: `${platform()} ${arch()} (${release()})${termux ? ' · Termux' : ''} · PREFIX ${
      prefix ? 'set' : 'unset'
    } · TERM ${term}`,
  });

  checks.push({
    name: 'shell',
    status: 'OK',
    detail: `shell candidates: ${shells || '(none)'}`,
  });

  checks.push({
    name: 'keychain',
    status: keychain.available ? 'OK' : 'WARN',
    detail: keychain.available ? 'available' : 'unavailable (encrypted file fallback)',
  });

  const dirCheck = await checkConfigDir(home);
  checks.push(dirCheck);

  checks.push(await checkCredentials(services));
  const fileModeCheck = await checkCredentialsFileMode(services);
  if (fileModeCheck) checks.push(fileModeCheck);

  checks.push(await checkDaemon(services, env));

  const columns = process.stdout.columns || 0;
  const rows = process.stdout.rows || 0;
  const tty = Boolean(process.stdout.isTTY);
  checks.push({
    name: 'terminal',
    status: tty ? 'OK' : 'WARN',
    detail: `tty: ${tty ? 'yes' : 'no'} · size: ${columns || '?'}x${rows || '?'} · color: ${colorDepth(
      env,
    )} · sticky footer: ${sticky ? 'on' : 'off'}`,
  });

  {
    const policy = resolveTextRenderPolicy(env);
    checks.push({
      name: 'text',
      status: 'OK',
      detail: `shaping: ${policy.shaping ? 'on' : 'off'} · bidi: ${policy.softwareBidi ? 'software' : 'native'} · reason: ${policy.reason}${env.ORDODEV_SHAPING ? ' · ORDODEV_SHAPING=' + env.ORDODEV_SHAPING : ''}`,
    });
  }

  const tuiInfo = await detectTuiRuntime({
    env,
    isTTY: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    nodeVersion: process.versions.node ?? process.version,
    platform: process.platform,
  });
  checks.push({
    name: 'tui',
    status: 'OK',
    detail: formatTuiDoctorDetail(tuiInfo),
  });

  checks.push(await checkNetwork(services, { ...options, env }));

  checks.push(await checkLatestErrorLog(home));

  checks.push({
    name: 'temp dir',
    status: 'OK',
    detail: resolveTempDir(env, process.platform),
  });

  checks.push({
    name: 'tls pins',
    status: 'OK',
    detail: services.config?.tlsPins && services.config.tlsPins.length > 0
      ? `${services.config.tlsPins.length} configured`
      : 'off',
  });

  const fails = checks.filter((check) => check.status === 'FAIL').length;
  const warns = checks.filter((check) => check.status === 'WARN').length;
  const ok = fails === 0;
  const verdict = fails > 0
    ? `FAIL — ${fails} failed, ${warns} warning${warns === 1 ? '' : 's'}`
    : warns > 0
      ? `OK — ${warns} warning${warns === 1 ? '' : 's'}`
      : 'OK — all checks passed';
  return { checks, ok, fails, warns, verdict };
}

export function formatDoctorReport(report: DoctorReport, options: { report?: boolean; version?: string } = {}): string[] {
  const out: string[] = [];
  if (options.report) {
    out.push(`OrdoDev ${options.version ?? ''} doctor report`.replace(/\s+/g, ' ').trim());
    out.push(`version: ${options.version ?? 'unknown'} · model: ${displayModel()}`);
    out.push('');
  }
  for (const check of report.checks) {
    const prefix = check.status === 'OK' ? '[OK]  ' : check.status === 'WARN' ? '[WARN]' : '[FAIL]';
    out.push(`${prefix} ${check.name}: ${check.detail}`);
  }
  out.push('');
  out.push(`Verdict: ${report.verdict}`);
  if (options.report) {
    out.push('');
    out.push('Report:');
    out.push(`  checks: ${report.checks.length} (${report.fails} fail, ${report.warns} warn)`);
    out.push(`  version: ${options.version ?? 'unknown'}`);
    out.push(`  platform: ${platform()} ${arch()}`);
    out.push(`  node: ${process.version}`);
    out.push('  secrets: never printed');
  }
  return out;
}

export async function doctorHandler(
  services: CliServices,
  options: DoctorOptions = {},
): Promise<HandlerResult> {
  const report = await buildDoctorReport(services, options);
  const out = formatDoctorReport(report, { report: options.report === true, version: services.version });
  return { ok: report.ok, out, err: [] };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
