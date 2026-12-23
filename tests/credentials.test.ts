import { promises as nodeFs } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileCredentialStore } from '../src/credentials/fileCredentialStore.js';
import type { KeyValueKeychain } from '../src/credentials/keychain.js';
import { ResolvingCredentialStore } from '../src/credentials/resolvingCredentialStore.js';
import { KeychainSessionKeyProvider } from '../src/credentials/sessionKeyProvider.js';
import { NodeFileSystem } from '../src/system/nodeFs.js';
import { makeTempDir } from './helpers/fakes.js';

const unavailableKeychain: KeyValueKeychain = {
  get: () => null,
  set: () => false,
  delete: () => false,
};

describe('credentials', () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  let fs: NodeFileSystem;
  let filePath: string;
  let keyPath: string;

  function makeFileStore(): FileCredentialStore {
    const keyProvider = new KeychainSessionKeyProvider({
      keychain: unavailableKeychain,
      keyFilePath: keyPath,
      fs,
    });
    return new FileCredentialStore(filePath, fs, keyProvider);
  }

  beforeEach(async () => {
    const temp = await makeTempDir();
    dir = temp.dir;
    cleanup = temp.cleanup;
    fs = new NodeFileSystem();
    filePath = join(dir, 'ordodev', 'credentials.json');
    keyPath = join(dir, 'ordodev', 'device.key');
  });

  afterEach(async () => {
    await cleanup();
  });

  it('encrypts token and device credentials at rest with 0600 perms and round-trips', async () => {
    const store = makeFileStore();
    expect(await store.getToken()).toBeNull();
    expect(await store.getDeviceCredentials()).toBeNull();
    await store.setCredentials({
      token: 'tok-super-secret-123',
      deviceId: 'device-abc',
      deviceSecret: 'device-secret-xyz-456',
    });
    expect(await store.getToken()).toBe('tok-super-secret-123');
    expect(await store.getDeviceCredentials()).toEqual({
      deviceId: 'device-abc',
      deviceSecret: 'device-secret-xyz-456',
    });
    const raw = await nodeFs.readFile(filePath);
    expect(raw.subarray(0, 4).toString('ascii')).toBe('ODVC');
    expect(raw[4]).toBe(1);
    expect(raw.includes(Buffer.from('tok-super-secret-123'))).toBe(false);
    expect(raw.includes(Buffer.from('device-secret-xyz-456'))).toBe(false);
    expect(raw.toString('utf8')).not.toContain('device_id');
    const stat = await nodeFs.stat(filePath);
    expect(stat.mode & 0o777).toBe(0o600);
    const dirStat = await nodeFs.stat(join(dir, 'ordodev'));
    expect(dirStat.mode & 0o777).toBe(0o700);
    expect((await nodeFs.readdir(join(dir, 'ordodev'))).filter((name) => name.includes('.tmp-'))).toEqual([]);

    const reopened = makeFileStore();
    expect(await reopened.getToken()).toBe('tok-super-secret-123');
    expect(await reopened.getDeviceCredentials()).toEqual({
      deviceId: 'device-abc',
      deviceSecret: 'device-secret-xyz-456',
    });

    await reopened.setToken('tok-rotated');
    expect(await reopened.getToken()).toBe('tok-rotated');
    expect((await reopened.getDeviceCredentials())?.deviceSecret).toBe('device-secret-xyz-456');

    await reopened.deleteToken();
    expect(await reopened.getToken()).toBeNull();
    expect(await reopened.getDeviceCredentials()).toBeNull();
    await reopened.deleteToken();
  });

  it('migrates a legacy plaintext credentials file to encrypted storage', async () => {
    await nodeFs.mkdir(join(dir, 'ordodev'), { recursive: true, mode: 0o700 });
    await nodeFs.writeFile(filePath, JSON.stringify({ token: 'legacy-token' }), { mode: 0o600 });
    const store = makeFileStore();
    expect(await store.getToken()).toBe('legacy-token');
    expect(await store.getDeviceCredentials()).toBeNull();
    await store.setToken('legacy-token');
    const raw = await nodeFs.readFile(filePath);
    expect(raw.subarray(0, 4).toString('ascii')).toBe('ODVC');
    expect(raw.toString('utf8')).not.toContain('legacy-token');
  });

  it('prefers ORDODEV_TOKEN env override over keychain and file', async () => {
    const fileStore = makeFileStore();
    await fileStore.setToken('file-token');
    const keychain: KeyValueKeychain = {
      get: () => 'keychain-token',
      set: () => true,
      delete: () => true,
    };
    const store = new ResolvingCredentialStore({
      envToken: 'env-token',
      keychain,
      fileStore,
    });
    expect(await store.getToken()).toBe('env-token');
  });

  it('uses keychain when available, stores device credentials, and deletes all on logout', async () => {
    const fileStore = makeFileStore();
    const values = new Map<string, string>();
    const workingKeychain: KeyValueKeychain = {
      get: (account) => values.get(account) ?? null,
      set: (account, value) => {
        values.set(account, value);
        return true;
      },
      delete: (account) => {
        values.delete(account);
        return true;
      },
    };
    const resolving = new ResolvingCredentialStore({
      envToken: null,
      keychain: workingKeychain,
      fileStore,
    });
    await resolving.setCredentials({
      token: 'new-kc',
      deviceId: 'dev-kc',
      deviceSecret: 'secret-kc',
    });
    expect(values.get('token')).toBe('new-kc');
    expect(values.get('device-id')).toBe('dev-kc');
    expect(values.get('device-secret')).toBe('secret-kc');
    expect(await resolving.getToken()).toBe('new-kc');
    expect(await resolving.getDeviceCredentials()).toEqual({
      deviceId: 'dev-kc',
      deviceSecret: 'secret-kc',
    });
    await expect(nodeFs.access(filePath)).rejects.toThrow();

    await resolving.deleteToken();
    expect(values.size).toBe(0);
    expect(await resolving.getToken()).toBeNull();
    expect(await resolving.getDeviceCredentials()).toBeNull();
  });

  it('falls back to the encrypted credentials file when keychain is unavailable', async () => {
    const fileStore = makeFileStore();
    const fallback = new ResolvingCredentialStore({
      envToken: null,
      keychain: unavailableKeychain,
      fileStore,
    });
    await fallback.setCredentials({
      token: 'file-fallback',
      deviceId: 'dev-file',
      deviceSecret: 'secret-file',
    });
    expect(await fallback.getToken()).toBe('file-fallback');
    expect(await fallback.getDeviceCredentials()).toEqual({
      deviceId: 'dev-file',
      deviceSecret: 'secret-file',
    });
    const raw = await nodeFs.readFile(filePath, 'utf8');
    expect(raw).not.toContain('file-fallback');
    expect(raw).not.toContain('secret-file');
    expect(raw).not.toContain('dev-file');
    expect((await nodeFs.stat(filePath)).mode & 0o777).toBe(0o600);

    await fallback.deleteToken();
    expect(await fallback.getToken()).toBeNull();
    expect(await fallback.getDeviceCredentials()).toBeNull();
  });
});
