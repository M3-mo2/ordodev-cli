/** Optional OS keychain wrapper; silently unavailable when the native module fails to load. */

interface KeyringEntry {
  getPassword(): string | null;
  setPassword(value: string): void;
  deletePassword?(): boolean;
}

interface KeyringModule {
  Entry: new (service: string, account: string) => KeyringEntry;
}

export interface KeyValueKeychain {
  get(account: string): string | null;
  set(account: string, value: string): boolean;
  delete(account: string): boolean;
}

export class Keychain implements KeyValueKeychain {
  private constructor(
    private readonly entryFactory: ((account: string) => KeyringEntry) | null,
  ) {}

  static async open(
    service = 'ordodev',
    options: { loadModule?: () => Promise<unknown> } = {},
  ): Promise<Keychain> {
    try {
      const moduleName = '@napi-rs/keyring';
      const mod = (
        options.loadModule ? await options.loadModule() : await import(moduleName)
      ) as unknown as KeyringModule;
      const Entry = mod?.Entry;
      if (typeof Entry !== 'function') return new Keychain(null);
      return new Keychain((account) => new Entry(service, account));
    } catch {
      return new Keychain(null);
    }
  }

  get available(): boolean {
    return this.entryFactory !== null;
  }

  get(account: string): string | null {
    if (!this.entryFactory) return null;
    try {
      return this.entryFactory(account).getPassword();
    } catch {
      return null;
    }
  }

  set(account: string, value: string): boolean {
    if (!this.entryFactory) return false;
    try {
      this.entryFactory(account).setPassword(value);
      return true;
    } catch {
      return false;
    }
  }

  delete(account: string): boolean {
    if (!this.entryFactory) return false;
    try {
      const entry = this.entryFactory(account);
      if (typeof entry.deletePassword !== 'function') return false;
      entry.deletePassword();
      return true;
    } catch {
      return false;
    }
  }
}
