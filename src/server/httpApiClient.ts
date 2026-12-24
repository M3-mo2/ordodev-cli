/** Fetch-based implementation of the Ordo server protocol (see docs/PROTOCOL.md). */

import {
  AbortedError,
  AuthError,
  ConfigError,
  InsufficientBalanceError,
  InvalidRequestError,
  NetworkError,
  OrdoError,
  RateLimitError,
  ServerError,
  networkFailureMessage,
  parseRetryAfterSeconds,
} from '../core/errors.js';
import { resolveCredits } from '../core/credits.js';
import type { ApiClient } from '../core/interfaces.js';
import { SseParser, type SseEvent } from '../core/sse.js';
import type {
  ChatRequest,
  ChatStreamHandlers,
  DeviceCredentials,
  DeviceStartRequest,
  DeviceStartResponse,
  MeResponse,
  ServerEvent,
  TokenPollResult,
} from '../core/types.js';
import { ORDODEV_BUILD_HASH, VERSION } from '../version.js';
import { createNonce, signRequest, unixTimestampSeconds } from './requestSignature.js';
import { verifyTlsPins, type PinVerifier } from './tlsPins.js';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type DeviceCredentialsSource =
  | DeviceCredentials
  | null
  | (() => Promise<DeviceCredentials | null>);

export const RETRY_DELAYS_MS: readonly number[] = [400, 1200, 3000];
export const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;

export interface HttpApiClientOptions {
  baseUrl: string;
  token?: string | null;
  fetchImpl?: FetchLike;
  deviceCredentials?: DeviceCredentialsSource;
  clientVersion?: string;
  tlsPins?: readonly string[];
  pinVerifier?: PinVerifier;
  now?: () => Date;
  nonce?: () => string;
  retryDelaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
  requestTimeoutMs?: number;
}

interface RequestOptions {
  method: string;
  body?: string;
  headers?: Record<string, string>;
  auth?: boolean;
  signal?: AbortSignal;
}

const SIGNATURE_ERROR_MESSAGES: Record<string, string> = {
  missing_device_secret:
    'This login is missing its device secret. Run `ordo login` to sign in again.',
  bad_signature:
    'The server rejected the request signature. If this persists, run `ordo login` again.',
  stale_timestamp:
    'The server rejected the request timestamp as stale. Check the device clock and try again.',
  replayed_nonce:
    'The server rejected the request nonce as replayed. Try the request again.',
  missing_signature:
    'The request was missing its signature. Run `ordo login` again to refresh credentials.',
};

const RETRYABLE_HTTP_STATUSES = new Set([502, 503, 504]);

type StreamResult =
  | { kind: 'ok' }
  | { kind: 'retry'; error: unknown };

export class HttpApiClient implements ApiClient {
  private readonly baseUrl: string;
  private readonly token: string | null;
  private readonly fetchImpl: FetchLike;
  private readonly deviceCredentials: DeviceCredentialsSource;
  private readonly clientVersion: string;
  private readonly tlsPins: readonly string[];
  private readonly pinVerifier: PinVerifier;
  private readonly now: () => Date;
  private readonly nonce: () => string;
  private readonly retryDelays: readonly number[];
  private readonly sleepImpl: ((ms: number) => Promise<void>) | undefined;
  private readonly requestTimeoutMs: number;
  private readonly verifiedOrigins = new Set<string>();

  constructor(options: HttpApiClientOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.token = options.token ?? null;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.deviceCredentials = options.deviceCredentials ?? null;
    this.clientVersion = options.clientVersion ?? VERSION;
    this.tlsPins = [...(options.tlsPins ?? [])];
    this.pinVerifier = options.pinVerifier ?? verifyTlsPins;
    this.now = options.now ?? (() => new Date());
    this.nonce = options.nonce ?? createNonce;
    this.retryDelays = [...(options.retryDelaysMs ?? RETRY_DELAYS_MS)];
    this.sleepImpl = options.sleep;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  async startDeviceAuth(request: DeviceStartRequest): Promise<DeviceStartResponse> {
    const response = await this.requestOnce('/dev/v1/auth/device', {
      method: 'POST',
      body: JSON.stringify(request),
      auth: false,
    });
    if (!response.ok) await this.raiseHttpError(response);
    return (await response.json()) as DeviceStartResponse;
  }

  async pollDeviceToken(deviceCode: string): Promise<TokenPollResult> {
    const response = await this.requestOnce('/dev/v1/auth/token', {
      method: 'POST',
      body: JSON.stringify({ device_code: deviceCode }),
      auth: false,
    });
    if (response.status === 200) {
      const body = (await response.json()) as {
        token: string;
        user: MeResponse['user'];
        device_id?: unknown;
        device_secret?: unknown;
      };
      return {
        status: 'ok',
        token: body.token,
        user: body.user,
        ...(typeof body.device_id === 'string' && body.device_id.length > 0
          ? { deviceId: body.device_id }
          : {}),
        ...(typeof body.device_secret === 'string' && body.device_secret.length > 0
          ? { deviceSecret: body.device_secret }
          : {}),
      };
    }
    if (response.status === 202) return { status: 'pending' };
    if (response.status === 410) return { status: 'expired' };
    if (response.status === 404) return { status: 'unknown_code' };
    await this.raiseHttpError(response);
    throw new ServerError(response.status);
  }

  async me(): Promise<MeResponse> {
    const response = await this.requestWithRetry('/dev/v1/me', { method: 'GET' });
    if (!response.ok) await this.raiseHttpError(response);
    return (await response.json()) as MeResponse;
  }

  async logout(): Promise<void> {
    const response = await this.requestOnce('/dev/v1/auth/logout', { method: 'POST', auth: true });
    if (!response.ok) await this.raiseHttpError(response);
  }

  async chat(request: ChatRequest, handlers: ChatStreamHandlers, signal?: AbortSignal): Promise<void> {
    const delays = this.retryDelays;
    for (let attempt = 0; ; attempt += 1) {
      let response: Response;
      try {
        response = await this.requestOnce('/dev/v1/chat', {
          method: 'POST',
          body: JSON.stringify(request),
          headers: { Accept: 'text/event-stream' },
          signal,
        });
      } catch (error) {
        if (error instanceof AbortedError || signal?.aborted) throw new AbortedError();
        if (attempt < delays.length && isRetryableTransportError(error)) {
          await this.sleep(delays[attempt]!, signal);
          continue;
        }
        throw error;
      }
      if (!response.ok) {
        const retryableStatus = isRetryableStatus(response.status);
        const retryAfterSeconds =
          response.status === 429
            ? parseRetryAfterSeconds(response.headers.get('retry-after'), this.now().getTime())
            : undefined;
        const canRetry =
          attempt < delays.length &&
          (retryableStatus || (response.status === 429 && retryAfterSeconds !== undefined));
        if (canRetry) {
          await cancelResponseBody(response);
          const waitMs =
            response.status === 429 && retryAfterSeconds !== undefined
              ? retryAfterSeconds * 1000
              : delays[attempt]!;
          await this.sleep(waitMs, signal);
          continue;
        }
        await this.raiseHttpError(response);
      }
      if (!response.body) throw new ServerError(response.status, 'Ordo server returned an empty stream.');

      const outcome = await this.readChatStream(response, handlers, signal);
      if (outcome.kind === 'ok') return;
      if (outcome.kind === 'retry') {
        if (attempt < delays.length) {
          await this.sleep(delays[attempt]!, signal);
          continue;
        }
        throw new NetworkError(networkFailureMessage(outcome.error), {
          cause: outcome.error,
          code: 'network_error',
        });
      }
    }
  }

  private async readChatStream(
    response: Response,
    handlers: ChatStreamHandlers,
    signal?: AbortSignal,
  ): Promise<StreamResult> {
    const body = response.body;
    if (!body) return { kind: 'ok' };
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const parser = new SseParser();
    let tokenSeen = false;
    let buffered: ServerEvent[] = [];

    const deliver = (event: ServerEvent): void => {
      if (tokenSeen) {
        handlers.onEvent(event);
        return;
      }
      buffered.push(event);
      if (isTokenEvent(event)) {
        tokenSeen = true;
        const toEmit = buffered;
        buffered = [];
        for (const item of toEmit) handlers.onEvent(item);
      }
    };

    const emit = (events: SseEvent[]): void => {
      for (const raw of events) {
        if (raw.data === '') continue;
        deliver(parseServerEvent(raw));
      }
    };

    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) emit(parser.feed(decoder.decode(value, { stream: true })));
      }
      const tail = decoder.decode();
      if (tail) emit(parser.feed(tail));
      emit(parser.finish());
      if (buffered.length > 0) {
        const remaining = buffered;
        buffered = [];
        for (const event of remaining) handlers.onEvent(event);
      }
      return { kind: 'ok' };
    } catch (error) {
      if (isAbortError(error, signal)) throw new AbortedError();
      if (error instanceof OrdoError) throw error;
      if (!tokenSeen) return { kind: 'retry', error };
      throw new NetworkError(networkFailureMessage(error), { cause: error, code: 'network_error' });
    } finally {
      reader.releaseLock();
    }
  }

  private async resolveDeviceCredentials(): Promise<DeviceCredentials | null> {
    const source = this.deviceCredentials;
    if (typeof source === 'function') return source();
    return source;
  }

  private async signHeaders(
    method: string,
    pathname: string,
    body: string | undefined,
  ): Promise<Record<string, string>> {
    if (!this.token) return {};
    const device = await this.resolveDeviceCredentials();
    if (!device || !device.deviceId || !device.deviceSecret) {
      throw new AuthError(
        SIGNATURE_ERROR_MESSAGES.missing_device_secret,
        { code: 'missing_device_secret' },
      );
    }
    const timestamp = unixTimestampSeconds(this.now());
    const nonce = this.nonce();
    const signature = signRequest({
      method,
      path: pathname,
      body,
      timestamp,
      nonce,
      deviceSecret: device.deviceSecret,
    });
    return {
      'X-Ordo-Device': device.deviceId,
      'X-Ordo-Timestamp': timestamp,
      'X-Ordo-Nonce': nonce,
      'X-Ordo-Signature': signature,
    };
  }

  private async ensurePins(url: URL): Promise<void> {
    if (this.tlsPins.length === 0 || url.protocol !== 'https:') return;
    const key = `${url.origin}|${this.tlsPins.join(',')}`;
    if (this.verifiedOrigins.has(key)) return;
    try {
      await this.pinVerifier(url, this.tlsPins);
      this.verifiedOrigins.add(key);
    } catch (error) {
      if (error instanceof NetworkError) {
        throw new NetworkError(error.message, { cause: error, code: 'tls_pin_error' });
      }
      if (error instanceof OrdoError) throw error;
      throw new NetworkError('TLS certificate pin verification failed.', {
        cause: error,
        code: 'tls_pin_error',
      });
    }
  }

  private async requestWithRetry(path: string, options: RequestOptions): Promise<Response> {
    const delays = this.retryDelays;
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await this.requestOnce(path, options);
        const retryableStatus = isRetryableStatus(response.status);
        const retryAfterSeconds =
          response.status === 429
            ? parseRetryAfterSeconds(response.headers.get('retry-after'), this.now().getTime())
            : undefined;
        const canRetry =
          attempt < delays.length &&
          (retryableStatus || (response.status === 429 && retryAfterSeconds !== undefined));
        if (canRetry) {
          await cancelResponseBody(response);
          const waitMs =
            response.status === 429 && retryAfterSeconds !== undefined
              ? retryAfterSeconds * 1000
              : delays[attempt]!;
          await this.sleep(waitMs, options.signal);
          continue;
        }
        return response;
      } catch (error) {
        if (error instanceof AbortedError || options.signal?.aborted) throw new AbortedError();
        if (attempt >= delays.length || !isRetryableTransportError(error)) throw error;
        await this.sleep(delays[attempt]!, options.signal);
      }
    }
  }

  private async requestOnce(path: string, options: RequestOptions): Promise<Response> {
    let url = new URL(`${this.baseUrl}${path}`);
    for (let redirects = 0; redirects <= 5; redirects += 1) {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Ordo-Client-Version': this.clientVersion,
        'X-Ordo-Build-Hash': ORDODEV_BUILD_HASH,
        ...(options.headers ?? {}),
      };
      if (options.auth !== false && this.token) {
        headers.Authorization = `Bearer ${this.token}`;
        Object.assign(headers, await this.signHeaders(options.method, url.pathname, options.body));
      }
      await this.ensurePins(url);
      const response = await this.fetchWithTimeout(url, options, headers);
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) return response;
        const next = new URL(location, url);
        if (next.host !== url.host) {
          throw new NetworkError(
            `Refusing redirect from ${url.host} to a different host (${next.host}).`,
            { code: 'redirect_refused' },
          );
        }
        if (redirects === 5) {
          throw new NetworkError('Too many redirects.', { code: 'too_many_redirects' });
        }
        url = next;
        continue;
      }
      return response;
    }
    throw new NetworkError('Too many redirects.', { code: 'too_many_redirects' });
  }

  private async fetchWithTimeout(
    url: URL,
    options: RequestOptions,
    headers: Record<string, string>,
  ): Promise<Response> {
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort();
    if (options.signal) {
      if (options.signal.aborted) throw new AbortedError();
      options.signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer =
      this.requestTimeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, this.requestTimeoutMs)
        : null;
    try {
      return await this.fetchImpl(url.toString(), {
        method: options.method,
        headers,
        body: options.body,
        signal: controller.signal,
        redirect: 'manual',
      });
    } catch (error) {
      if (options.signal?.aborted) throw new AbortedError();
      if (isAbortError(error, options.signal) && !timedOut) throw new AbortedError();
      if (error instanceof OrdoError) throw error;
      const detail = timedOut
        ? 'The request timed out. The connection may be slow or unavailable.'
        : networkFailureMessage(error);
      throw new NetworkError(detail, { cause: error, code: 'network_error' });
    } finally {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  private async sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new AbortedError();
    const waitMs = Math.max(0, ms);
    if (this.sleepImpl) {
      await this.sleepImpl(waitMs);
      if (signal?.aborted) throw new AbortedError();
      return;
    }
    if (waitMs === 0) return;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      }, waitMs);
      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        reject(new AbortedError());
      };
      const cleanup = () => signal?.removeEventListener('abort', onAbort);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async raiseHttpError(response: Response): Promise<never> {
    let code = '';
    let message = '';
    let balanceCredits: number | undefined;
    const retryAfterSeconds =
      response.status === 429
        ? parseRetryAfterSeconds(response.headers.get('retry-after'), this.now().getTime())
        : undefined;
    try {
      const body = (await response.json()) as {
        code?: string;
        message?: string;
        balance_cents?: number;
        balance_credits?: number;
      };
      code = body.code ?? '';
      message = body.message ?? '';
      balanceCredits = resolveCredits(body.balance_credits, body.balance_cents);
    } catch {
      // non-JSON error body
    }
    const signatureMessage = SIGNATURE_ERROR_MESSAGES[code];
    if (signatureMessage) {
      const detail = message && !signatureMessage.includes(message) ? ` (${message})` : '';
      throw new AuthError(`${signatureMessage}${detail}`, { code });
    }
    if (response.status === 401 || code === 'unauthorized') {
      throw new AuthError(message ? `${message.replace(/[.\s]+$/, '')}. Run \`ordo login\` to sign in again.` : undefined);
    }
    if (response.status === 402 || code === 'insufficient_balance') {
      throw new InsufficientBalanceError(balanceCredits, message || undefined);
    }
    if (response.status === 429 || code === 'rate_limited') {
      throw new RateLimitError(
        message || undefined,
        retryAfterSeconds !== undefined ? { retryAfterSeconds } : undefined,
      );
    }
    if (response.status === 400 || code === 'invalid_request') {
      throw new InvalidRequestError(message || undefined);
    }
    if (response.status >= 500) throw new ServerError(response.status, message || undefined);
    throw new OrdoError(message || `Unexpected server response (HTTP ${response.status}).`, {
      code: code || 'http_error',
      status: response.status,
      balanceCredits,
    });
  }
}

function isRetryableStatus(status: number): boolean {
  return RETRYABLE_HTTP_STATUSES.has(status);
}

function isRetryableTransportError(error: unknown): boolean {
  return error instanceof NetworkError && error.code === 'network_error';
}

function isTokenEvent(event: ServerEvent): boolean {
  switch (event.type) {
    case 'delta':
      return event.text.length > 0;
    case 'tool_calls':
    case 'usage':
    case 'done':
    case 'error':
      return true;
    default:
      return false;
  }
}

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Body may already be consumed or locked; ignore.
  }
}

function normalizeBaseUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ConfigError(`Invalid API base URL: ${raw}`);
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalhost(parsed.hostname))) {
    throw new ConfigError(
      `Refusing insecure API origin ${parsed.origin}. Use an https:// base URL (http://localhost is allowed for local development).`,
    );
  }
  return raw.replace(/\/+$/, '');
}

function isLocalhost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

function parseServerEvent(raw: SseEvent): ServerEvent {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.data);
  } catch (error) {
    throw new OrdoError('Ordo server sent malformed event data.', { code: 'invalid_response', cause: error });
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new OrdoError('Ordo server sent a malformed event.', { code: 'invalid_response' });
  }
  const obj = parsed as Record<string, unknown>;
  const type = raw.event ?? (typeof obj.type === 'string' ? obj.type : undefined);
  if (!type) throw new OrdoError('Ordo server event is missing a name.', { code: 'invalid_response' });
  return { ...obj, type } as ServerEvent;
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}
