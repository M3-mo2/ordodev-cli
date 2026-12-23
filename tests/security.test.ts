import { describe, expect, it, vi } from 'vitest';
import { ConfigError, NetworkError } from '../src/core/errors.js';
import { ConsoleLogger } from '../src/system/logger.js';
import { formatCliError } from '../src/cli/errorFormat.js';
import { redactString, redactValue } from '../src/core/redact.js';
import { HttpApiClient, type FetchLike } from '../src/server/httpApiClient.js';
import {
  EMPTY_BODY_SHA256,
  buildCanonicalRequest,
  signRequest,
} from '../src/server/requestSignature.js';
import { parseTlsPins } from '../src/server/tlsPins.js';
import { readEnv } from '../src/config/env.js';
import type { ChatRequest } from '../src/core/types.js';

const device = { deviceId: 'device-1', deviceSecret: 'super-device-secret-0123456789' };
const token = 'super-token-0123456789';

function client(
  fetchImpl: FetchLike,
  options: Partial<ConstructorParameters<typeof HttpApiClient>[0]> = {},
): HttpApiClient {
  return new HttpApiClient({
    baseUrl: 'https://api.ordodev.test',
    token,
    deviceCredentials: device,
    now: () => new Date('2026-01-01T00:00:00.000Z'),
    nonce: () => 'abc123',
    fetchImpl,
    ...options,
  });
}

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
}

describe('request signature contract', () => {
  it('matches the shared POST vector', () => {
    const signature = signRequest({
      method: 'POST',
      path: '/dev/v1/chat',
      body: '{"a":1}',
      timestamp: '1700000000',
      nonce: 'abc123',
      deviceSecret: 'test-secret',
    });
    expect(signature).toBe('224aa5701bfe4ae8b33a3842ddbc1b9c084d88eac32862c808ee3e3fbff26394');
  });

  it('hashes an empty body for GET and includes only the pathname in canonical input', () => {
    const canonical = buildCanonicalRequest({
      method: 'GET',
      path: '/dev/v1/me?ignored=1',
      timestamp: '1700000001',
      nonce: 'deadbeef',
      deviceSecret: 'test-secret',
    });
    expect(canonical).toBe(
      `GET\n/dev/v1/me\n${EMPTY_BODY_SHA256}\n1700000001\ndeadbeef`,
    );
    expect(
      signRequest({
        method: 'GET',
        path: '/dev/v1/me',
        timestamp: '1700000001',
        nonce: 'deadbeef',
        deviceSecret: 'test-secret',
      }),
    ).toBe('682fadbec4483d8b0b261a119ebec4c80ebe584e0164272edf8033d85f44547e');
  });

  it('signs chat, me, logout and rotates headers while keeping bootstrap endpoints unsigned', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl: FetchLike = async (url, init = {}) => {
      calls.push({ url, init });
      if (url.endsWith('/dev/v1/chat')) {
        return new Response('event: done\ndata: {"finish_reason":"stop"}\n\n', { status: 200 });
      }
      if (url.endsWith('/dev/v1/auth/device')) {
        return jsonResponse({ device_code: 'd', verification_url: 'https://t.me/x', expires_in: 60 });
      }
      if (url.endsWith('/dev/v1/auth/token')) {
        return jsonResponse({
          token: 'new-token',
          user: { telegram_id: 1, username: 'u' },
          device_id: 'new-device',
          device_secret: 'new-secret',
        });
      }
      if (url.endsWith('/dev/v1/me')) {
        return jsonResponse({ user: { telegram_id: 1, username: 'u' }, balance_cents: 1, currency: 'USD' });
      }
      return jsonResponse({ ok: true });
    };
    let nonce = 0;
    const api = client(fetchImpl, { nonce: () => `nonce-${++nonce}` });

    await api.startDeviceAuth({ client_version: '1', platform: 'linux', hostname: 'h' });
    const polled = await api.pollDeviceToken('d');
    expect(polled).toMatchObject({ status: 'ok', deviceId: 'new-device', deviceSecret: 'new-secret' });
    await api.me();
    const request: ChatRequest = { session_id: 's', cwd: '/work', messages: [{ role: 'user', content: 'hi' }] };
    await api.chat(request, { onEvent: () => undefined });
    await api.logout();

    const headersOf = (index: number) => calls[index]!.init.headers as Record<string, string>;
    for (const index of [0, 1]) {
      expect(headersOf(index)['X-Ordo-Client-Version']).toBeTruthy();
      expect(headersOf(index)['X-Ordo-Build-Hash']).toBeTruthy();
      expect(headersOf(index)['X-Ordo-Signature']).toBeUndefined();
      expect(headersOf(index).Authorization).toBeUndefined();
    }
    const expected: Array<{ index: number; method: string; path: string; body?: string }> = [
      { index: 2, method: 'GET', path: '/dev/v1/me' },
      { index: 3, method: 'POST', path: '/dev/v1/chat', body: JSON.stringify(request) },
      { index: 4, method: 'POST', path: '/dev/v1/auth/logout' },
    ];
    for (const entry of expected) {
      const headers = headersOf(entry.index);
      expect(headers['X-Ordo-Device']).toBe(device.deviceId);
      expect(headers['X-Ordo-Client-Version']).toBeTruthy();
      expect(headers.Authorization).toBe(`Bearer ${token}`);
      expect(headers['X-Ordo-Timestamp']).toMatch(/^\d+$/);
      expect(headers['X-Ordo-Nonce']).toMatch(/^nonce-\d+$/);
      expect(headers['X-Ordo-Signature']).toBe(
        signRequest({
          method: entry.method,
          path: entry.path,
          body: entry.body,
          timestamp: headers['X-Ordo-Timestamp']!,
          nonce: headers['X-Ordo-Nonce']!,
          deviceSecret: device.deviceSecret,
        }),
      );
      expect(calls[entry.index]!.init.body).toBe(entry.body);
    }
  });

  it('refuses signed requests when the device secret is missing and tells the user to re-login', async () => {
    const fetchImpl = vi.fn<FetchLike>();
    const api = client(fetchImpl, { deviceCredentials: null });
    await expect(api.me()).rejects.toMatchObject({
      code: 'missing_device_secret',
      message: expect.stringContaining('ordo login'),
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ['missing_device_secret', 'ordo login'],
    ['bad_signature', 'signature'],
    ['stale_timestamp', 'timestamp'],
    ['replayed_nonce', 'nonce'],
    ['missing_signature', 'signature'],
  ])('surfaces 401 %s clearly without retrying', async (code, needle) => {
    const fetchImpl = vi.fn<FetchLike>(async () =>
      jsonResponse({ code, message: 'server detail' }, { status: 401 }),
    );
    const api = client(fetchImpl);
    await expect(api.me()).rejects.toMatchObject({
      code,
      message: expect.stringContaining(needle),
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('refuses insecure origins except explicit localhost development', () => {
    expect(() => new HttpApiClient({ baseUrl: 'http://api.example.com' })).toThrow(ConfigError);
    expect(() => new HttpApiClient({ baseUrl: 'ftp://api.example.com' })).toThrow(ConfigError);
    expect(() => new HttpApiClient({ baseUrl: 'http://127.0.0.1:8080' })).not.toThrow();
    expect(() => new HttpApiClient({ baseUrl: 'http://localhost:8080' })).not.toThrow();
    expect(() => new HttpApiClient({ baseUrl: 'https://api.example.com' })).not.toThrow();
  });

  it('refuses cross-host redirects and re-signs same-host redirects', async () => {
    const blocked = vi.fn<FetchLike>(async () =>
      new Response(null, { status: 302, headers: { location: 'https://evil.example/steal' } }),
    );
    await expect(client(blocked).me()).rejects.toBeInstanceOf(NetworkError);
    expect(blocked).toHaveBeenCalledTimes(1);

    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchImpl: FetchLike = async (url, init = {}) => {
      calls.push({ url, headers: init.headers as Record<string, string> });
      if (calls.length === 1) {
        return new Response(null, { status: 302, headers: { location: '/dev/v2/me' } });
      }
      return jsonResponse({ user: { telegram_id: 1 }, balance_cents: 1, currency: 'USD' });
    };
    await client(fetchImpl).me();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.url).toBe('https://api.ordodev.test/dev/v2/me');
    expect(calls[1]!.headers['X-Ordo-Signature']).toBe(
      signRequest({
        method: 'GET',
        path: '/dev/v2/me',
        timestamp: calls[1]!.headers['X-Ordo-Timestamp']!,
        nonce: calls[1]!.headers['X-Ordo-Nonce']!,
        deviceSecret: device.deviceSecret,
      }),
    );
  });

  it('supports optional SPKI pin verification and reads ORDODEV_TLS_PINS', async () => {
    expect(parseTlsPins(' abc, def ,,')).toEqual(['abc', 'def']);
    const pinVerifier = vi.fn(async (_url: URL, _pins: readonly string[]) => undefined);
    const fetchImpl = vi.fn<FetchLike>(async () =>
      jsonResponse({ user: { telegram_id: 1 }, balance_cents: 1, currency: 'USD' }),
    );
    const api = client(fetchImpl, { tlsPins: ['pin-hash'], pinVerifier });
    await api.me();
    await api.me();
    expect(pinVerifier).toHaveBeenCalledTimes(1);
    expect(pinVerifier.mock.calls[0]![0].hostname).toBe('api.ordodev.test');
    expect(pinVerifier.mock.calls[0]![1]).toEqual(['pin-hash']);

    const failing = client(fetchImpl, {
      tlsPins: ['pin-hash'],
      pinVerifier: async () => {
        throw new NetworkError('pin mismatch');
      },
    });
    await expect(failing.me()).rejects.toThrow('pin mismatch');

    const previous = process.env.ORDODEV_TLS_PINS;
    try {
      process.env.ORDODEV_TLS_PINS = 'one,two';
      expect(readEnv().tlsPins).toEqual(['one', 'two']);
      process.env.ORDODEV_TLS_PINS = '';
      expect(readEnv().tlsPins).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.ORDODEV_TLS_PINS;
      else process.env.ORDODEV_TLS_PINS = previous;
    }
  });

  it('redacts tokens/secrets from logs, errors and structured args', () => {
    const secret = 'device-secret-value';
    expect(redactString(`Authorization: Bearer ${secret}`, [secret])).not.toContain(secret);
    expect(redactString('{"device_secret":"abc12345"}')).not.toContain('abc12345');
    expect(redactValue({ token: 'tok', nested: { ok: 'Bearer xyz' } })).toEqual({
      token: '[REDACTED]',
      nested: { ok: 'Bearer [REDACTED]' },
    });
    expect(formatCliError(new Error(`failed with token=${secret}`), false)).not.toContain(secret);
    expect(formatCliError(new Error(`stack token=${secret}`), true)).not.toContain(secret);

    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const logger = new ConsoleLogger(true);
      logger.debug(`Authorization: Bearer ${secret}`, { device_secret: 'shh', token: 'tok' });
      const logged = spy.mock.calls.flat().map(String).join(' ');
      expect(logged).not.toContain(secret);
      expect(logged).not.toContain('shh');
    } finally {
      spy.mockRestore();
    }
  });
});
