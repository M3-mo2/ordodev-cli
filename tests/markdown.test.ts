import { describe, expect, it } from 'vitest';
import {
  parseInline,
  parseMarkdown,
  tokenizeCode,
  tokenizeCodeLine,
} from '../src/ui/markdown.js';
import { buildDiff } from '../src/ui/diff.js';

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
