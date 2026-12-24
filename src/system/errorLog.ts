/**
 * Crash-safe fatal error logging: sanitized local log under ~/.ordodev/logs,
 * 256 KB cap, keeps the last 10 files, and restores the terminal on crash.
 */

import {
  chmodSync,
  mkdirSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, platform as osPlatform, release as osRelease, arch as osArch } from 'node:os';
import { join } from 'node:path';
import { sanitizeModelText } from '../core/modelLabel.js';
import { redactEndpoint, redactString } from '../core/redact.js';
import { VERSION } from '../version.js';
import {
  ENABLE_AUTOWRAP,
  EXIT_ALT_SCREEN,
  RESET_SCROLL_REGION,
  SHOW_CURSOR,
} from '../ui/terminal.js';
import { recentActions } from './actionLog.js';

export const MAX_ERROR_LOG_BYTES = 256 * 1024;
export const MAX_ERROR_LOG_FILES = 10;

export interface ErrorLogInput {
  error: unknown;
  version?: string;
  platform?: string;
  actions?: readonly string[];
  secrets?: readonly string[];
  apiBase?: string | null;
  timestamp?: Date;
  home?: string;
  env?: NodeJS.ProcessEnv;
  maxFiles?: number;
}

export interface ErrorLogResult {
  path: string;
  text: string;
}

export interface FatalHandlerOptions {
  version?: string;
  home?: string;
  env?: NodeJS.ProcessEnv;
  apiBase?: string | null;
  secrets?: readonly string[];
  stdout?: NodeJS.WriteStream;
  stdin?: NodeJS.ReadStream;
  write?: (text: string) => void;
  exit?: (code: number) => void;
  restore?: () => void;
  now?: () => Date;
}

export function redactErrorText(
  text: string,
  options: { secrets?: readonly string[]; apiBase?: string | null } = {},
): string {
  let out = redactString(text, options.secrets ?? []);
  out = redactEndpoint(out, options.apiBase);
  out = out.replace(/\bX-Ordo-(Signature|Device|Nonce)\b\s*[:=]\s*\S+/gi, 'X-Ordo-$1=[REDACTED]');
  out = out.replace(/\b(device[-_]?id)\b\s*[:=]\s*("[^"]*"|'[^']*'|\S+)/gi, '$1=[REDACTED]');
  return sanitizeModelText(out);
}

function errorParts(error: unknown): { message: string; stack: string } {
  if (error instanceof Error) {
    return {
      message: error.message || error.name || 'Unknown error',
      stack: error.stack ?? '',
    };
  }
  if (typeof error === 'object' && error !== null) {
    const record = error as { message?: unknown; stack?: unknown; name?: unknown };
    return {
      message: typeof record.message === 'string' ? record.message : String(error),
      stack: typeof record.stack === 'string' ? record.stack : '',
    };
  }
  return { message: String(error), stack: '' };
}

export function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let output = Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8');
  while (Buffer.byteLength(output, 'utf8') > maxBytes) {
    output = output.slice(0, -1);
  }
  return output;
}

export function buildErrorLog(input: ErrorLogInput): string {
  const timestamp = input.timestamp ?? new Date();
  const { message, stack } = errorParts(input.error);
  const actions = (input.actions ?? recentActions()).slice(-20);
  const lines = [
    'OrdoDev fatal error',
    `timestamp: ${timestamp.toISOString()}`,
    `version: ${input.version ?? VERSION}`,
    `platform: ${input.platform ?? `${osPlatform()} ${osArch()} (${osRelease()}) node ${process.version}`}`,
    `message: ${message}`,
    '',
    'stack:',
    stack || message,
    '',
    'last actions:',
    ...(actions.length > 0 ? actions.map((action) => `  - ${action}`) : ['  (none)']),
    '',
  ];
  const sanitized = redactErrorText(lines.join('\n'), {
    secrets: input.secrets,
    apiBase: input.apiBase,
  });
  return truncateUtf8(sanitized, MAX_ERROR_LOG_BYTES);
}

export function errorLogFileName(timestamp: Date): string {
  const stamp = timestamp.toISOString().replace(/[:.]/g, '-');
  return `error-${stamp}.log`;
}

export function resolveOrdodevHome(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.ORDODEV_HOME?.trim();
  return configured || join(homedir(), '.ordodev');
}

export function pruneErrorLogs(logsDir: string, maxFiles = MAX_ERROR_LOG_FILES): string[] {
  let names: string[];
  try {
    names = readdirSync(logsDir);
  } catch {
    return [];
  }
  const logs = names.filter((name) => /^error-.*\.log$/.test(name)).sort();
  const removed: string[] = [];
  while (logs.length > Math.max(1, maxFiles)) {
    const oldest = logs.shift();
    if (!oldest) break;
    const full = join(logsDir, oldest);
    try {
      unlinkSync(full);
      removed.push(full);
    } catch {
      // Best effort; log rotation must never mask the original crash.
    }
  }
  return removed;
}

export function writeErrorLog(input: ErrorLogInput): ErrorLogResult {
  const home = input.home ?? resolveOrdodevHome(input.env);
  const logsDir = join(home, 'logs');
  const timestamp = input.timestamp ?? new Date();
  const text = buildErrorLog(input);
  mkdirSync(logsDir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(logsDir, 0o700);
  } catch {
    // Best effort on filesystems without POSIX permissions.
  }
  let filePath = join(logsDir, errorLogFileName(timestamp));
  let counter = 1;
  for (;;) {
    try {
      writeFileSync(filePath, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || counter > 50) throw error;
      filePath = join(logsDir, errorLogFileName(timestamp).replace(/\.log$/, `-${counter}.log`));
      counter += 1;
    }
  }
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Best effort.
  }
  pruneErrorLogs(logsDir, input.maxFiles ?? MAX_ERROR_LOG_FILES);
  return { path: filePath, text };
}

export const FATAL_RESTORE_SEQUENCE = `${RESET_SCROLL_REGION}${ENABLE_AUTOWRAP}${SHOW_CURSOR}${EXIT_ALT_SCREEN}`;

export function restoreTerminalForCrash(options: {
  stdout?: Pick<NodeJS.WriteStream, 'write'>;
  stdin?: {
    isRaw?: boolean;
    setRawMode?: (mode: boolean) => unknown;
    pause?: () => unknown;
  };
} = {}): void {
  const stdin = options.stdin ?? process.stdin;
  try {
    if (stdin && typeof stdin.isRaw === 'boolean' && stdin.isRaw && typeof stdin.setRawMode === 'function') {
      stdin.setRawMode(false);
    }
  } catch {
    // Best effort: stdin may already be closed.
  }
  const stdout = options.stdout ?? process.stdout;
  try {
    stdout.write(FATAL_RESTORE_SEQUENCE);
  } catch {
    // Best effort: stdout may be closed.
  }
}

export function formatFatalMessage(logPath: string): string {
  return [
    'OrdoDev hit an unexpected error and stopped safely.',
    `Terminal restored. A sanitized error log was written to:`,
    `  ${logPath}`,
    'Run `ordo doctor --report` and report it via @OrdoLabsBot (https://t.me/OrdoLabsBot) with the log attached.',
  ].join('\n');
}

export function handleFatalError(
  error: unknown,
  options: FatalHandlerOptions = {},
): { logPath: string; message: string } {
  const timestamp = (options.now ?? (() => new Date()))();
  let logPath = '';
  try {
    const result = writeErrorLog({
      error,
      version: options.version,
      home: options.home,
      env: options.env,
      secrets: options.secrets,
      apiBase: options.apiBase,
      timestamp,
      actions: recentActions(),
    });
    logPath = result.path;
  } catch {
    logPath = '(could not write log file)';
  }
  const restore = options.restore ?? (() => restoreTerminalForCrash({
    stdout: options.stdout,
    stdin: options.stdin,
  }));
  try {
    restore();
  } catch {
    // Terminal restore is best effort.
  }
  const message = formatFatalMessage(logPath);
  const write = options.write ?? ((text: string) => process.stderr.write(text));
  try {
    write(`${message}\n`);
  } catch {
    // Ignore closed stderr.
  }
  process.exitCode = 1;
  const exit = options.exit ?? ((code: number) => {
    process.exitCode = code;
  });
  try {
    exit(1);
  } catch {
    // Ignore exit failures.
  }
  return { logPath, message };
}

export function installFatalHandlers(
  options: FatalHandlerOptions = {},
): () => void {
  let handling = false;
  const handler = (error: unknown): void => {
    if (handling) return;
    handling = true;
    handleFatalError(error, {
      ...options,
      exit: options.exit ?? ((code: number) => process.exit(code)),
    });
  };
  const onException = (error: Error): void => handler(error);
  const onRejection = (reason: unknown): void => handler(reason);
  process.on('uncaughtException', onException);
  process.on('unhandledRejection', onRejection);
  return () => {
    process.off('uncaughtException', onException);
    process.off('unhandledRejection', onRejection);
  };
}
