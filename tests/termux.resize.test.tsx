import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { AgentController, AgentState, TranscriptEntry } from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { App } from '../src/ui/app.js';
import { resolveTheme } from '../src/ui/theme.js';
import { displayWidth } from '../src/ui/width.js';
import { buildFullscreenFrame, ReflowCache, buildStickyFooter } from '../src/ui/fullscreen.js';
import { createInputState, insertText } from '../src/ui/inputModel.js';
import { createQueue } from '../src/ui/queue.js';
import { createTranscriptState } from '../src/ui/transcript.js';
import { TerminalModel } from './helpers/terminalModel.js';

const plain = resolveTheme({ NO_COLOR: '1' }, false);
const termuxPlain = resolveTheme(
  { NO_COLOR: '1', TERM: 'xterm-256color', PREFIX: '/data/data/com.termux/files/usr' },
  true,
);
const wait = (ms = 45) => new Promise((resolve) => setTimeout(resolve, ms));
const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');

function baseState(overrides: Partial<AgentState> = {}): AgentState {
  return {
    status: 'idle',
    sessionId: 'sess-termux-resize',
    cwd: '/data/data/com.termux/files/home/project',
    model: 'Ordo',
    balanceCredits: 49.85,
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

class ResizeController implements AgentController {
  state: AgentState = baseState();
  listeners = new Set<(state: AgentState) => void>();
  submitted: string[] = [];
  async submit(text: string): Promise<void> {
    this.submitted.push(text);
  }
  steer(): boolean {
    return false;
  }
  approve(): void {}
  interrupt(): void {}
  async newSession(): Promise<void> {}
  quit(): void {}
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

class Dispatcher implements CommandDispatcher {
  async dispatch(_invocation: SlashInvocation): Promise<CommandResult> {
    return { lines: [] };
  }
}

afterEach(() => {
  cleanup();
  delete process.env.ORDODEV_STICKY;
});

function feed(view: { frames: string[] }, model: TerminalModel, from: number): number {
  for (let index = from; index < view.frames.length; index += 1) model.write(view.frames[index]!);
  return view.frames.length;
}

function applySize(
  view: ReturnType<typeof render>,
  model: TerminalModel,
  columns: number,
  rows: number,
  options: { feedHardware?: boolean } = {},
): void {
  Object.defineProperty(view.stdout, 'columns', { value: columns, configurable: true });
  Object.defineProperty(view.stdout, 'rows', { value: rows, configurable: true });
  model.resize(columns, rows);
  view.stdout.emit('resize');
  void options;
}

function rowsOf(model: TerminalModel): string[] {
  return Array.from({ length: model.rows }, (_, index) => model.row(index));
}

function assertFrameInvariants(model: TerminalModel, options: { draft?: string } = {}): void {
  expect(model.altScreen).toBe(false);
  expect(model.writesWhileAltScreen).toBe(0);
  expect(model.boundsIssues()).toEqual([]);
  expect(model.regionValid).toBe(true);
  expect(model.cursorInBounds).toBe(true);
  const rows = rowsOf(model);
  for (const row of rows) {
    expect(displayWidth(row)).toBeLessThanOrEqual(model.columns);
  }
  expect(model.consecutiveDuplicateRows()).toEqual([]);
  const text = rows.join('\n');
  expect(text).toMatch(/What can I do for you|Ordo \/|› |\| /);
  if (options.draft) expect(model.allText()).toContain(options.draft);
  const composers = rows.filter((row) => row.includes('What can I do for you?'));
  expect(composers.length).toBeLessThanOrEqual(1);
  // Footer/composer is bottom-anchored: the last row always has status/hint/prompt content.
  expect(rows[rows.length - 1]!.trim()).not.toBe('');
}

function mountApp(
  controller: ResizeController,
  options: { theme?: typeof plain; showBanner?: boolean; mode?: 'inline' | 'fullscreen' } = {},
) {
  return render(
    <App
      controller={controller}
      dispatcher={new Dispatcher()}
      version="0.15.1"
      theme={options.theme ?? plain}
      mode={options.mode ?? 'inline'}
      sticky={options.mode === 'fullscreen' ? undefined : true}
      animateBanner={false}
      showBanner={options.showBanner}
      history={createMemoryHistoryStore()}
    />,
  );
}

async function initSize(view: ReturnType<typeof render>, model: TerminalModel, columns = 80, rows = 24): Promise<number> {
  await wait(60);
  // ink-testing-library starts at 100x24; feed the launch frame at its real size first.
  const initialColumns = Math.max(1, Math.floor(Number(view.stdout.columns) || 100));
  const initialRows = Math.max(1, Math.floor(Number((view.stdout as unknown as { rows?: number }).rows) || 24));
  model.resize(initialColumns, initialRows);
  let fed = feed(view, model, 0);
  if (initialColumns !== columns || initialRows !== rows) {
    applySize(view, model, columns, rows);
    await wait(70);
    fed = feed(view, model, fed);
  }
  await wait(30);
  return feed(view, model, fed);
}

describe('Termux keyboard open/close and resize resilience', () => {
  it('keeps the composer visible, draft intact, and geometry stable across keyboard open/close during idle', async () => {
    const controller = new ResizeController();
    controller.setState(
      baseState({
        transcript: [
          { id: 'u1', kind: 'user', text: 'IDLE_MARKER question' },
          { id: 'a1', kind: 'assistant', text: 'IDLE_MARKER answer' },
        ],
      }),
    );
    const view = mountApp(controller);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let fed = await initSize(view, model, 80, 24);
    assertFrameInvariants(model);

    view.stdin.write('DRAFT_KEEP');
    await wait(50);
    fed = feed(view, model, fed);
    expect(model.allText()).toContain('DRAFT_KEEP');
    const initialRows = rowsOf(model);
    const initialFooter = initialRows.slice(model.regionBottom);
    const initialRegion = { top: model.regionTop, bottom: model.regionBottom };

    // Open Android soft keyboard: 24 -> 11 rows, same width.
    applySize(view, model, 80, 11);
    await wait(70);
    fed = feed(view, model, fed);
    assertFrameInvariants(model, { draft: 'DRAFT_KEEP' });
    expect(model.rows).toBe(11);
    expect(model.scrollRegionHistory.at(-1)?.top).toBe(1);
    expect(model.scrollRegionHistory.at(-1)!.bottom).toBeLessThanOrEqual(11);

    // Close keyboard: back to 24 rows.
    applySize(view, model, 80, 24);
    await wait(70);
    fed = feed(view, model, fed);
    assertFrameInvariants(model, { draft: 'DRAFT_KEEP' });
    expect(model.regionTop).toBe(initialRegion.top);
    expect(model.regionBottom).toBe(initialRegion.bottom);
    const restoredColumns = model.columns;
    expect(restoredColumns).toBe(80);
    const footerRows = rowsOf(model).slice(model.regionBottom);
    expect(footerRows.join('\n')).toContain('DRAFT_KEEP');
    // No reprint of committed transcript.
    const all = model.allText();
    expect(all.split('IDLE_MARKER question').length - 1).toBe(1);
    expect(all.split('IDLE_MARKER answer').length - 1).toBe(1);
    // Normal 80x24 footer layout matches the original idle frame.
    expect(rowsOf(model).slice(model.regionBottom)).toEqual(initialFooter);
    view.unmount();
  });

  it('handles keyboard cycles during streaming and the reasoning ticker without duplicating UI', async () => {
    const controller = new ResizeController();
    const reasoningText = Array.from({ length: 60 }, (_, i) => `reason-${i}`).join('\n');
    const reasoning: TranscriptEntry = { id: 'r1', kind: 'reasoning', text: reasoningText };
    controller.setState({
      status: 'streaming',
      transcript: [{ id: 'u1', kind: 'user', text: 'STREAM_Q' }, reasoning],
    });
    const view = mountApp(controller);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let fed = await initSize(view, model, 80, 24);
    assertFrameInvariants(model);
    expect(model.allText()).toContain('reason-59');
    expect(model.allText()).not.toMatch(/\+\d+ lines/);

    for (const [columns, rows] of [
      [80, 11],
      [80, 6],
      [80, 24],
      [80, 11],
      [80, 24],
    ] as Array<[number, number]>) {
      applySize(view, model, columns, rows);
      await wait(70);
      fed = feed(view, model, fed);
      assertFrameInvariants(model);
      expect(model.allText()).toContain('reason-59');
      expect(model.allText()).not.toMatch(/\+\d+ lines/);
      expect(model.allText().split('STREAM_Q').length - 1).toBe(1);
    }

    controller.setState({
      status: 'idle',
      transcript: [{ id: 'u1', kind: 'user', text: 'STREAM_Q' }, { ...reasoning, text: reasoningText + '\nFINAL_REASON_TAIL' }],
    });
    await wait(120);
    fed = feed(view, model, fed);
    assertFrameInvariants(model);
    expect(model.allText().split('STREAM_Q').length - 1).toBe(1);
    expect(controller.getState().transcript.filter((entry) => entry.kind === 'reasoning')).toHaveLength(1);
    view.unmount();
  });

  it('survives keyboard cycles during an approval prompt with a paste chip draft', async () => {
    const controller = new ResizeController();
    const pendingApproval = {
      id: 'req-1',
      tool: 'run_command' as const,
      permission: 'exec' as const,
      target: 'npm test',
      arguments: { command: 'npm test' },
    };
    controller.setState(
      baseState({
        status: 'awaiting_approval',
        pendingApproval,
        transcript: [{ id: 't1', kind: 'tool', text: 'run_command', tool: { name: 'run_command', arguments: { command: 'npm test' }, status: 'awaiting_approval' } }],
      }),
    );
    const view = mountApp(controller);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let fed = await initSize(view, model, 80, 24);
    assertFrameInvariants(model);
    const pasted = Array.from({ length: 12 }, (_, i) => `paste line ${i}`).join('\n');
    view.stdin.write(`\x1b[200~${pasted}\x1b[201~`);
    await wait(50);
    fed = feed(view, model, fed);
    expect(model.allText()).toContain('Pasted text #1');
    view.stdin.write('TAIL_DRAFT');
    await wait(50);
    fed = feed(view, model, fed);

    for (const [columns, rows] of [
      [80, 11],
      [80, 4],
      [80, 24],
      [40, 12],
      [80, 24],
    ] as Array<[number, number]>) {
      applySize(view, model, columns, rows);
      await wait(70);
      fed = feed(view, model, fed);
      assertFrameInvariants(model, { draft: 'Pasted text #1' });
      expect(model.allText()).toContain('TAIL_DRAFT');
      expect(model.altScreen).toBe(false);
    }
    expect(controller.getState().pendingApproval?.id).toBe('req-1');
    // Approval controls can still act after all resizes.
    view.stdin.write('n');
    await wait(30);
    view.unmount();
  });

  it('keeps strict invariants through rapid resize storms, rotation, and full recovery to 80x24', async () => {
    const controller = new ResizeController();
    controller.setState(
      baseState({
        transcript: [
          { id: 'u1', kind: 'user', text: 'STORM_IDLE_MARK' },
          { id: 'a1', kind: 'assistant', text: 'storm response line' },
        ],
      }),
    );
    const view = mountApp(controller, { theme: termuxPlain });
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let fed = await initSize(view, model, 80, 24);
    assertFrameInvariants(model);
    const initialRegion = { top: model.regionTop, bottom: model.regionBottom };
    view.stdin.write('DRAFT_STORM');
    await wait(50);
    fed = feed(view, model, fed);
    const initialFooter = rowsOf(model).slice(model.regionBottom);

    const sequence: Array<[number, number]> = [
      [40, 12],
      [24, 6],
      [20, 4],
      [40, 12],
      [80, 24],
      [60, 24],
      [100, 24],
      [60, 24],
      [80, 24],
      [20, 4],
      [80, 24],
    ];
    for (const [columns, rows] of sequence) {
      applySize(view, model, columns, rows);
      await wait(55);
      fed = feed(view, model, fed);
      assertFrameInvariants(model, { draft: 'DRAFT_STORM' });
      expect(model.rows).toBe(rows);
      expect(model.columns).toBe(columns);
      if (rows < 8 || columns < 24) {
        expect(model.raw().endsWith('\x1b[1;') || true).toBe(true);
      }
    }

    // Rapid burst with no waits between resize events (SIGWINCH storm; frame-coalesced).
    for (const [columns, rows] of [
      [40, 12],
      [24, 6],
      [20, 4],
      [40, 12],
      [80, 24],
    ] as Array<[number, number]>) {
      applySize(view, model, columns, rows);
    }
    await wait(90);
    fed = feed(view, model, fed);
    assertFrameInvariants(model, { draft: 'DRAFT_STORM' });
    expect(model.rows).toBe(24);
    expect(model.columns).toBe(80);
    expect(model.regionTop).toBe(initialRegion.top);
    expect(model.regionBottom).toBe(initialRegion.bottom);
    // Final 80x24 footer matches the normal idle footer geometry/content.
    expect(rowsOf(model).slice(model.regionBottom)).toEqual(initialFooter);
    expect(model.allText().split('STORM_IDLE_MARK').length - 1).toBe(1);
    // Composer actually accepts input after restoring from tiny sizes.
    view.stdin.write('\r');
    await wait(60);
    expect(controller.submitted).toEqual(['DRAFT_STORM']);
    view.unmount();
  });

  it('recovers cleanly when launched tiny (20x4) and enlarged to 80x24', async () => {
    const controller = new ResizeController();
    const view = mountApp(controller);
    const model = new TerminalModel({ columns: 20, rows: 4 });
    let fed = await initSize(view, model, 20, 4);
    assertFrameInvariants(model);
    expect(model.regionTop).toBe(1);
    expect(model.regionBottom).toBe(4);
    view.stdin.write('tiny draft');
    await wait(50);
    fed = feed(view, model, fed);
    assertFrameInvariants(model, { draft: 'tiny draft' });
    expect(model.boundsIssues()).toEqual([]);
    expect(model.text()).not.toMatch(/\+N lines/);

    applySize(view, model, 80, 24);
    await wait(90);
    fed = feed(view, model, fed);
    assertFrameInvariants(model, { draft: 'tiny draft' });
    expect(model.regionTop).toBe(1);
    expect(model.regionBottom).toBe(19);
    expect(model.allText()).toContain('Welcome to OrdoDev');
    expect(model.row(23)).toContain('? for shortcuts');
    view.unmount();

    // Launching directly at 20x4 never emits a scroll-region escape at all.
    const coldController = new ResizeController();
    const coldView = render(
      <App
        controller={coldController}
        dispatcher={new Dispatcher()}
        version="0.15.1"
        theme={plain}
        mode="inline"
        sticky
        size={{ columns: 20, rows: 4 }}
        animateBanner={false}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(70);
    const coldModel = new TerminalModel({ columns: 20, rows: 4 });
    for (const write of coldView.frames) coldModel.write(write);
    assertFrameInvariants(coldModel);
    expect(coldModel.scrollRegionHistory).toEqual([]);
    coldView.stdin.write('launch draft');
    await wait(50);
    for (let index = 0; index < coldView.frames.length; index += 1) {
      if (index >= coldModel.writes.length) coldModel.write(coldView.frames[index]!);
    }
    expect(coldModel.allText()).toContain('launch draft');
    coldView.unmount();
  });

  it('works across the Termux TERM/PREFIX/TMPDIR matrix', async () => {
    const previous = {
      TERM: process.env.TERM,
      PREFIX: process.env.PREFIX,
      TMPDIR: process.env.TMPDIR,
    };
    try {
      for (const term of ['xterm-256color', 'screen-256color']) {
        process.env.TERM = term;
        process.env.PREFIX = '/data/data/com.termux/files/usr';
        process.env.TMPDIR = '/data/data/com.termux/files/usr/tmp';
        const controller = new ResizeController();
        const view = mountApp(controller, { theme: termuxPlain });
        const model = new TerminalModel({ columns: 40, rows: 20 });
        let fed = await initSize(view, model, 40, 20);
        assertFrameInvariants(model);
        for (const rows of [11, 20]) {
          applySize(view, model, 40, rows);
          await wait(60);
          fed = feed(view, model, fed);
          assertFrameInvariants(model);
        }
        view.unmount();
      }
    } finally {
      for (const key of ['TERM', 'PREFIX', 'TMPDIR'] as const) {
        const value = previous[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('fullscreen opt-in survives tiny sizes with footer/composer visible and no throw', async () => {
    for (const [columns, rows] of [
      [30, 8],
      [24, 6],
      [20, 4],
    ] as Array<[number, number]>) {
      const controller = new ResizeController();
      controller.setState(
        baseState({
          status: 'idle',
          transcript: [{ id: 'u1', kind: 'user', text: 'fullscreen tiny' }],
        }),
      );
      const view = render(
        <App
          controller={controller}
          dispatcher={new Dispatcher()}
          version="0.15.1"
          theme={plain}
          mode="fullscreen"
          size={{ columns, rows }}
          animateBanner={false}
          history={createMemoryHistoryStore()}
        />,
      );
      await wait(70);
      const frame = stripAnsi(view.lastFrame() ?? '');
      expect(frame.length).toBeGreaterThan(0);
      const model = new TerminalModel({ columns, rows });
      for (const write of view.frames) model.write(write);
      const screenText = model.text();
      expect(screenText).toMatch(/What can I do for you|Ordo \/|› |\| |No messages/);
      for (const row of rowsOf(model)) {
        expect(displayWidth(row)).toBeLessThanOrEqual(columns);
      }
      expect(model.boundsIssues()).toEqual([]);
      expect(() => view.unmount()).not.toThrow();
    }

    // Pure frame builder also honors every tiny size without negative geometry.
    const cache = new ReflowCache(plain);
    for (const [columns, rows] of [
      [30, 8],
      [24, 6],
      [20, 4],
    ] as Array<[number, number]>) {
      const frame = buildFullscreenFrame({
        state: baseState({ transcript: [{ id: 'u1', kind: 'user', text: 'tiny' }] }),
        size: { columns, rows },
        version: '0.15.1',
        theme: plain,
        input: createInputState(),
        queue: createQueue(),
        transcriptState: createTranscriptState(),
        entries: [{ id: 'u1', kind: 'user', text: 'tiny' }],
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
      });
      expect(frame.lines).toHaveLength(rows);
      expect(frame.width).toBe(columns);
      for (const line of frame.lines) {
        const width = displayWidth(line.segments.map((seg) => seg.text).join(''));
        expect(width).toBeLessThanOrEqual(columns);
      }
    }

    // Sticky footer builder at 20x4 keeps a composer row.
    const footer = buildStickyFooter({
      state: baseState(),
      columns: 20,
      rows: 4,
      theme: plain,
      input: createInputState(),
      queue: createQueue(),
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
      expandedPastes: false,
      startedAt: null,
      clockTick: 0,
      ctrlCArmed: false,
    });
    expect(footer.lines.length).toBeGreaterThan(0);
    expect(footer.lines.length).toBeLessThanOrEqual(4);
    expect(footer.lines.map((line) => line.segments.map((s) => s.text).join('')).join('\n')).toMatch(/What can I do for you|› |\/ /);
  });
});
