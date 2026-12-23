/** Resolves credentials: ORDODEV_TOKEN env > OS keychain > encrypted credentials file. */

import type { CredentialStore } from '../core/interfaces.js';
import type { DeviceCredentials, StoredCredentials } from '../core/types.js';
import type { KeyValueKeychain } from './keychain.js';

const TOKEN = 'token';
const DEVICE_ID = 'device-id';
const DEVICE_SECRET = 'device-secret';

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
    const fromKeychain = this.options.keychain.get(TOKEN);
    if (fromKeychain) return fromKeychain;
    return this.options.fileStore.getToken();
  }

  async getDeviceCredentials(): Promise<DeviceCredentials | null> {
    const id = this.options.keychain.get(DEVICE_ID);
    const secret = this.options.keychain.get(DEVICE_SECRET);
    if (id && secret) return { deviceId: id, deviceSecret: secret };
    if (this.options.fileStore.getDeviceCredentials) {
      return this.options.fileStore.getDeviceCredentials();
    }
    return null;
  }

  async setCredentials(credentials: StoredCredentials): Promise<void> {
    const hasDevice = Boolean(credentials.deviceId && credentials.deviceSecret);
    if (hasDevice) {
      const stored =
        this.options.keychain.set(TOKEN, credentials.token) &&
        this.options.keychain.set(DEVICE_ID, credentials.deviceId!) &&
        this.options.keychain.set(DEVICE_SECRET, credentials.deviceSecret!);
      if (stored) {
        await this.options.fileStore.deleteToken();
        return;
      }
      this.options.keychain.delete(TOKEN);
      this.options.keychain.delete(DEVICE_ID);
      this.options.keychain.delete(DEVICE_SECRET);
    } else if (this.options.keychain.set(TOKEN, credentials.token)) {
      this.options.keychain.delete(DEVICE_ID);
      this.options.keychain.delete(DEVICE_SECRET);
      await this.options.fileStore.deleteToken();
      return;
    }
    if (this.options.fileStore.setCredentials) {
      await this.options.fileStore.setCredentials(credentials);
    } else {
      await this.options.fileStore.setToken(credentials.token);
      if (hasDevice && this.options.fileStore.setDeviceCredentials) {
        await this.options.fileStore.setDeviceCredentials({
          deviceId: credentials.deviceId!,
          deviceSecret: credentials.deviceSecret!,
        });
      }
    }
  }

  async setToken(token: string): Promise<void> {
    const device = await this.getDeviceCredentials();
    if (device) {
      await this.setCredentials({ token, ...device });
      return;
    }
    if (this.options.keychain.set(TOKEN, token)) {
      await this.options.fileStore.deleteToken();
      return;
    }
    await this.options.fileStore.setToken(token);
  }

  async setDeviceCredentials(credentials: DeviceCredentials): Promise<void> {
    const token = await this.getToken();
    if (token && !this.options.envToken) {
      await this.setCredentials({ token, ...credentials });
      return;
    }
    const stored =
      this.options.keychain.set(DEVICE_ID, credentials.deviceId) &&
      this.options.keychain.set(DEVICE_SECRET, credentials.deviceSecret);
    if (stored) {
      await this.options.fileStore.deleteToken();
      return;
    }
    if (this.options.fileStore.setDeviceCredentials) {
      await this.options.fileStore.setDeviceCredentials(credentials);
    }
  }

  async deleteToken(): Promise<void> {
    this.options.keychain.delete(TOKEN);
    this.options.keychain.delete(DEVICE_ID);
    this.options.keychain.delete(DEVICE_SECRET);
    await this.options.fileStore.deleteToken();
  }
}
