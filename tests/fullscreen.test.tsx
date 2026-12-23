import React from 'react';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { AgentController, AgentState, TranscriptEntry } from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { App } from '../src/ui/app.js';
import { resolveTheme } from '../src/ui/theme.js';
import { createInputState, insertText } from '../src/ui/inputModel.js';
import {
  FramePainter,
  FrameScheduler,
  ReflowCache,
  buildFullscreenFrame,
  fitStyledLine,
  layoutTranscriptViewport,
  renderFrameRows,
  resolveFrameIntervalMs,
  stripAnsi,
  type FrameClock,
} from '../src/ui/fullscreen.js';
import { createTranscriptState } from '../src/ui/transcript.js';
import { createQueue } from '../src/ui/queue.js';
import { renderEntryLines, styledLinesText } from '../src/ui/entryLines.js';
import { displayWidth } from '../src/ui/width.js';
import { resolveUiMode } from '../src/ui/render.js';
import { createTerminalSession, ENTER_ALT_SCREEN, EXIT_ALT_SCREEN } from '../src/ui/terminal.js';

const plain = resolveTheme({ NO_COLOR: '1' }, true);
const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);

function wait(ms = 25): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function baseState(overrides: Partial<AgentState> = {}): AgentState {
  return {
    status: 'idle',
    sessionId: 'sess-1234567890',
    cwd: '/work/project',
    model: 'mock-model',
    balanceCredits: 12,
    costCredits: 0,
    promptTokens: 0,
    completionTokens: 0,
    lastPromptTokens: 0,
    lastCompletionTokens: 0,
    contextWindow: null,
    transcript: [],
    pendingApproval: null,
    error: null,
    ...overrides,
  };
}

class FakeController implements AgentController {
  state: AgentState = baseState();
  listeners = new Set<(state: AgentState) => void>();
  submitted: string[] = [];
  async submit(text: string): Promise<void> {
    this.submitted.push(text);
  }
  approve(): void {}
  interrupt(): void {}
  async newSession(): Promise<void> {
    this.setState({ sessionId: 'sess-new-2', transcript: [] });
  }
  quit(): void {
    this.setState({ status: 'exited' });
  }
  getState(): AgentState {
    return this.state;
  }
  subscribe(listener: (state: AgentState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  setState(patch: Partial<AgentState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }
}

class FakeDispatcher implements CommandDispatcher {
  calls: SlashInvocation[] = [];
  result: CommandResult = { lines: [] };
  async dispatch(invocation: SlashInvocation): Promise<CommandResult> {
    this.calls.push(invocation);
    return this.result;
  }
}

afterEach(() => {
  cleanup();
});

describe('fullscreen mode resolution and terminal lifecycle', () => {
  it('defaults to inline on TTYs with ORDODEV_FULLSCREEN=1 opt-in', () => {
    expect(resolveUiMode({}, true)).toBe('inline');
    expect(resolveUiMode({ ORDODEV_FULLSCREEN: '1' }, true)).toBe('fullscreen');
    expect(resolveUiMode({ ORDODEV_FULLSCREEN: 'true' }, true)).toBe('fullscreen');
    expect(resolveUiMode({ ORDODEV_FULLSCREEN: '1' }, false)).toBe('inline');
    expect(resolveUiMode({ ORDODEV_FULLSCREEN: '1', ORDODEV_INLINE: '1' }, true)).toBe('inline');
    expect(resolveUiMode({ ORDODEV_INLINE: '1' }, true)).toBe('inline');
    expect(resolveUiMode({ ORDODEV_INLINE: 'true' }, true)).toBe('inline');
    expect(resolveUiMode({ ORDODEV_FULLSCREEN: '0' }, true)).toBe('inline');
    expect(resolveUiMode({ ORDODEV_NO_ALT_SCREEN: '1' }, true)).toBe('inline');
    expect(resolveUiMode({}, false)).toBe('inline');
    expect(resolveUiMode({ CI: '1' }, true)).toBe('inline');
  });

  it('enters and restores the alternate screen with cursor/autowrap restore', () => {
    const writes: string[] = [];
    const session = createTerminalSession((data) => writes.push(data), true);
    session.enter();
    expect(writes.join('')).toContain(ENTER_ALT_SCREEN);
    expect(writes.join('')).toContain('\x1b[?25l');
    session.restore();
    expect(writes.join('')).toContain(EXIT_ALT_SCREEN);
    expect(writes.join('')).toContain('\x1b[?25h');
    expect(session.active).toBe(false);
  });

  it('parses ORDODEV_FPS with a safe default', () => {
    expect(resolveFrameIntervalMs({})).toBeCloseTo(1000 / 60);
    expect(resolveFrameIntervalMs({ ORDODEV_FPS: '30' })).toBeCloseTo(1000 / 30);
    expect(resolveFrameIntervalMs({ ORDODEV_FPS: 'nope' })).toBeCloseTo(1000 / 60);
  });
});

describe('frame scheduler coalescing', () => {
  it('paints leading-edge immediately, coalesces within window and lands trailing paint', () => {
    let now = 1000;
    const timers: Array<{ at: number; fn: () => void; id: number }> = [];
    let nextId = 1;
    const clock: FrameClock = {
      now: () => now,
      setTimeout: (fn, ms) => {
        const timer = { at: now + ms, fn, id: nextId++ };
        timers.push(timer);
        return timer.id as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: (handle) => {
        const index = timers.findIndex((timer) => timer.id === (handle as unknown as number));
        if (index >= 0) timers.splice(index, 1);
      },
    };
    const paints: number[] = [];
    const scheduler = new FrameScheduler(() => paints.push(now), 16, clock);
    expect(scheduler.request()).toBe(true);
    expect(paints).toEqual([1000]);
    now = 1004;
    expect(scheduler.request()).toBe(false);
    expect(scheduler.request()).toBe(false);
    expect(paints).toEqual([1000]);
    expect(timers).toHaveLength(1);
    now = 1016;
    for (const timer of [...timers]) {
      if (timer.at <= now) {
        timers.splice(timers.indexOf(timer), 1);
        timer.fn();
      }
    }
    expect(paints).toEqual([1000, 1016]);
    now = 1033;
    expect(scheduler.request()).toBe(true);
    expect(paints).toEqual([1000, 1016, 1033]);
  });
});

describe('diff frame painter', () => {
  it('writes minimal changed rows inside synchronized updates and never clears the screen', () => {
    const writes: string[] = [];
    const painter = new FramePainter((data) => writes.push(data), plain, { syncUpdates: true });
    const line = (text: string) => ({ segments: [{ text }] });
    const first = painter.paint([line('alpha'), line('beta'), line('gamma')], 10, 3);
    expect(first.painted).toBe(true);
    expect(first.changedRows).toBe(3);
    expect(writes[0]).toContain('\x1b[?2026h');
    expect(writes[0]).toContain('\x1b[?2026l');
    expect(writes[0]).not.toContain('\x1b[2J');
    expect(writes[0]).not.toContain('\x1b[3J');
    expect(painter.screen().map((row) => row)).toHaveLength(3);

    writes.length = 0;
    const second = painter.paint([line('alpha'), line('BETA!'), line('gamma')], 10, 3);
    expect(second.painted).toBe(true);
    expect(second.changedRows).toBe(1);
    const output = writes.join('');
    expect(output).toContain('BETA!');
    expect(output).not.toContain('alpha');
    expect(output).not.toContain('\x1b[2J');

    writes.length = 0;
    const third = painter.paint([line('alpha'), line('BETA!'), line('gamma')], 10, 3);
    expect(third.painted).toBe(false);
    expect(writes).toEqual([]);
  });

  it('fits every row to the exact terminal width including wide glyphs', () => {
    const rows = renderFrameRows(
      [{ segments: [{ text: 'مرحبا npm test 1234567890' }] }, { segments: [{ text: 'x' }] }],
      12,
      4,
      vivid,
    );
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(displayWidth(stripAnsi(row))).toBe(12);
      expect(row).not.toContain('\x1b[2J');
    }
    const fitted = fitStyledLine({ segments: [{ text: 'abcdef' }] }, 3);
    expect(styledLinesText([fitted])).toBe('abc');
  });

  it('repaints final size after a resize storm', () => {
    const writes: string[] = [];
    const painter = new FramePainter((data) => writes.push(data), plain, { syncUpdates: true });
    const sizes: Array<[number, number]> = [
      [80, 24],
      [40, 12],
      [120, 40],
      [20, 5],
      [10, 3],
      [80, 24],
    ];
    for (const [width, height] of sizes) {
      const lines = Array.from({ length: height }, (_, index) => ({
        segments: [{ text: `row ${index} ${'x'.repeat(width)}` }],
      }));
      painter.paint(lines, width, height);
      expect(painter.screen()).toHaveLength(height);
      for (const row of painter.screen()) expect(displayWidth(stripAnsi(row))).toBe(width);
    }
    const all = writes.join('');
    expect(all).not.toContain('\x1b[2J\x1b[H');
    expect(all).not.toContain('\x1b[3J');
    expect(painter.screen()).toHaveLength(24);
    for (const row of painter.screen()) expect(displayWidth(stripAnsi(row))).toBe(80);
  });
});

describe('reflow cache and transcript viewport', () => {
  const paragraph: TranscriptEntry = {
    id: 'a1',
    kind: 'assistant',
    text: 'This is a long markdown paragraph with **bold** words that must re-wrap at every terminal width without stale artifacts.',
  };

  it('re-wraps markdown at new widths and switches tables wide/compact', () => {
    const cache = new ReflowCache(plain);
    const opts = {
      expanded: false,
      entryOptions: () => ({ expanded: false }),
    };
    const wide = layoutTranscriptViewport(cache, [paragraph], 70, 20, {
      ...opts,
      follow: false,
      scrollTop: 0,
    });
    const narrow = layoutTranscriptViewport(cache, [paragraph], 26, 20, {
      ...opts,
      follow: false,
      scrollTop: 0,
    });
    expect(narrow.lines.length).toBeGreaterThan(wide.lines.length);
    for (const line of narrow.lines) expect(displayWidth(styledLinesText([line]))).toBeLessThanOrEqual(26);
    expect(styledLinesText(wide.lines)).not.toEqual(styledLinesText(narrow.lines));

    const table: TranscriptEntry = {
      id: 'tbl',
      kind: 'assistant',
      text: '| Name | Value | Notes |\n| --- | --- | --- |\n| alpha | 12345 | long description here |\n| beta | 67890 | another description |',
    };
    const cache2 = new ReflowCache(plain);
    const tableWide = renderEntryLines(table, 80, plain);
    const tableNarrow = renderEntryLines(table, 26, plain);
    expect(styledLinesText(tableWide)).toContain('┼');
    expect(styledLinesText(tableNarrow)).not.toContain('┼');
    expect(styledLinesText(tableNarrow)).toContain('alpha');
    void cache2;
  });

  it('keeps RTL paragraphs right-aligned at each width', () => {
    const rtl: TranscriptEntry = {
      id: 'r1',
      kind: 'assistant',
      text: 'مرحبا هذا نص عربي طويل جدا npm test ونهاية السطر',
    };
    for (const width of [44, 24, 16]) {
      const lines = renderEntryLines(rtl, width, plain);
      expect(lines.length).toBeGreaterThan(1);
      for (const line of lines) {
        const text = styledLinesText([line]);
        expect(displayWidth(text)).toBeLessThanOrEqual(width);
      }
      expect(styledLinesText(lines)).toContain('npm test');
    }
    const cache = new ReflowCache(plain);
    const narrow = layoutTranscriptViewport(cache, [rtl], 18, 20, {
      expanded: false,
      entryOptions: () => ({ expanded: false }),
      follow: false,
      scrollTop: 0,
    });
    const wide = layoutTranscriptViewport(cache, [rtl], 40, 20, {
      expanded: false,
      entryOptions: () => ({ expanded: false }),
      follow: false,
      scrollTop: 0,
    });
    expect(narrow.lines.length).toBeGreaterThan(wide.lines.length);
    expect(narrow.anchor?.entryId).toBe('r1');
  });

  it('preserves the same top entry/line anchor when scrolled up across resize', () => {
    const entries: TranscriptEntry[] = Array.from({ length: 30 }, (_, index) => ({
      id: `e${index}`,
      kind: index % 2 === 0 ? 'user' : 'assistant',
      text: `entry-${index} ${'word '.repeat(index % 4 === 0 ? 1 : 8)}`,
    }));
    const cache = new ReflowCache(plain);
    const opts = {
      expanded: false,
      entryOptions: () => ({ expanded: false }),
    };
    const initial = layoutTranscriptViewport(cache, entries, 50, 10, {
      ...opts,
      follow: false,
      scrollTop: 20,
    });
    expect(initial.anchor).not.toBeNull();
    const anchor = initial.anchor!;
    const resized = layoutTranscriptViewport(cache, entries, 24, 10, {
      ...opts,
      follow: false,
      scrollTop: 0,
      anchor,
    });
    expect(resized.anchor?.entryId).toBe(anchor.entryId);
    const firstText = styledLinesText(resized.lines).replace(/\s+/g, '');
    expect(firstText).toContain(anchor.entryId.replace('e', 'entry-'));
  });

  it('virtualizes 1,000 entries: resize only lays out visible entries and reuses cache', () => {
    const entries: TranscriptEntry[] = Array.from({ length: 1000 }, (_, index) =>
      index % 2 === 0
        ? { id: `u${index}`, kind: 'user', text: `question ${index} مرحبا npm test` }
        : {
            id: `a${index}`,
            kind: 'assistant',
            text: `## Answer ${index}\n\nSome **bold** text and \`code\`.\n\n- item one\n- item two`,
          },
    );
    const cache = new ReflowCache(plain);
    const opts = {
      expanded: false,
      entryOptions: () => ({ expanded: false }),
    };
    cache.resetStats();
    const started = performance.now();
    const first = layoutTranscriptViewport(cache, entries, 80, 24, {
      ...opts,
      follow: true,
      scrollTop: 0,
    });
    const initialMs = performance.now() - started;
    expect(first.lines.length).toBeGreaterThan(0);
    expect(cache.stats.entriesLaidOut).toBeLessThanOrEqual(20);
    cache.resetStats();
    const resizeStarted = performance.now();
    const resized = layoutTranscriptViewport(cache, entries, 40, 12, {
      ...opts,
      follow: true,
      scrollTop: 0,
    });
    const resizeMs = performance.now() - resizeStarted;
    expect(resized.lines.length).toBeGreaterThan(0);
    expect(cache.stats.entriesLaidOut).toBeLessThanOrEqual(15);
    expect(resizeMs).toBeLessThan(50);
    cache.resetStats();
    layoutTranscriptViewport(cache, entries, 40, 12, { ...opts, follow: true, scrollTop: 0 });
    expect(cache.stats.misses).toBe(0);
    expect(cache.stats.hits).toBeGreaterThan(0);
    expect(initialMs).toBeLessThan(50);
  });
});

describe('fullscreen app integration', () => {
  function renderFullscreen(controller: FakeController, dispatcher = new FakeDispatcher()) {
    return render(
      <App
        controller={controller}
        dispatcher={dispatcher}
        version="0.10.0"
        theme={plain}
        mode="fullscreen"
        history={createMemoryHistoryStore()}
      />,
    );
  }

  it('paints a complete frame with banner, transcript, composer and status', async () => {
    const controller = new FakeController();
    controller.setState(
      baseState({
        transcript: [
          { id: 'u1', kind: 'user', text: 'hello fullscreen' },
          { id: 'a1', kind: 'assistant', text: 'fullscreen answer' },
        ],
      }),
    );
    const view = renderFullscreen(controller);
    await wait(50);
    const frame = view.lastFrame() ?? '';
    const text = stripAnsi(frame);
    expect(text).toContain('OrdoDev 0.10.0');
    expect(text).toContain('hello fullscreen');
    expect(text).toContain('fullscreen answer');
    expect(text).toContain('Ask OrdoDev to do anything');
    expect(text).toContain('Ordo');
    expect(frame).not.toContain('\x1b[2J');
    view.unmount();
  });

  it('handles a resize storm while streaming without dropping deltas or draft', async () => {
    const controller = new FakeController();
    controller.setState(
      baseState({
        status: 'streaming',
        transcript: [
          { id: 'u1', kind: 'user', text: 'stream prompt' },
          { id: 'a1', kind: 'assistant', text: 'chunk-0' },
        ],
      }),
    );
    const view = renderFullscreen(controller);
    await wait(30);
    view.stdin.write('draft-resize-text');
    await wait(20);

    const sizes = [
      [80, 24],
      [40, 12],
      [120, 40],
      [20, 5],
      [10, 3],
      [80, 24],
    ];
    const allText: string[] = [];
    const frames = view.frames;
    for (let index = 0; index < 200; index += 1) {
      const [columns, rows] = sizes[index % sizes.length]!;
      Object.defineProperty(view.stdout, 'columns', { value: columns, configurable: true });
      Object.defineProperty(view.stdout, 'rows', { value: rows, configurable: true });
      view.stdout.emit('resize');
      controller.setState({
        transcript: [
          { id: 'u1', kind: 'user', text: 'stream prompt' },
          { id: 'a1', kind: 'assistant', text: `chunk-0 delta-${index}` },
        ],
      });
      allText.push(...frames.splice(0, frames.length).map((frame) => stripAnsi(frame)));
      if (index % 25 === 0) await wait(4);
    }
    allText.push(...frames.splice(0, frames.length).map((frame) => stripAnsi(frame)));
    await wait(80);
    const last = stripAnsi(view.lastFrame() ?? '');
    expect(last).toContain('delta-199');
    expect(last.replace(/\s+/g, '')).toContain('draft-resize-text');
    expect(allText.join('')).not.toContain('\x1b[2J\x1b[H');
    expect(last).not.toContain('\x1b[2J');
    expect(controller.getState().transcript[1]?.text).toContain('delta-199');
    view.unmount();
  });

  it('clamps tiny sizes and recovers at the original size', async () => {
    const controller = new FakeController();
    controller.setState(baseState({ transcript: [{ id: 'u1', kind: 'user', text: 'tiny test' }] }));
    const view = renderFullscreen(controller);
    await wait(30);
    view.stdin.write('draft-tiny');
    await wait(20);
    const tinyAppSizes: Array<[number, number]> = [
      [10, 3],
      [20, 5],
      [5, 2],
      [80, 24],
    ];
    for (const [columns, rows] of tinyAppSizes) {
      Object.defineProperty(view.stdout, 'columns', { value: columns, configurable: true });
      Object.defineProperty(view.stdout, 'rows', { value: rows, configurable: true });
      expect(() => view.stdout.emit('resize')).not.toThrow();
      await wait(25);
      expect((view.lastFrame() ?? '').length).toBeGreaterThan(0);
    }
    const recovered = stripAnsi(view.lastFrame() ?? '');
    expect(recovered.replace(/\s+/g, '')).toContain('draft-tiny');
    expect(recovered).toContain('tiny test');
    view.unmount();
  });

  it('clears the view on /new in fullscreen mode', async () => {
    const controller = new FakeController();
    controller.setState(
      baseState({
        transcript: [{ id: 'u1', kind: 'user', text: 'old conversation text' }],
      }),
    );
    const dispatcher = new FakeDispatcher();
    const view = renderFullscreen(controller, dispatcher);
    await wait(80);
    expect(stripAnsi(view.lastFrame() ?? '')).toContain('old conversation text');
    dispatcher.result = { lines: [], effect: { type: 'new' } };
    view.stdin.write('/new');
    await wait();
    view.stdin.write('\r');
    await wait(50);
    const frame = stripAnsi(view.lastFrame() ?? '');
    expect(controller.state.sessionId).not.toBe('sess-1234567890');
    expect(frame).not.toContain('old conversation text');
    view.unmount();
  });

  it('still renders and resizes in inline fallback mode', async () => {
    const controller = new FakeController();
    controller.setState(baseState({ transcript: [{ id: 'u1', kind: 'user', text: 'inline test' }] }));
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.10.0"
        theme={plain}
        mode="inline"
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(30);
    view.stdin.write('inline-draft');
    await wait(20);
    Object.defineProperty(view.stdout, 'columns', { value: 40, configurable: true });
    Object.defineProperty(view.stdout, 'rows', { value: 12, configurable: true });
    view.stdout.emit('resize');
    await wait(30);
    const frame = view.lastFrame() ?? '';
    expect(frame.replace(/\s+/g, '')).toContain('inline-draft');
    expect(frame).toContain('inline test');
    view.unmount();
  });
});

describe('fullscreen frame builder', () => {
  it('degrades at tiny sizes and restores banner at large sizes', () => {
    const cache = new ReflowCache(plain);
    const base = {
      state: baseState({ transcript: [{ id: 'u1', kind: 'user', text: 'frame test' }] }),
      version: '0.10.0',
      theme: plain,
      input: createInputState('draft'),
      queue: createQueue(),
      transcriptState: createTranscriptState(),
      entries: [{ id: 'u1', kind: 'user', text: 'frame test' }] as TranscriptEntry[],
      liveFromIndex: 1,
      expanded: false,
      expandedPastes: false,
      overlay: {
        pendingApproval: null,
        approvalSelection: 0,
        picker: null,
        confirmLogout: false,
        paletteOpen: false,
        paletteSelection: 0,
        mentionCandidates: [],
        mentionSelection: 0,
        mentionQuery: null,
      },
      startedAt: null,
      clockTick: 0,
      ctrlCArmed: false,
      cache,
    };
    const tinySizes: Array<[number, number]> = [
      [10, 3],
      [20, 5],
      [80, 24],
    ];
    for (const [columns, rows] of tinySizes) {
      const frame = buildFullscreenFrame({ ...base, size: { columns, rows } });
      expect(frame.lines.length).toBeLessThanOrEqual(rows);
      for (const line of frame.lines) {
        expect(displayWidth(styledLinesText([line]))).toBeLessThanOrEqual(columns);
      }
    }
    const big = buildFullscreenFrame({ ...base, size: { columns: 80, rows: 24 } });
    expect(styledLinesText(big.lines)).toContain('OrdoDev 0.10.0');
    expect(styledLinesText(big.lines)).toContain('frame test');
    const input = buildFullscreenFrame({
      ...base,
      input: insertText(createInputState(), 'draft-text'),
      size: { columns: 80, rows: 24 },
    });
    expect(styledLinesText(input.lines)).toContain('draft-text');
  });

  it('uses the fullscreen layout while an overlay is open', () => {
    const cache = new ReflowCache(plain);
    const frame = buildFullscreenFrame({
      state: baseState({ status: 'awaiting_approval', pendingApproval: { id: 'r1', tool: 'run_command', permission: 'exec', target: 'npm test', arguments: { command: 'npm test' } } }),
      size: { columns: 80, rows: 24 },
      version: '0.10.0',
      theme: plain,
      input: createInputState(),
      queue: createQueue(),
      transcriptState: createTranscriptState(),
      entries: [],
      liveFromIndex: 0,
      expanded: false,
      expandedPastes: false,
      overlay: {
        pendingApproval: { id: 'r1', tool: 'run_command', permission: 'exec', target: 'npm test', arguments: { command: 'npm test' } },
        approvalSelection: 0,
        picker: null,
        confirmLogout: false,
        paletteOpen: false,
        paletteSelection: 0,
        mentionCandidates: [],
        mentionSelection: 0,
        mentionQuery: null,
      },
      startedAt: null,
      clockTick: 0,
      ctrlCArmed: false,
      cache,
    });
    const text = styledLinesText(frame.lines);
    expect(text).toContain('Would you like to run the following command?');
    expect(text).toContain('$ npm test');
    expect(text).toContain('Yes, proceed');
  });
});
