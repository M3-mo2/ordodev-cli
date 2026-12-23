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
      `${detail}Insufficient balance${balance ? ` (current balance ${balance})` : ''}. Top up your Ordo balance in the @Ordo bot on Telegram, then try again.`,
      { code: 'insufficient_balance', status: 402, balanceCredits },
    );
  }
}

export class RateLimitError extends OrdoError {
  constructor(message = 'The Ordo server is rate limiting requests. Wait a moment and try again.') {
    super(message, { code: 'rate_limited', status: 429 });
  }
}

export class NetworkError extends OrdoError {
  constructor(message = 'Cannot reach the Ordo server. Check your network connection and ORDODEV_API_BASE.', options: { cause?: unknown } = {}) {
    super(message, { code: 'network_error', cause: options.cause });
  }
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
  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('etimedout')) {
    return 'The connection timed out.';
  }
  if (lower.includes('dns') || lower.includes('enotfound') || lower.includes('eai_again')) {
    return 'Could not resolve the Ordo server (DNS lookup failed).';
  }
  if (lower.includes('econnreset') || lower.includes('socket hang up') || lower.includes('connection reset')) {
    return 'The connection was reset by the server.';
  }
  if (lower.includes('stream') && (lower.includes('drop') || lower.includes('interrupt') || lower.includes('end'))) {
    return 'The reply stream was interrupted.';
  }
  if (lower.includes('fetch failed') || lower.includes('network') || lower.includes('cannot reach')) {
    return 'Could not reach the Ordo server.';
  }
  return 'The network connection was interrupted.';
}
