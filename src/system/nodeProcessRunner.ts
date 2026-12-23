/** Cross-platform shell execution: cmd.exe/PowerShell on win32, POSIX shell fallback, tree kill. */

import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import type { ProcessOptions, ProcessResult, ProcessRunner } from '../core/types.js';

export interface ShellSpec {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

export interface NodeProcessRunnerOptions {
  spawnFn?: typeof nodeSpawn;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  kill?: (pid: number, signal: NodeJS.Signals | number) => void;
}

export interface ShellResolveOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
}

export function resolveShellCandidates(options: ShellResolveOptions = {}): ShellSpec[] {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  const configured = env.ORDODEV_SHELL?.trim();

  if (platform === 'win32') {
    const names: string[] = [];
    if (configured) names.push(configured);
    else names.push(env.ComSpec?.trim() || 'cmd.exe');
    if (!configured || !/powershell|pwsh/i.test(configured)) {
      const fallback = env.ComSpec?.trim() || 'cmd.exe';
      if (!names.includes(fallback)) names.push(fallback);
      if (!names.includes('cmd.exe')) names.push('cmd.exe');
    }
    return names.map((name) => shellSpecFor(name));
  }

  const initial = configured || env.SHELL?.trim();
  const prefix = env.PREFIX?.trim()?.replace(/\/+$/, '');
  const prefixShell = prefix ? `${prefix}/bin/sh` : undefined;
  const raw: Array<string | undefined> = [initial, prefixShell, '/bin/bash', '/bin/sh'];
  if (initial && !initial.includes('/')) raw.push(initial);
  const seen = new Set<string>();
  const available: string[] = [];
  for (const candidate of raw) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    if (candidate.includes('/') && !exists(candidate)) continue;
    available.push(candidate);
  }
  if (available.length === 0) available.push(prefixShell ?? '/bin/sh');
  return available.map((name) => shellSpecFor(name));
}

function shellBase(shellName: string): string {
  const parts = shellName.split(/[\\/]/);
  return (parts[parts.length - 1] ?? shellName).toLowerCase();
}

function shellSpecFor(shellName: string, command = ''): ShellSpec {
  const lower = shellBase(shellName);
  const isWindowsShell = lower === 'cmd' || lower === 'cmd.exe';
  if (isWindowsShell) {
    return {
      command: shellName,
      args: ['/d', '/s', '/c', `"${command}"`],
      windowsVerbatimArguments: true,
    };
  }
  if (lower === 'powershell' || lower === 'powershell.exe' || lower === 'pwsh' || lower === 'pwsh.exe') {
    return {
      command: shellName,
      args: ['-NoLogo', '-NoProfile', '-Command', command],
    };
  }
  if (process.platform === 'win32' && !shellName.includes('/') && !shellName.includes('\\')) {
    return {
      command: shellName,
      args: ['/d', '/s', '/c', `"${command}"`],
      windowsVerbatimArguments: true,
    };
  }
  return { command: shellName, args: ['-c', command] };
}

function withCommand(spec: ShellSpec, command: string): ShellSpec {
  const lower = shellBase(spec.command);
  if (lower === 'powershell' || lower === 'powershell.exe' || lower === 'pwsh' || lower === 'pwsh.exe') {
    return { ...spec, args: ['-NoLogo', '-NoProfile', '-Command', command] };
  }
  if (lower === 'cmd' || lower === 'cmd.exe' || spec.args[0] === '/d') {
    return { ...spec, args: ['/d', '/s', '/c', `"${command}"`], windowsVerbatimArguments: true };
  }
  return { ...spec, args: ['-c', command] };
}

export class NodeProcessRunner implements ProcessRunner {
  private readonly spawnFn: typeof nodeSpawn;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly exists: (path: string) => boolean;
  private readonly killFn: (pid: number, signal: NodeJS.Signals | number) => void;

  constructor(options: NodeProcessRunnerOptions = {}) {
    this.spawnFn = options.spawnFn ?? nodeSpawn;
    this.platform = options.platform ?? process.platform;
    this.env = withTermuxPath({ ...process.env, ...(options.env ?? {}) }, this.platform);
    this.exists = options.exists ?? existsSync;
    this.killFn = options.kill ?? ((pid, signal) => process.kill(pid, signal));
  }

  async run(command: string, options: ProcessOptions): Promise<ProcessResult> {
    if (options.signal?.aborted) {
      return {
        exitCode: null,
        signal: null,
        timedOut: false,
        aborted: true,
        stdout: '',
        stderr: '',
        truncated: false,
      };
    }
    const candidates = resolveShellCandidates({
      platform: this.platform,
      env: this.env,
      exists: this.exists,
    });
    let lastError: unknown;
    for (const candidate of candidates) {
      try {
        return await this.runWithShell(withCommand(candidate, command), options);
      } catch (error) {
        if (isEnoent(error)) {
          lastError = error;
          continue;
        }
        throw error;
      }
    }
    const tried = candidates.map((candidate) => candidate.command).join(', ');
    throw new Error(
      `shell not found (tried ${tried})${lastError instanceof Error ? `: ${lastError.message}` : ''}`,
    );
  }

  private runWithShell(spec: ShellSpec, options: ProcessOptions): Promise<ProcessResult> {
    return new Promise<ProcessResult>((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = this.spawnFn(spec.command, spec.args, {
          cwd: options.cwd,
          env: this.env,
          detached: this.platform !== 'win32',
          windowsHide: true,
          windowsVerbatimArguments: spec.windowsVerbatimArguments === true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        reject(error);
        return;
      }

      let stdout = '';
      let stderr = '';
      let usedBytes = 0;
      let truncated = false;
      let timedOut = false;
      let aborted = false;
      let settled = false;
      const cap = options.maxOutputBytes ?? 200_000;
      const outDecoder = new StringDecoder('utf8');
      const errDecoder = new StringDecoder('utf8');

      const appendText = (stream: 'stdout' | 'stderr', text: string): void => {
        if (text === '') return;
        options.onOutput?.(stream, text);
        const remaining = cap - usedBytes;
        if (remaining <= 0) {
          truncated = true;
          return;
        }
        const byteLength = Buffer.byteLength(text, 'utf8');
        let piece = text;
        if (byteLength > remaining) {
          piece = Buffer.from(text, 'utf8').subarray(0, remaining).toString('utf8');
          truncated = true;
        }
        usedBytes += Buffer.byteLength(piece, 'utf8');
        if (stream === 'stdout') stdout += piece;
        else stderr += piece;
      };

      const killTree = (): void => {
        const pid = child.pid;
        if (pid === undefined) return;
        if (this.platform === 'win32') {
          try {
            const killer = this.spawnFn('taskkill', ['/T', '/F', '/PID', String(pid)], {
              stdio: 'ignore',
              windowsHide: true,
            });
            killer?.on?.('error', () => undefined);
          } catch {
            // fall through to child.kill
          }
          try {
            child.kill('SIGKILL');
          } catch {
            // already exited
          }
          return;
        }
        try {
          this.killFn(-pid, 'SIGKILL');
        } catch {
          try {
            child.kill('SIGKILL');
          } catch {
            // already exited
          }
        }
      };

      const cleanup = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
      };

      const onAbort = (): void => {
        aborted = true;
        killTree();
      };

      child.stdout?.on('data', (chunk: Buffer) => appendText('stdout', outDecoder.write(chunk)));
      child.stderr?.on('data', (chunk: Buffer) => appendText('stderr', errDecoder.write(chunk)));

      const timer = setTimeout(() => {
        timedOut = true;
        killTree();
      }, Math.max(1, options.timeoutMs));
      timer.unref?.();

      if (options.signal) {
        if (options.signal.aborted) onAbort();
        else options.signal.addEventListener('abort', onAbort, { once: true });
      }

      child.once('error', (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      });

      child.once('close', (code, signal) => {
        if (settled) return;
        settled = true;
        cleanup();
        appendText('stdout', outDecoder.end());
        appendText('stderr', errDecoder.end());
        resolve({
          exitCode: code,
          signal: signal ?? null,
          timedOut,
          aborted,
          stdout,
          stderr,
          truncated,
        });
      });
    });
  }
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'ENOENT'
  );
}

/** Ensure Termux's $PREFIX/bin is on PATH so spawned commands find pkg-installed tools. */
export function withTermuxPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  if (platform === 'win32') return env;
  const prefix = env.PREFIX?.trim()?.replace(/\/+$/, '');
  if (!prefix) return env;
  const bin = `${prefix}/bin`;
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
  const current = env[pathKey] ?? '';
  const parts = current === '' ? [] : current.split(':');
  if (parts.includes(bin)) return env;
  return { ...env, [pathKey]: current === '' ? bin : `${bin}:${current}` };
}
