import { describe, expect, it, vi } from 'vitest';
import { NetworkError, RateLimitError } from '../../src/core/errors.js';
import { HttpApiClient, type FetchLike } from '../../src/server/httpApiClient.js';
import type { ChatRequest, ServerEvent } from '../../src/core/types.js';
import { formatCliError } from '../../src/cli/errorFormat.js';
import { SseParser } from '../../src/core/sse.js';

const device = { deviceId: 'audit-device', deviceSecret: 'audit-device-secret-0123456789' };
const token = 'audit-token-0123456789';

function makeClient(
  fetchImpl: FetchLike,
  options: Partial<ConstructorParameters<typeof HttpApiClient>[0]> = {},
): HttpApiClient {
  return new HttpApiClient({
    baseUrl: 'https://api.ordodev.test',
    token,
    deviceCredentials: device,
    now: () => new Date('2026-01-01T00:00:00.000Z'),
    nonce: () => 'audit-nonce',
    fetchImpl,
    ...options,
  });
}

function meResponse(): Response {
  return new Response(
    JSON.stringify({ user: { telegram_id: 1, username: 'auditor' }, balance_cents: 3, currency: 'USD' }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function sse(events: ServerEvent[]): Response {
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

const chatRequest: ChatRequest = {
  session_id: 'audit-s',
  cwd: '/work',
  messages: [{ role: 'user', content: 'hi' }],
};

describe('[AUDIT] HTTP transport / protocol findings', () => {
  it('A-HTTPS-DOWNGRADE: same-host redirect from https to http is accepted and sends Authorization + signature in clear', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
      if (calls.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://api.ordodev.test/dev/v2/me' },
        });
      }
      return meResponse();
    };
    await makeClient(fetchImpl).me();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.url).toBe('http://api.ordodev.test/dev/v2/me');
    expect(calls[1]!.headers.Authorization).toBe(`Bearer ${token}`);
    expect(calls[1]!.headers['X-Ordo-Signature']).toBeTruthy();
    expect(calls[1]!.headers['X-Ordo-Device']).toBe(device.deviceId);
  });

  it('A-429-UNBOUNDED: Retry-After is slept verbatim with no upper bound', async () => {
    const sleeps: number[] = [];
    const fetchImpl = vi.fn<FetchLike>(async () =>
      new Response(JSON.stringify({ code: 'rate_limited' }), {
        status: 429,
        headers: { 'Retry-After': '999999', 'Content-Type': 'application/json' },
      }),
    );
    const client = makeClient(fetchImpl, {
      retryDelaysMs: [1],
      sleep: async (ms) => void sleeps.push(ms),
    });
    await expect(client.me()).rejects.toBeInstanceOf(RateLimitError);
    expect(sleeps).toEqual([999999_000]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('A-MALFORMED-RETRY: a delta event with missing text is misclassified as a network error and retried 4x', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => {
      return new Response('event: delta\ndata: {"type":"delta"}\n\n', {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    });
    const client = makeClient(fetchImpl, { retryDelaysMs: [0, 0, 0], sleep: async () => undefined });
    const events: ServerEvent[] = [];
    await expect(
      client.chat(chatRequest, { onEvent: (event) => events.push(event) }),
    ).rejects.toMatchObject({ name: 'NetworkError', code: 'network_error' });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(events).toEqual([]);
  });

  it('A-MALFORMED-TOOLCALLS: tool_calls event with non-array calls crashes event handling', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => {
      return new Response('event: tool_calls\ndata: {"type":"tool_calls","calls":{}}\n\n', {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    });
    const client = makeClient(fetchImpl, { retryDelaysMs: [], sleep: async () => undefined });
    const received: ServerEvent[] = [];
    // The malformed payload is delivered unvalidated; downstream push(...calls) then throws.
    await client.chat(chatRequest, { onEvent: (event) => received.push(event) });
    const malformed = received[0] as unknown as { calls: unknown };
    expect(Array.isArray(malformed.calls)).toBe(false);
  });

  it('A-REDIRECT-ERROR-LEAK: custom endpoint hostnames leak through formatCliError', () => {
    const error = new NetworkError('Refusing redirect from api.internal.example to evil.internal.example.');
    const formatted = formatCliError(error, false);
    expect(formatted).toContain('api.internal.example');
    expect(formatted).toContain('evil.internal.example');
  });

  it('A-SSE-DONE: SSE [DONE] sentinel is not understood and becomes invalid_response', () => {
    expect(() => {
      const parser = new SseParser();
      const events = parser.feed('data: [DONE]\n\n');
      expect(events).toEqual([{ event: undefined, data: '[DONE]' }]);
      // parseServerEvent is private; mirror its JSON.parse to document the failure mode.
      JSON.parse(events[0]!.data);
    }).toThrow(SyntaxError);
  });

  it('A-FINISH-STOP-WITH-TOOLS: finish_reason=stop + tool_calls payload is accepted by isTokenEvent but treated as a pure text stop', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () =>
      sse([
        {
          type: 'tool_calls',
          calls: [{ id: 'c1', name: 'read_file', arguments: { path: 'a.txt' } }],
        },
        { type: 'done', finish_reason: 'stop' },
      ]),
    );
    const events: ServerEvent[] = [];
    await makeClient(fetchImpl).chat(chatRequest, { onEvent: (event) => events.push(event) });
    expect(events.map((event) => event.type)).toEqual(['tool_calls', 'done']);
  });
});
