/** Provides the 32-byte AES data key, preferring the OS keychain and falling back to device.key. */

import { randomBytes } from 'node:crypto';
import type { SessionKeyProvider } from '../core/interfaces.js';
import type { FileSystem } from '../core/types.js';
import { SessionStoreError } from '../core/errors.js';
import type { KeyValueKeychain } from './keychain.js';

const KEY_BYTES = 32;

export class KeychainSessionKeyProvider implements SessionKeyProvider {
  private cached: Buffer | null = null;

  constructor(
    private readonly options: {
      keychain: KeyValueKeychain;
      keyFilePath: string;
      fs: FileSystem;
    },
  ) {}

  async getOrCreateDataKey(): Promise<Buffer> {
    if (this.cached) return this.cached;

    const fromKeychain = this.options.keychain.get('data-key');
    if (fromKeychain) {
      const key = Buffer.from(fromKeychain, 'base64');
      if (key.length !== KEY_BYTES) throw new SessionStoreError('Stored keychain data key is invalid.');
      this.cached = key;
      return key;
    }

    if (await this.options.fs.access(this.options.keyFilePath)) {
      const raw = await this.options.fs.readFile(this.options.keyFilePath);
      const key = decodeDeviceKey(raw);
      this.cached = key;
      this.options.keychain.set('data-key', key.toString('base64'));
      return key;
    }

    const key = randomBytes(KEY_BYTES);
    const stored = this.options.keychain.set('data-key', key.toString('base64'));
    if (!stored) {
      await this.options.fs.mkdir(dirnameOf(this.options.keyFilePath), { recursive: true, mode: 0o700 });
      const temp = `${this.options.keyFilePath}.tmp-${process.pid}-${Date.now()}`;
      await this.options.fs.writeFile(temp, key, { mode: 0o600 });
      await this.options.fs.rename(temp, this.options.keyFilePath);
    }
    this.cached = key;
    return key;
  }
}

function decodeDeviceKey(raw: Buffer): Buffer {
  // Accept raw 32 bytes or hex text (64 chars) for robustness.
  if (raw.length === KEY_BYTES) return Buffer.from(raw);
  const text = raw.toString('utf8').trim();
  if (/^[0-9a-fA-F]{64}$/.test(text)) return Buffer.from(text, 'hex');
  throw new SessionStoreError('Corrupt device.key: expected 32 bytes.');
}

function dirnameOf(filePath: string): string {
  const index = filePath.lastIndexOf('/');
  return index <= 0 ? '.' : filePath.slice(0, index);
}

/** Test/explicit helper to write a known raw key file. */
export async function writeDeviceKey(fs: FileSystem, keyFilePath: string, key: Buffer): Promise<void> {
  await fs.mkdir(dirnameOf(keyFilePath), { recursive: true, mode: 0o700 });
  const temp = `${keyFilePath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(temp, key, { mode: 0o600 });
  await fs.rename(temp, keyFilePath);
}
