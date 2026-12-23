/** Raw terminal key parser + hook (handles escape sequences, paste, control keys). */

import { useEffect, useRef } from 'react';
import { useStdin } from 'ink';

export type ParsedKey =
  | { type: 'text'; text: string }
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
  | { type: 'edit-queued' }
  | { type: 'ctrl'; key: string };

const SPECIAL_SEQUENCES: Array<[string, ParsedKey]> = [
  ['\x1b\r', { type: 'newline' }],
  ['\x1b\n', { type: 'newline' }],
  ['\x1b[200~', { type: 'text', text: '' }],
  ['\x1b[201~', { type: 'text', text: '' }],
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
  ['\x1b[1;2D', { type: 'edit-queued' }],
  ['\x1b[1;3A', { type: 'edit-queued' }],
];

const CTRL_CHARS: Record<string, string> = {
  '\x01': 'a',
  '\x03': 'c',
  '\x04': 'd',
  '\x05': 'e',
  '\x0c': 'l',
  '\x0f': 'o',
  '\x12': 'r',
  '\x14': 't',
  '\x15': 'u',
};

export function parseInputChunk(raw: string): ParsedKey[] {
  if (raw === '') return [];
  const keys: ParsedKey[] = [];
  const isPaste = raw.length > 1 && /[\r\n]/.test(raw) && !raw.startsWith('\x1b');
  if (isPaste) {
    return [{ type: 'text', text: raw.replace(/\r\n?/g, '\n') }];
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
          keys.push({ type: 'text', text: pasted.replace(/\r\n?/g, '\n') });
        }
        index = end === -1 ? raw.length : end + 6;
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

export function useTerminalInput(
  handler: (key: ParsedKey) => void,
  options: { isActive?: boolean } = {},
): void {
  const { stdin, setRawMode } = useStdin();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const active = options.isActive !== false;

  useEffect(() => {
    if (!active) return;
    setRawMode(true);
    const onData = (data: string | Buffer) => {
      const chunk = typeof data === 'string' ? data : data.toString('utf8');
      for (const key of parseInputChunk(chunk)) handlerRef.current(key);
    };
    stdin.on('data', onData);
    return () => {
      stdin.off('data', onData);
      setRawMode(false);
    };
  }, [stdin, setRawMode, active]);
}
