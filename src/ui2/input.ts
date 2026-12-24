/** Raw-mode key parser for engine2, compatible with the v1 ParsedKey contract. */

import type { ParsedKey } from '../ui/useTerminalInput.js';

export type { ParsedKey };

export const BRACKETED_PASTE_ENABLE = '\x1b[?2004h';
export const BRACKETED_PASTE_DISABLE = '\x1b[?2004l';
export const MOUSE_ENABLE = '\x1b[?1000h\x1b[?1006h';
export const MOUSE_DISABLE = '\x1b[?1006l\x1b[?1000l';
export const KITTY_KEYBOARD_ENABLE = '\x1b[>1u';
export const KITTY_KEYBOARD_DISABLE = '\x1b[<u';
export const FOCUS_EVENTS_ENABLE = '\x1b[?1004h';
export const FOCUS_EVENTS_DISABLE = '\x1b[?1004l';

const CTRL_MAP: Record<string, string> = {
  '\x01': 'a',
  '\x02': 'b',
  '\x03': 'c',
  '\x04': 'd',
  '\x05': 'e',
  '\x06': 'f',
  '\x07': 'g',
  '\x08': 'h',
  '\x09': 'i',
  '\x0a': 'j',
  '\x0b': 'k',
  '\x0c': 'l',
  '\x0d': 'm',
  '\x0e': 'n',
  '\x0f': 'o',
  '\x10': 'p',
  '\x11': 'q',
  '\x12': 'r',
  '\x13': 's',
  '\x14': 't',
  '\x15': 'u',
  '\x16': 'v',
  '\x17': 'w',
  '\x18': 'x',
  '\x19': 'y',
  '\x1a': 'z',
};

const SEQUENCES: Array<[string, ParsedKey]> = [
  ['\x1b\r', { type: 'newline' }],
  ['\x1b\n', { type: 'newline' }],
  ['\x1b[5~', { type: 'pageup' }],
  ['\x1b[6~', { type: 'pagedown' }],
  ['\x1b[1~', { type: 'home' }],
  ['\x1b[4~', { type: 'end' }],
  ['\x1b[7~', { type: 'home' }],
  ['\x1b[8~', { type: 'end' }],
  ['\x1b[H', { type: 'home' }],
  ['\x1b[F', { type: 'end' }],
  ['\x1bOH', { type: 'home' }],
  ['\x1bOF', { type: 'end' }],
  ['\x1b[A', { type: 'up' }],
  ['\x1b[B', { type: 'down' }],
  ['\x1b[C', { type: 'right' }],
  ['\x1b[D', { type: 'left' }],
  ['\x1bOA', { type: 'up' }],
  ['\x1bOB', { type: 'down' }],
  ['\x1bOC', { type: 'right' }],
  ['\x1bOD', { type: 'left' }],
  ['\x1b[3~', { type: 'delete' }],
  ['\x1b[3;2~', { type: 'delete' }],
  ['\x1b[3;5~', { type: 'delete' }],
  ['\x1b[1;2D', { type: 'edit-queued' }],
  ['\x1b[1;3A', { type: 'edit-queued' }],
  ['\x1b[Z', { type: 'tab', shift: true }],
  ['\x1b[I', { type: 'focus', focused: true }],
  ['\x1b[O', { type: 'focus', focused: false }],
];

const CSI_FINAL = /[~A-Za-z]/;

function modifierFromParams(params: string | undefined): number {
  const raw = (params ?? '').split(';')[1] ?? '1';
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value > 0 ? value : 1;
}

function keyFromKitty(codepoint: number, modifier: number): ParsedKey | null {
  const shift = (modifier - 1) & 1;
  const alt = (modifier - 1) & 2;
  const ctrl = (modifier - 1) & 4;
  if (codepoint === 13 || codepoint === 10) return { type: 'newline' };
  if (codepoint === 9 && shift) return { type: 'tab', shift: true };
  if (codepoint === 9) return { type: 'tab' };
  if (codepoint === 27) return { type: 'escape' };
  if (codepoint === 127 || codepoint === 8) return { type: 'backspace' };
  if (ctrl && codepoint >= 97 && codepoint <= 122) {
    return { type: 'ctrl', key: String.fromCharCode(codepoint) };
  }
  if (ctrl && codepoint >= 65 && codepoint <= 90) {
    return { type: 'ctrl', key: String.fromCharCode(codepoint + 32) };
  }
  if (codepoint >= 32) {
    const text = String.fromCodePoint(codepoint);
    return alt ? { type: 'text', text, alt: true } : { type: 'text', text };
  }
  if (alt) return null;
  return null;
}

export interface ParseKeyOptions {
  mouse?: boolean;
  kitty?: boolean;
}

export class KeyParser {
  private pasteBuffer: string | null = null;
  private pending = '';

  feed(chunk: string, options: ParseKeyOptions = {}): ParsedKey[] {
    if (chunk === '') return [];
    let raw = this.pending + chunk;
    this.pending = '';
    const keys: ParsedKey[] = [];
    let text = '';
    const flushText = () => {
      if (text.length > 0) {
        keys.push({ type: 'text', text });
        text = '';
      }
    };

    if (this.pasteBuffer !== null) {
      const end = raw.indexOf('\x1b[201~');
      if (end === -1) {
        this.pasteBuffer += raw;
        return keys;
      }
      this.pasteBuffer += raw.slice(0, end);
      const pasted = this.pasteBuffer;
      this.pasteBuffer = null;
      if (pasted.length > 0) keys.push({ type: 'paste', text: pasted.replace(/\r\n?/g, '\n') });
      raw = raw.slice(end + 6);
    }

    let index = 0;
    while (index < raw.length) {
      if (raw.startsWith('\x1b[200~', index)) {
        flushText();
        const rest = raw.slice(index + 6);
        const end = rest.indexOf('\x1b[201~');
        if (end === -1) {
          this.pasteBuffer = rest;
          index = raw.length;
          break;
        }
        const pasted = rest.slice(0, end);
        if (pasted.length > 0) {
          keys.push({ type: 'paste', text: pasted.replace(/\r\n?/g, '\n') });
        }
        index += 6 + end + 6;
        continue;
      }
      const ch = raw[index]!;
      if (ch === '\x1b') {
        const rest = raw.slice(index);
        if (rest.length === 1) {
          flushText();
          keys.push({ type: 'escape' });
          index += 1;
          continue;
        }
        // Incomplete CSI/SS3 sequence at end of chunk: wait for more data.
        if (/^\x1b(\[[0-9;?<>]*|\][^\x07\x1b]*|[O])$/.test(rest)) {
          this.pending = rest;
          index = raw.length;
          break;
        }
        if (rest.startsWith('\x1b[<')) {
          const match = /^\x1b\[<(\d+);\d+;\d+([Mm])/.exec(rest);
          if (match) {
            flushText();
            const code = Number.parseInt(match[1]!, 10);
            if (code === 64 || code === 65) {
              keys.push({ type: code === 64 ? 'wheelup' : 'wheeldown' });
            }
            index += match[0].length;
            continue;
          }
        }
        // SGR mouse without '<' (X10 legacy).
        const x10 = /^\x1b\[M([\s\S]{3})/.exec(rest);
        if (x10) {
          flushText();
          const code = (x10[1]!.charCodeAt(0) ?? 32) - 32;
          if (code === 64 || code === 65) keys.push({ type: code === 64 ? 'wheelup' : 'wheeldown' });
          index += 6;
          continue;
        }
        if (rest.startsWith('\x1b[>') || rest.startsWith('\x1b[<u') || rest.startsWith('\x1b[?')) {
          // Protocol responses / mode replies: consume and ignore.
          const end = CSI_FINAL.exec(rest.slice(2));
          if (end) {
            index += 2 + end.index + 1;
            continue;
          }
        }
        // Kitty keyboard protocol: CSI codepoint[:alt-codepoint[:...]][;modifier[:event]]u
        const kitty = /^\x1b\[(\d+)(?::\d+)*(?:;(\d+)(?::\d+)*)?u/.exec(rest);
        if (kitty) {
          flushText();
          const codepoint = Number.parseInt(kitty[1]!, 10);
          const modifier = Number.parseInt(kitty[2] ?? '1', 10) || 1;
          const key = keyFromKitty(codepoint, modifier);
          if (key) keys.push(key);
          index += kitty[0].length;
          continue;
        }
        let matched = false;
        for (const [sequence, key] of SEQUENCES) {
          if (rest.startsWith(sequence)) {
            flushText();
            keys.push(key);
            index += sequence.length;
            matched = true;
            break;
          }
        }
        if (matched) continue;
        // Modified arrows/home/end/page/delete (CSI 1;mod A etc).
        const modified = /^\x1b\[1;(\d+)([ABCDHF~])/.exec(rest);
        if (modified) {
          const modifier = Number.parseInt(modified[1]!, 10);
          const shift = (modifier - 1) & 1;
          const alt = (modifier - 1) & 2;
          if (alt) {
            flushText();
            keys.push({ type: 'escape' });
          } else {
            flushText();
            const final = modified[2]!;
            if (final === 'A') keys.push({ type: 'up' });
            else if (final === 'B') keys.push({ type: 'down' });
            else if (final === 'C') keys.push({ type: 'right' });
            else if (final === 'D') keys.push({ type: 'left' });
            else if (final === 'H') keys.push({ type: 'home' });
            else if (final === 'F') keys.push({ type: 'end' });
            else if (final === '~') keys.push({ type: 'delete' });
          }
          void shift;
          index += modified[0].length;
          continue;
        }
        // Alt + printable or Alt + control.
        const next = rest[1]!;
        if (next === '\r' || next === '\n') {
          flushText();
          keys.push({ type: 'newline' });
          index += 2;
          continue;
        }
        const ctrl = CTRL_MAP[next];
        if (ctrl) {
          flushText();
          keys.push({ type: 'ctrl', key: ctrl });
          index += 2;
          continue;
        }
        if (next >= ' ') {
          flushText();
          keys.push({ type: 'text', text: next, alt: true });
          index += 2;
          continue;
        }
        flushText();
        keys.push({ type: 'escape' });
        index += 1;
        continue;
      }
      if (ch === '\r') {
        flushText();
        if (raw[index + 1] === '\n') {
          keys.push({ type: 'newline' });
          index += 2;
        } else {
          keys.push({ type: 'enter' });
          index += 1;
        }
        continue;
      }
      if (ch === '\n') {
        flushText();
        keys.push({ type: 'newline' });
        index += 1;
        continue;
      }
      if (ch === '\t') {
        flushText();
        keys.push({ type: 'tab' });
        index += 1;
        continue;
      }
      if (ch === '\x7f' || ch === '\x08') {
        flushText();
        keys.push({ type: 'backspace' });
        index += 1;
        continue;
      }
      if (ch === '\x03') {
        flushText();
        keys.push({ type: 'ctrl', key: 'c' });
        index += 1;
        continue;
      }
      const ctrl = CTRL_MAP[ch];
      if (ctrl) {
        flushText();
        keys.push({ type: 'ctrl', key: ctrl });
        index += 1;
        continue;
      }
      if (ch < ' ' && ch !== '\x1b') {
        index += 1;
        continue;
      }
      text += ch;
      index += 1;
    }
    flushText();
    return keys;
  }

  bufferedPaste(): string | null {
    return this.pasteBuffer;
  }

  pendingText(): string {
    return this.pending;
  }

  reset(): void {
    this.pasteBuffer = null;
    this.pending = '';
  }
}

export function parseKeyChunk(raw: string, options: ParseKeyOptions = {}): ParsedKey[] {
  const parser = new KeyParser();
  const keys = parser.feed(raw, options);
  const bufferedPaste = parser.bufferedPaste();
  if (bufferedPaste !== null) {
    parser.reset();
    if (bufferedPaste.length > 0) {
      keys.push({ type: 'paste', text: bufferedPaste.replace(/\r\n?/g, '\n') });
    }
    return keys;
  }
  if (parser.pendingText() !== '') return keys;
  return keys;
}
