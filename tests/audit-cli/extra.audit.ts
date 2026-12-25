import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { NodeProcessRunner, type NodeProcessRunnerOptions } from '../../src/system/nodeProcessRunner.js';
import { NodeFileSystem } from '../../src/system/nodeFs.js';
import { KeychainSessionKeyProvider } from '../../src/credentials/sessionKeyProvider.js';
import type { KeyValueKeychain } from '../../src/credentials/keychain.js';
import { EncryptedFileSessionStore } from '../../src/session/encryptedFileSessionStore.js';
import { InProcessDaemonClient } from '../../src/daemon/client.js';
import { cleanupStalePidFile, isProcessAlive } from '../../src/daemon/lifecycle.js';
import { grepTool } from '../../src/tools/impl/grep.js';
import type { ToolRuntime } from '../../src/core/types.js';
import { createDaemonHarness } from '../helpers/daemonHarness.js';
import { makeTempDir } from '../helpers/fakes.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

describe('[AUDIT] additional source-review findings', () => {
  it('A-ENV-TOKEN-LEAK: run_command spawns the shell with ORDODEV_TOKEN inherited from process.env', async () => {
    const temp = await makeTempDir('ordodev-audit-env-');
    cleanups.push(temp.cleanup);
    const previous = process.env.ORDODEV_TOKEN;
    process.env.ORDODEV_TOKEN = 'audit-env-token-secret';
    try {
      const captured: Array<NodeJS.ProcessEnv | undefined> = [];
      const spawnFn = ((
        _command: string,
        _args: string[],
        options: { env?: NodeJS.ProcessEnv },
      ) => {
        captured.push(options.env);
        const child = new EventEmitter() as EventEmitter & {
          pid?: number;
          stdout?: PassThrough;
          stderr?: PassThrough;
          kill?: () => boolean;
        };
        child.pid = 4242;
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = () => true;
        setTimeout(() => child.emit('close', 0, null), 5);
        return child;
      }) as unknown as NodeProcessRunnerOptions['spawnFn'];
      const runner = new NodeProcessRunner({
        platform: 'linux',
        env: {},
        spawnFn,
        exists: () => true,
      });
      const result = await runner.run('echo hi', {
        cwd: temp.dir,
        timeoutMs: 1000,
        maxOutputBytes: 1000,
      });
      expect(result.exitCode).toBe(0);
      expect(captured).toHaveLength(1);
      expect(captured[0]?.ORDODEV_TOKEN).toBe('audit-env-token-secret');
      console.log(
        `AUDIT A-ENV-TOKEN-LEAK expected=shell-env-without-ORDODEV_TOKEN actual=ORDODEV_TOKEN=${captured[0]?.ORDODEV_TOKEN}`,
      );
    } finally {
      if (previous === undefined) delete process.env.ORDODEV_TOKEN;
      else process.env.ORDODEV_TOKEN = previous;
    }
  });

  it('A-DAEMON-CREATE-RACE: two concurrent create RPCs both pass the maxSessions=1 limit', async () => {
    const h = await createDaemonHarness({ maxSessions: 1 });
    cleanups.push(h.cleanup);
    const results = await Promise.allSettled([
      h.client.request<{ id: string }>('create', { cwd: h.dir }),
      h.client.request<{ id: string }>('create', { cwd: h.dir }),
    ]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled').length;
    const live = (h.core as unknown as { live: Map<string, unknown> }).live.size;
    expect(fulfilled).toBe(2);
    expect(live).toBe(2);
    console.log(`AUDIT A-DAEMON-CREATE-RACE expected=max-live-sessions-1 actual=live=${live}`);
  });

  it('A-KEYCHAIN-LOST-DATA: a key stored only in the OS keychain is unrecoverable when the keychain becomes unavailable', async () => {
    const temp = await makeTempDir('ordodev-audit-keychain-');
    cleanups.push(temp.cleanup);
    const fs = new NodeFileSystem();
    const store = new Map<string, string>();
    const working: KeyValueKeychain = {
      get: (account) => store.get(account) ?? null,
      set: (account, value) => {
        store.set(account, value);
        return true;
      },
      delete: (account) => store.delete(account),
    };
    const unavailable: KeyValueKeychain = {
      get: () => null,
      set: () => false,
      delete: () => false,
    };
    const keyFilePath = join(temp.dir, 'ordodev', 'device.key');
    const sessionsDir = join(temp.dir, 'ordodev', 'sessions');
    const first = new EncryptedFileSessionStore({
      sessionsDir,
      fs,
      keyProvider: new KeychainSessionKeyProvider({ keychain: working, keyFilePath, fs }),
    });
    await first.save({
      id: 'keychain-only',
      cwd: temp.dir,
      title: 'keychain',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      messages: [{ role: 'user', content: 'hello' }],
      usage: { promptTokens: 1, completionTokens: 1, costCredits: 0 },
    });
    expect(store.has('data-key')).toBe(true);
    expect(await fs.access(keyFilePath)).toBe(false);
    const second = new EncryptedFileSessionStore({
      sessionsDir,
      fs,
      keyProvider: new KeychainSessionKeyProvider({ keychain: unavailable, keyFilePath, fs }),
    });
    await expect(second.load('keychain-only')).rejects.toThrow(/different key|decryption failed/);
    expect(await fs.access(keyFilePath)).toBe(true);
    console.log(
      'AUDIT A-KEYCHAIN-LOST-DATA expected=device.key-backup-or-readable-session actual=decryption-failed-after-keychain-unavailable',
    );
  });

  it('A-PID-KILL-UNRELATED: cleanupStalePidFile(killAlive=true) SIGTERMs a live process that is not a daemon', async () => {
    const temp = await makeTempDir('ordodev-audit-pid-');
    cleanups.push(temp.cleanup);
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
    });
    cleanups.push(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    });
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', () => resolve());
      child.once('error', reject);
    });
    const pid = child.pid!;
    const pidFile = join(temp.dir, 'daemon.pid');
    await fsp.writeFile(pidFile, `${pid}\n`);
    const exited = new Promise<NodeJS.Signals | null>((resolve) => {
      child.once('exit', (_code, signal) => resolve(signal));
    });
    const stale = await cleanupStalePidFile(pidFile, isProcessAlive, true);
    expect(stale).toBe(false);
    const signal = await Promise.race([
      exited,
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 3000)),
    ]);
    expect(signal).toBe('SIGTERM');
    console.log(
      `AUDIT A-PID-KILL-UNRELATED expected=verify-process-is-ordo-dev-daemon actual=arbitrary-pid-${pid}-received-SIGTERM`,
    );
  });

  it('A-DAEMON-DISCONNECT-ORPHAN: an abrupt client disconnect leaves the daemon and its live session running', async () => {
    const h = await createDaemonHarness();
    cleanups.push(h.cleanup);
    const crashClient = new InProcessDaemonClient(h.core);
    await crashClient.request('create', { cwd: h.dir });
    crashClient.close();
    const status = await h.client.request<{ running: boolean; liveSessions: number }>('status');
    expect(status.running).toBe(true);
    expect(status.liveSessions).toBeGreaterThanOrEqual(1);
    console.log(
      `AUDIT A-DAEMON-DISCONNECT-ORPHAN expected=daemon-stops-when-last-client-gone actual=running=${status.running},liveSessions=${status.liveSessions}`,
    );
  });

  it('A-GREP-ABORT-IGNORED: the Node grep fallback keeps searching after the AbortSignal is aborted', async () => {
    const temp = await makeTempDir('ordodev-audit-grep-abort-');
    cleanups.push(temp.cleanup);
    await fsp.writeFile(join(temp.dir, 'hay.txt'), 'needle here\n');
    const runtime: ToolRuntime = {
      fs: new NodeFileSystem(),
      processes: {
        async run() {
          throw new Error('ripgrep unavailable');
        },
      },
    };
    const abort = new AbortController();
    abort.abort();
    const output = await grepTool.execute(
      { pattern: 'needle' },
      { cwd: temp.dir, runtime, signal: abort.signal },
    );
    expect(output).toContain('hay.txt:1: needle here');
    console.log(
      'AUDIT A-GREP-ABORT-IGNORED expected=aborted-search-returns-nothing-or-cancels actual=match-returned-after-abort',
    );
  });
});
