import { describe, expect, it } from 'vitest';
import {
  bidiText,
  hasRtl,
  resolveParagraphDirection,
  stripBidiMarks,
} from '../src/ui/bidi.js';
import { layoutComposer, composerRowCount } from '../src/ui/composer.js';
import {
  renderEntryLines,
  styledLineText,
  styledLinesText,
  wrapStyledSegments,
} from '../src/ui/entryLines.js';
import {
  backspace,
  createInputState,
  deleteForward,
  expandInputText,
  insertMention,
  insertPaste,
  insertText,
  moveLeft,
  moveRight,
  MAX_PASTE_BYTES,
} from '../src/ui/inputModel.js';
import { parseMarkdown } from '../src/ui/markdown.js';
import { renderMarkdownTableLines } from '../src/ui/entryLines.js';
import { resolveTheme } from '../src/ui/theme.js';
import { displayWidth } from '../src/ui/width.js';

const plain = resolveTheme({ NO_COLOR: '1' }, true);
const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);
const minimal = resolveTheme({ ORDODEV_THEME: 'minimal' }, true);

describe('RTL paragraph pipeline', () => {
  it('reorders mixed Arabic/Latin/numbers with trailing punctuation at the visual side', () => {
    expect(bidiText('ده شمال')).toBe('لامش هد');
    expect(bidiText('شغّل npm test.')).toBe('.npm test لغّش');
    expect(bidiText('مرحبا 123')).toBe('123 ابحرم');
    expect(resolveParagraphDirection('سطر عربي')).toBe('rtl');
    expect(resolveParagraphDirection('hello')).toBe('ltr');
    expect(stripBidiMarks('مرحبا\u200F\u200E')).toBe('مرحبا');
  });

  it('uses one paragraph direction and right alignment across all wrapped lines', () => {
    const paragraph = 'مرحبا هذا نص عربي طويل جدا npm test ونهاية السطر';
    const lines = wrapStyledSegments([{ text: paragraph }], 20, { alignRtl: true });
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) {
      const text = styledLineText(line);
      expect(displayWidth(text)).toBeLessThanOrEqual(20);
      expect(text.endsWith(' ')).toBe(false);
      if (displayWidth(text) < 20) expect(text.startsWith(' ')).toBe(true);
    }
    expect(lines.some((line) => styledLineText(line).includes('npm test'))).toBe(true);
  });

  it('keeps RTL base direction when a wrapped continuation line starts with a Latin token', () => {
    const lines = wrapStyledSegments(
      [{ text: 'كلمة عربية طويلة npm test كلمة أخرى' }],
      20,
      { alignRtl: true },
    );
    expect(lines.length).toBeGreaterThan(1);
    const ltrStart = lines.find((line) => styledLineText(line).trimStart().startsWith('npm'));
    if (ltrStart) {
      const text = styledLineText(ltrStart);
      expect(text.startsWith(' ')).toBe(true);
      expect(displayWidth(text)).toBe(20);
    }
    expect(lines.every((line) => displayWidth(styledLineText(line)) <= 20)).toBe(true);
  });

  it('renders markdown headings, paragraphs, lists and cells without bidi control marks', () => {
    const text = [
      '# عنوان\u200F',
      '',
      'فقرة عربية فيها hello.py ونهاية\u200E.',
      '',
      '- عنصر أول\u200F',
      '- عنصر ثانٍ',
      '',
      '| اسم\u200F | قيمة |',
      '| --- | --- |',
      '| مرحبا\u200E | 12 |',
    ].join('\n');
    const full = styledLinesText(renderEntryLines({ id: 'a', kind: 'assistant', text }, 44, plain));
    expect(full).not.toContain('\u200F');
    expect(full).not.toContain('\u200E');
    expect(full).toContain('hello.py');
    expect(full).toContain('12');
  });

  it('renders Arabic list items with intact Latin paths', () => {
    const lines = renderEntryLines(
      { id: 'l', kind: 'assistant', text: '- اعمل ملف `src/code.py` وجربه' },
      50,
      plain,
    );
    const text = styledLinesText(lines);
    expect(text).toContain('src/code.py');
    expect(text).toContain('•');
  });

  it('uses bright tableBorder role, bold header, and brighter minimal borders', () => {
    expect(vivid.roles.tableBorder).toMatch(/^#[0-9a-f]{6}$/);
    expect(vivid.roles.tableBorder.toLowerCase()).not.toBe(vivid.roles.border.toLowerCase());
    expect(minimal.roles.tableBorder).toBeTruthy();
    expect(minimal.roles.tableBorder).not.toBe('gray');
    const block = parseMarkdown('| Name | Amount |\n| --- | --- |\n| مرحبا | 42 |')[0]!;
    if (block.type !== 'table') throw new Error('table expected');
    const lines = renderMarkdownTableLines(block, 46, vivid);
    const top = lines[0]!;
    expect(top.segments.some((seg) => seg.color === vivid.roles.tableBorder)).toBe(true);
    const header = lines[1]!;
    expect(header.segments.some((seg) => seg.bold && seg.color === undefined)).toBe(true);
    expect(header.segments.some((seg) => seg.bold && seg.color === vivid.roles.accent)).toBe(false);
    const border = lines[2]!;
    expect(border.segments.some((seg) => seg.color === vivid.roles.tableBorder)).toBe(true);
  });
});

describe('composer visual layout and cursor mapping', () => {
  it('lays out Arabic in visual order and maps caret logical->visual', () => {
    const state = createInputState('ده شمال');
    const layout = layoutComposer(state, 40);
    expect(layout.rows[0]!.direction).toBe('rtl');
    expect(layout.rows[0]!.cells.map((cell) => cell.text).join('')).toBe('لامش هد');
    expect(layout.cursorRow).toBe(0);
    expect(layout.cursorColumn).toBe(0);

    const atStart = layoutComposer({ ...state, cursor: 0 }, 40);
    expect(atStart.cursorColumn).toBe(displayWidth('لامش هد'));
  });

  it('wraps a 200-char Arabic sentence without clipping and keeps RTL direction', () => {
    const text = 'مرحبا '.repeat(50).trim();
    expect(text.length).toBeGreaterThan(200);
    const state = createInputState(text);
    const layout = layoutComposer(state, 24, { maxRows: 20 });
    expect(layout.allRows).toBeGreaterThan(2);
    for (const row of layout.rows) {
      expect(row.direction).toBe('rtl');
      expect(row.width).toBeLessThanOrEqual(24);
    }
    const joined = layout.rows.map((row) => row.cells.map((c) => c.text).join('')).join('');
    expect(joined).not.toContain('…');
    expect(layout.rows.flatMap((row) => row.cells).filter((cell) => hasRtl(cell.text)).length).toBeGreaterThan(20);
  });

  it('keeps mention tokens and paste chips intact inside an RTL sentence', () => {
    let state = createInputState('اعمل ');
    state = insertMention(state, 5, 5, 'src/code.py');
    state = insertText(state, ' وجربه');
    state = insertPaste(state, 'سطر أول\nسطر ثان\nسطر ثالث\nسطر رابع');
    state = insertText(state, ' ثم');
    const layout = layoutComposer(state, 40, { maxRows: 20 });
    expect(layout.rows.length).toBeGreaterThan(0);
    const cells = layout.rows.flatMap((row) => row.cells);
    expect(cells.some((cell) => cell.kind === 'mention' && cell.text === '@src/code.py')).toBe(true);
    expect(cells.some((cell) => cell.kind === 'paste' && cell.text.startsWith('[Pasted text #1'))).toBe(true);
    expect(layout.rows.every((row) => row.width <= 40)).toBe(true);
    expect(layout.rows.some((row) => row.direction === 'rtl')).toBe(true);
  });

  it('maps wrapped Arabic cursor into a visible row', () => {
    const text = 'كلمة عربية '.repeat(12).trim();
    const cursor = text.indexOf('عربية', 20);
    const layout = layoutComposer({ text, cursor }, 20, { maxRows: 5 });
    expect(layout.cursorRow).toBeGreaterThanOrEqual(layout.visibleStart);
    expect(layout.cursorRow).toBeLessThan(layout.visibleEnd);
    expect(layout.rows[layout.cursorRow]!.caretCell).toBeDefined();
    expect(layout.cursorColumn).toBeGreaterThanOrEqual(0);
    expect(composerRowCount({ text, cursor }, 20)).toBeGreaterThan(1);
  });
});

describe('paste and mention token editing', () => {
  it('collapses large pastes into a chip, expands on submit, and deletes them as one unit', () => {
    const pasted = 'line 1\nline 2\nline 3\nline 4\nline 5';
    const state = insertPaste(createInputState('before '), pasted);
    expect(state.text).toContain('[Pasted text #1 +4 lines]');
    expect(state.pastes).toHaveLength(1);
    expect(expandInputText(state)).toBe(`before ${pasted}`);
    const removed = backspace(state);
    expect(removed.text).toBe('before ');
    expect(removed.pastes).toBeUndefined();

    const forward = deleteForward({ ...state, cursor: state.text.length - state.pastes![0]!.token.length });
    expect(forward.text).toBe('before ');
  });

  it('inserts small pastes inline and caps huge pastes at 200 KB with a notice', () => {
    const small = insertPaste(createInputState(), 'one\r\ntwo');
    expect(small.text).toBe('one\ntwo');
    expect(small.pastes).toBeUndefined();

    const huge = 'x'.repeat(MAX_PASTE_BYTES + 5000);
    const capped = insertPaste(createInputState(), huge);
    expect(capped.notice).toContain('truncated');
    expect(capped.pastes![0]!.text.length).toBe(MAX_PASTE_BYTES);
    expect(expandInputText(capped).length).toBe(MAX_PASTE_BYTES);
  });

  it('keeps mention tokens atomic for deletion while remaining editable', () => {
    let state = insertMention(createInputState('see '), 4, 4, 'src/code.py');
    expect(state.text).toBe('see @src/code.py');
    expect(state.mentions).toEqual([
      { token: '@src/code.py', path: 'src/code.py', isDirectory: false },
    ]);
    const afterBackspace = backspace(state);
    expect(afterBackspace.text).toBe('see ');
    expect(afterBackspace.mentions).toBeUndefined();

    const moved = moveLeft(state);
    const edited = insertText(moved, 'X');
    expect(edited.text).toContain('X');
    const rightAgain = moveRight(edited);
    expect(rightAgain.cursor).toBeGreaterThan(0);
  });
});
