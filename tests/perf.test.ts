import { describe, expect, it } from 'vitest';
import type { TranscriptEntry } from '../src/core/types.js';
import {
  clipStyledLines,
  getRenderCacheStats,
  renderEntryLines,
  resetRenderCacheStats,
  styledLinesText,
  MAX_ENTRY_CHARS,
} from '../src/ui/entryLines.js';
import { buildTranscriptLines, sliceLines } from '../src/ui/viewport.js';
import { resolveTheme } from '../src/ui/theme.js';
import { displayWidth } from '../src/ui/width.js';

const theme = resolveTheme({ COLORTERM: 'truecolor' }, true);

function bigSession(): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
  for (let index = 0; index < 1000; index += 1) {
    entries.push(
      index % 2 === 0
        ? { id: `u${index}`, kind: 'user', text: `question ${index} مرحبا npm test` }
        : {
            id: `a${index}`,
            kind: 'assistant',
            text: `## Answer ${index}\n\nSome **bold** text and \`code\`.\n\n- item one\n- item two`,
          },
    );
  }
  entries.push({ id: 'big', kind: 'assistant', text: `# Big\n\n${'word '.repeat(10_000)}` });
  return entries;
}

describe('rendering performance regressions', () => {
  it('caches finalized entries and stays fast for 1,000 entries + 500 deltas', () => {
    const entries = bigSession();
    resetRenderCacheStats();
    const baseLines = buildTranscriptLines(entries, 100, theme, { expanded: false });
    const initial = getRenderCacheStats();
    expect(initial.misses).toBe(entries.length);
    expect(initial.hits).toBe(0);
    resetRenderCacheStats();

    const started = performance.now();
    let sink = 0;
    for (let frame = 0; frame < 50; frame += 1) {
      const liveText = `stream frame ${frame}\n\n${'chunk '.repeat(200)}`;
      const liveEntry: TranscriptEntry = {
        id: 'live',
        kind: 'assistant',
        text: liveText,
      };
      for (let delta = 0; delta < 10; delta += 1) {
        const lines = renderEntryLines(liveEntry, 100, theme, { live: true });
        sink += clipStyledLines(lines, 8, theme).length;
      }
      const all = buildTranscriptLines([...entries, liveEntry], 100, theme, { expanded: false });
      sink += sliceLines(all, { height: 30, follow: true }).lines.length;
    }
    const elapsed = performance.now() - started;
    const stats = getRenderCacheStats();
    expect(sink).toBeGreaterThan(0);
    expect(stats.misses).toBeLessThanOrEqual(entries.length + 60);
    expect(stats.hits).toBeGreaterThan(entries.length * 40);
    expect(elapsed).toBeLessThan(8000);
    expect(baseLines.length).toBeGreaterThan(1000);
  });

  it('slices transcript mode by viewport in O(visible) without rebuilding lines', () => {
    const entries = bigSession().slice(0, 400);
    resetRenderCacheStats();
    const lines = buildTranscriptLines(entries, 100, theme, { expanded: false });
    resetRenderCacheStats();
    const started = performance.now();
    for (let key = 0; key < 200; key += 1) {
      const slice = sliceLines(lines, { height: 24, scrollTop: (key * 17) % 2000, follow: false });
      expect(slice.lines).toHaveLength(24);
    }
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(500);
    expect(getRenderCacheStats().misses).toBe(0);
  });

  it('caps pathological entry text and folds with a char count', () => {
    const huge: TranscriptEntry = {
      id: 'huge',
      kind: 'assistant',
      text: 'a'.repeat(MAX_ENTRY_CHARS + 1234),
    };
    const lines = renderEntryLines(huge, 80, theme);
    const text = styledLinesText(lines);
    expect(text).toContain('+1234 chars');
    for (const line of lines) expect(displayWidth(styledLinesText([line]))).toBeLessThanOrEqual(80);
  });
  it('lays out a 2,000-char Arabic markdown message alongside 1,000 entries within budget', () => {
    const arabicParagraph =
      'مرحبا بالعالم هذا نص عربي طويل مع npm test و`src/code.py` و @src/util.ts. ';
    const arabicMessage = `## عنوان\n\n- ${arabicParagraph.repeat(40).slice(0, 1900)}\n\n| اسم | قيمة |\n| --- | --- |\n| مرحبا | 42 |`;
    const entries: TranscriptEntry[] = Array.from({ length: 1000 }, (_, index) => ({
      id: `ar-${index}`,
      kind: index % 2 === 0 ? 'user' : 'assistant',
      text: index % 2 === 0 ? `سؤال ${index} npm test` : `## جواب ${index}\n\n- عنصر ${index}`,
    }));
    const started = performance.now();
    const lines = buildTranscriptLines(
      [...entries, { id: 'arabic-big', kind: 'assistant', text: arabicMessage }],
      100,
      theme,
      { expanded: false },
    );
    const elapsed = performance.now() - started;
    expect(arabicMessage.length).toBeGreaterThanOrEqual(1900);
    expect(lines.length).toBeGreaterThan(1000);
    expect(elapsed).toBeLessThan(8000);
  });

});
