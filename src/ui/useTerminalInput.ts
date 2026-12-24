/** Raw terminal key parser + hook (handles escape sequences, paste, control keys). */

import { useContext, useEffect, useRef } from 'react';
import { useStdin, useStdout } from './ink.js';
import { Engine2Context } from '../ui2/components.js';
import { KeyParser } from '../ui2/input.js';

export type ParsedKey =
  | { type: 'text'; text: string; alt?: boolean }
  | { type: 'paste'; text: string; bracketed?: boolean }
  | { type: 'enter' }
  | { type: 'newline' }
  | { type: 'escape' }
  | { type: 'tab'; shift?: boolean }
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
  | { type: 'ctrl'; key: string }
  | { type: 'focus'; focused: boolean };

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

export function parseInputChunk(raw: string): ParsedKey[] {
  if (raw === '') return [];
  const keys: ParsedKey[] = [];
  const isPaste =
    raw.length > 1 &&
    !raw.startsWith('\x1b') &&
    (/[\r\n]/.test(raw) || raw.length >= 512);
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
            index += match[0].length;
            continue;
          }
          index += match[0].length;
          continue;
        }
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
  const { stdout } = useStdout();
  const engine2 = useContext(Engine2Context) !== null;
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const active = options.isActive !== false;

  useEffect(() => {
    if (!active) return;
    setRawMode(true);
    const tty = Boolean((stdout as unknown as { isTTY?: boolean })?.isTTY);
    if (tty) stdout.write(BRACKETED_PASTE_ENABLE);
    let pasteBuffer: string | null = null;
    const engine2Parser = engine2 ? new KeyParser() : null;
    const dispatch = (keys: ParsedKey[]) => {
      for (const key of keys) handlerRef.current(key);
    };
    const onData = (data: string | Buffer) => {
      let chunk = typeof data === 'string' ? data : data.toString('utf8');
      if (engine2Parser) {
        dispatch(engine2Parser.feed(chunk, { mouse: process.env.ORDODEV_MOUSE === '1' }));
        return;
      }
      if (pasteBuffer !== null) {
        const end = chunk.indexOf('\x1b[201~');
        if (end === -1) {
          pasteBuffer += chunk;
          return;
        }
        const pasted = pasteBuffer + chunk.slice(0, end);
        pasteBuffer = null;
        dispatch(parseInputChunk(`\x1b[200~${pasted}\x1b[201~`));
        chunk = chunk.slice(end + 6);
        if (chunk === '') return;
      }
      for (;;) {
        const start = chunk.indexOf('\x1b[200~');
        if (start === -1) break;
        if (start > 0) dispatch(parseInputChunk(chunk.slice(0, start)));
        const rest = chunk.slice(start + 6);
        const end = rest.indexOf('\x1b[201~');
        if (end === -1) {
          pasteBuffer = rest;
          return;
        }
        dispatch(parseInputChunk(`\x1b[200~${rest.slice(0, end)}\x1b[201~`));
        chunk = rest.slice(end + 6);
        if (chunk === '') return;
      }
      dispatch(parseInputChunk(chunk));
    };
    stdin.on('data', onData);
    return () => {
      stdin.off('data', onData);
      setRawMode(false);
      if (tty) stdout.write(BRACKETED_PASTE_DISABLE);
    };
  }, [stdin, stdout, setRawMode, active, engine2]);
}
