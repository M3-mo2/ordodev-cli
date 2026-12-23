import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { NodeProcessRunner, resolveShellCandidates } from '../src/system/nodeProcessRunner.js';

class FakeChild extends EventEmitter {
  pid: number;
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn((_signal?: string) => {
    this.emit('close', null, 'SIGKILL');
    return true;
  });

  constructor(pid = 100) {
    super();
    this.pid = pid;
  }
}

type SpawnArgs = Parameters<typeof import('node:child_process').spawn>;

function spawnCalls(spy: ReturnType<typeof vi.fn>) {
  return spy.mock.calls as unknown as Array<[string, string[], Record<string, unknown>]>;
}

describe('cross-platform shell resolution and process handling', () => {
  it('resolves cmd.exe with /d /s /c quoting on win32', async () => {
    const child = new FakeChild(42);
    const spawnFn = vi.fn(() => child);
    const runner = new NodeProcessRunner({
      spawnFn: spawnFn as unknown as typeof import('node:child_process').spawn,
      platform: 'win32',
      env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
      exists: () => true,
    });
    const promise = runner.run('echo hi', { cwd: 'C:\\work', timeoutMs: 1000 });
    child.stdout.emit('data', Buffer.from('hi\r\n'));
    child.emit('close', 0, null);
    const result = await promise;
    const calls = spawnCalls(spawnFn);
    expect(calls[0]![0]).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(calls[0]![1].slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(calls[0]![1][3]).toContain('echo hi');
    expect(calls[0]![2].windowsVerbatimArguments).toBe(true);
    expect(result.stdout).toBe('hi\r\n');
    expect(result.exitCode).toBe(0);
  });

  it('uses PowerShell only when explicitly configured', () => {
    const cmd = resolveShellCandidates({
      platform: 'win32',
      env: { ComSpec: 'cmd.exe' },
      exists: () => true,
    });
    expect(cmd[0]!.command).toBe('cmd.exe');
    const ps = resolveShellCandidates({
      platform: 'win32',
      env: { ComSpec: 'cmd.exe', ORDODEV_SHELL: 'powershell.exe' },
      exists: () => true,
    });
    expect(ps[0]!.command).toBe('powershell.exe');
    expect(ps[0]!.args).toContain('-Command');
  });

  it('uses POSIX SHELL or /bin/sh and passes -c', async () => {
    const child = new FakeChild(7);
    const spawnFn = vi.fn(() => child);
    const runner = new NodeProcessRunner({
      spawnFn: spawnFn as unknown as typeof import('node:child_process').spawn,
      platform: 'linux',
      env: { SHELL: '/bin/sh' },
      exists: () => true,
    });
    const promise = runner.run('echo ok', { cwd: '/tmp', timeoutMs: 1000 });
    child.stdout.emit('data', Buffer.from('ok'));
    child.emit('close', 0, null);
    const result = await promise;
    const calls = spawnCalls(spawnFn);
    expect(calls[0]![0]).toBe('/bin/sh');
    expect(calls[0]![1]).toEqual(['-c', 'echo ok']);
    expect(result.stdout).toBe('ok');
  });

  it('falls back to /bin/bash after an ENOENT spawn error and reports when all fail', async () => {
    const seen: string[] = [];
    const spawnFn = vi.fn((command: string) => {
      seen.push(command);
      const child = new FakeChild(10 + seen.length);
      if (command === '/missing/shell') {
        queueMicrotask(() => {
          const error = new Error(`spawn ${command} ENOENT`) as NodeJS.ErrnoException;
          error.code = 'ENOENT';
          child.emit('error', error);
        });
      } else {
        queueMicrotask(() => {
          child.stdout.emit('data', Buffer.from('fallback ok'));
          child.emit('close', 0, null);
        });
      }
      return child;
    });
    const runner = new NodeProcessRunner({
      spawnFn: spawnFn as unknown as typeof import('node:child_process').spawn,
      platform: 'linux',
      env: { SHELL: '/missing/shell' },
      exists: () => true,
    });
    const result = await runner.run('echo ok', { cwd: '/tmp', timeoutMs: 1000 });
    expect(seen).toEqual(['/missing/shell', '/bin/bash']);
    expect(result.stdout).toBe('fallback ok');

    const failingSpawn = vi.fn((command: string) => {
      const child = new FakeChild(99);
      queueMicrotask(() => {
        const error = new Error(`spawn ${command} ENOENT`) as NodeJS.ErrnoException;
        error.code = 'ENOENT';
        child.emit('error', error);
      });
      return child;
    });
    const failing = new NodeProcessRunner({
      spawnFn: failingSpawn as unknown as typeof import('node:child_process').spawn,
      platform: 'linux',
      env: { SHELL: '/nope/sh' },
      exists: () => true,
    });
    await expect(failing.run('echo', { cwd: '/tmp', timeoutMs: 1000 })).rejects.toThrow(/shell not found/);
  });

  it('kills the POSIX process group on timeout and reports it', async () => {
    const child = new FakeChild(123);
    const kill = vi.fn((_pid: number, _signal: NodeJS.Signals | number) => {
      child.emit('close', null, 'SIGKILL');
    });
    const spawnFn = vi.fn(() => child);
    const runner = new NodeProcessRunner({
      spawnFn: spawnFn as unknown as typeof import('node:child_process').spawn,
      platform: 'linux',
      env: { SHELL: '/bin/sh' },
      exists: () => true,
      kill,
    });
    const result = await runner.run('sleep 10', { cwd: '/tmp', timeoutMs: 15 });
    expect(kill).toHaveBeenCalledWith(-123, 'SIGKILL');
    expect(result.timedOut).toBe(true);
    expect(result.signal).toBe('SIGKILL');
  });

  it('uses taskkill /T /F /PID on win32 timeout', async () => {
    const child = new FakeChild(42);
    const taskkill = new FakeChild(0);
    const spawnFn = vi.fn((command: string) => (command === 'taskkill' ? taskkill : child));
    const runner = new NodeProcessRunner({
      spawnFn: spawnFn as unknown as typeof import('node:child_process').spawn,
      platform: 'win32',
      env: { ComSpec: 'cmd.exe' },
      exists: () => true,
    });
    let finish: (() => void) | null = null;
    child.kill.mockImplementation(() => {
      child.emit('close', null, 'SIGKILL');
      return true;
    });
    finish = () => child.emit('close', null, 'SIGKILL');
    const result = await runner.run('ping', { cwd: 'C:\\work', timeoutMs: 15 });
    const calls = spawnCalls(spawnFn);
    const killCall = calls.find((call) => call[0] === 'taskkill');
    expect(killCall).toBeTruthy();
    expect(killCall![1]).toEqual(['/T', '/F', '/PID', '42']);
    expect(result.timedOut).toBe(true);
    expect(finish).toBeTypeOf('function');
  });

  it('kills the tree and reports aborted on AbortSignal and decodes split UTF-8', async () => {
    const child = new FakeChild(55);
    const kill = vi.fn((_pid: number, _signal: NodeJS.Signals | number) => {
      child.emit('close', null, 'SIGKILL');
    });
    const spawnFn = vi.fn(() => child);
    const runner = new NodeProcessRunner({
      spawnFn: spawnFn as unknown as typeof import('node:child_process').spawn,
      platform: 'linux',
      env: { SHELL: '/bin/sh' },
      exists: () => true,
      kill,
    });
    const controller = new AbortController();
    const promise = runner.run('sleep 10', { cwd: '/tmp', timeoutMs: 5000, signal: controller.signal });
    controller.abort();
    const result = await promise;
    expect(kill).toHaveBeenCalledWith(-55, 'SIGKILL');
    expect(result.aborted).toBe(true);

    const utfChild = new FakeChild(56);
    const utfSpawn = vi.fn(() => utfChild);
    const utfRunner = new NodeProcessRunner({
      spawnFn: utfSpawn as unknown as typeof import('node:child_process').spawn,
      platform: 'linux',
      env: { SHELL: '/bin/sh' },
      exists: () => true,
    });
    const utfPromise = utfRunner.run('echo euro', { cwd: '/tmp', timeoutMs: 1000 });
    const euro = Buffer.from('€', 'utf8');
    utfChild.stdout.emit('data', euro.subarray(0, 2));
    utfChild.stdout.emit('data', euro.subarray(2));
    utfChild.emit('close', 0, null);
    expect((await utfPromise).stdout).toBe('€');
  });
});
