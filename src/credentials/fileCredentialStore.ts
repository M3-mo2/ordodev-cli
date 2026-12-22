/** File-based credential fallback (~/.ordodev/credentials.json, mode 600). */

import { dirname } from 'node:path';
import type { CredentialStore } from '../core/interfaces.js';
import { ConfigError } from '../core/errors.js';
import type { FileSystem } from '../core/types.js';

export class FileCredentialStore implements CredentialStore {
  constructor(
    private readonly filePath: string,
    private readonly fs: FileSystem,
  ) {}

  async getToken(): Promise<string | null> {
    if (!(await this.fs.access(this.filePath))) return null;
    let parsed: unknown;
    try {
      const text = (await this.fs.readFile(this.filePath)).toString('utf8');
      parsed = JSON.parse(text);
    } catch (error) {
      throw new ConfigError(`Cannot read credentials file ${this.filePath}: ${errorMessage(error)}`);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const token = (parsed as { token?: unknown }).token;
    return typeof token === 'string' && token.length > 0 ? token : null;
  }

  async setToken(token: string): Promise<void> {
    const dir = dirname(this.filePath);
    await this.fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    await this.fs.writeFile(temp, `${JSON.stringify({ token }, null, 2)}\n`, { mode: 0o600 });
    await this.fs.rename(temp, this.filePath);
  }

  async deleteToken(): Promise<void> {
    if (!(await this.fs.access(this.filePath))) return;
    await this.fs.unlink(this.filePath);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
