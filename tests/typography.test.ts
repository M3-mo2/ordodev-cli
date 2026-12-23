import { describe, expect, it } from 'vitest';
import {
  displayWidth,
  graphemeAt,
  splitGraphemes,
  truncateDisplay,
  truncateMiddleDisplay,
  wrapText,
} from '../src/ui/width.js';
import {
  bidiText,
  getParagraphDirection,
  hasRtl,
  stripBidiMarks,
} from '../src/ui/bidi.js';
import {
  backspace,
  createInputState,
  deleteForward,
  insertText,
  moveLeft,
  moveRight,
} from '../src/ui/inputModel.js';
import { parseInputChunk } from '../src/ui/useTerminalInput.js';

describe('display width and wrapping', () => {
  it('counts Arabic letters, diacritics and combining marks by display columns', () => {
    expect(displayWidth('مرحبا')).toBe(5);
    expect(displayWidth('مَرْحَبًا')).toBe(5);
    expect(displayWidth('e\u0301')).toBe(1);
    expect(displayWidth('😀')).toBe(2);
    expect(displayWidth('abc')).toBe(3);
    expect(splitGraphemes('مَرْحَبًا')).toHaveLength(5);
    expect(graphemeAt('مَر', 0)).toBe('مَ');
  });

  it('truncates and pads by display columns, not code points', () => {
    const truncated = truncateDisplay('مرحبا بالعالم', 8);
    expect(displayWidth(truncated)).toBeLessThanOrEqual(8);
    expect(truncated.endsWith('…')).toBe(true);
    expect(stripBidiMarks(truncated).startsWith('مرحبا')).toBe(true);
    const middle = truncateMiddleDisplay('/home/user/مشروع/ordodev', 14);
    expect(displayWidth(middle)).toBeLessThanOrEqual(14);
    expect(middle).toContain('…');
    expect(displayWidth('😀😀😀')).toBe(6);
    expect(truncateDisplay('😀😀😀', 5)).toBe('😀😀…');
  });

  it('wraps words on display columns without splitting mid-word', () => {
    expect(wrapText('hello world', 8)).toEqual(['hello', 'world']);
    expect(wrapText('مرحبا بالعالم', 8)).toEqual(['مرحبا', 'بالعالم']);
    expect(wrapText('hello world.', 10)).toEqual(['hello', 'world.']);
    expect(wrapText('line one\nline two', 20)).toEqual(['line one', 'line two']);
    expect(wrapText('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
    expect(wrapText('one two.', 4)).toEqual(['one', 'two.']);
    expect(wrapText('one", two', 5)).toEqual(['one",', 'two']);
  });
});

describe('bidi direction helper', () => {
  it('detects paragraph direction from the first strong character', () => {
    expect(getParagraphDirection('مرحبا')).toBe('rtl');
    expect(getParagraphDirection('hello')).toBe('ltr');
    expect(getParagraphDirection('123')).toBe('neutral');
    expect(getParagraphDirection('  שלום')).toBe('rtl');
    expect(hasRtl('npm test')).toBe(false);
    expect(hasRtl('npm مرحبا')).toBe(true);
  });

  it('reorders mixed-direction runs with the Unicode Bidi Algorithm', () => {
    expect(bidiText('npm test')).toBe('npm test');
    expect(bidiText('npm test --watch', { forceLtr: true })).toBe('npm test --watch');
    expect(bidiText('name: C:\\Users\\test')).toBe('name: C:\\Users\\test');

    const mixed = bidiText('شغّل npm test');
    expect(stripBidiMarks(mixed)).toBe('npm test لغّش');
    expect(bidiText('مرحبا npm test.')).toBe('.npm test ابحرم');
    expect(bidiText('run مرحبا now')).toBe('run ابحرم now');

    expect(bidiText('(مرحبا)')).toBe('(ابحرم)');
    expect(bidiText('مرحبا.')).toBe('.ابحرم');
    expect(bidiText('مرحبا 123')).toBe('123 ابحرم');
    expect(bidiText('السعر (12) دولار')).toBe('رالود (12) رعسلا');

    const multi = bidiText('hello\nمرحبا npm');
    expect(multi.split('\n')).toEqual(['hello', 'ابحرم npm']);
    expect(bidiText('شغّل npm test')).not.toContain('\u200E');
  });
});

describe('composer editing with Arabic and combining marks', () => {
  it('inserts, moves and deletes whole graphemes', () => {
    let state = createInputState('س');
    state = insertText(state, 'ل');
    expect(state).toEqual({ text: 'سل', cursor: 2 });
    state = moveLeft(state);
    expect(state.cursor).toBe(1);
    state = insertText(state, 'ا');
    expect(state.text).toBe('سال');
    state = backspace(state);
    expect(state.text).toBe('سل');
    state = deleteForward(state);
    expect(state.text).toBe('س');
    state = moveLeft(state);
    state = moveRight(state);
    expect(state.cursor).toBe(1);

    let marked = createInputState('مَ');
    expect(marked.cursor).toBe(2);
    marked = moveLeft(marked);
    expect(marked.cursor).toBe(0);
    marked = moveRight(marked);
    expect(marked.cursor).toBe(2);
    marked = backspace(marked);
    expect(marked).toEqual({ text: '', cursor: 0 });

    let pair = createInputState('مَر');
    pair = backspace(pair);
    expect(pair.text).toBe('مَ');
    pair = moveLeft(pair);
    pair = deleteForward(pair);
    expect(pair.text).toBe('');

    let middle = createInputState('مَر');
    middle = moveLeft(middle);
    middle = moveLeft(middle);
    middle = moveRight(middle);
    middle = deleteForward(middle);
    expect(middle.text).toBe('مَ');
  });
});


describe('raw terminal key parsing', () => {
  it('maps Ctrl+T, Shift+Left and Alt+Up for Codex-style transcript and queue editing', () => {
    expect(parseInputChunk('\x14')).toEqual([{ type: 'ctrl', key: 't' }]);
    expect(parseInputChunk('\x1b[1;2D')).toEqual([{ type: 'edit-queued' }]);
    expect(parseInputChunk('\x1b[1;3A')).toEqual([{ type: 'edit-queued' }]);
    expect(parseInputChunk('\x1b[5~')).toEqual([{ type: 'pageup' }]);
    expect(parseInputChunk('\x1b[6~')).toEqual([{ type: 'pagedown' }]);
  });
});
