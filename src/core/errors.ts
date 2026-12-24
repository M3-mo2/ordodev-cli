/** Typed error hierarchy used across the engine, server and CLI. */

import { formatCredits, resolveCredits } from './credits.js';

export class OrdoError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly balanceCredits?: number;

  constructor(
    message: string,
    options: { code?: string; status?: number; balanceCredits?: number; balanceCents?: number; cause?: unknown } = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = options.code ?? 'error';
    this.status = options.status;
    this.balanceCredits = resolveCredits(options.balanceCredits, options.balanceCents);
  }
}

export class AuthError extends OrdoError {
  constructor(
    message = 'Your Ordo token is invalid or expired. Run `ordo login` to sign in again.',
    options: { cause?: unknown; code?: string } = {},
  ) {
    super(message, { code: options.code ?? 'unauthorized', status: 401, cause: options.cause });
  }
}

export class InsufficientBalanceError extends OrdoError {
  constructor(balanceCredits?: number, message?: string) {
    const balance = balanceCredits === undefined ? undefined : formatCredits(balanceCredits);
    const detail = message ? `${message.replace(/[.\s]+$/, '')}. ` : '';
    super(
      `${detail}Insufficient balance${balance ? ` (current balance ${balance})` : ''}. Top up your Ordo balance in the @OrdoLabsBot on Telegram, then try again.`,
      { code: 'insufficient_balance', status: 402, balanceCredits },
    );
  }
}

export class RateLimitError extends OrdoError {
  readonly retryAfterSeconds?: number;

  constructor(
    message?: string,
    options: { retryAfterSeconds?: number } = {},
  ) {
    const wait = options.retryAfterSeconds;
    const base = (message ?? '').trim() || 'The Ordo server is rate limiting requests.';
    let full = base;
    if (typeof wait === 'number' && Number.isFinite(wait) && wait >= 0) {
      const waitText = formatRetryAfterWait(wait);
      if (!/try again in/i.test(base)) {
        full = `${base.replace(/[.\s]+$/, '')}. Try again in ${waitText}.`;
      }
    } else if (!message) {
      full = 'The Ordo server is rate limiting requests. Wait a moment and try again.';
    }
    super(full, { code: 'rate_limited', status: 429 });
    this.retryAfterSeconds = wait;
  }
}

export class NetworkError extends OrdoError {
  constructor(
    message = 'Could not reach the Ordo server. Check your connection and try again.',
    options: { cause?: unknown; code?: string } = {},
  ) {
    super(message, { code: options.code ?? 'network_error', cause: options.cause });
  }
}

export function formatRetryAfterWait(seconds: number): string {
  const rounded = Math.max(0, Math.ceil(seconds));
  if (rounded < 60) return `${rounded}s`;
  const minutes = Math.floor(rounded / 60);
  const rest = rounded % 60;
  return rest > 0 ? `${minutes}m ${rest}s` : `${minutes}m`;
}

export function parseRetryAfterSeconds(
  value: string | null | undefined,
  nowMs: number = Date.now(),
): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isFinite(dateMs)) return undefined;
  return Math.max(0, Math.ceil((dateMs - nowMs) / 1000));
}

export class ServerError extends OrdoError {
  constructor(status: number, message?: string) {
    super(message ?? `Ordo server error (HTTP ${status}). Please try again shortly.`, {
      code: 'server_error',
      status,
    });
  }
}

export class InvalidRequestError extends OrdoError {
  constructor(message = 'The Ordo server rejected the request as invalid.') {
    super(message, { code: 'invalid_request', status: 400 });
  }
}

export class SessionStoreError extends OrdoError {
  constructor(message: string, options: { cause?: unknown } = {}) {
    super(message, { code: 'session_store_error', cause: options.cause });
  }
}

export class ConfigError extends OrdoError {
  constructor(message: string) {
    super(message, { code: 'config_error' });
  }
}

export class AbortedError extends OrdoError {
  constructor(message = 'Interrupted.') {
    super(message, { code: 'aborted' });
  }
}

export class ToolError extends OrdoError {
  constructor(message: string, options: { cause?: unknown } = {}) {
    super(message, { code: 'tool_error', cause: options.cause });
  }
}

export function formatMoney(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  return `${sign}$${(abs / 100).toFixed(2)}`;
}


const TRANSIENT_NETWORK_PATTERNS = [
  /fetch failed/i,
  /network/i,
  /econnreset/i,
  /socket hang up/i,
  /etimedout/i,
  /timeout/i,
  /timed out/i,
  /enotfound/i,
  /eai_again/i,
  /econnrefused/i,
  /econnaborted/i,
  /epipe/i,
  /dns/i,
  /connection (?:lost|reset|dropped|closed)/i,
  /stream (?:dropped|interrupted|ended)/i,
  /cannot reach/i,
];

/** True for transport-level failures that are safe to retry before any tokens arrive. */
export function isTransientNetworkError(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof AbortedError) return false;
  if (error instanceof AuthError || error instanceof InsufficientBalanceError || error instanceof RateLimitError) {
    return false;
  }
  if (error instanceof InvalidRequestError) return false;
  if (error instanceof NetworkError) return true;
  if (error instanceof OrdoError) {
    if (error.code === 'network_error' || error.code === 'stream_interrupted') return true;
    if (error.code === 'aborted' || error.code === 'invalid_request' || error.code === 'unauthorized') return false;
    if (error.code === 'insufficient_balance' || error.code === 'rate_limited') return false;
  }
  if (typeof error === 'object' && error !== null) {
    const record = error as { code?: unknown; message?: unknown; cause?: unknown; name?: unknown };
    if (record.name === 'AbortError') return false;
    if (typeof record.code === 'string') {
      const code = record.code.toUpperCase();
      if (
        code === 'ECONNRESET' ||
        code === 'ECONNREFUSED' ||
        code === 'ECONNABORTED' ||
        code === 'ETIMEDOUT' ||
        code === 'ENOTFOUND' ||
        code === 'EAI_AGAIN' ||
        code === 'EPIPE' ||
        code === 'ENETUNREACH' ||
        code === 'EHOSTUNREACH' ||
        code === 'UND_ERR_SOCKET' ||
        code === 'STREAM_INTERRUPTED'
      ) {
        return true;
      }
    }
    if (typeof record.message === 'string') {
      const message = record.message;
      if (TRANSIENT_NETWORK_PATTERNS.some((pattern) => pattern.test(message))) return true;
    }
    if (record.cause && record.cause !== error) return isTransientNetworkError(record.cause);
  }
  return false;
}

/** Short human-facing description for a network failure. */
export function networkFailureMessage(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : String(error ?? '');
  const lower = raw.toLowerCase();
  const code =
    typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code.toUpperCase()
      : '';
  const name =
    error instanceof Error || (typeof error === 'object' && error !== null)
      ? String((error as { name?: unknown }).name ?? '')
      : '';
  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('etimedout') ||
    code === 'ETIMEDOUT' ||
    name === 'TimeoutError'
  ) {
    return 'The request timed out. Check your connection and try again.';
  }
  if (
    lower.includes('dns') ||
    lower.includes('enotfound') ||
    lower.includes('eai_again') ||
    lower.includes('econnrefused') ||
    lower.includes('enotreach') ||
    lower.includes('ehostunreach') ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN'
  ) {
    return 'You appear to be offline or the Ordo server is unreachable. Check your connection and try again.';
  }
  if (lower.includes('econnreset') || lower.includes('socket hang up') || lower.includes('connection reset')) {
    return 'The connection was reset. Check your connection and try again.';
  }
  if (lower.includes('stream') && (lower.includes('drop') || lower.includes('interrupt') || lower.includes('end'))) {
    return 'The reply stream was interrupted.';
  }
  if (lower.includes('fetch failed') || lower.includes('network') || lower.includes('cannot reach') || lower.includes('offline')) {
    return 'You appear to be offline or the Ordo server is unreachable. Check your connection and try again.';
  }
  return 'The network connection was interrupted. Check your connection and try again.';
}
