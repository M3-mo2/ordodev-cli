import { describe, expect, it } from 'vitest';
import type { TranscriptEntry } from '../src/core/types.js';
import {
  clearQueue,
  createQueue,
  dequeue,
  enqueue,
  interruptAndTakeFirst,
  peekQueue,
  popLastQueue,
  queueLength,
  queuePreviewLines,
} from '../src/ui/queue.js';
import {
  createTranscriptState,
  enterTranscript,
  exitTranscript,
  isTranscriptActive,
  pageDownTranscript,
  jumpTopTranscript,
  pageUpTranscript,
  resetOnMessage,
  resizeTranscript,
  scrollTranscript,
  toggleTranscript,
} from '../src/ui/transcript.js';
import {
  buildTranscriptLines,
  buildTranscriptViewport,
  resetViewportOnResize,
  sliceLines,
  splitFinalizedEntries,
  transcriptHeight,
} from '../src/ui/viewport.js';
import { clipStyledLines, renderEntryLines, styledLinesText } from '../src/ui/entryLines.js';
import { displayWidth } from '../src/ui/width.js';
import { resolveTheme } from '../src/ui/theme.js';
import {
  formatActivityLine,
  formatBalance,
  formatContextLeft,
  formatElapsed,
  formatStatusLine,
  formatStatusMeta,
  formatUsageSummary,
  shortenCwd,
} from '../src/ui/spinner.js';

const theme = resolveTheme({}, false);

function state(overrides: Partial<import('../src/core/types.js').AgentState> = {}) {
  return {
    status: 'streaming' as const,
    sessionId: 'sess-1',
    cwd: '/work',
    model: 'mock-model',
    balanceCredits: 12,
    costCredits: 0,
    promptTokens: 1200,
    completionTokens: 340,
    lastPromptTokens: 1200,
    lastCompletionTokens: 340,
    contextWindow: null,
    transcript: [],
    pendingApproval: null,
    error: null,
    ...overrides,
  };
}

describe('queue state machine', () => {
  it('enqueues, dequeues, peeks, clears and interrupts into the next message', () => {
    let queue = createQueue();
    queue = enqueue(queue, '  first  ');
    queue = enqueue(queue, '');
    queue = enqueue(queue, 'second');
    queue = enqueue(queue, 'third');
    expect(queueLength(queue)).toBe(3);
    expect(peekQueue(queue)).toBe('first');
    const first = dequeue(queue);
    expect(first.next).toBe('first');
    expect(first.queue.items).toEqual(['second', 'third']);
    const interrupted = interruptAndTakeFirst(first.queue);
    expect(interrupted.next).toBe('second');
    expect(interrupted.queue.items).toEqual(['third']);
    expect(clearQueue(interrupted.queue).items).toEqual([]);
    expect(dequeue(createQueue()).next).toBeNull();
    const popped = popLastQueue(queue);
    expect(popped.text).toBe('third');
    expect(popped.queue.items).toEqual(['first', 'second']);
    expect(popLastQueue(createQueue()).text).toBeNull();
  });

  it('renders Codex-style queued follow-up preview rows and caps each message', () => {
    const preview = queuePreviewLines(
      ['follow up', 'line 1\nline 2\nline 3\nline 4'],
      40,
      theme,
    );
    expect(preview[0]?.text).toBe('• Queued follow-up inputs (held)');
    expect(preview.some((line) => line.text.includes('↳ queued: follow up'))).toBe(true);
    expect(preview.some((line) => line.kind === 'overflow' && line.text.includes('…'))).toBe(true);
    expect(preview.at(-1)?.text).toContain('⇧← edit last queued message');
    const ascii = queuePreviewLines(['hi'], 40, resolveTheme({ ORDODEV_ASCII: '1' }, true));
    expect(ascii.some((line) => line.text.includes('-> queued: hi'))).toBe(true);
    expect(ascii.at(-1)?.text).toContain('Shift+Left edit last queued message');
  });
});

describe('transcript scroll mode state machine', () => {
  it('enters, steps, exits and resets to live on a new message', () => {
    const live = createTranscriptState();
    expect(isTranscriptActive(live)).toBe(false);
    expect(enterTranscript(live, 5, 10)).toBe(live);
    const entered = enterTranscript(live, 30, 10);
    expect(isTranscriptActive(entered)).toBe(true);
    expect(entered.scrollTop).toBe(20);
    const up = pageUpTranscript(entered, 30, 10);
    expect(up.scrollTop).toBe(11);
    const further = pageUpTranscript(up, 30, 10);
    expect(further.scrollTop).toBe(2);
    const top = pageUpTranscript(further, 30, 10);
    expect(top.scrollTop).toBe(0);
    const down = pageDownTranscript(top, 30, 10);
    expect(down.scrollTop).toBe(9);
    const stepped = scrollTranscript(down, 100, 30, 10);
    expect(stepped.scrollTop).toBe(20);
    expect(exitTranscript(stepped).mode).toBe('live');
    expect(resetOnMessage(stepped).mode).toBe('live');
    const resized = resizeTranscript(up, 30, 25);
    expect(resized.scrollTop).toBe(5);
    const fits = resizeTranscript(up, 10, 25);
    expect(fits.mode).toBe('live');
    expect(toggleTranscript(live, 30, 10).mode).toBe('scroll');
    expect(toggleTranscript(entered, 30, 10).mode).toBe('live');
    expect(jumpTopTranscript(up, 30, 10).scrollTop).toBe(0);
  });
});

describe('viewport slice and wrap math', () => {
  it('wraps narrow entries by display width and slices lines with clamped scroll', () => {
    const entries: TranscriptEntry[] = [
      { id: 'a', kind: 'assistant', text: 'مرحبا بالعالم this is a long mixed line that wraps at narrow width' },
      { id: 'b', kind: 'user', text: 'second message' },
    ];
    const wideLines = buildTranscriptLines(entries, 80, theme);
    const narrowLines = buildTranscriptLines(entries, 24, theme);
    expect(narrowLines.length).toBeGreaterThan(wideLines.length);
    const allLines = buildTranscriptLines(entries, 24, theme);
    for (const line of allLines) {
      const text = styledLinesText([line]);
      expect(displayWidth(text)).toBeLessThanOrEqual(26);
    }
    expect(transcriptHeight(entries, 24, theme)).toBe(narrowLines.length);
    const top = sliceLines(allLines, { height: 4, scrollTop: 0, follow: false });
    expect(top.lines).toHaveLength(4);
    expect(top.hiddenAbove).toBe(0);
    expect(top.hiddenBelow).toBeGreaterThan(0);
    const bottom = sliceLines(allLines, { height: 4, follow: true });
    expect(bottom.scrollTop).toBe(bottom.maxScrollTop);
    expect(bottom.hiddenBelow).toBe(0);
    expect(resetViewportOnResize(999, allLines.length, 8)).toBe(
      Math.max(0, allLines.length - 8),
    );
    const viewport = buildTranscriptViewport(entries, 24, {
      theme,
      height: 3,
      scrollTop: 0,
      follow: false,
    });
    expect(viewport.lines).toHaveLength(3);
  });

  it('splits finalized entries from the live tail and bounds the live region', () => {
    const entries: TranscriptEntry[] = [
      { id: 'u1', kind: 'user', text: 'hello' },
      { id: 'a1', kind: 'assistant', text: 'streaming...' },
    ];
    const active = splitFinalizedEntries(entries, true);
    expect(active.finalized.map((entry) => entry.id)).toEqual(['u1']);
    expect(active.live?.id).toBe('a1');
    const idle = splitFinalizedEntries(entries, false);
    expect(idle.finalized.map((entry) => entry.id)).toEqual(['u1', 'a1']);
    expect(idle.live).toBeUndefined();

    const long: TranscriptEntry = {
      id: 'long',
      kind: 'assistant',
      text: Array.from({ length: 30 }, (_, index) => `line-${index}`).join('\n'),
    };
    const lines = renderEntryLines(long, 40, theme, { live: true });
    const clipped = clipStyledLines(lines, 8, theme);
    expect(clipped.length).toBeLessThanOrEqual(8);
    const text = styledLinesText(clipped);
    expect(text).toContain('+');
    expect(text).toContain('lines');

    const short = clipStyledLines(renderEntryLines({ id: 's', kind: 'user', text: 'hi' }, 40, theme), 8, theme);
    expect(short.length).toBe(1);
  });
});

describe('status, spinner and ASCII formatting', () => {
  it('formats activity, usage, balance, cwd and status footer', () => {
    const streaming = state({ startedAt: 1000 } as never);
    const activity = formatActivityLine(streaming, { startedAt: 1000, now: 8000, tick: 0 });
    expect(activity).toMatch(/✻ Working… \(7s · ↑1\.5k · esc to interrupt\)/);
    expect(formatElapsed(3_600_000 + 60_000 + 1_000)).toBe('1h 01m 01s');
    expect(formatContextLeft({ lastPromptTokens: 1200, contextWindow: 128000 })).toBe('99% context left');
    expect(formatUsageSummary({ lastPromptTokens: 3400, promptTokens: 3400, completionTokens: 0 }, 5000)).toBe(
      '3.4k / 5k ctx · 68% used',
    );
    expect(formatUsageSummary({ lastPromptTokens: 12300, promptTokens: 12300, completionTokens: 0 }, 18100)).toBe(
      '12.3k / 18.1k ctx · 68% used',
    );
    expect(formatBalance(12)).toBe('12.00 cr');
    expect(formatBalance(null)).toBe('—');
    expect(shortenCwd('C:\\Users\\shrif\\Desktop\\projectlap', 28)).toContain('projectlap');
    expect(shortenCwd('/home/user/projects/ordodev', 28)).toContain('projects/ordodev');
    const meta = formatStatusMeta(state({ model: 'model-x', balanceCredits: 12 }), { width: 100 });
    expect(meta).toContain('Ordo');
    expect(meta).not.toContain('model-x');
    expect(meta).toContain('/work');
    expect(meta).toContain('1.2k tok');
    expect(meta).not.toContain('%');
    expect(meta).toContain('12.00 cr');
    const line = formatStatusLine(state(), {
      startedAt: 1000,
      now: 8000,
      tick: 0,
      width: 40,
    });
    expect(displayWidth(line)).toBeLessThanOrEqual(40);
    expect(formatActivityLine(state({ status: 'awaiting_approval' }), {
      startedAt: null,
      now: 0,
      tick: 0,
    })).toContain('Waiting for approval');
  });

  it('provides ASCII fallback glyphs and status text', () => {
    const asciiTheme = resolveTheme({ ORDODEV_ASCII: '1' }, true);
    expect(asciiTheme.ascii).toBe(true);
    expect(asciiTheme.glyphs.prompt).toBe('>');
    expect(asciiTheme.glyphs.assistant).toBe('*');
    expect(asciiTheme.glyphs.ellipsis).toBe('...');
    const activity = formatActivityLine(
      state({ status: 'streaming' }),
      { startedAt: 1000, now: 7000, tick: 0, ascii: true },
    );
    expect(activity).toContain('| Working... (6s | ^1.5k | esc to interrupt)');
    expect(activity).not.toContain('…');
    expect(activity).toContain('|');
    const reasoning = renderEntryLines(
      { id: 'r', kind: 'reasoning', text: 'thinking' },
      40,
      asciiTheme,
      { live: true },
    );
    expect(styledLinesText(reasoning)).toContain('Thinking');
    expect(styledLinesText(reasoning)).not.toContain('…');
    const meta = formatStatusMeta(state(), { width: 100, ascii: true });
    expect(meta).not.toContain('·');
    expect(resolveTheme({ NO_COLOR: '1' }, true).color).toBe(false);
    expect(resolveTheme({}, false).color).toBe(false);
  });
});
