import { promises as nodeFs } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SessionStoreError } from '../src/core/errors.js';
import { deriveSessionTitle } from '../src/core/title.js';
import type { SessionRecord } from '../src/core/types.js';
import { KeychainSessionKeyProvider, writeDeviceKey } from '../src/credentials/sessionKeyProvider.js';
import type { KeyValueKeychain } from '../src/credentials/keychain.js';
import { EncryptedFileSessionStore } from '../src/session/encryptedFileSessionStore.js';
import { NodeFileSystem } from '../src/system/nodeFs.js';
import { FixedKeyProvider, makeTempDir } from './helpers/fakes.js';

const fixedKey = Buffer.alloc(32, 9);

function makeRecord(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: 'session-1',
    cwd: '/tmp/project',
    title: 'Fix the bug',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:01:00.000Z',
    messages: [
      { role: 'user', content: 'Fix the bug' },
      { role: 'assistant', content: 'Sure' },
      { role: 'tool', tool_call_id: 'c1', tool_name: 'read_file', content: 'ok: 1: x' },
    ],
    usage: { promptTokens: 10, completionTokens: 5, costCredits: 0.333333 },
    ...overrides,
  };
}

describe('EncryptedFileSessionStore', () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  let fs: NodeFileSystem;
  let sessionsDir: string;

  beforeEach(async () => {
    const temp = await makeTempDir();
    dir = temp.dir;
    cleanup = temp.cleanup;
    fs = new NodeFileSystem();
    sessionsDir = join(dir, 'sessions');
  });

  afterEach(async () => {
    await cleanup();
  });

  it('encrypts and decrypts a round-trip without leaking plaintext', async () => {
    const store = new EncryptedFileSessionStore({
      sessionsDir,
      fs,
      keyProvider: new FixedKeyProvider(fixedKey),
    });
    const record = makeRecord({ messages: [{ role: 'user', content: 'super secret message' }] });
    await store.save(record);
    const loaded = await store.load('session-1');
    expect(loaded).toEqual(record);

    const raw = await nodeFs.readFile(join(sessionsDir, 'session-1.enc'));
    expect(raw.subarray(0, 4).toString('ascii')).toBe('ODVS');
    expect(raw[4]).toBe(1);
    expect(raw.includes(Buffer.from('super secret message'))).toBe(false);
    // nonce changes per write
    await store.save(record);
    const raw2 = await nodeFs.readFile(join(sessionsDir, 'session-1.enc'));
    expect(raw2.subarray(6, 18).equals(raw.subarray(6, 18))).toBe(false);
    expect((await nodeFs.readdir(sessionsDir)).filter((name) => name.includes('.tmp-'))).toEqual([]);
  });

  it('fails cleanly with a wrong key or tampered file', async () => {
    const store = new EncryptedFileSessionStore({
      sessionsDir,
      fs,
      keyProvider: new FixedKeyProvider(fixedKey),
    });
    await store.save(makeRecord());

    const wrongKeyStore = new EncryptedFileSessionStore({
      sessionsDir,
      fs,
      keyProvider: new FixedKeyProvider(Buffer.alloc(32, 1)),
    });
    await expect(wrongKeyStore.load('session-1')).rejects.toBeInstanceOf(SessionStoreError);
    await expect(wrongKeyStore.load('session-1')).rejects.toThrow(/decryption failed/);

    const path = join(sessionsDir, 'session-1.enc');
    const raw = await nodeFs.readFile(path);
    raw[raw.length - 20] = (raw[raw.length - 20] ?? 0) ^ 0xff;
    await nodeFs.writeFile(path, raw);
    await expect(store.load('session-1')).rejects.toBeInstanceOf(SessionStoreError);

    await nodeFs.writeFile(path, Buffer.from('ODVS'));
    await expect(store.load('session-1')).rejects.toThrow(/corrupt/);

    const badMagic = Buffer.from(raw);
    badMagic[0] = 0;
    await nodeFs.writeFile(path, badMagic);
    await expect(store.load('session-1')).rejects.toThrow(/not an OrdoDev session/);
  });

  it('lists sessions newest first with titles and message counts; load missing returns null', async () => {
    const store = new EncryptedFileSessionStore({
      sessionsDir,
      fs,
      keyProvider: new FixedKeyProvider(fixedKey),
    });
    expect(await store.list()).toEqual([]);
    expect(await store.load('missing')).toBeNull();

    await store.save(makeRecord({ id: 'old', title: 'Old', updatedAt: '2026-01-01T00:00:00.000Z' }));
    await store.save(
      makeRecord({
        id: 'new',
        title: 'New',
        updatedAt: '2026-02-01T00:00:00.000Z',
        messages: [{ role: 'user', content: 'New' }],
      }),
    );
    const list = await store.list();
    expect(list.map((item) => item.id)).toEqual(['new', 'old']);
    expect(list[0]).toMatchObject({ title: 'New', messageCount: 1 });
    expect(list[1]).toMatchObject({ title: 'Old', messageCount: 3 });

    await expect(store.load('../escape')).rejects.toBeInstanceOf(SessionStoreError);
    await expect(store.save(makeRecord({ id: '../escape' }))).rejects.toBeInstanceOf(SessionStoreError);
  });

  it('writes atomically by renaming a temp file and setting 0600 permissions', async () => {
    const store = new EncryptedFileSessionStore({
      sessionsDir,
      fs,
      keyProvider: new FixedKeyProvider(fixedKey),
    });
    await store.save(makeRecord());
    const stat = await nodeFs.stat(join(sessionsDir, 'session-1.enc'));
    expect(stat.mode & 0o777).toBe(0o600);
    const dirStat = await nodeFs.stat(sessionsDir);
    expect(dirStat.mode & 0o777).toBe(0o700);
  });

  it('KeychainSessionKeyProvider falls back to device.key with 0600 perms and reuses it', async () => {
    const unavailable: KeyValueKeychain = {
      get: () => null,
      set: () => false,
      delete: () => false,
    };
    const keyPath = join(dir, 'device.key');
    const provider = new KeychainSessionKeyProvider({
      keychain: unavailable,
      keyFilePath: keyPath,
      fs,
    });
    const key = await provider.getOrCreateDataKey();
    expect(key).toHaveLength(32);
    const stat = await nodeFs.stat(keyPath);
    expect(stat.mode & 0o777).toBe(0o600);

    const provider2 = new KeychainSessionKeyProvider({
      keychain: unavailable,
      keyFilePath: keyPath,
      fs,
    });
    expect((await provider2.getOrCreateDataKey()).equals(key)).toBe(true);
  });

  it('KeychainSessionKeyProvider uses the keychain when available and accepts hex device keys', async () => {
    const memory = new Map<string, string>();
    const keychain: KeyValueKeychain = {
      get: (account) => memory.get(account) ?? null,
      set: (account, value) => {
        memory.set(account, value);
        return true;
      },
      delete: (account) => memory.delete(account),
    };
    const provider = new KeychainSessionKeyProvider({
      keychain,
      keyFilePath: join(dir, 'unused.key'),
      fs,
    });
    const key = await provider.getOrCreateDataKey();
    expect(Buffer.from(memory.get('data-key') ?? '', 'base64').equals(key)).toBe(true);
    expect(await fs.access(join(dir, 'unused.key'))).toBe(false);

    const hexPath = join(dir, 'device.key');
    await writeDeviceKey(fs, hexPath, Buffer.from('ab'.repeat(32), 'utf8'));
    const hexProvider = new KeychainSessionKeyProvider({
      keychain: { get: () => null, set: () => false, delete: () => false },
      keyFilePath: hexPath,
      fs,
    });
    expect((await hexProvider.getOrCreateDataKey()).equals(Buffer.alloc(32, 0xab))).toBe(true);
  });

  it('derives automatic session titles from the first user line clipped to 60 chars', () => {
    expect(deriveSessionTitle('  first line  \nsecond line')).toBe('first line');
    const long = 'x'.repeat(100);
    expect(deriveSessionTitle(long)).toHaveLength(60);
    expect(deriveSessionTitle('   ')).toBe('New session');
  });
});
