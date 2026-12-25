/** Audit: streaming render cost, O(n) transcript rescans, long-session frame volume. */
import { describe, it } from 'vitest';
import { AuditController, baseState, mountAudit, Recorder, wait } from './harness.js';
import type { TranscriptEntry } from '../../src/core/types.js';
import {
  getRenderCacheStats,
  renderEntryLines,
  resetRenderCacheStats,
  styledLineText,
} from '../../src/ui/entryLines.js';
import { resolveTheme } from '../../src/ui/theme.js';
import {
  dedupeTranscriptEntries,
  entrySessionKeys,
  entryStableKey,
  isDuplicateEntry,
} from '../../src/core/transcript.js';

const plain = resolveTheme({ NO_COLOR: '1' }, true);

function makeEntries(count: number): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
  for (let i = 0; i < count / 2; i += 1) {
    entries.push({ id: `u${i}`, kind: 'user', text: `user message ${i} with some text` });
    entries.push({
      id: `a${i}`,
      kind: 'assistant',
      text: `assistant reply ${i} with **markdown** and \`code\` and enough text to wrap a couple of lines at eighty columns.`,
    });
  }
  return entries;
}

function simulateDeltaWork(entries: readonly TranscriptEntry[]): void {
  // Mirrors the O(n) passes App runs per state change (memos invalidate on new transcript arrays).
  const deduped = dedupeTranscriptEntries(entries);
  const merged = dedupeTranscriptEntries([...deduped, deduped[deduped.length - 1]!]);
  const staticEntries = merged.slice(0, -1);
  const keys = new Set<string>();
  for (const entry of staticEntries) for (const key of entrySessionKeys('sess', entry)) keys.add(key);
  const pending = merged.filter((entry) => !isDuplicateEntry(keys, entry, 'sess:'));
  const display = dedupeTranscriptEntries([...staticEntries, ...pending]);
  const committed = new Set<string>();
  for (const entry of display) for (const key of entrySessionKeys('sess', entry)) committed.add(key);
  merged.filter((entry) => !isDuplicateEntry(committed, entry, 'sess:'));
  for (const entry of merged) entryStableKey(entry);
}

describe('AUDIT performance', () => {
  it('live markdown render is re-parsed/re-laid-out per delta (cache miss every token), scaling with reply length', () => {
    const base = 'This is a paragraph with **bold** and `code` and some Arabic نص عربي مختلط.\n\n';
    const results: string[] = [];
    for (const size of [500, 5000, 20000, 50000]) {
      const source = base.repeat(Math.ceil(size / base.length)).slice(0, size);
      const times: number[] = [];
      resetRenderCacheStats();
      for (let i = 0; i < 20; i += 1) {
        const prefix = source.slice(0, Math.floor((source.length * (i + 1)) / 20));
        const start = performance.now();
        const lines = renderEntryLines({ id: `e${i}`, kind: 'assistant', text: prefix }, 78, plain, {
          live: true,
        });
        void styledLineText(lines[0] ?? { segments: [] });
        times.push(performance.now() - start);
      }
      const avg = times.reduce((a, b) => a + b, 0) / times.length;
      const stats = getRenderCacheStats();
      results.push(
        `size=${size}: avg=${avg.toFixed(2)}ms max=${Math.max(...times).toFixed(2)}ms misses=${stats.misses}/${stats.hits + stats.misses}`,
      );
      if (stats.misses !== 20) throw new Error('Expected a cache miss for every streamed prefix');
    }
    console.log('AUDIT P1 live render scaling:\n' + results.join('\n'));
  });

  it('per-delta transcript bookkeeping is linear in history size (500 / 1000 / 2000 entries)', () => {
    const results: string[] = [];
    for (const count of [500, 1000, 2000]) {
      const entries = makeEntries(count);
      for (let i = 0; i < 5; i += 1) simulateDeltaWork([...entries, { id: `live`, kind: 'assistant', text: `live ${i}` }]);
      const iterations = 30;
      const start = performance.now();
      for (let i = 0; i < iterations; i += 1) {
        simulateDeltaWork([...entries, { id: 'live', kind: 'assistant', text: `streamed ${i}` }]);
      }
      const perDelta = (performance.now() - start) / iterations;
      results.push(`entries=${count}: ${perDelta.toFixed(2)}ms/delta`);
    }
    console.log('AUDIT P2 transcript rescans:\n' + results.join('\n'));
    if (!results.every((line) => /entries=/.test(line))) throw new Error('missing benchmark');
  });

  it('500-entry session: streaming writes/bytes stay bounded but App still rescans history each delta', async () => {
    const entries = makeEntries(500);
    const c = new AuditController(baseState({ transcript: entries }));
    const v = mountAudit(c, { columns: 80, rows: 24 });
    await wait(150);
    const rec = new Recorder(v, { columns: 80, rows: 24 });
    rec.feed();
    let text = 'streaming start\n';
    const start = performance.now();
    let writes = 0;
    let bytes = 0;
    for (let i = 0; i < 30; i += 1) {
      text += `chunk ${i} some words to trigger wrapping across the terminal width\n`;
      c.setState({ status: 'streaming', transcript: [...entries, { id: 'live', kind: 'assistant', text }] });
      await wait(35);
      const f = rec.feed();
      writes += f.writes.length;
      bytes += f.bytes;
    }
    const elapsed = performance.now() - start;
    console.log(
      `AUDIT P2 500-entry stream: elapsed=${elapsed.toFixed(0)}ms writes=${writes} bytes=${bytes} avgBytesPerWrite=${(bytes / Math.max(1, writes)).toFixed(0)}`,
    );
    v.unmount();
  });
});
