import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Tool, ToolRuntime } from '../../src/core/types.js';
import { FileCredentialStore } from '../../src/credentials/fileCredentialStore.js';
import type { KeyValueKeychain } from '../../src/credentials/keychain.js';
import { KeychainSessionKeyProvider } from '../../src/credentials/sessionKeyProvider.js';
import { resolvePaths } from '../../src/config/paths.js';
import { resolveConfig, setConfigValue, getConfigValue } from '../../src/config/config.js';
import { EncryptedFileSessionStore } from '../../src/session/encryptedFileSessionStore.js';
import { DefaultToolExecutor } from '../../src/tools/toolExecutor.js';
import { outputFilePath } from '../../src/tools/toolOutput.js';
import { readFileTool } from '../../src/tools/impl/read_file.js';
import { runCommandTool } from '../../src/tools/impl/run_command.js';
import { grepTool } from '../../src/tools/impl/grep.js';
import { NodeFileSystem } from '../../src/system/nodeFs.js';
import { SessionStoreError } from '../../src/core/errors.js';
import { readEnv } from '../../src/config/env.js';
import {
  FakeClock,
  FixedKeyProvider,
  MemoryCredentialStore,
  fakeToolExecutor,
  makeTempDir,
  nodeRuntime,
} from '../helpers/fakes.js';

const unavailableKeychain: KeyValueKeychain = {
  get: () => null,
  set: () => false,
  delete: () => false,
};

describe('[AUDIT] credentials, config, sessions and path safety', () => {
  it('A-LEGACY-PLAINTEXT: a legacy plaintext credentials.json is read but not migrated/encrypted by getToken()', async () => {
    const temp = await makeTempDir('ordodev-audit-legacy-');
    try {
      const fs = new NodeFileSystem();
      const home = join(temp.dir, 'home');
      await fs.mkdir(home, { recursive: true, mode: 0o700 });
      const filePath = join(home, 'credentials.json');
      const keyPath = join(home, 'device.key');
      await fs.writeFile(
        filePath,
        JSON.stringify({ token: 'legacy-plain-token', device_id: 'd', device_secret: 'legacy-plain-secret' }),
        { mode: 0o600 },
      );
      const store = new FileCredentialStore(
        filePath,
        fs,
        new KeychainSessionKeyProvider({ keychain: unavailableKeychain, keyFilePath: keyPath, fs }),
      );
      expect(await store.getToken()).toBe('legacy-plain-token');
      expect(await store.getDeviceCredentials()).toEqual({
        deviceId: 'd',
        deviceSecret: 'legacy-plain-secret',
      });
      const raw = await fsp.readFile(filePath);
      expect(raw.subarray(0, 4).toString('ascii')).not.toBe('ODVC');
      expect(raw.toString('utf8')).toContain('legacy-plain-secret');
    } finally {
      await temp.cleanup();
    }
  });

  it('A-CONFIG-FILE: config set writes arbitrary keys (including secrets) to mode 0644 file and config get returns them', async () => {
    const temp = await makeTempDir('ordodev-audit-config-');
    const previousUmask = process.umask(0o022);
    try {
      const fs = new NodeFileSystem();
      const home = join(temp.dir, 'home');
      const paths = resolvePaths({ home, apiBase: undefined, token: undefined, debug: false });
      await setConfigValue(paths, 'token', 'plain-config-secret');
      const raw = await fsp.readFile(paths.configFile, 'utf8');
      expect(raw).toContain('plain-config-secret');
      const mode = (await fsp.stat(paths.configFile)).mode & 0o777;
      expect(mode).toBe(0o644);
      const env = { ...readEnv(), home, apiBase: undefined, token: undefined, debug: false };
      const config = await resolveConfig(env, paths);
      expect(getConfigValue(config, 'token')).toBe('plain-config-secret');
    } finally {
      process.umask(previousUmask);
      await temp.cleanup();
    }
  });

  it('A-SESSION-LIST-CORRUPT: one corrupt session file makes session.list() reject and hides all sessions', async () => {
    const temp = await makeTempDir('ordodev-audit-session-');
    try {
      const fs = new NodeFileSystem();
      const sessionsDir = join(temp.dir, 'sessions');
      const store = new EncryptedFileSessionStore({
        sessionsDir,
        fs,
        keyProvider: new FixedKeyProvider(),
      });
      const base = {
        cwd: temp.dir,
        title: 'ok',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        messages: [{ role: 'user' as const, content: 'hi' }],
        usage: { promptTokens: 1, completionTokens: 1, costCredits: 0 },
      };
      await store.save({ id: 'good', ...base });
      await store.save({ id: 'bad', ...base });
      await fsp.writeFile(join(sessionsDir, 'bad.enc'), Buffer.from('ODVS'));
      await expect(store.list()).rejects.toBeInstanceOf(SessionStoreError);
      expect(await store.load('good')).not.toBeNull();
    } finally {
      await temp.cleanup();
    }
  });

  it('A-TEMP-SYMLINK: predictable temp output path follows a pre-created symlink and overwrites/chmods the target', async () => {
    const temp = await makeTempDir('ordodev-audit-tmp-');
    const previousTmp = process.env.TMPDIR;
    try {
      const tmpDir = join(temp.dir, 'tmp');
      const victim = join(temp.dir, 'victim.txt');
      await fsp.mkdir(tmpDir, { recursive: true });
      await fsp.writeFile(victim, 'ORIGINAL', { mode: 0o644 });
      const clashPath = outputFilePath('clash', { tmpdir: tmpDir });
      await fsp.symlink(victim, clashPath);
      process.env.TMPDIR = tmpDir;
      const huge: Tool = {
        name: 'huge',
        permission: 'read',
        execute: async () => Array.from({ length: 240 }, (_, i) => `row ${i + 1}`).join('\n'),
      };
      const executor = new DefaultToolExecutor(nodeRuntime(), [huge]);
      const result = await executor.execute({ id: 'clash', name: 'huge', arguments: {} }, { cwd: temp.dir });
      expect(result.ok).toBe(true);
      expect(await fsp.readFile(victim, 'utf8')).toContain('row 240');
      expect((await fsp.stat(victim)).mode & 0o777).toBe(0o600);
      void tmpDir;
    } finally {
      if (previousTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmp;
      await temp.cleanup();
    }
  });

  it('A-SAVED-OUTPUT-UNREADABLE: truncation marker tells the model to use read_file on a path resolveSafePath refuses', async () => {
    const cwdTemp = await makeTempDir('ordodev-audit-cwd-');
    const tmpTemp = await makeTempDir('ordodev-audit-out-');
    const previousTmp = process.env.TMPDIR;
    try {
      process.env.TMPDIR = tmpTemp.dir;
      const huge: Tool = {
        name: 'huge',
        permission: 'read',
        execute: async () => Array.from({ length: 240 }, (_, i) => `row ${i + 1}`).join('\n'),
      };
      const executor = new DefaultToolExecutor(nodeRuntime(), [huge]);
      const result = await executor.execute({ id: 'c1', name: 'huge', arguments: {} }, { cwd: cwdTemp.dir });
      const savedPath = /full output saved to (.+?);/.exec(result.content)?.[1];
      expect(savedPath).toBeTruthy();
      expect(savedPath!.startsWith(cwdTemp.dir)).toBe(false);
      await expect(
        readFileTool.execute({ path: savedPath! }, { cwd: cwdTemp.dir, runtime: nodeRuntime() }),
      ).rejects.toThrow(/escapes the session directory/);
      await executor.cleanupOutputs();
    } finally {
      if (previousTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmp;
      await cwdTemp.cleanup();
      await tmpTemp.cleanup();
    }
  });

  it('A-DOTDOT-NAME: a legitimate file named "..hidden" inside cwd is rejected by isContained', async () => {
    const temp = await makeTempDir('ordodev-audit-dotdot-');
    try {
      await fsp.writeFile(join(temp.dir, '..hidden'), 'content');
      await expect(
        readFileTool.execute({ path: '..hidden' }, { cwd: temp.dir, runtime: nodeRuntime() }),
      ).rejects.toThrow(/escapes the session directory/);
    } finally {
      await temp.cleanup();
    }
  });

  it('A-READ-LONG-LINE: read_file returns no content for a single line longer than MAX_CHARS', async () => {
    const temp = await makeTempDir('ordodev-audit-longline-');
    try {
      const line = 'x'.repeat(45_000);
      await fsp.writeFile(join(temp.dir, 'min.js'), line);
      const output = await readFileTool.execute({ path: 'min.js' }, { cwd: temp.dir, runtime: nodeRuntime() });
      expect(output).toContain('showing lines 1-0 of 1');
      expect(output).not.toContain('xxxx');
    } finally {
      await temp.cleanup();
    }
  });

  it('A-TIMEOUT-UNBOUNDED: run_command accepts an arbitrarily large timeout_s without a cap', async () => {
    const temp = await makeTempDir('ordodev-audit-timeout-');
    try {
      let seenTimeout = -1;
      const runtime: ToolRuntime = {
        fs: new NodeFileSystem(),
        processes: {
          async run(_command, options) {
            seenTimeout = options.timeoutMs;
            return {
              exitCode: 0,
              signal: null,
              timedOut: false,
              aborted: false,
              stdout: '',
              stderr: '',
              truncated: false,
            };
          },
        },
      };
      await runCommandTool.execute({ command: 'echo hi', timeout_s: 999_999_999 }, { cwd: temp.dir, runtime });
      expect(seenTimeout).toBe(999_999_999_000);
    } finally {
      await temp.cleanup();
    }
  });

  it('A-GREP-WIN-QUOTE: grep builds POSIX single-quoted shell arguments even when a Windows shell will execute them', async () => {
    const temp = await makeTempDir('ordodev-audit-grep-');
    try {
      let command = '';
      const runtime: ToolRuntime = {
        fs: new NodeFileSystem(),
        processes: {
          async run(cmd) {
            command = cmd;
            return {
              exitCode: 1,
              signal: null,
              timedOut: false,
              aborted: false,
              stdout: '',
              stderr: '',
              truncated: false,
            };
          },
        },
      };
      await grepTool.execute({ pattern: 'a & calc', glob: '*.ts' }, { cwd: temp.dir, runtime });
      expect(command).toContain("-- 'a & calc'");
      // NodeProcessRunner wraps this same string in cmd.exe /d /s /c "..." on win32.
      expect(command).toMatch(/'[^']*&[^']*'/);
    } finally {
      await temp.cleanup();
    }
  });

  it('A-KEYPATH-WINDOWS: KeychainSessionKeyProvider.dirnameOf uses only "/" so Windows backslash paths create "."', async () => {
    const calls: string[] = [];
    const fs = {
      async readFile() {
        return Buffer.alloc(0);
      },
      async writeFile(path: string) {
        calls.push(`write:${path}`);
      },
      async mkdir(path: string) {
        calls.push(`mkdir:${path}`);
      },
      async access() {
        return false;
      },
      async rename(from: string, to: string) {
        calls.push(`rename:${from}->${to}`);
      },
    } as unknown as ToolRuntime['fs'];
    const provider = new KeychainSessionKeyProvider({
      keychain: unavailableKeychain,
      keyFilePath: 'C:\\Users\\me\\.ordodev\\device.key',
      fs,
    });
    await provider.getOrCreateDataKey();
    expect(calls.some((call) => call === 'mkdir:.')).toBe(true);
  });
});
