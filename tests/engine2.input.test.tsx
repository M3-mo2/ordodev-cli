import { describe, expect, it } from 'vitest';
import { KeyParser, parseKeyChunk } from '../src/ui2/input.js';

function feedAll(chunks: string[]) {
  const parser = new KeyParser();
  const keys = [];
  for (const chunk of chunks) keys.push(...parser.feed(chunk));
  return keys;
}

describe('engine2 key parser matrix', () => {
  it('parses printable ASCII and UTF-8 multi-byte text', () => {
    expect(feedAll(['hello'])).toEqual([{ type: 'text', text: 'hello' }]);
    expect(feedAll(['مرحبا 123'])).toEqual([{ type: 'text', text: 'مرحبا 123' }]);
    expect(feedAll(['a😀b'])).toEqual([{ type: 'text', text: 'a😀b' }]);
  });

  it('parses arrows, navigation, tab/shift-tab, escape and editing keys', () => {
    const parser = new KeyParser();
    expect(parser.feed('\x1b[A')).toEqual([{ type: 'up' }]);
    expect(parser.feed('\x1b[B')).toEqual([{ type: 'down' }]);
    expect(parser.feed('\x1b[C')).toEqual([{ type: 'right' }]);
    expect(parser.feed('\x1b[D')).toEqual([{ type: 'left' }]);
    expect(parser.feed('\x1bOA')).toEqual([{ type: 'up' }]);
    expect(parser.feed('\x1b[5~')).toEqual([{ type: 'pageup' }]);
    expect(parser.feed('\x1b[6~')).toEqual([{ type: 'pagedown' }]);
    expect(parser.feed('\x1b[H')).toEqual([{ type: 'home' }]);
    expect(parser.feed('\x1b[F')).toEqual([{ type: 'end' }]);
    expect(parser.feed('\x1b[1~')).toEqual([{ type: 'home' }]);
    expect(parser.feed('\x1b[4~')).toEqual([{ type: 'end' }]);
    expect(parser.feed('\x1b[3~')).toEqual([{ type: 'delete' }]);
    expect(parser.feed('\x7f')).toEqual([{ type: 'backspace' }]);
    expect(parser.feed('\x08')).toEqual([{ type: 'backspace' }]);
    expect(parser.feed('\t')).toEqual([{ type: 'tab' }]);
    expect(parser.feed('\x1b[Z')).toEqual([{ type: 'tab', shift: true }]);
    expect(parser.feed('\x1b')).toEqual([{ type: 'escape' }]);
    expect(parser.feed('\r')).toEqual([{ type: 'enter' }]);
    expect(parser.feed('\r\n')).toEqual([{ type: 'newline' }]);
    expect(parser.feed('\n')).toEqual([{ type: 'newline' }]);
    expect(parser.feed('\x1b\r')).toEqual([{ type: 'newline' }]);
  });

  it('handles incomplete escape sequences split across chunks', () => {
    const parser = new KeyParser();
    expect(parser.feed('\x1b[')).toEqual([]);
    expect(parser.feed('A')).toEqual([{ type: 'up' }]);
    expect(parser.feed('\x1b[1;2')).toEqual([]);
    expect(parser.feed('D')).toEqual([{ type: 'edit-queued' }]);
  });

  it('parses ctrl and alt combinations and focus events', () => {
    const parser = new KeyParser();
    expect(parser.feed('\x03')).toEqual([{ type: 'ctrl', key: 'c' }]);
    expect(parser.feed('\x11')).toEqual([{ type: 'ctrl', key: 'q' }]);
    expect(parser.feed('\x14')).toEqual([{ type: 'ctrl', key: 't' }]);
    expect(parser.feed('\x15')).toEqual([{ type: 'ctrl', key: 'u' }]);
    expect(parser.feed('\x04')).toEqual([{ type: 'ctrl', key: 'd' }]);
    expect(parser.feed('\x01')).toEqual([{ type: 'ctrl', key: 'a' }]);
    expect(parser.feed('\x05')).toEqual([{ type: 'ctrl', key: 'e' }]);
    expect(parser.feed('\x1bx')).toEqual([{ type: 'text', text: 'x', alt: true }]);
    expect(parser.feed('\x1b\x11')).toEqual([{ type: 'ctrl', key: 'q' }]);
    expect(parser.feed('\x1b[I')).toEqual([{ type: 'focus', focused: true }]);
    expect(parser.feed('\x1b[O')).toEqual([{ type: 'focus', focused: false }]);
  });

  it('parses Kitty keyboard protocol sequences', () => {
    const parser = new KeyParser();
    expect(parser.feed('\x1b[97;5u')).toEqual([{ type: 'ctrl', key: 'a' }]);
    expect(parser.feed('\x1b[9;2u')).toEqual([{ type: 'tab', shift: true }]);
    expect(parser.feed('\x1b[120;1u')).toEqual([{ type: 'text', text: 'x' }]);
    expect(parser.feed('\x1b[13;1u')).toEqual([{ type: 'newline' }]);
  });

  it('handles bracketed paste across chunks, CR normalization and fast paste bursts', () => {
    const parser = new KeyParser();
    expect(parser.feed('\x1b[200~line1\r\n')).toEqual([]);
    expect(parser.feed('line2\rline3\x1b[201~')).toEqual([
      { type: 'paste', text: 'line1\nline2\nline3' },
    ]);
    const huge = 'x'.repeat(5000);
    expect(parseKeyChunk(`\x1b[200~${huge}\x1b[201~`)).toEqual([
      { type: 'paste', text: huge },
    ]);
    expect(parseKeyChunk('\x1b[200~unterminated')).toEqual([
      { type: 'paste', text: 'unterminated' },
    ]);
    // Multiple pastes in a single chunk plus surrounding text.
    expect(parseKeyChunk('a\x1b[200~one\x1b[201~b\x1b[200~two\x1b[201~c')).toEqual([
      { type: 'text', text: 'a' },
      { type: 'paste', text: 'one' },
      { type: 'text', text: 'b' },
      { type: 'paste', text: 'two' },
      { type: 'text', text: 'c' },
    ]);
    // Fast burst: all bytes survive in order.
    const chunks = Array.from({ length: 300 }, (_, index) => `chunk-${index}-`);
    const keys = feedAll(chunks);
    const combined = keys.map((key) => ('text' in key ? key.text : '')).join('');
    expect(combined).toBe(chunks.join(''));
  });

  it('parses wheel events behind the mouse capability', () => {
    const parser = new KeyParser();
    expect(parser.feed('\x1b[<64;10;5M', { mouse: true })).toEqual([{ type: 'wheelup' }]);
    expect(parser.feed('\x1b[<65;10;5M', { mouse: true })).toEqual([{ type: 'wheeldown' }]);
    expect(parseKeyChunk('\x1b[<64;1;1M')).toEqual([{ type: 'wheelup' }]);
  });
});
