/** Fetch-based implementation of the Ordo server protocol (see docs/PROTOCOL.md). */

import {
  AbortedError,
  AuthError,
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
  DeviceStartRequest,
  DeviceStartResponse,
  MeResponse,
  ServerEvent,
  TokenPollResult,
} from '../core/types.js';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HttpApiClientOptions {
  baseUrl: string;
  token?: string | null;
  fetchImpl?: FetchLike;
}

export class HttpApiClient implements ApiClient {
  private readonly baseUrl: string;
  private readonly token: string | null;
  private readonly fetchImpl: FetchLike;

  constructor(options: HttpApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token ?? null;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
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
      const body = (await response.json()) as { token: string; user: MeResponse['user'] };
      return { status: 'ok', token: body.token, user: body.user };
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
    const response = await this.request(
      '/dev/v1/chat',
      {
        method: 'POST',
        body: JSON.stringify(request),
        headers: { Accept: 'text/event-stream' },
        signal,
      },
    );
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

  private async request(
    path: string,
    options: { method: string; body?: string; headers?: Record<string, string>; auth?: boolean; signal?: AbortSignal },
  ): Promise<Response> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers ?? {}),
    };
    if (options.auth !== false && this.token) headers.Authorization = `Bearer ${this.token}`;
    try {
      return await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: options.method,
        headers,
        body: options.body,
        signal: options.signal,
      });
    } catch (error) {
      if (isAbortError(error, options.signal)) throw new AbortedError();
      throw new NetworkError(undefined, { cause: error });
    }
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
