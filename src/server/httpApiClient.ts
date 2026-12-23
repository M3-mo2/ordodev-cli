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
  }

  async startDeviceAuth(request: DeviceStartRequest): Promise<DeviceStartResponse> {
    const response = await this.request('/dev/v1/auth/device', {
      method: 'POST',
      body: JSON.stringify(request),
      auth: false,
    });
    if (!response.ok) await this.raiseHttpError(response);
    return (await response.json()) as DeviceStartResponse;
  }

  async pollDeviceToken(deviceCode: string): Promise<TokenPollResult> {
    const response = await this.request('/dev/v1/auth/token', {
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
    const response = await this.request('/dev/v1/me', { method: 'GET' });
    if (!response.ok) await this.raiseHttpError(response);
    return (await response.json()) as MeResponse;
  }

  async logout(): Promise<void> {
    const response = await this.request('/dev/v1/auth/logout', { method: 'POST', auth: true });
    if (!response.ok) await this.raiseHttpError(response);
  }

  async chat(request: ChatRequest, handlers: ChatStreamHandlers, signal?: AbortSignal): Promise<void> {
    const response = await this.request('/dev/v1/chat', {
      method: 'POST',
      body: JSON.stringify(request),
      headers: { Accept: 'text/event-stream' },
      signal,
    });
    if (!response.ok) await this.raiseHttpError(response);
    if (!response.body) throw new ServerError(response.status, 'Ordo server returned an empty stream.');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const parser = new SseParser();
    const emit = (events: SseEvent[]): void => {
      for (const raw of events) {
        if (raw.data === '') continue;
        handlers.onEvent(parseServerEvent(raw));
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
    } catch (error) {
      if (isAbortError(error, signal)) throw new AbortedError();
      if (error instanceof OrdoError) throw error;
      throw new NetworkError(undefined, { cause: error });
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
      if (error instanceof OrdoError) throw error;
      throw new NetworkError('TLS certificate pin verification failed.', { cause: error });
    }
  }

  private async request(
    path: string,
    options: { method: string; body?: string; headers?: Record<string, string>; auth?: boolean; signal?: AbortSignal },
  ): Promise<Response> {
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
      let response: Response;
      try {
        response = await this.fetchImpl(url.toString(), {
          method: options.method,
          headers,
          body: options.body,
          signal: options.signal,
          redirect: 'manual',
        });
      } catch (error) {
        if (isAbortError(error, options.signal)) throw new AbortedError();
        if (error instanceof OrdoError) throw error;
        throw new NetworkError(undefined, { cause: error });
      }
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) return response;
        const next = new URL(location, url);
        if (next.host !== url.host) {
          throw new NetworkError(
            `Refusing redirect from ${url.host} to a different host (${next.host}).`,
          );
        }
        if (redirects === 5) throw new NetworkError('Too many redirects.');
        url = next;
        continue;
      }
      return response;
    }
    throw new NetworkError('Too many redirects.');
  }

  private async raiseHttpError(response: Response): Promise<never> {
    let code = '';
    let message = '';
    let balanceCredits: number | undefined;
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
      throw new AuthError(message ? `${message} Run \`ordo login\` to sign in again.` : undefined);
    }
    if (response.status === 402 || code === 'insufficient_balance') {
      throw new InsufficientBalanceError(balanceCredits, message || undefined);
    }
    if (response.status === 429 || code === 'rate_limited') {
      throw new RateLimitError(message || undefined);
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
