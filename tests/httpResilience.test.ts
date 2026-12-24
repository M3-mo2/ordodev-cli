import { describe, expect, it, vi } from 'vitest';
import {
  AuthError,
  InvalidRequestError,
  NetworkError,
  RateLimitError,
  ServerError,
} from '../src/core/errors.js';
import { HttpApiClient, type FetchLike } from '../src/server/httpApiClient.js';
import type { ChatRequest, ServerEvent } from '../src/core/types.js';

const device = { deviceId: 'device-1', deviceSecret: 'device-secret-0123456789' };
const token = 'token-0123456789';

function makeClient(fetchImpl: FetchLike, options: {
  sleep?: (ms: number) => Promise<void>;
  retryDelaysMs?: readonly number[];
  requestTimeoutMs?: number;
} = {}): HttpApiClient {
  return new HttpApiClient({
    baseUrl: 'https://api.ordodev.test',
    token,
    deviceCredentials: device,
    now: () => new Date('2026-01-01T00:00:00.000Z'),
    nonce: () => `nonce-${Math.random()}`,
    fetchImpl,
    requestTimeoutMs: options.requestTimeoutMs ?? 1000,
    retryDelaysMs: options.retryDelaysMs,
    sleep: options.sleep,
  });
}

function meResponse(): Response {
  return new Response(
    JSON.stringify({ user: { telegram_id: 1, username: 'u' }, balance_cents: 3, currency: 'USD' }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function sseResponse(events: ServerEvent[]): Response {
  const body = events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('');
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

const chatRequest: ChatRequest = {
  session_id: 's1',
  cwd: '/work',
  messages: [{ role: 'user', content: 'hi' }],
};

describe('API retries, backoff and friendly errors', () => {
  it('retries idempotent GET network errors with 400/1200/3000 ms backoff then succeeds', async () => {
    let calls = 0;
    const delays: number[] = [];
    const client = makeClient(
      async () => {
        calls += 1;
        if (calls <= 2) throw new TypeError('fetch failed');
        return meResponse();
      },
      { sleep: async (ms) => void delays.push(ms) },
    );
    const result = await client.me();
    expect(result.user.username).toBe('u');
    expect(calls).toBe(3);
    expect(delays).toEqual([400, 1200]);
  });

  it('retries 502/503/504 up to three times and never retries other 4xx/500', async () => {
    const delays: number[] = [];
    for (const status of [502, 503, 504]) {
      let calls = 0;
      const client = makeClient(
        async () => {
          calls += 1;
          if (calls <= 3) {
            return new Response(JSON.stringify({ message: 'temporary' }), {
              status,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return meResponse();
        },
        { sleep: async (ms) => void delays.push(ms) },
      );
      await client.me();
      expect(calls).toBe(4);
    }
    expect(delays).toEqual([400, 1200, 3000, 400, 1200, 3000, 400, 1200, 3000]);

    for (const status of [400, 401, 500]) {
      const fetchImpl = vi.fn(async () =>
        new Response(JSON.stringify({ message: 'no retry' }), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      const client = makeClient(fetchImpl, { sleep: async () => undefined });
      await expect(client.me()).rejects.toBeInstanceOf(
        status === 400 ? InvalidRequestError : status === 401 ? AuthError : ServerError,
      );
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
  });

  it('honours Retry-After on 429, waits, then shows the wait time when still limited', async () => {
    const delays: number[] = [];
    let calls = 0;
    const client = makeClient(
      async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(JSON.stringify({ message: 'slow down' }), {
            status: 429,
            headers: { 'Retry-After': '2', 'Content-Type': 'application/json' },
          });
        }
        return meResponse();
      },
      { sleep: async (ms) => void delays.push(ms) },
    );
    await client.me();
    expect(calls).toBe(2);
    expect(delays).toEqual([2000]);

    let limitedCalls = 0;
    const limited = makeClient(
      async () => {
        limitedCalls += 1;
        return new Response(JSON.stringify({ code: 'rate_limited' }), {
          status: 429,
          headers: { 'Retry-After': '3', 'Content-Type': 'application/json' },
        });
      },
      { sleep: async () => undefined },
    );
    await expect(limited.me()).rejects.toMatchObject({
      name: 'RateLimitError',
      retryAfterSeconds: 3,
      message: expect.stringMatching(/Try again in 3s/i),
    });
    expect(limitedCalls).toBe(4);

    const noHeader = vi.fn(async () =>
      new Response(JSON.stringify({ message: 'limited' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await expect(makeClient(noHeader, { sleep: async () => undefined }).me()).rejects.toBeInstanceOf(
      RateLimitError,
    );
    expect(noHeader).toHaveBeenCalledTimes(1);
  });

  it('never retries non-idempotent POST logout on network errors', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const client = makeClient(fetchImpl, { sleep: async () => undefined });
    await expect(client.logout()).rejects.toBeInstanceOf(NetworkError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('maps offline and timeout network failures to friendly messages', async () => {
    const offline = makeClient(
      async () => {
        throw new TypeError('fetch failed');
      },
      { retryDelaysMs: [], sleep: async () => undefined },
    );
    await expect(offline.me()).rejects.toMatchObject({
      code: 'network_error',
      message: expect.stringMatching(/offline|unreachable|connection/i),
    });

    const hanging = makeClient(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
      { retryDelaysMs: [], requestTimeoutMs: 25, sleep: async () => undefined },
    );
    await expect(hanging.me()).rejects.toMatchObject({
      code: 'network_error',
      message: expect.stringMatching(/timed out/i),
    });
  });

  it('shows auth-expired responses with a re-login instruction without retrying', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ code: 'unauthorized', message: 'expired' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const client = makeClient(fetchImpl, { sleep: async () => undefined });
    await expect(client.me()).rejects.toMatchObject({
      name: 'AuthError',
      message: expect.stringMatching(/ordo login/i),
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('retries chat on connect failures before the first token, without duplicating events', async () => {
    let calls = 0;
    const delays: number[] = [];
    const client = makeClient(
      async () => {
        calls += 1;
        if (calls === 1) throw new TypeError('fetch failed');
        return sseResponse([
          { type: 'started', session_id: 's1', model: 'Ordo' },
          { type: 'delta', text: 'hello' },
          { type: 'done', finish_reason: 'stop' },
        ]);
      },
      { sleep: async (ms) => void delays.push(ms) },
    );
    const events: string[] = [];
    await client.chat(chatRequest, { onEvent: (event) => events.push(event.type) });
    expect(calls).toBe(2);
    expect(delays).toEqual([400]);
    expect(events).toEqual(['started', 'delta', 'done']);
  });

  it('retries chat stream failures before the first token but not after a token', async () => {
    const encoder = new TextEncoder();
    let calls = 0;
    const delays: number[] = [];
    const client = makeClient(
      async () => {
        calls += 1;
        if (calls === 1) {
          const failing = new ReadableStream<Uint8Array>({
            pull(controller) {
              controller.error(new Error('socket hang up'));
            },
          });
          return new Response(failing, { status: 200 });
        }
        return sseResponse([
          { type: 'started', session_id: 's1', model: 'Ordo' },
          { type: 'delta', text: 'recovered' },
          { type: 'done', finish_reason: 'stop' },
        ]);
      },
      { sleep: async (ms) => void delays.push(ms) },
    );
    const events: string[] = [];
    await client.chat(chatRequest, { onEvent: (event) => events.push(event.type) });
    expect(calls).toBe(2);
    expect(delays).toEqual([400]);
    expect(events).toEqual(['started', 'delta', 'done']);

    let partialCalls = 0;
    const partialDelays: number[] = [];
    const partialClient = makeClient(
      async () => {
        partialCalls += 1;
        let read = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (read === 0) {
              read += 1;
              controller.enqueue(
                encoder.encode('event: delta\ndata: {"text":"partial"}\n\n'),
              );
              return;
            }
            controller.error(new Error('socket hang up'));
          },
        });
        return new Response(stream, { status: 200 });
      },
      { sleep: async (ms) => void partialDelays.push(ms) },
    );
    const received: ServerEvent[] = [];
    await expect(
      partialClient.chat(chatRequest, { onEvent: (event) => received.push(event) }),
    ).rejects.toBeInstanceOf(NetworkError);
    expect(partialCalls).toBe(1);
    expect(partialDelays).toEqual([]);
    expect(received.map((event) => event.type)).toEqual(['delta']);
  });
});
