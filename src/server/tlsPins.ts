/** Optional TLS SPKI pin verification (ORDODEV_TLS_PINS). Empty list disables pinning. */

import { createHash } from 'node:crypto';
import tls from 'node:tls';
import { NetworkError } from '../core/errors.js';

export function parseTlsPins(raw: string | undefined | readonly string[]): string[] {
  if (typeof raw !== 'string') {
    if (!raw) return [];
    return raw.map((entry: string) => entry.trim()).filter((entry) => entry.length > 0);
  }
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export type PinVerifier = (url: URL, pins: readonly string[]) => Promise<void>;

export async function verifyTlsPins(url: URL, pins: readonly string[], timeoutMs = 5000): Promise<void> {
  if (pins.length === 0) return;
  if (url.protocol !== 'https:') {
    throw new NetworkError('TLS pinning requires an https:// origin.');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = url.port ? Number.parseInt(url.port, 10) : 443;
  const actual = await fetchSpkiHash(host, port, timeoutMs);
  if (!pins.includes(actual)) {
    throw new NetworkError(
      `TLS certificate pin mismatch for ${url.host}. Expected an SPKI hash from ORDODEV_TLS_PINS but got ${actual}.`,
    );
  }
}

function fetchSpkiHash(host: string, port: number, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const socket = tls.connect({
      host,
      port,
      servername: host,
      rejectUnauthorized: true,
      ALPNProtocols: ['http/1.1'],
    });
    const finish = (error: Error | null, value?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(value ?? '');
    };
    const timer = setTimeout(
      () => finish(new NetworkError(`TLS pin check timed out for ${host}.`)),
      timeoutMs,
    );
    timer.unref?.();
    socket.once('secureConnect', () => {
      try {
        const cert = socket.getPeerX509Certificate();
        if (!cert) {
          finish(new NetworkError(`Could not read the TLS certificate for ${host}.`));
          return;
        }
        const spki = cert.publicKey.export({ type: 'spki', format: 'der' });
        const hash = createHash('sha256').update(spki).digest('base64');
        finish(null, hash);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
    socket.once('error', (error) => finish(error));
  });
}
