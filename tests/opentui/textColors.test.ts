import { describe, expect, it } from 'vitest';
import { TextAttributes } from '@opentui/core';
import { segmentAttributes } from '../../opentui/src/segmentAttributes.js';
import { parseMarkdown } from '../../src/ui/markdown.js';
import { renderEntryLines, styledLinesText } from '../../src/ui/entryLines.js';
import { renderFrameRows } from '../../src/ui/fullscreen.js';
import { resolveTheme } from '../../src/ui/theme.js';

const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);

describe('OpenTUI styled text runs', () => {
  it('maps color/weight attributes to OpenTUI TextAttributes including underline and strikethrough', () => {
    const attrs = segmentAttributes({
      text: 'x',
      color: '#79b8ff',
      bold: true,
      italic: true,
      dim: true,
      underline: true,
      strikethrough: true,
      inverse: true,
    });
    expect(attrs & TextAttributes.BOLD).toBe(TextAttributes.BOLD);
    expect(attrs & TextAttributes.ITALIC).toBe(TextAttributes.ITALIC);
    expect(attrs & TextAttributes.DIM).toBe(TextAttributes.DIM);
    expect(attrs & TextAttributes.UNDERLINE).toBe(TextAttributes.UNDERLINE);
    expect(attrs & TextAttributes.STRIKETHROUGH).toBe(TextAttributes.STRIKETHROUGH);
    expect(attrs & TextAttributes.INVERSE).toBe(TextAttributes.INVERSE);
    expect(segmentAttributes({ text: 'plain' })).toBe(0);
  });

  it('produces per-token style spans for every assistant markdown token in the OpenTUI path', () => {
    const source = [
      '# Title',
      '',
      '**bold** *italic* ~~old~~ `code` [link](https://example.com) https://example.com/bare',
      '',
      '- list item with `src/app.ts`',
      '',
      '> quote',
      '',
      '```ts',
      'const answer = 42; // note',
      '```',
      '',
      '```',
      'echo $HOME # plain fence',
      '```',
    ].join('\n');
    const lines = renderEntryLines({ id: 'otui', kind: 'assistant', text: source }, 100, vivid);
    const segments = lines.flatMap((line) => line.segments);
    const has = (text: string, predicate: (segment: (typeof segments)[number]) => boolean) =>
      segments.some((segment) => segment.text.includes(text) && predicate(segment));
    expect(has('Title', (segment) => segment.color === vivid.roles.heading && segment.bold === true)).toBe(true);
    expect(has('bold', (segment) => segment.color === vivid.roles.heading && segment.bold === true)).toBe(true);
    expect(has('italic', (segment) => segment.color === vivid.roles.markdownItalic && segment.italic === true)).toBe(true);
    expect(has('old', (segment) => segment.strikethrough === true)).toBe(true);
    expect(has('code', (segment) => segment.color === vivid.roles.codeInline)).toBe(true);
    expect(has('link', (segment) => segment.color === vivid.roles.link && segment.underline === true)).toBe(true);
    expect(has('https://example.com/bare', (segment) => segment.color === vivid.roles.link && segment.underline === true)).toBe(true);
    expect(has('src/app.ts', (segment) => segment.color === vivid.roles.codeInline)).toBe(true);
    expect(has('quote', (segment) => segment.color === vivid.roles.markdownMuted && segment.italic === true)).toBe(true);
    expect(has('const', (segment) => segment.color === vivid.roles.codeKeyword && segment.bold === true)).toBe(true);
    expect(has('// note', (segment) => segment.color === vivid.roles.codeComment && segment.italic === true)).toBe(true);
    expect(has('$HOME', (segment) => segment.color === vivid.roles.codeVariable)).toBe(true);
    expect(styledLinesText(lines)).toContain('─ code ─');
    expect(styledLinesText(lines)).toContain('─ ts ─');

    const frame = renderFrameRows(lines, 100, lines.length, vivid).join('\n');
    expect(frame).toContain('38;2;121;184;255');
    expect(frame).toContain('38;2;153;232;155');
    expect(frame).toContain('38;2;215;160;227');
    expect(frame).toContain('\x1b[4;38;2;121;184;255m');
  });

  it('keeps table structure and existing markdown parsing unchanged while styling cell tokens', () => {
    const block = parseMarkdown('| A | B |\n| --- | --- |\n| **x** | `y` |\n')[0]!;
    expect(block.type).toBe('table');
    const lines = renderEntryLines(
      { id: 'tbl', kind: 'assistant', text: '| A | B |\n| --- | --- |\n| **x** | `y` |' },
      60,
      vivid,
    );
    const segments = lines.flatMap((line) => line.segments);
    expect(segments.some((segment) => segment.text === 'y' && segment.color === vivid.roles.codeInline)).toBe(true);
    expect(styledLinesText(lines)).toContain('┌');
  });
});
