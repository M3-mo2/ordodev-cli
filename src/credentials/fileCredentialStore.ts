/**
 * Encrypted file credential fallback (~/.ordodev/credentials.json, mode 600).
 * Format: magic "ODVC" (4) | version 1 (1) | reserved 0 (1) | nonce (12) | ciphertext | tag (16).
 * AES-256-GCM with the shared device data key (OS keychain when available, else device.key).
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import type { CredentialStore, SessionKeyProvider } from '../core/interfaces.js';
import { ConfigError } from '../core/errors.js';
import type { DeviceCredentials, FileSystem, StoredCredentials } from '../core/types.js';

const MAGIC = Buffer.from('ODVC', 'ascii');
const VERSION = 1;
const HEADER_LENGTH = 6;
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const AAD = Buffer.concat([MAGIC, Buffer.from([VERSION, 0])]);

interface CredentialData {
  token?: string;
  deviceId?: string;
  deviceSecret?: string;
}

export class FileCredentialStore implements CredentialStore {
  constructor(
    private readonly filePath: string,
    private readonly fs: FileSystem,
    private readonly keyProvider: SessionKeyProvider,
  ) {}

  async getToken(): Promise<string | null> {
    const data = await this.readData();
    return data?.token ?? null;
  }

  async setToken(token: string): Promise<void> {
    const existing = (await this.readData()) ?? {};
    await this.writeData({ ...existing, token });
  }

  async getDeviceCredentials(): Promise<DeviceCredentials | null> {
    const data = await this.readData();
    if (!data?.deviceId || !data?.deviceSecret) return null;
    return { deviceId: data.deviceId, deviceSecret: data.deviceSecret };
  }

  async setDeviceCredentials(credentials: DeviceCredentials): Promise<void> {
    const existing = (await this.readData()) ?? {};
    await this.writeData({
      ...existing,
      deviceId: credentials.deviceId,
      deviceSecret: credentials.deviceSecret,
    });
  }

  async setCredentials(credentials: StoredCredentials): Promise<void> {
    const data: CredentialData = { token: credentials.token };
    if (credentials.deviceId && credentials.deviceSecret) {
      data.deviceId = credentials.deviceId;
      data.deviceSecret = credentials.deviceSecret;
    }
    await this.writeData(data);
  }

  async deleteToken(): Promise<void> {
    if (!(await this.fs.access(this.filePath))) return;
    await this.fs.unlink(this.filePath);
  }

  private async readData(): Promise<CredentialData | null> {
    if (!(await this.fs.access(this.filePath))) return null;
    let raw: Buffer;
    try {
      raw = await this.fs.readFile(this.filePath);
    } catch (error) {
      throw new ConfigError(`Cannot read credentials file ${this.filePath}: ${errorMessage(error)}`);
    }
    let plaintext: Buffer;
    if (raw.length >= MAGIC.length && raw.subarray(0, MAGIC.length).equals(MAGIC)) {
      const key = await this.keyProvider.getOrCreateDataKey();
      plaintext = decrypt(raw, key, this.filePath);
    } else {
      // Legacy plaintext credentials.json: readable for migration, rewritten encrypted on next write.
      plaintext = raw;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(plaintext.toString('utf8'));
    } catch (error) {
      throw new ConfigError(`Cannot read credentials file ${this.filePath}: ${errorMessage(error)}`);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const data: CredentialData = {};
    if (typeof obj.token === 'string' && obj.token.length > 0) data.token = obj.token;
    const deviceId = typeof obj.device_id === 'string' ? obj.device_id : obj.deviceId;
    const deviceSecret = typeof obj.device_secret === 'string' ? obj.device_secret : obj.deviceSecret;
    if (typeof deviceId === 'string' && deviceId.length > 0) data.deviceId = deviceId;
    if (typeof deviceSecret === 'string' && deviceSecret.length > 0) data.deviceSecret = deviceSecret;
    return data;
  }

  private async writeData(data: CredentialData): Promise<void> {
    const dir = dirname(this.filePath);
    await this.fs.mkdir(dir, { recursive: true, mode: 0o700 });
    try {
      await this.fs.chmod(dir, 0o700);
    } catch {
      // Best effort on filesystems without POSIX modes.
    }
    const key = await this.keyProvider.getOrCreateDataKey();
    const payload: Record<string, string> = {};
    if (data.token) payload.token = data.token;
    if (data.deviceId) payload.device_id = data.deviceId;
    if (data.deviceSecret) payload.device_secret = data.deviceSecret;
    const encrypted = encrypt(Buffer.from(JSON.stringify(payload), 'utf8'), key);
    const temp = `${this.filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      await this.fs.writeFile(temp, encrypted, { mode: 0o600 });
      await this.fs.rename(temp, this.filePath);
      try {
        await this.fs.chmod(this.filePath, 0o600);
      } catch {
        // Best effort.
      }
    } catch (error) {
      try {
        await this.fs.unlink(temp);
      } catch {
        // Ignore cleanup failure.
      }
      throw error;
    }
  }
}

function encrypt(plaintext: Buffer, key: Buffer): Buffer {
  const nonce = randomBytes(NONCE_LENGTH);
  const header = Buffer.concat([MAGIC, Buffer.from([VERSION, 0])]);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([header, nonce, ciphertext, tag]);
}

function decrypt(raw: Buffer, key: Buffer, filePath: string): Buffer {
  const minimum = HEADER_LENGTH + NONCE_LENGTH + TAG_LENGTH;
  if (raw.length < minimum) {
    throw new ConfigError(`Credentials file ${filePath} is corrupt (too short).`);
  }
  const version = raw[4];
  if (version !== VERSION) {
    throw new ConfigError(`Credentials file ${filePath} uses unsupported version ${version ?? 'unknown'}.`);
  }
  const nonce = raw.subarray(HEADER_LENGTH, HEADER_LENGTH + NONCE_LENGTH);
  const ciphertext = raw.subarray(HEADER_LENGTH + NONCE_LENGTH, raw.length - TAG_LENGTH);
  const tag = raw.subarray(raw.length - TAG_LENGTH);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch (error) {
    throw new ConfigError(
      `Credentials file ${filePath} is corrupt or was encrypted with a different key (decryption failed).`,
    );
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
