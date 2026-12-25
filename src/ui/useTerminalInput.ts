/** Raw terminal key parser + hook (handles escape sequences, paste, control keys). */

import { useEffect, useRef } from 'react';
import { useStdin, useStdout } from 'ink';

export type ParsedKey =
  | { type: 'text'; text: string }
  | { type: 'paste'; text: string }
  | { type: 'enter' }
  | { type: 'newline' }
  | { type: 'escape' }
  | { type: 'tab' }
  | { type: 'backspace' }
  | { type: 'delete' }
  | { type: 'up' }
  | { type: 'down' }
  | { type: 'left' }
  | { type: 'right' }
  | { type: 'home' }
  | { type: 'end' }
  | { type: 'pageup' }
  | { type: 'pagedown' }
  | { type: 'wheelup' }
  | { type: 'wheeldown' }
  | { type: 'edit-queued' }
  | { type: 'shift-tab' }
  | { type: 'ctrl'; key: string };

const SPECIAL_SEQUENCES: Array<[string, ParsedKey]> = [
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
  ['\x1b[Z', { type: 'shift-tab' }],
];

const CTRL_CHARS: Record<string, string> = {
  '\x01': 'a',
  '\x03': 'c',
  '\x04': 'd',
  '\x05': 'e',
  '\x0c': 'l',
  '\x0f': 'o',
  '\x11': 'q',
  '\x12': 'r',
  '\x14': 't',
  '\x15': 'u',
  '\x1a': 'z',
};

export const BRACKETED_PASTE_ENABLE = '\x1b[?2004h';
export const BRACKETED_PASTE_DISABLE = '\x1b[?2004l';

function isCsiParam(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 0x30 && code <= 0x3f) || (code >= 0x20 && code <= 0x2f);
}

function csiFinalIndex(raw: string, start: number): number {
  let index = start + 2;
  while (index < raw.length && isCsiParam(raw[index]!)) index += 1;
  if (index >= raw.length) return -1;
  const final = raw[index]!.charCodeAt(0);
  if (final >= 0x40 && final <= 0x7e) return index;
  return -1;
}

export function parseInputChunk(raw: string): ParsedKey[] {
  if (raw === '') return [];
  const keys: ParsedKey[] = [];
  const singleTrailingBreak = /^[^\r\n]*(?:\r\n|\r|\n)$/.test(raw);
  const isPaste =
    raw.length >= 512 ||
    (!raw.includes('\x1b') && /[\r\n]/.test(raw) && !singleTrailingBreak);
  if (isPaste) {
    return [{ type: 'paste', text: raw.replace(/\r\n?/g, '\n') }];
  }

  let text = '';
  const flush = () => {
    if (text.length > 0) {
      keys.push({ type: 'text', text });
      text = '';
    }
  };

  let index = 0;
  while (index < raw.length) {
    if (raw[index] === '\x1b') {
      const rest = raw.slice(index);
      if (rest.startsWith('\x1b[200~')) {
        const end = raw.indexOf('\x1b[201~', index + 6);
        const pasted = end === -1 ? raw.slice(index + 6) : raw.slice(index + 6, end);
        if (pasted.length > 0) {
          flush();
          keys.push({ type: 'paste', text: pasted.replace(/\r\n?/g, '\n') });
        }
        index = end === -1 ? raw.length : end + 6;
        continue;
      }
      if (rest.startsWith('\x1b[<')) {
        const match = /^\x1b\[<(\d+);\d+;\d+[Mm]/.exec(rest);
        if (match) {
          const code = Number.parseInt(match[1]!, 10);
          if (code === 64 || code === 65) {
            flush();
            keys.push({ type: code === 64 ? 'wheelup' : 'wheeldown' });
          }
          index += match[0].length;
          continue;
        }
        const finalAt = csiFinalIndex(raw, index);
        if (finalAt !== -1) {
          index = finalAt + 1;
          continue;
        }
        index = raw.length;
        continue;
      }
      let matched = false;
      for (const [sequence, key] of SPECIAL_SEQUENCES) {
        if (rest.startsWith(sequence)) {
          if (!('text' in key)) {
            flush();
            keys.push(key);
          }
          index += sequence.length;
          matched = true;
          break;
        }
      }
      if (matched) continue;
      if (rest.startsWith('\x1b[')) {
        const finalAt = csiFinalIndex(raw, index);
        if (finalAt === -1) {
          index = raw.length;
          continue;
        }
        const final = raw[finalAt]!;
        const params = raw.slice(index + 2, finalAt);
        flush();
        if (final === 'Z') {
          keys.push({ type: 'shift-tab' });
        } else if (final === 'I' || final === 'O') {
          // focus in/out
        } else if (params === '' && final === 'A') keys.push({ type: 'up' });
        else if (params === '' && final === 'B') keys.push({ type: 'down' });
        else if (params === '' && final === 'C') keys.push({ type: 'right' });
        else if (params === '' && final === 'D') keys.push({ type: 'left' });
        index = finalAt + 1;
        continue;
      }
      if (rest.startsWith('\x1bO')) {
        if (rest.length >= 3) {
          const final = rest[2]!;
          flush();
          if (final === 'A') keys.push({ type: 'up' });
          else if (final === 'B') keys.push({ type: 'down' });
          else if (final === 'C') keys.push({ type: 'right' });
          else if (final === 'D') keys.push({ type: 'left' });
          else if (final === 'H') keys.push({ type: 'home' });
          else if (final === 'F') keys.push({ type: 'end' });
          index += 3;
          continue;
        }
        index = raw.length;
        continue;
      }
      if (rest.length >= 2) {
        // Alt+<key> or unknown ESC-prefixed sequence: consume without injecting literal text.
        flush();
        index += 2;
        continue;
      }
      flush();
      keys.push({ type: 'escape' });
      index += 1;
      continue;
    }

    const ch = raw[index]!;
    if (ch === '\r') {
      flush();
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
      flush();
      keys.push({ type: 'newline' });
      index += 1;
      continue;
    }
    if (ch === '\t') {
      flush();
      keys.push({ type: 'tab' });
      index += 1;
      continue;
    }
    if (ch === '\x7f' || ch === '\x08') {
      flush();
      keys.push({ type: 'backspace' });
      index += 1;
      continue;
    }
    const ctrl = CTRL_CHARS[ch];
    if (ctrl) {
      flush();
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
  flush();
  return keys;
}

function incompleteEscapeStart(buffer: string): number {
  const lastEsc = buffer.lastIndexOf('\x1b');
  if (lastEsc === -1) return -1;
  const suffix = buffer.slice(lastEsc);
  if (suffix === '\x1b') return lastEsc;
  if (suffix.startsWith('\x1b[')) {
    if (suffix.startsWith('\x1b[200~')) return -1;
    if (csiFinalIndex(buffer, lastEsc) === -1) return lastEsc;
    return -1;
  }
  if (suffix.startsWith('\x1bO')) {
    return suffix.length < 3 ? lastEsc : -1;
  }
  if (suffix.startsWith('\x1b]')) {
    if (suffix.includes('\x07') || suffix.includes('\x1b\\')) return -1;
    return lastEsc;
  }
  return -1;
}

export function useTerminalInput(
  handler: (key: ParsedKey) => void,
  options: { isActive?: boolean } = {},
): void {
  const { stdin, setRawMode } = useStdin();
  const { stdout } = useStdout();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const active = options.isActive !== false;

  useEffect(() => {
    if (!active) return;
    setRawMode(true);
    const tty = Boolean((stdout as unknown as { isTTY?: boolean })?.isTTY);
    if (tty) stdout.write(BRACKETED_PASTE_ENABLE);
    let buffer = '';
    let escapeTimer: ReturnType<typeof setTimeout> | null = null;
    const clearEscapeTimer = () => {
      if (escapeTimer !== null) {
        clearTimeout(escapeTimer);
        escapeTimer = null;
      }
    };
    const dispatch = (keys: ParsedKey[]) => {
      for (const key of keys) handlerRef.current(key);
    };
    const processBuffer = () => {
      clearEscapeTimer();
      for (;;) {
        if (buffer === '') return;
        if (buffer.startsWith('\x1b[200~')) {
          const end = buffer.indexOf('\x1b[201~', 6);
          if (end === -1) return;
          dispatch(parseInputChunk(buffer.slice(0, end + 6)));
          buffer = buffer.slice(end + 6);
          continue;
        }
        const pasteStart = buffer.indexOf('\x1b[200~');
        if (pasteStart > 0) {
          dispatch(parseInputChunk(buffer.slice(0, pasteStart)));
          buffer = buffer.slice(pasteStart);
          continue;
        }
        const hold = incompleteEscapeStart(buffer);
        if (hold !== -1) {
          if (hold > 0) {
            dispatch(parseInputChunk(buffer.slice(0, hold)));
            buffer = buffer.slice(hold);
          }
          if (buffer === '\x1b') {
            escapeTimer = setTimeout(() => {
              escapeTimer = null;
              if (buffer === '\x1b') {
                buffer = '';
                dispatch([{ type: 'escape' }]);
              }
            }, 12);
          }
          return;
        }
        dispatch(parseInputChunk(buffer));
        buffer = '';
      }
    };
    const onData = (data: string | Buffer) => {
      clearEscapeTimer();
      const chunk = typeof data === 'string' ? data : data.toString('utf8');
      buffer += chunk;
      processBuffer();
    };
    stdin.on('data', onData);
    return () => {
      clearEscapeTimer();
      stdin.off('data', onData);
      setRawMode(false);
      if (tty) stdout.write(BRACKETED_PASTE_DISABLE);
    };
  }, [stdin, stdout, setRawMode, active]);
}
