import { describe, expect, it } from 'vitest';
import {
  parseInline,
  parseMarkdown,
  tokenizeCode,
  tokenizeCodeLine,
} from '../src/ui/markdown.js';
import { buildDiff } from '../src/ui/diff.js';
import { renderEntryLines, styledLinesText } from '../src/ui/entryLines.js';
import { resolveTheme } from '../src/ui/theme.js';

const plain = resolveTheme({ NO_COLOR: '1' }, true);

function assistantLines(text: string, width = 60): string[] {
  return renderEntryLines({ id: 'a', kind: 'assistant', text }, width, plain).map((line) =>
    line.segments.map((segment) => segment.text).join('').trimEnd(),
  );
}

function blankBetween(lines: string[], first: string, second: string): boolean {
  const start = lines.findIndex((line) => line.includes(first));
  const end = lines.findIndex((line, index) => index > start && line.includes(second));
  if (start < 0 || end < 0) return false;
  return end - start >= 2 && lines.slice(start + 1, end).every((line) => line.trim() === '');
}

describe('markdown parser', () => {
  it('parses headings, paragraphs, lists, quotes and fenced code blocks', () => {
    const blocks = parseMarkdown(
      [
        '# Title',
        '',
        'hello **world**',
        '',
        '- one',
        '- two',
        '',
        '1. first',
        '2. second',
        '',
        '> quoted',
        '',
        '```ts',
        'const x = 1;',
        '```',
      ].join('\n'),
    );
    expect(blocks[0]).toEqual({ type: 'heading', level: 1, text: 'Title' });
    expect(blocks[1]).toEqual({ type: 'paragraph', text: 'hello **world**' });
    expect(blocks[2]).toEqual({ type: 'list', ordered: false, items: ['one', 'two'], start: 1 });
    expect(blocks[3]).toEqual({ type: 'list', ordered: true, items: ['first', 'second'], start: 1 });
    expect(blocks[4]).toEqual({ type: 'quote', text: 'quoted' });
    expect(blocks[5]).toEqual({ type: 'code', lang: 'ts', code: 'const x = 1;' });
  });

  it('tokenizes inline code, bold, italic and links', () => {
    const tokens = parseInline('a **bold** and *italic* `code` [link](https://x.test)');
    expect(tokens).toEqual([
      { type: 'text', text: 'a ' },
      { type: 'bold', text: 'bold' },
      { type: 'text', text: ' and ' },
      { type: 'italic', text: 'italic' },
      { type: 'text', text: ' ' },
      { type: 'code', text: 'code' },
      { type: 'text', text: ' ' },
      { type: 'link', text: 'link', href: 'https://x.test' },
    ]);
  });

  it('highlights code keywords, strings, numbers and comments', () => {
    const tokens = tokenizeCodeLine('const x = "hi" // note', 'ts');
    expect(tokens.some((token) => token.type === 'keyword' && token.text === 'const')).toBe(true);
    expect(tokens.some((token) => token.type === 'string' && token.text === '"hi"')).toBe(true);
    expect(tokens.some((token) => token.type === 'comment' && token.text === '// note')).toBe(true);
    const lines = tokenizeCode('const a = 42;\nreturn a;', 'ts');
    expect(lines).toHaveLength(2);
    expect(lines[1]!.tokens.some((token) => token.type === 'keyword' && token.text === 'return')).toBe(true);
    expect(lines[0]!.tokens.some((token) => token.type === 'number' && token.text === '42')).toBe(true);
  });
});

describe('mini diff builder', () => {
  it('builds write and edit diffs and caps lines', () => {
    const write = buildDiff('write_file', { path: 'a.txt', content: 'one\ntwo\nthree' });
    expect(write?.path).toBe('a.txt');
    expect(write?.lines.map((line) => line.kind)).toEqual(['add', 'add', 'add']);
    expect(write?.lines.map((line) => line.lineNumber)).toEqual([1, 2, 3]);
    expect(write?.added).toBe(3);
    expect(write?.removed).toBe(0);

    const edit = buildDiff('edit_file', {
      path: 'a.txt',
      old_string: 'one\ntwo',
      new_string: 'one\nTWO\nthree',
    });
    expect(edit?.lines.map((line) => `${line.kind}:${line.text}`)).toEqual([
      'del:one',
      'del:two',
      'add:one',
      'add:TWO',
      'add:three',
    ]);
    expect(edit?.added).toBe(3);
    expect(edit?.removed).toBe(2);

    const capped = buildDiff('write_file', {
      path: 'big.txt',
      content: Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n'),
    }, { maxLines: 5 });
    expect(capped?.lines).toHaveLength(5);
    expect(capped?.hidden).toBe(15);
    expect(buildDiff('read_file', { path: 'a.txt' })).toBeNull();
  });
});
describe('markdown paragraph spacing', () => {
  it('renders exactly one blank line between paragraphs and trims outer blanks', () => {
    const lines = assistantLines('\n\nFirst paragraph.\n\n\n\nSecond paragraph.\n\n');
    expect(lines[0]).not.toBe('');
    expect(lines.at(-1)).not.toBe('');
    expect(blankBetween(lines, 'First paragraph.', 'Second paragraph.')).toBe(true);
    expect(lines.filter((line) => line.includes('First paragraph.'))).toHaveLength(1);
    expect(lines.filter((line) => line.includes('Second paragraph.'))).toHaveLength(1);
    expect(lines.filter((line) => line.trim() === '')).toHaveLength(1);
  });

  it('keeps blank lines between all block types, list item spacing and code content', () => {
    const source = [
      '# Heading',
      '',
      'Paragraph one.',
      '',
      '- item one',
      '- item two',
      '',
      '1. first',
      '2. second',
      '',
      '> quoted line',
      '',
      '```ts',
      'const x = 1;',
      '',
      'const y = 2;',
      '```',
      '',
      'Final paragraph.',
    ].join('\n');
    const lines = assistantLines(source, 60);
    expect(blankBetween(lines, 'Heading', 'Paragraph one.')).toBe(true);
    expect(blankBetween(lines, 'Paragraph one.', 'item one')).toBe(true);
    expect(blankBetween(lines, 'item one', 'item two')).toBe(false);
    expect(blankBetween(lines, 'item two', 'first')).toBe(true);
    expect(blankBetween(lines, 'first', 'second')).toBe(false);
    expect(blankBetween(lines, 'second', 'quoted line')).toBe(true);
    const codeTopIndex = lines.findIndex((line) => line.includes('─ ts ─'));
    expect(codeTopIndex).toBeGreaterThan(0);
    expect(blankBetween(lines, 'quoted line', '─ ts ─')).toBe(true);
    const xIndex = lines.findIndex((line) => line.includes('const x = 1;'));
    expect(lines[xIndex + 1]).toContain('│');
    expect(lines[xIndex + 1]!.replace(/[│╭╮╰╯─]/g, '').trim()).toBe('');
    expect(lines[xIndex + 2]).toContain('const y = 2;');
    const yIndex = lines.findIndex((line) => line.includes('const y = 2;'));
    const codeBottom = lines.findIndex((line, index) => index > yIndex && line.includes('╰'));
    expect(codeBottom).toBeGreaterThan(yIndex);
    const finalIndex = lines.findIndex((line, index) => index > codeBottom && line.includes('Final paragraph.'));
    expect(finalIndex).toBeGreaterThan(codeBottom + 1);
    expect(lines.slice(codeBottom + 1, finalIndex).every((line) => line.trim() === '')).toBe(true);
  });

  it('preserves blank lines inside lists and keeps a single soft line break inside a paragraph', () => {
    const listLines = assistantLines('- alpha\n- beta\n\n- gamma');
    expect(blankBetween(listLines, 'alpha', 'beta')).toBe(false);
    expect(blankBetween(listLines, 'beta', 'gamma')).toBe(true);

    const soft = assistantLines('line one\nline two');
    const one = soft.findIndex((line) => line.includes('line one'));
    expect(soft[one + 1]).toContain('line two');
    expect(soft.filter((line) => line.trim() === '')).toHaveLength(0);
  });

  it('keeps the paragraph separator through wrapping and mixed Arabic RTL content', () => {
    const lines = assistantLines(
      'مرحبا بالعالم هذا نص عربي طويل جدا يحتاج إلى الالتفاف على عدة أسطر بدون أن يفقد الفاصل.\n\nثم الفقرة الثانية هنا.',
      28,
    );
    const nonBlank = lines.filter((line) => line.trim() !== '');
    expect(nonBlank.length).toBeGreaterThan(4);
    expect(nonBlank.some((line) => /[\u0600-\u06FF]/.test(line))).toBe(true);
    expect(lines.filter((line) => line.trim() === '')).toHaveLength(1);
    let sawBlank = false;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      if (line.trim() === '') {
        sawBlank = true;
        expect(lines[index - 1]?.trim()).not.toBe('');
        expect(lines[index + 1]?.trim()).not.toBe('');
      }
      expect(line.length).toBeLessThanOrEqual(28);
    }
    expect(sawBlank).toBe(true);
  });
});
