import { EventEmitter } from 'node:events';
import { promises as nodeFs } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { doctorHandler } from '../src/cli/doctor.js';
import type { CliServices } from '../src/cli/context.js';
import { resolvePaths } from '../src/config/paths.js';
import { Keychain } from '../src/credentials/keychain.js';
import { NodeProcessRunner, resolveShellCandidates, withTermuxPath } from '../src/system/nodeProcessRunner.js';
import { NodeFileSystem } from '../src/system/nodeFs.js';
import { DefaultToolExecutor } from '../src/tools/toolExecutor.js';
import { outputFilePath, resolveTempDir, truncateToolOutput } from '../src/tools/toolOutput.js';
import { buildStickyFooter } from '../src/ui/fullscreen.js';
import { StickyTerminal, resolveStickyFooter } from '../src/ui/stickyFooter.js';
import { parseInputChunk } from '../src/ui/useTerminalInput.js';
import { resolveTheme } from '../src/ui/theme.js';
import { createInputState } from '../src/ui/inputModel.js';
import { createQueue } from '../src/ui/queue.js';
import { makeTempDir } from './helpers/fakes.js';

class FakeChild extends EventEmitter {
  pid = 123;
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn(() => true);
}

const plain = resolveTheme({ NO_COLOR: '1' }, true);

describe('Termux environment compatibility', () => {
  it('resolves $PREFIX/bin/sh when $SHELL is absent', () => {
    const prefix = '/data/data/com.termux/files/usr';
    const prefixSh = `${prefix}/bin/sh`;
    const candidates = resolveShellCandidates({
      platform: 'linux',
      env: { PREFIX: prefix, PATH: `${prefix}/bin` },
      exists: (path) => path === prefixSh,
    });
    expect(candidates[0]!.command).toBe(prefixSh);
    expect(candidates[0]!.args).toEqual(['-c', '']);
  });

  it('spawns the Termux shell with $PREFIX/bin on PATH', async () => {
    const prefix = '/data/data/com.termux/files/usr';
    const prefixSh = `${prefix}/bin/sh`;
    const child = new FakeChild();
    const spawnFn = vi.fn(() => child as unknown as ReturnType<typeof import('node:child_process').spawn>);
    const runner = new NodeProcessRunner({
      spawnFn: spawnFn as unknown as typeof import('node:child_process').spawn,
      platform: 'linux',
      env: { PREFIX: prefix, PATH: '/usr/bin:/bin' },
      exists: (path) => path === prefixSh,
    });
    const pending = runner.run('echo termux', { cwd: '/tmp', timeoutMs: 1000 });
    child.stdout.emit('data', Buffer.from('termux'));
    child.emit('close', 0, null);
    const result = await pending;
    expect(result.stdout).toBe('termux');
    const call = (spawnFn.mock.calls as unknown as Array<[string, string[], { env: NodeJS.ProcessEnv }]>)[0]!;
    expect(call[0]).toBe(prefixSh);
    expect(call[1]).toEqual(['-c', 'echo termux']);
    expect(call[2].env.PATH?.split(':')[0]).toBe(`${prefix}/bin`);
    expect(withTermuxPath({ PREFIX: prefix, PATH: `${prefix}/bin:/bin` }).PATH).toBe(
      `${prefix}/bin:/bin`,
    );
  });

  it('keeps temp output files under $TMPDIR / $PREFIX/tmp and mode 600', async () => {
    const temp = await makeTempDir('ordodev-termux-');
    const previousTmp = process.env.TMPDIR;
    const previousTmpFallback = process.env.TMP;
    const previousTemp = process.env.TEMP;
    try {
      const termuxTmp = join(temp.dir, 'tmp');
      await nodeFs.mkdir(termuxTmp, { recursive: true });
      delete process.env.TMPDIR;
      delete process.env.TMP;
      delete process.env.TEMP;
      expect(
        resolveTempDir({ PREFIX: '/data/data/com.termux/files/usr' }, 'linux', () => false),
      ).toBe('/data/data/com.termux/files/usr/tmp');
      process.env.TMPDIR = termuxTmp;
      expect(resolveTempDir({ TMPDIR: termuxTmp }, 'linux')).toBe(termuxTmp);
      expect(outputFilePath('call1', { env: { TMPDIR: termuxTmp } })).toBe(
        join(termuxTmp, 'ordodev-output-call1.txt'),
      );

      const huge = {
        name: 'huge',
        permission: 'read' as const,
        execute: async () => Array.from({ length: 240 }, (_, i) => `row ${i}`).join('\n'),
      };
      const executor = new DefaultToolExecutor(
        { fs: new NodeFileSystem(), processes: new NodeProcessRunner() },
        [huge],
      );
      const result = await executor.execute({ id: 'termux-call', name: 'huge', arguments: {} }, { cwd: temp.dir });
      expect(result.content).toContain(join(termuxTmp, 'ordodev-output-termux-call.txt'));
      const saved = join(termuxTmp, 'ordodev-output-termux-call.txt');
      expect((await nodeFs.stat(saved)).mode & 0o777).toBe(0o600);
      await executor.cleanupOutputs();
      await expect(nodeFs.access(saved)).rejects.toThrow();
    } finally {
      if (previousTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmp;
      if (previousTmpFallback === undefined) delete process.env.TMP;
      else process.env.TMP = previousTmpFallback;
      if (previousTemp === undefined) delete process.env.TEMP;
      else process.env.TEMP = previousTemp;
      await temp.cleanup();
    }
  });

  it('falls back cleanly when @napi-rs/keyring is unavailable', async () => {
    const keychain = await Keychain.open('ordodev', {
      loadModule: async () => {
        throw new Error('Cannot find module @napi-rs/keyring');
      },
    });
    expect(keychain.available).toBe(false);
    expect(keychain.get('token')).toBeNull();
    expect(keychain.set('token', 'x')).toBe(false);
    expect(keychain.delete('token')).toBe(false);
  });

  it('parses Termux backspace/delete/arrow/paste/Enter variants', () => {
    expect(parseInputChunk('\x1b[3~')).toEqual([{ type: 'delete' }]);
    expect(parseInputChunk('\x1b[3;5~')).toEqual([{ type: 'delete' }]);
    expect(parseInputChunk('\x08')).toEqual([{ type: 'backspace' }]);
    expect(parseInputChunk('\x7f')).toEqual([{ type: 'backspace' }]);
    expect(parseInputChunk('\x1b[A')).toEqual([{ type: 'up' }]);
    expect(parseInputChunk('\x1b[B')).toEqual([{ type: 'down' }]);
    expect(parseInputChunk('\x1b[C')).toEqual([{ type: 'right' }]);
    expect(parseInputChunk('\x1b[D')).toEqual([{ type: 'left' }]);
    expect(parseInputChunk('\x1bOA')).toEqual([{ type: 'up' }]);
    expect(parseInputChunk('\r')).toEqual([{ type: 'enter' }]);
    expect(parseInputChunk('\n')).toEqual([{ type: 'newline' }]);
    expect(parseInputChunk('\x03')).toEqual([{ type: 'ctrl', key: 'c' }]);
    expect(parseInputChunk('\x1b[200~line one\r\nline two\x1b[201~')).toEqual([
      { type: 'paste', text: 'line one\nline two' },
    ]);
  });

  it('enables sticky footer on TERM=xterm-256color TTY and emits only widely supported escapes', async () => {
    expect(
      resolveStickyFooter({
        env: { TERM: 'xterm-256color', PREFIX: '/data/data/com.termux/files/usr' },
        isTTY: true,
        platform: 'linux',
        term: 'xterm-256color',
      }),
    ).toBe(true);
    expect(
      resolveStickyFooter({
        env: { TERM: 'screen-256color' },
        isTTY: true,
        platform: 'linux',
        term: 'screen-256color',
      }),
    ).toBe(true);

    const writes: string[] = [];
    const terminal = new StickyTerminal({
      write: (data) => writes.push(data),
      theme: plain,
      columns: 40,
      rows: 20,
    });
    terminal.enter();
    terminal.paintReserved([
      { segments: [{ text: '› What can I do for you?' }] },
      { segments: [{ text: 'Ordo · 40x20 · Ctrl+C' }] },
    ]);
    terminal.writeScrollback([{ segments: [{ text: 'مرحبا بالعالم — Termux' }] }]);
    terminal.resize(40, 20);
    terminal.resize(40, 12);
    terminal.paintReserved([{ segments: [{ text: 'composer' }] }]);
    terminal.restore();
    const raw = writes.join('');
    expect(raw).toMatch(/\x1b\[1;\d+r/);
    expect(raw).not.toContain('\x1b[?1049h');
    expect(raw).not.toContain('\x1b[?2026h');
    expect(raw).not.toContain('\x1b]');
    const sequences = raw.match(/\x1b\[[0-9;?]*[A-Za-z]/g) ?? [];
    expect(sequences.length).toBeGreaterThan(0);
    for (const sequence of sequences) {
      expect(sequence, `unexpected escape ${JSON.stringify(sequence)}`).toMatch(
        /^\x1b\[(?:[0-9;]*[rHABKJ]|\?[0-9;]+[hl])$/,
      );
    }
  });

  it('clamps the sticky footer and composer on a tiny 40x20 phone screen', () => {
    const footer = buildStickyFooter({
      state: {
        status: 'idle',
        sessionId: 's1',
        cwd: '/data/data/com.termux/files/home/project',
        model: 'm',
        balanceCredits: 100,
        costCredits: 0,
        promptTokens: 0,
        completionTokens: 0,
        lastPromptTokens: 0,
        lastCompletionTokens: 0,
        contextWindow: null,
        transcript: [],
        pendingApproval: null,
        error: null,
      },
      columns: 40,
      rows: 20,
      theme: plain,
      input: createInputState('hello termux'),
      queue: createQueue(),
      overlay: {
        pendingApproval: null,
        approvalSelection: 0,
        picker: null,
        confirmLogout: false,
        paletteOpen: false,
        paletteSelection: 0,
        mentionCandidates: [],
        mentionSelection: 0,
        mentionQuery: null,
      },
      expandedPastes: false,
      startedAt: null,
      clockTick: 0,
      ctrlCArmed: false,
    });
    expect(footer.height).toBeGreaterThan(0);
    expect(footer.height).toBeLessThanOrEqual(19);
    for (const line of footer.lines) {
      const width = line.segments.reduce((sum, seg) => sum + seg.text.length, 0);
      expect(width).toBeLessThanOrEqual(40);
    }
  });

  it('doctor reports a cheap Termux-safe environment probe without secrets', async () => {
    const temp = await makeTempDir('termux-doctor-');
    const previous = {
      PREFIX: process.env.PREFIX,
      SHELL: process.env.SHELL,
      TERM: process.env.TERM,
    };
    try {
      const prefix = join(temp.dir, 'com.termux', 'files', 'usr');
      await nodeFs.mkdir(join(prefix, 'bin'), { recursive: true });
      await nodeFs.writeFile(join(prefix, 'bin', 'sh'), '');
      process.env.PREFIX = prefix;
      delete process.env.SHELL;
      process.env.TERM = 'xterm-256color';
      const paths = resolvePaths({ home: join(temp.dir, 'home'), apiBase: undefined, token: undefined, debug: false });
      const services = {
        version: '0.14.0',
        paths,
        config: { apiBase: 'https://api.example', tlsPins: [] },
      } as unknown as CliServices;
      const result = await doctorHandler(services);
      const text = result.out.join('\n');
      expect(result.ok).toBe(true);
      expect(text).toContain('Termux');
      expect(text).toContain(`${prefix}/bin/sh`);
      expect(text).toContain('keychain:');
      expect(text).not.toContain('token=');
      expect(text).not.toContain('secret=');
    } finally {
      for (const key of ['PREFIX', 'SHELL', 'TERM'] as const) {
        const value = previous[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await temp.cleanup();
    }
  });
});
