import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createFileHistoryStore,
  createMemoryHistoryStore,
  pushHistoryEntry,
  sanitizeHistoryFile,
} from '../src/cli/history.js';
import { NodeFileSystem } from '../src/system/nodeFs.js';
import { makeTempDir } from './helpers/fakes.js';

describe('session input history', () => {
  let dir: string;
  let cleanup: () => Promise<void>;

  beforeEach(async () => {
    const temp = await makeTempDir('ordodev-history-');
    dir = temp.dir;
    cleanup = temp.cleanup;
  });

  afterEach(async () => {
    await cleanup();
  });

  it('dedupes consecutive entries and caps length', () => {
    let entries = pushHistoryEntry([], 'hello', 3);
    entries = pushHistoryEntry(entries, 'hello', 3);
    expect(entries).toEqual(['hello']);
    entries = pushHistoryEntry(entries, 'a', 3);
    entries = pushHistoryEntry(entries, 'b', 3);
    entries = pushHistoryEntry(entries, 'c', 3);
    expect(entries).toEqual(['a', 'b', 'c']);
    expect(pushHistoryEntry(['x'], '   ', 3)).toEqual(['x']);
  });

  it('persists per session in history.json and tolerates corrupt files', async () => {
    const fs = new NodeFileSystem();
    const file = join(dir, 'history.json');
    const store = createFileHistoryStore({ file, fs, maxPerSession: 2, maxSessions: 2 });
    await store.append('s1', 'one');
    await store.append('s1', 'two');
    await store.append('s1', 'three');
    await store.append('s2', 'other');
    await store.append('s1', 'four');
    await store.append('s3', 'third');
    expect(await store.load('s1')).toEqual(['three', 'four']);
    expect(await store.load('s2')).toEqual([]);
    expect(await store.load('s3')).toEqual(['third']);

    await fs.writeFile(file, '{not json');
    expect(await store.load('s1')).toEqual([]);
    expect(sanitizeHistoryFile({ sessions: { a: ['x', 3, ''], b: 'nope' } })).toEqual({
      version: 1,
      sessions: { a: ['x'] },
    });
  });

  it('supports an in-memory store', async () => {
    const store = createMemoryHistoryStore();
    await store.append('s1', 'hello');
    expect(await store.load('s1')).toEqual(['hello']);
    expect(await store.load('s2')).toEqual([]);
  });
});
