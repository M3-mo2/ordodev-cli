import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildOsc52Sequence,
  clipboardCommandsFor,
  clipboardToastText,
  copyToClipboard,
  encodeClipboardInput,
  runClipboardCommand,
  WINDOWS_SET_CLIPBOARD_SCRIPT,
} from '../src/ui/clipboard.js';

const ARABIC_SAMPLE = 'مرحبا كيف الحال • تعليمات';
const MIXED_SAMPLE = '│ ┌─┐ • تعليمات\nسطر ثانٍ: مرحبا';

function withFakeClip(run: (command: string, capture: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'ordodev-fake-clip-'));
  const capture = join(dir, 'captured.bin');
  const script = join(dir, 'clip');
  writeFileSync(
    script,
    `#!/usr/bin/env node\nconst fs = require('node:fs');\nconst chunks = [];\nprocess.stdin.on('data', (chunk) => chunks.push(chunk));\nprocess.stdin.on('end', () => fs.writeFileSync(${JSON.stringify(capture)}, Buffer.concat(chunks)));\n`,
  );
  chmodSync(script, 0o755);
  const previousPath = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${previousPath ?? ''}`;
  return run('clip', capture).finally(() => {
    process.env.PATH = previousPath;
    rmSync(dir, { recursive: true, force: true });
  });
}

describe('clipboard command picker, UTF-8 encoding and OSC 52 fallback', () => {
  it('picks platform commands in priority order filtered by availability', () => {
    const win = clipboardCommandsFor('win32', {}, () => true);
    expect(win[0]?.command).toBe('powershell.exe');
    expect(win[0]?.args.join(' ')).toContain('Set-Clipboard');
    expect(win[0]?.args.join(' ')).toContain('UTF8');
    expect(win[1]).toEqual({
      command: 'clip',
      args: [],
      encoding: 'utf16le',
      bom: true,
    });
    expect(win[0]?.args[3]).toBe(WINDOWS_SET_CLIPBOARD_SCRIPT);
    expect(clipboardCommandsFor('darwin', {}, () => true)).toEqual([{ command: 'pbcopy', args: [] }]);
    const linuxAll = clipboardCommandsFor('linux', { WAYLAND_DISPLAY: 'wayland-0' }, () => true);
    expect(linuxAll.map((c) => c.command)).toEqual(['wl-copy', 'xclip', 'xsel']);
    expect(linuxAll[1]).toEqual({ command: 'xclip', args: ['-selection', 'clipboard'] });
    expect(linuxAll[2]).toEqual({ command: 'xsel', args: ['--clipboard', '--input'] });
    const x11 = clipboardCommandsFor('linux', {}, (name) => name === 'xsel');
    expect(x11).toEqual([{ command: 'xsel', args: ['--clipboard', '--input'] }]);
    expect(clipboardCommandsFor('linux', {}, () => false)).toEqual([]);
    expect(clipboardCommandsFor('win32', {}, () => false).map((c) => c.command)).toEqual([
      'powershell.exe',
      'clip',
    ]);
  });

  it('encodes clipboard stdin as UTF-8 by default and UTF-16LE+BOM for the Windows clip fallback', () => {
    expect(encodeClipboardInput({ command: 'clip', args: [] }, ARABIC_SAMPLE)).toEqual(
      Buffer.from(ARABIC_SAMPLE, 'utf8'),
    );
    const utf16 = encodeClipboardInput(
      { command: 'clip', args: [], encoding: 'utf16le', bom: true },
      ARABIC_SAMPLE,
    );
    expect(utf16.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xfe]));
    expect(utf16.subarray(2).toString('utf16le')).toBe(ARABIC_SAMPLE);
  });

  it('writes exact UTF-8 bytes (not CP437/CP1256 mojibake) to a fake clip command on Linux', async () => {
    const expected = Buffer.from(ARABIC_SAMPLE, 'utf8');
    const mojibake = Buffer.from(
      Buffer.from(ARABIC_SAMPLE, 'utf8').toString('latin1'),
      'utf8',
    );
    await withFakeClip(async (command, capture) => {
      const ok = await runClipboardCommand({ command, args: [] }, ARABIC_SAMPLE);
      expect(ok).toBe(true);
      const bytes = readFileSync(capture);
      expect(bytes.equals(expected)).toBe(true);
      expect(bytes.toString('utf8')).toBe(ARABIC_SAMPLE);
      expect(bytes.toString('hex')).toBe(expected.toString('hex'));
      expect(bytes.equals(mojibake)).toBe(false);
      expect(bytes.toString('hex')).not.toContain(
        Buffer.from('┘ä', 'utf8').toString('hex'),
      );
    });
  });

  it('captures mixed Arabic/box-drawing text byte-for-byte with UTF-8 and UTF-16LE+BOM', async () => {
    await withFakeClip(async (command, capture) => {
      expect(await runClipboardCommand({ command, args: [] }, MIXED_SAMPLE)).toBe(true);
      expect(readFileSync(capture).equals(Buffer.from(MIXED_SAMPLE, 'utf8'))).toBe(true);

      expect(
        await runClipboardCommand(
          { command, args: [], encoding: 'utf16le', bom: true },
          MIXED_SAMPLE,
        ),
      ).toBe(true);
      const utf16 = readFileSync(capture);
      expect(utf16.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xfe]));
      expect(utf16.subarray(2).toString('utf16le')).toBe(MIXED_SAMPLE);
    });
  });

  it('builds OSC 52 sequences whose base64 payload decodes to the original Arabic Unicode text', () => {
    const plain = buildOsc52Sequence(ARABIC_SAMPLE);
    expect(plain.startsWith('\x1b]52;c;')).toBe(true);
    expect(plain.endsWith('\x07')).toBe(true);
    const payload = plain.slice('\x1b]52;c;'.length, -1);
    expect(Buffer.from(payload, 'base64').toString('utf8')).toBe(ARABIC_SAMPLE);
    expect(Buffer.from(payload, 'base64').toString('hex')).toBe(
      Buffer.from(ARABIC_SAMPLE, 'utf8').toString('hex'),
    );

    const tmux = buildOsc52Sequence(ARABIC_SAMPLE, { tmux: true });
    expect(tmux.startsWith('\x1bPtmux;\x1b')).toBe(true);
    expect(tmux.endsWith('\x1b\\')).toBe(true);
    expect(tmux).toContain('\x1b\x1b]52;c;');
    expect(tmux).toContain(Buffer.from(ARABIC_SAMPLE, 'utf8').toString('base64'));
  });

  it('passes untouched Unicode text to Windows commands and falls back to clip', async () => {
    const tried: Array<{ command: string; args: string[]; text: string }> = [];
    const result = await copyToClipboard(ARABIC_SAMPLE, {
      platform: 'win32',
      env: {},
      runCommand: async (command, text) => {
        tried.push({ command: command.command, args: command.args, text });
        return command.command === 'clip';
      },
    });
    expect(tried.map((entry) => entry.command)).toEqual(['powershell.exe', 'clip']);
    expect(tried[0]?.text).toBe(ARABIC_SAMPLE);
    expect(tried[1]?.text).toBe(ARABIC_SAMPLE);
    expect(tried[0]?.args.join(' ')).toContain('Set-Clipboard');
    expect(result).toEqual({ ok: true, method: 'command', chars: ARABIC_SAMPLE.length });
  });

  it('tries commands in order, then renderer OSC 52, then raw write fallback, never throwing', async () => {
    const tried: string[] = [];
    const commandResult = await copyToClipboard('hello', {
      platform: 'linux',
      env: { WAYLAND_DISPLAY: 'wayland-0' },
      isAvailable: () => true,
      runCommand: async (command) => {
        tried.push(command.command);
        return command.command === 'xclip';
      },
    });
    expect(tried).toEqual(['wl-copy', 'xclip']);
    expect(commandResult).toEqual({ ok: true, method: 'command', chars: 5 });

    const rendererResult = await copyToClipboard(ARABIC_SAMPLE, {
      platform: 'linux',
      env: {},
      isAvailable: () => false,
      renderer: {
        isOsc52Supported: () => true,
        copyToClipboardOSC52: (text) => text === ARABIC_SAMPLE,
      },
    });
    expect(rendererResult).toEqual({
      ok: true,
      method: 'osc52',
      chars: ARABIC_SAMPLE.length,
    });

    const written: string[] = [];
    const writeResult = await copyToClipboard(ARABIC_SAMPLE, {
      platform: 'linux',
      env: { TMUX: '/tmp/tmux' },
      isAvailable: () => false,
      renderer: { copyToClipboardOSC52: () => false },
      write: (data) => written.push(data),
    });
    expect(writeResult).toEqual({
      ok: true,
      method: 'osc52',
      chars: ARABIC_SAMPLE.length,
    });
    expect(written).toHaveLength(1);
    expect(written[0]).toContain('\x1bPtmux;');
    const writtenPayload = written[0]!.slice('\x1bPtmux;\x1b\x1b]52;c;'.length, -3);
    expect(Buffer.from(writtenPayload, 'base64').toString('utf8')).toBe(ARABIC_SAMPLE);

    const unavailable = await copyToClipboard('hello', {
      platform: 'linux',
      env: {},
      isAvailable: () => false,
      runCommand: async () => {
        throw new Error('boom');
      },
    });
    expect(unavailable).toEqual({ ok: false, method: 'unavailable', chars: 5 });
    expect(clipboardToastText(unavailable)).toBe('Clipboard unavailable');
    expect(clipboardToastText({ ok: true, chars: 12 })).toBe('Copied 12 chars');
    expect(clipboardToastText(await copyToClipboard('', { isAvailable: () => false }))).toBe(
      'Clipboard unavailable',
    );
  });
});
