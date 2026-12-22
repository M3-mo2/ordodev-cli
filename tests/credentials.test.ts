import { promises as nodeFs } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileCredentialStore } from '../src/credentials/fileCredentialStore.js';
import type { KeyValueKeychain } from '../src/credentials/keychain.js';
import { ResolvingCredentialStore } from '../src/credentials/resolvingCredentialStore.js';
import { NodeFileSystem } from '../src/system/nodeFs.js';
import { makeTempDir } from './helpers/fakes.js';

describe('credentials', () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  let fs: NodeFileSystem;
  let filePath: string;

  beforeEach(async () => {
    const temp = await makeTempDir();
    dir = temp.dir;
    cleanup = temp.cleanup;
    fs = new NodeFileSystem();
    filePath = join(dir, 'ordodev', 'credentials.json');
  });

  afterEach(async () => {
    await cleanup();
  });

  it('file fallback stores token at the configured path with 0600 perms', async () => {
    const store = new FileCredentialStore(filePath, fs);
    expect(await store.getToken()).toBeNull();
    await store.setToken('tok-123');
    expect(await store.getToken()).toBe('tok-123');
    const raw = await nodeFs.readFile(filePath, 'utf8');
    expect(JSON.parse(raw)).toEqual({ token: 'tok-123' });
    const stat = await nodeFs.stat(filePath);
    expect(stat.mode & 0o777).toBe(0o600);
    const dirStat = await nodeFs.stat(join(dir, 'ordodev'));
    expect(dirStat.mode & 0o777).toBe(0o700);
    await store.deleteToken();
    expect(await store.getToken()).toBeNull();
    await store.deleteToken();
  });

  it('prefers ORDODEV_TOKEN env override over keychain and file', async () => {
    const fileStore = new FileCredentialStore(filePath, fs);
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

  it('uses keychain when available and falls back to file when setting fails', async () => {
    const fileStore = new FileCredentialStore(filePath, fs);
    let keychainToken: string | null = 'kc-token';
    const workingKeychain: KeyValueKeychain = {
      get: () => keychainToken,
      set: (_account, value) => {
        keychainToken = value;
        return true;
      },
      delete: () => {
        keychainToken = null;
        return true;
      },
    };
    const resolving = new ResolvingCredentialStore({
      envToken: null,
      keychain: workingKeychain,
      fileStore,
    });
    expect(await resolving.getToken()).toBe('kc-token');
    await resolving.setToken('new-kc');
    expect(keychainToken).toBe('new-kc');
    expect(await resolving.getToken()).toBe('new-kc');
    await resolving.deleteToken();
    expect(keychainToken).toBeNull();
    expect(await resolving.getToken()).toBeNull();

    const failingKeychain: KeyValueKeychain = {
      get: () => null,
      set: () => false,
      delete: () => false,
    };
    const fallback = new ResolvingCredentialStore({
      envToken: null,
      keychain: failingKeychain,
      fileStore,
    });
    expect(await fallback.getToken()).toBeNull();
    await fallback.setToken('file-fallback');
    expect(await fallback.getToken()).toBe('file-fallback');
    expect(JSON.parse(await nodeFs.readFile(filePath, 'utf8'))).toEqual({ token: 'file-fallback' });
  });
});
