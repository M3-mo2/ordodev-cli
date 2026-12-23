/** Spawns shell commands as detached process groups so timeouts can kill the tree. */

import { spawn } from 'node:child_process';
import type { ProcessOptions, ProcessResult, ProcessRunner } from '../core/types.js';

export class NodeProcessRunner implements ProcessRunner {
  run(command: string, options: ProcessOptions): Promise<ProcessResult> {
    return new Promise((resolve, reject) => {
      const child = spawn('sh', ['-c', command], {
        cwd: options.cwd,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      let truncated = false;
      let timedOut = false;
      let aborted = false;
      let settled = false;
      const cap = options.maxOutputBytes ?? 200_000;

      const killTree = (): void => {
        if (child.pid === undefined) return;
        try {
          if (process.platform !== 'win32') {
            process.kill(-child.pid, 'SIGKILL');
          } else {
            child.kill('SIGKILL');
          }
        } catch {
          try {
            child.kill('SIGKILL');
          } catch {
            // already exited
          }
        }
      };

      const append = (stream: 'stdout' | 'stderr', chunk: Buffer): void => {
        const text = chunk.toString('utf8');
        options.onOutput?.(stream, text);
        if (stream === 'stdout') {
          const remaining = cap - Buffer.byteLength(stdout) - Buffer.byteLength(stderr);
          if (remaining <= 0) {
            truncated = true;
            return;
          }
          if (chunk.byteLength > remaining) {
            stdout += chunk.subarray(0, remaining).toString('utf8');
            truncated = true;
          } else {
            stdout += text;
          }
        } else {
          const remaining = cap - Buffer.byteLength(stdout) - Buffer.byteLength(stderr);
          if (remaining <= 0) {
            truncated = true;
            return;
          }
          if (chunk.byteLength > remaining) {
            stderr += chunk.subarray(0, remaining).toString('utf8');
            truncated = true;
          } else {
            stderr += text;
          }
        }
      };

      child.stdout.on('data', (chunk: Buffer) => append('stdout', chunk));
      child.stderr.on('data', (chunk: Buffer) => append('stderr', chunk));

      const timer = setTimeout(() => {
        timedOut = true;
        killTree();
      }, options.timeoutMs);
      timer.unref?.();

      const onAbort = (): void => {
        aborted = true;
        killTree();
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });

      const cleanup = (): void => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
      };

      child.on('error', (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      });

      child.on('close', (code, signal) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({
          exitCode: code,
          signal,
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
