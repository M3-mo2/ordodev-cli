/** Typed error hierarchy used across the engine, server and CLI. */

export class OrdoError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly balanceCents?: number;

  constructor(message: string, options: { code?: string; status?: number; balanceCents?: number; cause?: unknown } = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = options.code ?? 'error';
    this.status = options.status;
    this.balanceCents = options.balanceCents;
  }
}

export class AuthError extends OrdoError {
  constructor(message = 'Your Ordo token is invalid or expired. Run `ordo login` to sign in again.', options: { cause?: unknown } = {}) {
    super(message, { code: 'unauthorized', status: 401, cause: options.cause });
  }
}

export class InsufficientBalanceError extends OrdoError {
  constructor(balanceCents?: number, message?: string) {
    const balance = balanceCents === undefined ? undefined : formatMoney(balanceCents);
    const detail = message ? `${message.replace(/[.\s]+$/, '')}. ` : '';
    super(
      `${detail}Insufficient balance${balance ? ` (current balance ${balance})` : ''}. Top up your Ordo balance in the @Ordo bot on Telegram, then try again.`,
      { code: 'insufficient_balance', status: 402, balanceCents },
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
