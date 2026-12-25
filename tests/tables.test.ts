import { describe, expect, it } from 'vitest';
import { parseMarkdown, splitTableRow } from '../src/ui/markdown.js';
import { renderEntryAnsi, renderMarkdownTableLines, styledLineText, styledLinesText, renderEntryLines } from '../src/ui/entryLines.js';
import { displayWidth, truncateDisplay, wrapText } from '../src/ui/width.js';
import { bidiText } from '../src/ui/bidi.js';
import { resolveTheme } from '../src/ui/theme.js';

const plain = resolveTheme({ NO_COLOR: '1' }, true);
const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);

describe('GFM table parser', () => {
  it('parses header, alignment colons, escaped pipes, empty cells and inline code pipes', () => {
    const source = [
      '| Name | Amount | Note |',
      '| :--- | ---: | :---: |',
      '| a \\| b | 10 | `x|y` |',
      '|  | 2.5 | مرحبا |',
      '',
      'after table',
    ].join('\n');
    const blocks = parseMarkdown(source);
    expect(blocks[0]).toEqual({
      type: 'table',
      header: ['Name', 'Amount', 'Note'],
      alignments: ['left', 'right', 'center'],
      rows: [
        ['a | b', '10', '`x|y`'],
        ['', '2.5', 'مرحبا'],
      ],
    });
    expect(blocks[1]).toEqual({ type: 'paragraph', text: 'after table' });
    expect(splitTableRow('| one | two |')).toEqual(['one', 'two']);
    expect(splitTableRow('a | b')).toEqual(['a', 'b']);
    expect(splitTableRow('| | |')).toEqual(['', '']);
    expect(splitTableRow('| `a|b` | c \\| d |')).toEqual(['`a|b`', 'c | d']);
  });

  it('does not treat a non-table pipe paragraph as a table', () => {
    const blocks = parseMarkdown('a | b\nnot a separator');
    expect(blocks[0]?.type).toBe('paragraph');
  });
});

describe('table rendering', () => {
  const block = parseMarkdown(
    [
      '| Name | Amount |',
      '| --- | --- |',
      '| مر | 42 |',
      '| hello | 7 |',
    ].join('\n'),
  )[0]!;
  if (block.type !== 'table') throw new Error('expected table block');

  it('renders aligned grid tables with emphasised header and display-width cells', () => {
    const lines = renderMarkdownTableLines(block, 40, plain);
    const text = styledLinesText(lines);
    expect(text).toContain('┌');
    expect(text).toContain('┬');
    expect(text).toContain('┼');
    expect(text).toContain('└');
    expect(text).not.toContain('╭');
    expect(text).toContain('Name');
    expect(text).toContain('Amount');
    expect(lines[1]!.segments.some((segment) => segment.bold)).toBe(true);
    for (const line of lines) {
      expect(displayWidth(styledLineText(line))).toBeLessThanOrEqual(40);
    }
    const arabicLine = lines.find((line) => styledLineText(line).includes('رم'));
    expect(arabicLine).toBeDefined();
    expect(styledLineText(arabicLine!)).toMatch(/│\s+رم\s+│/);
    const numberLine = lines.find((line) => styledLineText(line).includes('42'));
    expect(numberLine).toBeDefined();
    expect(styledLineText(numberLine!)).toMatch(/│\s+42\s+│/);
  });

  it('wraps wide cells within the terminal width and shrinks columns', () => {
    const wide = parseMarkdown(
      ['| Key | Description |', '| --- | --- |', '| alpha | a very long description that must wrap across lines |'].join('\n'),
    )[0]!;
    if (wide.type !== 'table') throw new Error('expected table');
    const lines = renderMarkdownTableLines(wide, 34, plain);
    expect(lines.length).toBeGreaterThan(4);
    for (const line of lines) {
      expect(displayWidth(styledLineText(line))).toBeLessThanOrEqual(34);
    }
    expect(styledLinesText(lines)).toContain('description');
  });

  it('falls back to a compact key: value layout on narrow terminals', () => {
    const lines = renderMarkdownTableLines(block, 24, plain);
    const text = styledLinesText(lines);
    expect(text).not.toContain('┌');
    expect(text).toContain('Name:');
    expect(text).toContain('Amount:');
    expect(text).toContain('مرحبا'.length > 0 ? 'رم' : '');
    for (const line of lines) {
      expect(displayWidth(styledLineText(line))).toBeLessThanOrEqual(24);
    }
  });

  it('renders tables from assistant markdown through renderEntryLines and respects NO_COLOR', () => {
    const entry = {
      id: 'table-entry',
      kind: 'assistant' as const,
      text: '| H1 | H2 |\n| --- | --- |\n| a | 1 |',
    };
    const lines = renderEntryLines(entry, 40, plain);
    const text = styledLinesText(lines);
    expect(text).toContain('H1');
    expect(text).toContain('│');
    for (const line of lines) {
      expect(displayWidth(styledLineText(line))).toBeLessThanOrEqual(40);
    }
    expect(renderEntryAnsi(entry, 40, plain)).not.toContain('\x1b[');
    expect(renderEntryAnsi(entry, 40, vivid)).toContain('\x1b[');
  });
});

describe('Arabic width, wrapping and ANSI-aware truncation', () => {
  it('wraps Arabic with harakat on display columns without splitting mid-word', () => {
    const text = 'مَرْحَبًا بِالْعَالَمِ هَذَا نَصٌّ عَرَبِيٌّ';
    const lines = wrapText(text, 12);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(displayWidth(line)).toBeLessThanOrEqual(12);
    }
    for (const word of text.split(' ')) {
      expect(lines.some((line) => line.includes(word))).toBe(true);
    }
    expect(lines.join(' ')).toBe(text);
    expect(displayWidth('مَرْحَبًا')).toBe(5);
  });

  it('truncates ANSI strings by visible columns without breaking escapes', () => {
    const styled = '\x1b[31mhello world\x1b[0m';
    const truncated = truncateDisplay(styled, 8);
    expect(displayWidth(truncated)).toBeLessThanOrEqual(8);
    expect(truncated).toContain('\x1b[31m');
    expect(truncated).toContain('…');
    expect(truncated.replace(/\x1b\[[0-9;]*m/g, '')).toContain('hello');
    expect(truncated.endsWith('\x1b[0m') || truncated.endsWith('…')).toBe(true);
  });

  it('orders mixed Arabic/English/punctuation and keeps visual string width stable', () => {
    const visual = bidiText('شغّل npm test.');
    expect(visual).toBe('.npm test لغّش');
    expect(displayWidth(visual)).toBe(displayWidth('شغّل npm test.'));
  });
});
