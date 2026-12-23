/** Resolves the effective token: ORDODEV_TOKEN env > OS keychain > credentials file. */

import type { CredentialStore } from '../core/interfaces.js';
import type { KeyValueKeychain } from './keychain.js';

export class ResolvingCredentialStore implements CredentialStore {
  constructor(
    private readonly options: {
      envToken: string | null;
      keychain: KeyValueKeychain;
      fileStore: CredentialStore;
    },
  ) {}

  async getToken(): Promise<string | null> {
    if (this.options.envToken) return this.options.envToken;
    const fromKeychain = this.options.keychain.get('token');
    if (fromKeychain) return fromKeychain;
    return this.options.fileStore.getToken();
  }

  async setToken(token: string): Promise<void> {
    if (this.options.keychain.set('token', token)) {
      await this.options.fileStore.deleteToken();
      return;
    }
    await this.options.fileStore.setToken(token);
  }

  async deleteToken(): Promise<void> {
    this.options.keychain.delete('token');
    await this.options.fileStore.deleteToken();
  }
}
