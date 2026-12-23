import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMentionResolver, listMentionCandidates } from '../src/ui/mentionFs.js';
import { makeTempDir } from './helpers/fakes.js';
import {
  capFileContent,
  expandMentions,
  extractMentionPaths,
  filterMentionCandidates,
  findMentionQuery,
  formatFileAttachment,
  formatFolderAttachment,
  MAX_MENTION_FILE_BYTES,
  MAX_MENTION_FILE_LINES,
  MAX_MENTION_FOLDER_ENTRIES,
  type MentionResolveResult,
} from '../src/ui/mentions.js';
import { parseInputChunk } from '../src/ui/useTerminalInput.js';

describe('@ mention completion and query parsing', () => {
  it('finds the active query after @ without breaking Arabic surrounding text', () => {
    const text = 'اعمل @src/co';
    expect(findMentionQuery(text, text.length)).toEqual({
      start: 5,
      end: text.length,
      query: 'src/co',
    });
    expect(findMentionQuery('email a@b.com', 13)).toBeNull();
    expect(findMentionQuery('/@', 2)).toEqual({ start: 1, end: 2, query: '' });
  });

  it('prefix/fuzzy filters paths and keeps folders distinct', () => {
    const candidates = [
      { path: 'src/code.py', isDirectory: false },
      { path: 'src', isDirectory: true },
      { path: 'docs/readme.md', isDirectory: false },
    ];
    expect(filterMentionCandidates(candidates, 'src/co')[0]?.path).toBe('src/code.py');
    expect(filterMentionCandidates(candidates, '@src')[0]).toEqual({ path: 'src', isDirectory: true });
    expect(filterMentionCandidates(candidates, 'scp').some((c) => c.path === 'src/code.py')).toBe(true);
    expect(filterMentionCandidates(candidates, 'zzzz')).toEqual([]);
  });

  it('extracts mentions from Arabic sentences and strips trailing punctuation', () => {
    expect(extractMentionPaths('اعمل @src/code.py وجربه ثم @README.md.')).toEqual([
      'src/code.py',
      'README.md',
    ]);
    expect(extractMentionPaths('no mentions here')).toEqual([]);
  });
});

describe('@ mention attachments', () => {
  const file = formatFileAttachment('src/code.py', 'print("hi")');
  expect(file).toContain('<file path="src/code.py">');
  expect(file).toContain('print("hi")');

  it('caps file content at 400 lines / 20 KB with a truncation note', () => {
    const many = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n');
    const lines = capFileContent(many);
    expect(lines.truncated).toBe(true);
    expect(lines.text.split('\n').length).toBeLessThanOrEqual(MAX_MENTION_FILE_LINES + 1);
    expect(lines.text).toContain('truncated at 400 lines');
    const wide = capFileContent('x'.repeat(MAX_MENTION_FILE_BYTES + 1000));
    expect(wide.truncated).toBe(true);
    expect(wide.text.length).toBeLessThanOrEqual(MAX_MENTION_FILE_BYTES + 100);
    expect(wide.text).toContain('20 KB');
  });

  it('caps folder listings at 200 entries with a note', () => {
    const entries = Array.from({ length: 240 }, (_, i) => `src/file${i}.ts`);
    const listing = formatFolderAttachment('src', entries);
    expect(listing).toContain('<folder path="src">');
    expect(listing).toContain(`truncated at ${MAX_MENTION_FOLDER_ENTRIES} entries`);
    expect(listing.split('\n').length).toBeLessThan(250);
  });

  it('expands mentions, excludes missing paths and reports them', async () => {
    const resolver = async (path: string): Promise<MentionResolveResult> => {
      if (path === 'src/code.py') return { kind: 'file', attachment: file };
      if (path === 'src') return { kind: 'directory', attachment: formatFolderAttachment('src', ['src/code.py']) };
      return { kind: 'missing' };
    };
    const result = await expandMentions('اعمل @src/code.py و @src و @missing.txt', resolver);
    expect(result.text).toContain('اعمل @src/code.py و @src و @missing.txt');
    expect(result.text).toContain('<file path="src/code.py">');
    expect(result.text).toContain('<folder path="src">');
    expect(result.text).not.toContain('<file path="missing.txt">');
    expect(result.missing).toEqual(['missing.txt']);
  });
});

describe('mention filesystem source', () => {
  it('lists confined cwd paths, skips ignored dirs, and resolves files/folders safely', async () => {
    const temp = await makeTempDir('ordodev-mention-fs-');
    try {
      await mkdir(join(temp.dir, 'src'), { recursive: true });
      await mkdir(join(temp.dir, '.git'), { recursive: true });
      await mkdir(join(temp.dir, 'node_modules', 'pkg'), { recursive: true });
      await mkdir(join(temp.dir, 'dist'), { recursive: true });
      await writeFile(join(temp.dir, 'src', 'code.py'), 'print(1)\n');
      await writeFile(join(temp.dir, '.git', 'config'), 'secret');
      await writeFile(join(temp.dir, 'node_modules', 'pkg', 'index.js'), 'x');
      await writeFile(join(temp.dir, 'dist', 'out.js'), 'x');
      const candidates = await listMentionCandidates(temp.dir, 'src/co');
      expect(candidates[0]?.path).toBe('src/code.py');
      const all = await listMentionCandidates(temp.dir, '');
      expect(all.some((c) => c.path.includes('.git'))).toBe(false);
      expect(all.some((c) => c.path.includes('node_modules'))).toBe(false);
      expect(all.some((c) => c.path.includes('dist'))).toBe(false);
      expect(all.some((c) => c.path === 'src' && c.isDirectory)).toBe(true);
      const resolve = createMentionResolver(temp.dir);
      const fileResult = await resolve('src/code.py');
      expect(fileResult.kind).toBe('file');
      if (fileResult.kind === 'file') expect(fileResult.attachment).toContain('<file path="src/code.py">');
      const dirResult = await resolve('src');
      expect(dirResult.kind).toBe('directory');
      if (dirResult.kind === 'directory') expect(dirResult.attachment).toContain('src/code.py');
      expect((await resolve('missing.txt')).kind).toBe('missing');
      expect((await resolve('../outside.txt')).kind).not.toBe('file');
    } finally {
      await temp.cleanup();
    }
  });
});

describe('bracketed paste parsing', () => {
  it('parses a multi-line CRLF bracketed paste as one paste unit', () => {
    const keys = parseInputChunk('\x1b[200~line1\r\nline2\rline3\x1b[201~');
    expect(keys).toEqual([{ type: 'paste', text: 'line1\nline2\nline3' }]);
  });

  it('keeps huge 50 KB pastes as a single unit and detects fallback bursts', () => {
    const huge = 'abcde\n'.repeat(10_000);
    const keys = parseInputChunk(`\x1b[200~${huge}\x1b[201~`);
    expect(keys).toHaveLength(1);
    expect(keys[0]!.type).toBe('paste');
    if (keys[0]!.type === 'paste') expect(keys[0]!.text.length).toBeGreaterThan(50_000);
    const fallback = parseInputChunk('one\r\ntwo\nthree');
    expect(fallback).toEqual([{ type: 'paste', text: 'one\ntwo\nthree' }]);
  });

  it('handles text and Enter following a bracketed paste', () => {
    const keys = parseInputChunk('\x1b[200~pasted\x1b[201~\r');
    expect(keys).toEqual([
      { type: 'paste', text: 'pasted' },
      { type: 'enter' },
    ]);
  });
});
