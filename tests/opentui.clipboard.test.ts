import { describe, expect, it } from 'vitest';
import {
  buildOsc52Sequence,
  clipboardCommandsFor,
  clipboardToastText,
  copyToClipboard,
} from '../src/ui/clipboard.js';

describe('clipboard command picker and OSC 52 fallback', () => {
  it('picks platform commands in priority order filtered by availability', () => {
    expect(clipboardCommandsFor('win32', {}, () => true)).toEqual([{ command: 'clip', args: [] }]);
    expect(clipboardCommandsFor('darwin', {}, () => true)).toEqual([{ command: 'pbcopy', args: [] }]);
    const linuxAll = clipboardCommandsFor('linux', { WAYLAND_DISPLAY: 'wayland-0' }, () => true);
    expect(linuxAll.map((c) => c.command)).toEqual(['wl-copy', 'xclip', 'xsel']);
    expect(linuxAll[1]).toEqual({ command: 'xclip', args: ['-selection', 'clipboard'] });
    expect(linuxAll[2]).toEqual({ command: 'xsel', args: ['--clipboard', '--input'] });
    const x11 = clipboardCommandsFor('linux', {}, (name) => name === 'xsel');
    expect(x11).toEqual([{ command: 'xsel', args: ['--clipboard', '--input'] }]);
    expect(clipboardCommandsFor('linux', {}, () => false)).toEqual([]);
    expect(clipboardCommandsFor('win32', {}, () => false)).toEqual([{ command: 'clip', args: [] }]);
  });

  it('builds OSC 52 sequences (plain and tmux passthrough)', () => {
    const plain = buildOsc52Sequence('hi');
    expect(plain.startsWith('\x1b]52;c;')).toBe(true);
    expect(plain.endsWith('\x07')).toBe(true);
    expect(plain).toContain(Buffer.from('hi').toString('base64'));
    const tmux = buildOsc52Sequence('hi', { tmux: true });
    expect(tmux.startsWith('\x1bPtmux;\x1b')).toBe(true);
    expect(tmux.endsWith('\x1b\\')).toBe(true);
    expect(tmux).toContain('\x1b\x1b]52;c;');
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

    const rendererResult = await copyToClipboard('hello', {
      platform: 'linux',
      env: {},
      isAvailable: () => false,
      renderer: {
        isOsc52Supported: () => true,
        copyToClipboardOSC52: (text) => text === 'hello',
      },
    });
    expect(rendererResult).toEqual({ ok: true, method: 'osc52', chars: 5 });

    const written: string[] = [];
    const writeResult = await copyToClipboard('hello', {
      platform: 'linux',
      env: { TMUX: '/tmp/tmux' },
      isAvailable: () => false,
      renderer: { copyToClipboardOSC52: () => false },
      write: (data) => written.push(data),
    });
    expect(writeResult).toEqual({ ok: true, method: 'osc52', chars: 5 });
    expect(written).toHaveLength(1);
    expect(written[0]).toContain('\x1bPtmux;');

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
