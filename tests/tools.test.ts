import { promises as nodeFs } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ToolError } from '../src/core/errors.js';
import type { ProcessRunner, ToolContext } from '../src/core/types.js';
import { DefaultToolExecutor } from '../src/tools/toolExecutor.js';
import { editFileTool } from '../src/tools/impl/edit_file.js';
import { grepTool } from '../src/tools/impl/grep.js';
import { listFilesTool } from '../src/tools/impl/list_files.js';
import { readFileTool } from '../src/tools/impl/read_file.js';
import { runCommandTool } from '../src/tools/impl/run_command.js';
import { writeFileTool } from '../src/tools/impl/write_file.js';
import { makeTempDir, nodeRuntime } from './helpers/fakes.js';

describe('tools', () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  let ctx: ToolContext;

  beforeEach(async () => {
    const temp = await makeTempDir();
    dir = temp.dir;
    cleanup = temp.cleanup;
    ctx = { cwd: dir, runtime: nodeRuntime() };
  });

  afterEach(async () => {
    await cleanup();
  });

  it('read_file returns line-numbered content, supports offset/limit, and clips', async () => {
    const lines = Array.from({ length: 600 }, (_, i) => `line ${i + 1}`).join('\n');
    await nodeFs.writeFile(join(dir, 'big.txt'), lines, 'utf8');
    const full = await readFileTool.execute({ path: 'big.txt' }, ctx);
    expect(full.split('\n')[0]).toBe('1: line 1');
    expect(full).toContain('clipped');
    expect(full.split('\n').length).toBeLessThan(600);

    const slice = await readFileTool.execute({ path: 'big.txt', offset: 10, limit: 3 }, ctx);
    expect(slice).toBe('10: line 10\n11: line 11\n12: line 12');

    await expect(readFileTool.execute({ path: '../outside.txt' }, ctx)).rejects.toBeInstanceOf(ToolError);
    await expect(readFileTool.execute({ path: 'missing.txt' }, ctx)).rejects.toBeInstanceOf(ToolError);
  });

  it('list_files recurses, respects depth and skips ignored directories', async () => {
    await nodeFs.mkdir(join(dir, 'src/nested'), { recursive: true });
    await nodeFs.mkdir(join(dir, 'node_modules/pkg'), { recursive: true });
    await nodeFs.mkdir(join(dir, '.git'), { recursive: true });
    await nodeFs.writeFile(join(dir, 'src/a.ts'), 'a', 'utf8');
    await nodeFs.writeFile(join(dir, 'src/nested/b.ts'), 'b', 'utf8');
    await nodeFs.writeFile(join(dir, 'node_modules/pkg/x.js'), 'x', 'utf8');
    await nodeFs.writeFile(join(dir, '.git/HEAD'), 'ref', 'utf8');

    const listing = await listFilesTool.execute({}, ctx);
    expect(listing).toContain('src/');
    expect(listing).toContain('src/a.ts');
    expect(listing).toContain('src/nested/b.ts');
    expect(listing).not.toContain('node_modules');
    expect(listing).not.toContain('.git');

    const shallow = await listFilesTool.execute({ depth: 1 }, ctx);
    expect(shallow).not.toContain('src/nested/b.ts');
    await expect(listFilesTool.execute({ path: '../' }, ctx)).rejects.toBeInstanceOf(ToolError);
  });

  it('grep falls back to Node search when ripgrep is unavailable', async () => {
    await nodeFs.mkdir(join(dir, 'src'), { recursive: true });
    await nodeFs.mkdir(join(dir, 'node_modules'), { recursive: true });
    await nodeFs.writeFile(join(dir, 'src/a.ts'), 'const needle = 1;\nother\n', 'utf8');
    await nodeFs.writeFile(join(dir, 'src/b.js'), 'needle in js\n', 'utf8');
    await nodeFs.writeFile(join(dir, 'node_modules/skip.ts'), 'needle skip\n', 'utf8');

    const missingRg: ProcessRunner = {
      async run() {
        return {
          exitCode: 127,
          signal: null,
          timedOut: false,
          aborted: false,
          stdout: '',
          stderr: 'rg: not found',
          truncated: false,
        };
      },
    };
    const fallbackCtx: ToolContext = { cwd: dir, runtime: { fs: ctx.runtime.fs, processes: missingRg } };

    const result = await grepTool.execute({ pattern: 'needle' }, fallbackCtx);
    expect(result).toContain('src/a.ts:1: const needle = 1;');
    expect(result).toContain('src/b.js:1: needle in js');
    expect(result).not.toContain('node_modules');

    const globbed = await grepTool.execute({ pattern: 'needle', glob: '*.ts' }, fallbackCtx);
    expect(globbed).toContain('src/a.ts');
    expect(globbed).not.toContain('src/b.js');

    expect(await grepTool.execute({ pattern: 'does-not-exist' }, fallbackCtx)).toBe('(no matches)');
    await expect(grepTool.execute({ pattern: '[' }, fallbackCtx)).rejects.toBeInstanceOf(ToolError);
    await expect(grepTool.execute({ pattern: 'x', path: '../' }, fallbackCtx)).rejects.toBeInstanceOf(ToolError);
  });

  it('grep uses ripgrep when it is available', async () => {
    let command = '';
    const rg: ProcessRunner = {
      async run(cmd) {
        command = cmd;
        return {
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          stdout: 'src/a.ts:1:needle\n',
          stderr: '',
          truncated: false,
        };
      },
    };
    const rgCtx: ToolContext = { cwd: dir, runtime: { fs: ctx.runtime.fs, processes: rg } };
    const result = await grepTool.execute({ pattern: 'needle', glob: '*.ts' }, rgCtx);
    expect(command.startsWith('rg ')).toBe(true);
    expect(command).toContain("--glob '*.ts'");
    expect(result).toBe('src/a.ts:1:needle');
  });

  it('write_file creates parent dirs and refuses escapes including symlinks', async () => {
    const result = await writeFileTool.execute({ path: 'nested/dir/file.txt', content: 'hello\n' }, ctx);
    expect(result).toContain('Wrote 6 bytes');
    expect(await nodeFs.readFile(join(dir, 'nested/dir/file.txt'), 'utf8')).toBe('hello\n');
    await expect(writeFileTool.execute({ path: '../escape.txt', content: 'x' }, ctx)).rejects.toBeInstanceOf(ToolError);

    const outside = await makeTempDir('ordodev-outside-');
    try {
      await nodeFs.symlink(join(outside.dir, 'target.txt'), join(dir, 'link.txt'));
      await expect(writeFileTool.execute({ path: 'link.txt', content: 'pwn' }, ctx)).rejects.toBeInstanceOf(ToolError);
      await nodeFs.writeFile(join(outside.dir, 'existing.txt'), 'old', 'utf8');
      await nodeFs.symlink(join(outside.dir, 'existing.txt'), join(dir, 'existing-link.txt'));
      await expect(
        writeFileTool.execute({ path: 'existing-link.txt', content: 'pwn' }, ctx),
      ).rejects.toBeInstanceOf(ToolError);
    } finally {
      await outside.cleanup();
    }
  });

  it('edit_file replaces exact matches and reports ambiguity', async () => {
    await nodeFs.writeFile(join(dir, 'code.ts'), 'foo bar foo\n', 'utf8');
    await editFileTool.execute({ path: 'code.ts', old_string: 'bar', new_string: 'baz' }, ctx);
    expect(await nodeFs.readFile(join(dir, 'code.ts'), 'utf8')).toBe('foo baz foo\n');

    await expect(
      editFileTool.execute({ path: 'code.ts', old_string: 'foo', new_string: 'x' }, ctx),
    ).rejects.toThrow(/matched 2 times/);
    await editFileTool.execute({ path: 'code.ts', old_string: 'foo', new_string: 'x', replace_all: true }, ctx);
    expect(await nodeFs.readFile(join(dir, 'code.ts'), 'utf8')).toBe('x baz x\n');

    await expect(
      editFileTool.execute({ path: 'code.ts', old_string: 'nope', new_string: 'x' }, ctx),
    ).rejects.toThrow(/not found/);
    await expect(
      editFileTool.execute({ path: '../code.ts', old_string: 'x', new_string: 'y' }, ctx),
    ).rejects.toBeInstanceOf(ToolError);
  });

  it('run_command captures stdout/stderr and exit code', async () => {
    const result = await runCommandTool.execute({ command: 'echo hello; echo err >&2; exit 3' }, ctx);
    expect(result).toContain('exit code: 3');
    expect(result).toContain('hello');
    expect(result).toContain('err');
    await expect(runCommandTool.execute({ command: '   ' }, ctx)).rejects.toBeInstanceOf(ToolError);
  });

  it('run_command timeout kills the process tree', async () => {
    const started = Date.now();
    await expect(
      runCommandTool.execute(
        { command: `echo $$ > pid.txt; sleep 10`, timeout_s: 0.4 },
        ctx,
      ),
    ).rejects.toThrow(/timed out/);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(4000);
    const pidText = await nodeFs.readFile(join(dir, 'pid.txt'), 'utf8');
    const pid = Number(pidText.trim());
    expect(Number.isInteger(pid)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    expect(alive).toBe(false);
  });

  it('DefaultToolExecutor prefixes ok/error and handles unknown tools and bad args', async () => {
    const executor = new DefaultToolExecutor(nodeRuntime());
    expect(executor.definitions().map((tool) => tool.name)).toContain('run_command');
    expect(executor.permissionOf('write_file')).toBe('write');
    expect(executor.permissionOf('run_command')).toBe('exec');
    expect(executor.permissionOf('read_file')).toBe('read');
    expect(executor.permissionOf('nope')).toBeUndefined();

    await nodeFs.writeFile(join(dir, 'a.txt'), 'hello', 'utf8');
    const ok = await executor.execute(
      { id: '1', name: 'read_file', arguments: { path: 'a.txt' } },
      { cwd: dir },
    );
    expect(ok.ok).toBe(true);
    expect(ok.content.startsWith('ok: 1: hello')).toBe(true);

    const unknown = await executor.execute(
      { id: '2', name: 'does_not_exist', arguments: {} },
      { cwd: dir },
    );
    expect(unknown).toEqual({ ok: false, content: 'error: unknown tool "does_not_exist"' });

    const badArgs = await executor.execute(
      { id: '3', name: 'read_file', arguments: '{not json' },
      { cwd: dir },
    );
    expect(badArgs.ok).toBe(false);
    expect(badArgs.content).toMatch(/^error: /);

    const missing = await executor.execute(
      { id: '4', name: 'read_file', arguments: { path: 'missing.txt' } },
      { cwd: dir },
    );
    expect(missing.ok).toBe(false);
    expect(missing.content.startsWith('error: ')).toBe(true);
  });
});
