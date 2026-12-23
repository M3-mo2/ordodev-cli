/**
 * Canonical request signing shared with the Ordo server.
 *
 * canonical = METHOD + "\n" + PATH + "\n" + lowercase_hex(sha256(body)) + "\n" + TIMESTAMP + "\n" + NONCE
 * signature = hex(HMAC-SHA256(device_secret, canonical))
 */

import { createHash, createHmac, randomBytes } from 'node:crypto';

export const EMPTY_BODY_SHA256 =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

export interface SignedRequestInput {
  method: string;
  path: string;
  body?: string | Buffer | Uint8Array;
  timestamp: string | number;
  nonce: string;
  deviceSecret: string;
}

export function bodyHash(body?: string | Buffer | Uint8Array): string {
  if (body === undefined) return EMPTY_BODY_SHA256;
  const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body);
  if (bytes.length === 0) return EMPTY_BODY_SHA256;
  return createHash('sha256').update(bytes).digest('hex');
}

export function canonicalPath(path: string): string {
  let value = path;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    try {
      value = new URL(value).pathname;
    } catch {
      // Fall through with the raw value.
    }
  }
  const cut = value.search(/[?#]/);
  if (cut !== -1) value = value.slice(0, cut);
  if (value === '') return '/';
  return value.startsWith('/') ? value : `/${value}`;
}

export function buildCanonicalRequest(input: SignedRequestInput): string {
  return [
    input.method.toUpperCase(),
    canonicalPath(input.path),
    bodyHash(input.body),
    String(input.timestamp),
    input.nonce,
  ].join('\n');
}

export function signRequest(input: SignedRequestInput): string {
  const canonical = buildCanonicalRequest(input);
  return createHmac('sha256', Buffer.from(input.deviceSecret, 'utf8'))
    .update(canonical, 'utf8')
    .digest('hex');
}

export function createNonce(): string {
  return randomBytes(16).toString('hex');
}

export function unixTimestampSeconds(now: Date = new Date()): string {
  return String(Math.floor(now.getTime() / 1000));
}
