import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderEntryLines, renderMarkdownTableLines, styledLineText, styledLinesText, wrapStyledSegments } from '../src/ui/entryLines.js';
import { layoutComposer } from '../src/ui/composer.js';
import { createInputState, backspace, insertMention, insertText, moveLeft, moveRight } from '../src/ui/inputModel.js';
import { parseMarkdown } from '../src/ui/markdown.js';
import {
  layoutParagraph,
  layoutStyledRuns,
  layoutText,
  resolveTextRenderPolicy,
} from '../src/ui/textLayout.js';
import { resolveTheme } from '../src/ui/theme.js';
import { displayWidth } from '../src/ui/width.js';

const plain = resolveTheme({ NO_COLOR: '1' }, true);
const deterministic = { softwareBidi: true, shaping: false } as const;

function visual(text: string, width = 80): string {
  return layoutText(text, width, { ...deterministic, align: 'none' })
    .lines.map((line) => line.map((grapheme) => grapheme.text).join(''))
    .join('\n');
}

describe('golden logical -> visual paragraphs', () => {
  it('reorders Arabic-only, mixed Latin, numbers and trailing punctuation', () => {
    expect(visual('مرحبا بالعالم')).toBe('ملاعلاب ابحرم');
    expect(visual('شغّل npm test')).toBe('npm test لغّش');
    expect(visual('مرحبا 123')).toBe('123 ابحرم');
    expect(visual('مرحبا.')).toBe('.ابحرم');
    expect(visual('شغّل npm test.')).toBe('.npm test لغّش');
  });

  it('keeps inline code, paths and @mentions intact inside Arabic sentences', () => {
    expect(visual('ده `print("hi")` في ملف hello.py')).toBe('hello.py فلم يف `print("hi")` هد');
    expect(visual('شغّل npm test بعدين @src/code.py')).toBe('@src/code.py نيدعب npm test لغّش');
  });

  it('mirrors parentheses around RTL runs and keeps paired brackets ordered', () => {
    expect(visual('مرحبا (عالم)')).toBe('(ملاع) ابحرم');
    expect(visual('مرحبا (عالم')).toBe('ملاع) ابحرم');
    expect(visual('السعر (12) دولار')).toBe('رالود (12) رعسلا');
    expect(visual('hello (مرحبا) world')).toBe('hello (ابحرم) world');
  });

  it('places list markers with the paragraph on the right for RTL and left for LTR', () => {
    const rtl = wrapStyledSegments([{ text: '• ' }, { text: 'عنصر أول' }], 30, deterministic);
    const rtlLine = styledLineText(rtl[0]!);
    expect(rtlLine.trimEnd().endsWith('•')).toBe(true);
    expect(displayWidth(rtlLine)).toBe(30);

    const ltr = wrapStyledSegments([{ text: '• ' }, { text: 'first item' }], 30, deterministic);
    expect(styledLineText(ltr[0]!)).toBe('• first item');
  });

  it('reorders headings and assistant rows with the row bullet on the visual side', () => {
    const heading = wrapStyledSegments([{ text: 'عنوان', bold: true }], 20, deterministic);
    const headingLine = heading[0]!;
    expect(styledLineText(headingLine).trim()).toBe('ناونع');
    expect(displayWidth(styledLineText(headingLine))).toBe(20);
    expect(headingLine.segments.some((segment) => segment.bold)).toBe(true);

    const assistant = renderEntryLines({ id: 'h', kind: 'assistant', text: '# عنوان' }, 30, plain);
    const line = styledLineText(assistant[0]!);
    expect(line).toContain('ناونع');
    expect(line.trimEnd().endsWith('*')).toBe(true);
  });

  it('reorders and right-aligns Arabic table cells while keeping numeric cells right-aligned', () => {
    const block = parseMarkdown('| Name | Amount |\n| --- | --- |\n| مرحبا | 42 |')[0]!;
    if (block.type !== 'table') throw new Error('table expected');
    const lines = renderMarkdownTableLines(block, 46, plain).map(styledLineText);
    expect(lines.some((line) => line.includes('ابحرم') && line.includes('42') && line.startsWith('│') && line.endsWith('│'))).toBe(true);
  });
});

describe('styled clusters and paragraph alignment', () => {
  it('keeps styles attached to clusters through visual reordering', () => {
    const layout = layoutParagraph(
      [
        { text: 'م', width: 1, style: {} },
        { text: 'ر', width: 1, style: { bold: true, color: '#ff0000' } },
        { text: 'ح', width: 1, style: {} },
        { text: 'ب', width: 1, style: {} },
        { text: 'ا', width: 1, style: {} },
      ],
      5,
      { ...deterministic, align: 'none' },
    );
    const line = layout.lines[0]!;
    expect(line.map((grapheme) => grapheme.text).join('')).toBe('ابحرم');
    const styled = line.find((grapheme) => grapheme.text === 'ر');
    expect(styled?.style.bold).toBe(true);
    expect(styled?.style.color).toBe('#ff0000');
  });

  it('keeps inline-code styling on the same LTR run inside an Arabic paragraph', () => {
    const lines = wrapStyledSegments(
      [
        { text: 'ده ' },
        { text: 'print("hi")', color: '#123456' },
        { text: ' في ملف hello.py' },
      ],
      60,
      { ...deterministic, align: 'none' },
    );
    expect(styledLineText(lines[0]!)).toBe('hello.py فلم يف print("hi") هد');
    const code = lines[0]!.segments.find((segment) => segment.text.includes('print'));
    expect(code?.text).toBe('print("hi")');
    expect(code?.color).toBe('#123456');
  });

  it('uses one direction and alignment for all wrapped lines without splitting words', () => {
    const paragraph = 'مرحبا هذا نص عربي طويل جدا npm test ونهاية السطر';
    const layout = layoutStyledRuns([{ text: paragraph }], 20, { ...deterministic });
    expect(layout.direction).toBe('rtl');
    expect(layout.align).toBe('right');
    expect(layout.lines.length).toBeGreaterThan(1);
    const lines = layout.lines.map((line) => line.map((grapheme) => grapheme.text).join(''));
    for (const line of lines) {
      expect(displayWidth(line)).toBeLessThanOrEqual(20);
      expect(line.endsWith(' ')).toBe(false);
      if (displayWidth(line) < 20) expect(line.startsWith(' ')).toBe(true);
    }
    for (const word of paragraph.split(' ')) {
      const expected = /[A-Za-z]/.test(word) ? word : Array.from(word).reverse().join('');
      expect(lines.some((line) => line.includes(expected))).toBe(true);
    }
  });

  it('puts the bullet at the visual right across a wrapped RTL assistant list item', () => {
    const lines = renderEntryLines(
      { id: 'w', kind: 'assistant', text: '- كلمة عربية طويلة جدا كلمة أخرى تحتاج التفاف' },
      24,
      plain,
    );
    expect(lines.length).toBeGreaterThan(1);
    expect(styledLineText(lines[0]!).trimEnd().endsWith('*')).toBe(true);
    for (const line of lines) {
      expect(displayWidth(styledLineText(line))).toBeLessThanOrEqual(24);
    }
  });

  it('aligns RTL paragraphs right and leaves LTR paragraphs unpadded', () => {
    const rtl = layoutText('مرحبا', 20, deterministic);
    expect(rtl.direction).toBe('rtl');
    expect(rtl.align).toBe('right');
    expect(displayWidth(rtl.lines[0]!.map((grapheme) => grapheme.text).join(''))).toBe(20);

    const ltr = layoutText('hello', 20, deterministic);
    expect(ltr.direction).toBe('ltr');
    expect(ltr.align).toBe('left');
    expect(ltr.lines[0]!.map((grapheme) => grapheme.text).join('')).toBe('hello');
  });
});

describe('composer layout from the shared text pipeline', () => {
  it('keeps inline code-like text and paths intact with RTL direction and no clipping', () => {
    const state = createInputState('ده `print("hi")` في ملف hello.py');
    const layout = layoutComposer(state, 50, { maxRows: 20 });
    expect(layout.rows[0]!.direction).toBe('rtl');
    const visualText = layout.rows[0]!.cells.map((cell) => cell.text).join('');
    expect(visualText).toBe('hello.py فلم يف `print("hi")` هد');
    expect(layout.rows.flatMap((row) => row.cells).map((cell) => cell.text).join('')).toHaveLength(state.text.length);
    expect(layout.cursorColumn).toBe(displayWidth('hello.py'));
  });

  it('keeps mention tokens intact inside an RTL sentence and maps the caret', () => {
    let state = createInputState('اعمل ');
    state = insertMention(state, 5, 5, 'src/code.py');
    state = insertText(state, ' وجربه');
    const layout = layoutComposer(state, 40, { maxRows: 20 });
    const cells = layout.rows.flatMap((row) => row.cells);
    expect(cells.some((cell) => cell.kind === 'mention' && cell.text === '@src/code.py')).toBe(true);
    expect(cells.map((cell) => cell.text).join('')).toContain('@src/code.py');
    expect(layout.rows.every((row) => row.width <= 40)).toBe(true);
    expect(layout.rows.some((row) => row.direction === 'rtl')).toBe(true);
    expect(layout.cursorColumn).toBe(0);
  });

  it('maps arrows and Backspace logically while keeping visual caret columns valid', () => {
    let state = createInputState('سلام');
    const end = layoutComposer(state, 20);
    expect(end.rows[0]!.direction).toBe('rtl');
    expect(end.cursorColumn).toBe(0);
    const start = layoutComposer({ ...state, cursor: 0 }, 20);
    expect(start.cursorColumn).toBe(displayWidth('ملاس'));

    state = moveLeft(state);
    expect(state.cursor).toBe(3);
    const mid = layoutComposer(state, 20);
    expect(mid.cursorColumn).toBeGreaterThan(0);
    expect(mid.cursorColumn).toBeLessThan(displayWidth('ملاس'));
    state = moveRight(state);
    expect(state.cursor).toBe(4);
    const removed = backspace(createInputState('سلام'));
    expect(removed.text).toBe('سلا');
  });

  it('wraps Arabic composer text without clipping or breaking words', () => {
    const state = createInputState('مرحبا '.repeat(40).trim());
    const layout = layoutComposer(state, 24, { maxRows: 20 });
    expect(layout.allRows).toBeGreaterThan(2);
    for (const row of layout.rows) {
      expect(row.width).toBeLessThanOrEqual(24);
      expect(row.direction).toBe('rtl');
    }
    const joined = layout.rows.flatMap((row) => row.cells).map((cell) => cell.text).join('');
    expect(joined).not.toContain('…');
    expect(joined.replace(/ /g, '').length).toBe(state.text.replace(/ /g, '').length);
  });
});

describe('terminal bidi/shaping detection matrix', () => {
  it('enables software bidi on terminals without native bidi and never on macOS Terminal/iTerm', () => {
    expect(resolveTextRenderPolicy({}, 'linux')).toMatchObject({ softwareBidi: true, shaping: false });
    expect(resolveTextRenderPolicy({ TERM: 'xterm-256color' }, 'linux')).toMatchObject({
      softwareBidi: true,
      shaping: false,
    });
    expect(resolveTextRenderPolicy({ TERM: 'dumb' }, 'linux')).toMatchObject({
      softwareBidi: true,
      shaping: true,
    });
    expect(resolveTextRenderPolicy({ LANG: 'ar_EG.UTF-8' }, 'linux')).toMatchObject({
      softwareBidi: true,
      shaping: false,
    });
    expect(resolveTextRenderPolicy({}, 'win32')).toMatchObject({ softwareBidi: true, shaping: true });
    expect(resolveTextRenderPolicy({ WT_SESSION: 'abc' }, 'win32')).toMatchObject({
      softwareBidi: true,
      shaping: false,
    });
    expect(resolveTextRenderPolicy({ TERM_PROGRAM: 'vscode' }, 'darwin')).toMatchObject({
      softwareBidi: true,
      shaping: false,
    });
    expect(resolveTextRenderPolicy({ TERM_PROGRAM: 'Apple_Terminal' }, 'darwin')).toMatchObject({
      softwareBidi: false,
      shaping: false,
    });
    expect(resolveTextRenderPolicy({ TERM_PROGRAM: 'iTerm.app' }, 'darwin')).toMatchObject({
      softwareBidi: false,
      shaping: false,
    });
  });

  it('honours ORDODEV_BIDI and ORDODEV_SHAPING overrides', () => {
    expect(resolveTextRenderPolicy({ ORDODEV_BIDI: 'off' }, 'linux')).toMatchObject({
      softwareBidi: false,
    });
    expect(resolveTextRenderPolicy({ ORDODEV_BIDI: 'on' }, 'darwin')).toMatchObject({
      softwareBidi: true,
    });
    expect(resolveTextRenderPolicy({ ORDODEV_BIDI: 'auto', TERM_PROGRAM: 'Apple_Terminal' }, 'darwin')).toMatchObject({
      softwareBidi: false,
    });
    expect(resolveTextRenderPolicy({ ORDODEV_SHAPING: 'on', ORDODEV_BIDI: 'on' }, 'linux')).toMatchObject({
      shaping: true,
    });
    expect(resolveTextRenderPolicy({ ORDODEV_SHAPING: 'off' }, 'win32')).toMatchObject({
      shaping: false,
    });
  });

  it('does not reorder when software bidi is off and shapes only when enabled', () => {
    expect(
      layoutText('مرحبا npm', 40, { softwareBidi: false, shaping: false, align: 'none' })
        .lines[0]!.map((grapheme) => grapheme.text)
        .join(''),
    ).toBe('مرحبا npm');
    const shaped = layoutText('مرحبا', 40, { softwareBidi: true, shaping: true, align: 'none' })
      .lines[0]!.map((grapheme) => grapheme.text)
      .join('');
    expect(shaped).not.toBe('ابحرم');
    expect(shaped).toContain('\uFE8E');
  });
});

describe('single bidi adapter boundary', () => {
  it('only src/ui/textLayout.ts imports the bidi library directly', async () => {
    const root = join(process.cwd(), 'src', 'ui');
    const files: string[] = [];
    const walk = async (dir: string) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) await walk(path);
        else if (/\.(ts|tsx)$/.test(entry.name)) files.push(path);
      }
    };
    await walk(root);
    for (const file of files) {
      const content = await readFile(file, 'utf8');
      if (!file.endsWith(join('src', 'ui', 'textLayout.ts'))) {
        expect(content, file).not.toContain('@bidiscope/core');
      }
      if (file.includes(`${join('src', 'ui', 'components')}`)) {
        expect(content, file).not.toMatch(/from ['"]\.\.\/bidi\.js['"]/);
      }
    }
  });

  it('renders Arabic user rows with the prompt marker on the right', () => {
    const lines = renderEntryLines({ id: 'u', kind: 'user', text: 'اعمل npm test بعدين' }, 40, plain);
    const text = styledLineText(lines[0]!);
    expect(text.trimEnd().endsWith('›')).toBe(true);
    expect(text).toContain('npm test');
    expect(displayWidth(text)).toBe(40);
    expect(styledLinesText(lines)).not.toMatch(/[\u200E\u200F\u202A-\u202E]/);
  });
});
