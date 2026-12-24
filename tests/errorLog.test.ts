import { promises as fsp, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetActionLog, recordAction, recentActions } from '../src/system/actionLog.js';
import {
  FATAL_RESTORE_SEQUENCE,
  MAX_ERROR_LOG_BYTES,
  buildErrorLog,
  handleFatalError,
  pruneErrorLogs,
  redactErrorText,
  restoreTerminalForCrash,
  truncateUtf8,
  writeErrorLog,
} from '../src/system/errorLog.js';
import { makeTempDir } from './helpers/fakes.js';

describe('crash-safe fatal error log', () => {
  let dir: string;
  let cleanup: () => Promise<void>;

  beforeEach(async () => {
    const temp = await makeTempDir('ordodev-errorlog-');
    dir = temp.dir;
    cleanup = temp.cleanup;
    resetActionLog();
  });

  afterEach(async () => {
    resetActionLog();
    await cleanup();
  });

  it('redacts tokens, authorization headers, device secrets and apiBase hostnames', () => {
    const token = 'token-secret-0123456789';
    const deviceSecret = 'device-secret-abcdefghij';
    const apiBase = 'https://hidden-api.example.test';
    const raw = new Error(
      `Authorization: Bearer ${token} device_secret=${deviceSecret} token=${token} ` +
        `https://hidden-api.example.test/dev/v1/chat host=hidden-api.example.test`,
    ).stack!;
    const redacted = redactErrorText(raw, { secrets: [token, deviceSecret], apiBase });
    expect(redacted).not.toContain(token);
    expect(redacted).not.toContain(deviceSecret);
    expect(redacted).not.toContain('hidden-api.example.test');
    expect(redacted).not.toContain('Bearer token-secret');
    expect(redacted).toContain('[REDACTED]');
    expect(redacted).toContain('[endpoint]');
  });

  it('builds a sanitized log with message, stack, version/platform and recent actions', () => {
    recordAction('turn submit');
    recordAction('slash /help');
    expect(recentActions()).toHaveLength(2);
    const error = new Error('boom token=super-secret-token');
    const log = buildErrorLog({
      error,
      version: '0.17.0',
      platform: 'linux x64 test',
      home: dir,
      secrets: ['super-secret-token'],
      apiBase: 'https://api.internal.example',
      timestamp: new Date('2026-02-03T04:05:06.789Z'),
      actions: recentActions(),
    });
    expect(log).toContain('OrdoDev fatal error');
    expect(log).toContain('timestamp: 2026-02-03T04:05:06.789Z');
    expect(log).toContain('version: 0.17.0');
    expect(log).toContain('platform: linux x64 test');
    expect(log).toContain('stack:');
    expect(log).toContain('last actions:');
    expect(log).toContain('turn submit');
    expect(log).toContain('slash /help');
    expect(log).not.toContain('super-secret-token');
  });

  it('caps logs at 256 KB even for huge messages', () => {
    const huge = new Error('x'.repeat(400 * 1024));
    const log = buildErrorLog({ error: huge, home: dir });
    expect(Buffer.byteLength(log, 'utf8')).toBeLessThanOrEqual(MAX_ERROR_LOG_BYTES);
    expect(Buffer.byteLength(truncateUtf8('😀'.repeat(100), 20), 'utf8')).toBeLessThanOrEqual(20);
  });

  it('writes a mode-600 log under ~/.ordodev/logs and rotates to the last 10 files', async () => {
    const timestamps: Date[] = [];
    for (let index = 0; index < 12; index += 1) {
      timestamps.push(new Date(Date.UTC(2026, 0, 1, 0, 0, index)));
    }
    let latestPath = '';
    for (const timestamp of timestamps) {
      const result = writeErrorLog({
        error: new Error(`crash ${timestamp.getSeconds()}`),
        home: dir,
        timestamp,
        maxFiles: 10,
      });
      latestPath = result.path;
    }
    const logsDir = join(dir, 'logs');
    const files = (await fsp.readdir(logsDir)).filter((name) => /^error-.*\.log$/.test(name)).sort();
    expect(files).toHaveLength(10);
    expect(files[files.length - 1]).toBe(latestPath.split('/').pop());
    expect(files.some((name) => name.includes('00-00-00-000Z'))).toBe(false);
    const stat = await fsp.stat(latestPath);
    expect(stat.mode & 0o777).toBe(0o600);
    const dirStat = await fsp.stat(logsDir);
    expect(dirStat.mode & 0o777).toBe(0o700);
    expect(pruneErrorLogs(logsDir, 5)).toHaveLength(5);
    expect(await fsp.readdir(logsDir)).toHaveLength(5);
  });

  it('restores the terminal sequence and raw mode on crash', () => {
    const writes: string[] = [];
    const setRawMode = vi.fn();
    restoreTerminalForCrash({
      stdout: { write: (data: string) => writes.push(data) as unknown as boolean } as unknown as NodeJS.WriteStream,
      stdin: { isRaw: true, setRawMode },
    });
    expect(setRawMode).toHaveBeenCalledWith(false);
    expect(writes.join('')).toBe(FATAL_RESTORE_SEQUENCE);
    expect(FATAL_RESTORE_SEQUENCE).toContain('\x1b[r');
    expect(FATAL_RESTORE_SEQUENCE).toContain('\x1b[?25h');
    expect(FATAL_RESTORE_SEQUENCE).toContain('\x1b[?1049l');
  });

  it('handles a fatal error with exit code 1, restored terminal, and friendly log path message', () => {
    recordAction('turn submit');
    const writes: string[] = [];
    const restore = vi.fn();
    const exit = vi.fn();
    const secret = 'leaky-token-value-98765';
    const previousExitCode = process.exitCode;
    try {
      const outcome = handleFatalError(new Error(`Authorization: Bearer ${secret}`), {
        version: '0.17.0',
        home: dir,
        secrets: [secret],
        apiBase: 'https://hidden.example',
        write: (text) => writes.push(text),
        restore,
        exit,
        now: () => new Date('2026-03-04T05:06:07.890Z'),
      });
      expect(exit).toHaveBeenCalledWith(1);
      expect(process.exitCode).toBe(1);
      expect(restore).toHaveBeenCalledTimes(1);
      expect(writes.join('')).toContain('unexpected error');
      expect(writes.join('')).toContain(outcome.logPath);
      expect(writes.join('')).not.toContain(secret);
      const logged = readFileSync(outcome.logPath, 'utf8');
      expect(logged).not.toContain(secret);
      expect(logged).not.toContain('hidden.example');
      expect(logged).toContain('OrdoDev fatal error');
    } finally {
      process.exitCode = previousExitCode;
    }
  });
});
