import { promises as nodeFs } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Tool } from '../src/core/types.js';
import { DefaultToolExecutor } from '../src/tools/toolExecutor.js';
import {
  extractSavedOutputPath,
  outputFilePath,
  truncateToolOutput,
  truncationMarker,
} from '../src/tools/toolOutput.js';
import { makeTempDir, nodeRuntime } from './helpers/fakes.js';

describe('huge tool output handling', () => {
  let dir: string;
  let cleanup: (() => Promise<void>) | undefined;

  beforeEach(async () => {
    const temp = await makeTempDir();
    dir = temp.dir;
    cleanup = temp.cleanup;
  });

  afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
  });

  it('passes through output under the inline budget without touching disk', async () => {
    let writes = 0;
    const result = await truncateToolOutput('a\nb\nc', {
      callId: 'small',
      writeFile: async () => {
        writes += 1;
      },
    });
    expect(result.truncated).toBe(false);
    expect(result.content).toBe('a\nb\nc');
    expect(writes).toBe(0);
  });

  it('truncates over-limit output to the first 200 line-numbered lines with a marker', async () => {
    const lines = Array.from({ length: 250 }, (_, index) => `line ${index + 1}`);
    const full = lines.join('\n');
    const writes: Record<string, string> = {};
    const result = await truncateToolOutput(full, {
      callId: 'big/one',
      tmpdir: dir,
      writeFile: async (path, data) => {
        writes[path] = data;
      },
    });
    expect(result.truncated).toBe(true);
    const savedPath = join(dir, 'ordodev-output-big_one.txt');
    expect(result.savedPath).toBe(savedPath);
    expect(writes[savedPath]).toBe(full);
    expect(result.content.split('\n')[0]).toBe('1: line 1');
    expect(result.content).toContain('200: line 200');
    expect(result.content).not.toContain('line 201');
    expect(result.content).toContain(truncationMarker(50, savedPath));
    expect(result.content).toContain(`… [output truncated: 50 more lines — full output saved to ${savedPath}; read it in chunks with read_file]`);
    expect(extractSavedOutputPath(result.content)).toBe(savedPath);
  });

  it('builds Windows temp paths with win32 separators when mocked', async () => {
    const path = outputFilePath('call:id', { tmpdir: 'C:\\Temp', platform: 'win32' });
    expect(path).toBe('C:\\Temp\\ordodev-output-call_id.txt');
    const result = await truncateToolOutput(Array.from({ length: 205 }, (_, i) => `x${i}`).join('\n'), {
      callId: 'call:id',
      tmpdir: 'C:\\Temp',
      platform: 'win32',
      writeFile: async () => undefined,
    });
    expect(result.savedPath).toBe('C:\\Temp\\ordodev-output-call_id.txt');
    expect(result.content).toContain('full output saved to C:\\Temp\\ordodev-output-call_id.txt;');
  });

  it('DefaultToolExecutor saves full output and cleanupOutputs removes it best-effort', async () => {
    const huge: Tool = {
      name: 'huge_tool',
      permission: 'read',
      execute: async () => Array.from({ length: 230 }, (_, i) => `row ${i + 1}`).join('\n'),
    };
    const executor = new DefaultToolExecutor(nodeRuntime(), [huge]);
    const callId = `cleanup-${process.pid}-${Date.now()}`;
    const result = await executor.execute({ id: callId, name: 'huge_tool', arguments: {} }, { cwd: dir });
    expect(result.ok).toBe(true);
    const savedPath = extractSavedOutputPath(result.content);
    expect(savedPath).toBeTruthy();
    expect(result.content).toContain('… [output truncated: 30 more lines');
    const full = await nodeFs.readFile(savedPath!, 'utf8');
    expect(full.split('\n')).toHaveLength(230);
    expect(full.startsWith('ok: row 1')).toBe(true);

    await executor.cleanupOutputs();
    await expect(nodeFs.access(savedPath!)).rejects.toThrow();

    const unknown = await executor.execute({ id: 'u1', name: 'nope', arguments: {} }, { cwd: dir });
    expect(unknown).toEqual({ ok: false, content: 'error: unknown tool "nope"' });
  });
});
