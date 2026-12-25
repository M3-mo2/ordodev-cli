import React from 'react';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { AgentController, AgentState, SessionRecord, TranscriptEntry } from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { App } from '../src/ui/app.js';
import { runInkApp } from '../src/ui/render.js';
import { resolveTheme } from '../src/ui/theme.js';
import { createInputState, insertText } from '../src/ui/inputModel.js';
import { createQueue } from '../src/ui/queue.js';
import { createTranscriptState } from '../src/ui/transcript.js';
import { buildStickyFooter, stripAnsi, type FullscreenOverlayState } from '../src/ui/fullscreen.js';
import { StickyTerminal, resolveStickyFooter } from '../src/ui/stickyFooter.js';
import { createStickyTerminalSession, RESET_SCROLL_REGION } from '../src/ui/terminal.js';
import { displayWidth } from '../src/ui/width.js';
import { styledLinesText } from '../src/ui/entryLines.js';
import { TerminalModel } from './helpers/terminalModel.js';

const plain = resolveTheme({ NO_COLOR: '1' }, false);
const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);
const line = (text: string) => ({ segments: [{ text }] });

function wait(ms = 40): Promise<void> {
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
  interrupted = 0;
  quitCalls = 0;
  newSessions = 0;
  async submit(text: string): Promise<void> {
    this.submitted.push(text);
  }
  approve(): void {}
  interrupt(): void {
    this.interrupted += 1;
  }
  async newSession(): Promise<void> {
    this.newSessions += 1;
    this.setState(baseState({ sessionId: 'sess-new-2', transcript: [] }));
  }
  quit(): void {
    this.quitCalls += 1;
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

class FakeMultiController extends FakeController {
  multiSession = true as const;
  async listSessions(): Promise<[]> {
    return [];
  }
  subscribeSessions(): () => void {
    return () => undefined;
  }
  async attachSession(sessionId: string): Promise<void> {
    this.setState(
      baseState({
        sessionId,
        transcript: [
          { id: 'replay-u', kind: 'user', text: 'replayed user prompt' },
          { id: 'replay-a', kind: 'assistant', text: 'replayed assistant reply' },
        ],
      }),
    );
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

function feed(view: { frames: string[] }, model: TerminalModel, from = 0): number {
  for (let index = from; index < view.frames.length; index += 1) {
    model.write(view.frames[index]!);
  }
  return view.frames.length;
}

function overlayBase(): FullscreenOverlayState {
  return {
    pendingApproval: null,
    approvalSelection: 0,
    picker: null,
    confirmLogout: false,
    paletteOpen: false,
    paletteSelection: 0,
    mentionCandidates: [],
    mentionSelection: 0,
    mentionQuery: null,
  };
}

function footerInput(overrides: Partial<Parameters<typeof buildStickyFooter>[0]> = {}) {
  return {
    state: baseState(),
    columns: 80,
    rows: 24,
    theme: plain,
    input: createInputState(),
    queue: createQueue(),
    overlay: overlayBase(),
    expandedPastes: false,
    startedAt: null,
    clockTick: 0,
    ctrlCArmed: false,
    ...overrides,
  };
}

function renderSticky(
  controller: FakeController,
  options: {
    dispatcher?: FakeDispatcher;
    columns?: number;
    rows?: number;
    animateBanner?: boolean;
    theme?: ReturnType<typeof resolveTheme>;
    onOutcome?: (outcome: unknown) => void;
    size?: { columns: number; rows: number };
  } = {},
) {
  const dispatcher = options.dispatcher ?? new FakeDispatcher();
  const view = render(
    <App
      controller={controller}
      dispatcher={dispatcher}
      version="0.12.0"
      theme={options.theme ?? plain}
      mode="inline"
      sticky
      size={options.size ?? { columns: options.columns ?? 80, rows: options.rows ?? 24 }}
      animateBanner={options.animateBanner ?? false}
      history={createMemoryHistoryStore()}
      onOutcome={options.onOutcome}
    />,
  );
  return { view, dispatcher };
}


afterEach(() => {
  cleanup();
});

describe('sticky footer support detection', () => {
  it('enables on capable TTYs and falls back for dumb/CI/non-TTY/Windows without WT_SESSION', () => {
    expect(resolveStickyFooter({ env: { TERM: 'xterm-256color' }, isTTY: true, platform: 'linux' })).toBe(true);
    expect(resolveStickyFooter({ env: { TERM: 'xterm-256color' }, isTTY: false, platform: 'linux' })).toBe(false);
    expect(resolveStickyFooter({ env: { TERM: 'xterm-256color', CI: '1' }, isTTY: true, platform: 'linux' })).toBe(false);
    expect(resolveStickyFooter({ env: { TERM: 'dumb', CI: '1' }, isTTY: true, platform: 'linux' })).toBe(false);
    expect(resolveStickyFooter({ env: { TERM: 'dumb' }, isTTY: true, platform: 'linux' })).toBe(false);
    expect(resolveStickyFooter({ env: { TERM: 'xterm' }, isTTY: true, platform: 'win32' })).toBe(false);
    expect(
      resolveStickyFooter({ env: { TERM: 'xterm', WT_SESSION: '1' }, isTTY: true, platform: 'win32' }),
    ).toBe(true);
    expect(
      resolveStickyFooter({ env: { TERM: 'xterm-256color', ORDODEV_STICKY: '0' }, isTTY: true, platform: 'linux' }),
    ).toBe(false);
    expect(
      resolveStickyFooter({ env: { TERM: 'xterm-256color', ORDODEV_STICKY: '1' }, isTTY: true, platform: 'linux' }),
    ).toBe(true);
  });
});

describe('StickyTerminal scroll region', () => {
  it('pins footer rows at the bottom while scrollback content scrolls above', () => {
    const model = new TerminalModel({ columns: 80, rows: 24 });
    const terminal = new StickyTerminal({ write: (data) => model.write(data), theme: plain, columns: 80, rows: 24 });
    terminal.enter();
    terminal.paintReserved([line('composer'), line('meta'), line('hint')]);
    expect(terminal.top).toBe(21);
    expect(model.scrollRegionHistory.at(-1)).toEqual({ top: 1, bottom: 21 });
    expect(model.row(21)).toContain('composer');
    expect(model.row(22)).toContain('meta');
    expect(model.row(23)).toContain('hint');
    expect(model.cursorRow).toBe(20);

    terminal.writeScrollback(Array.from({ length: 40 }, (_, index) => line(`scroll-${index}`)));
    expect(model.row(21)).toContain('composer');
    expect(model.row(22)).toContain('meta');
    expect(model.row(23)).toContain('hint');
    expect(model.allText()).toContain('scroll-0');
    expect(model.allText()).toContain('scroll-39');
    expect(model.altScreen).toBe(false);
    expect(model.raw()).not.toContain('\x1b[2J');
    expect(model.raw()).not.toContain('\x1b[3J');
  });

  it('redraws footer changes with relative moves only inside the reserved bottom rows', () => {
    const model = new TerminalModel({ columns: 80, rows: 24 });
    const terminal = new StickyTerminal({ write: (data) => model.write(data), theme: plain, columns: 80, rows: 24 });
    terminal.enter();
    terminal.paintReserved([line('one'), line('two')]);
    terminal.writeScrollback(Array.from({ length: 10 }, (_, index) => line(`line-${index}`)));
    model.writes.length = 0;
    terminal.paintReserved([line('ONE'), line('TWO')]);
    const delta = model.raw();
    expect(delta).toContain('ONE');
    expect(delta).not.toMatch(/\x1b\[\d+;\d+H/);
    expect(delta).toContain('\x1b[1B');
    expect(delta).toContain('\x1b[2A');
    expect(model.row(22)).toContain('ONE');
    expect(model.row(23)).toContain('TWO');
    expect(model.allText()).toContain('line-9');
  });

  it('resets region/cursor/autowrap on restore and suspend, and re-establishes after resume', () => {
    const model = new TerminalModel({ columns: 80, rows: 24 });
    const terminal = new StickyTerminal({ write: (data) => model.write(data), theme: plain, columns: 80, rows: 24 });
    terminal.enter();
    terminal.paintReserved([line('composer'), line('hint')]);
    terminal.writeScrollback([line('hello')]);
    terminal.suspend();
    expect(model.regionTop).toBe(1);
    expect(model.regionBottom).toBe(24);
    expect(model.cursorVisible).toBe(true);
    expect(model.autowrap).toBe(true);
    expect(model.raw()).toContain(RESET_SCROLL_REGION);
    terminal.paintReserved([line('composer'), line('hint')]);
    expect(model.scrollRegionHistory.at(-1)).toEqual({ top: 1, bottom: 22 });
    terminal.restore();
    expect(model.regionTop).toBe(1);
    expect(model.regionBottom).toBe(24);
    expect(model.cursorVisible).toBe(true);
    expect(model.autowrap).toBe(true);
  });

  it('sticky terminal session restores cleanly for signal cleanup', () => {
    const writes: string[] = [];
    const session = createStickyTerminalSession((data) => writes.push(data), true);
    session.enter();
    session.restore();
    const all = writes.join('');
    expect(all).toContain('\x1b[?7l');
    expect(all).toContain('\x1b[?25l');
    expect(all).toContain(RESET_SCROLL_REGION);
    expect(all).toContain('\x1b[?25h');
    expect(all).toContain('\x1b[?7h');
    expect(all).not.toContain('\x1b[?1049h');
  });
});

describe('sticky footer layout clamping', () => {
  it('keeps composer + status inside 80x24 and reports width/height', () => {
    const footer = buildStickyFooter(footerInput());
    const text = styledLinesText(footer.lines);
    expect(text).toContain('What can I do for you?');
    expect(text).toContain('Ordo');
    expect(text).toContain('? for shortcuts');
    expect(footer.height).toBeLessThanOrEqual(23);
    for (const footerLine of footer.lines) {
      expect(displayWidth(styledLinesText([footerLine]))).toBeLessThanOrEqual(80);
    }
  });

  it('hides the shortcut line below 12 rows and keeps the composer visible at H >= 4', () => {
    const short = buildStickyFooter(footerInput({ rows: 10 }));
    const shortText = styledLinesText(short.lines);
    expect(shortText).not.toContain('? for shortcuts');
    expect(shortText).toContain('Ordo');
    expect(shortText).toContain('What can I do for you?');
    expect(short.height).toBeLessThanOrEqual(9);

    const tiny = buildStickyFooter(footerInput({ rows: 4 }));
    const tinyText = styledLinesText(tiny.lines);
    expect(tinyText).toContain('What can I do for you?');
    expect(tinyText).not.toContain('? for shortcuts');
    expect(tiny.height).toBeLessThanOrEqual(3);
    expect(tiny.height).toBeGreaterThan(0);
  });

  it('uses a one-line borderless prompt when W < 30 and clamps the composer to 5 rows', () => {
    const narrow = buildStickyFooter(
      footerInput({ columns: 25, input: insertText(createInputState(), 'hello\nworld') }),
    );
    expect(styledLinesText(narrow.lines)).not.toContain('╭');
    expect(narrow.composerRows).toBe(1);
    expect(styledLinesText(narrow.lines)).toContain('world');

    const many = Array.from({ length: 12 }, (_, index) => `line-${index}`).join('\n');
    const multiline = buildStickyFooter(footerInput({ input: insertText(createInputState(), many) }));
    expect(multiline.composerRows).toBeLessThanOrEqual(5);
    expect(multiline.height).toBeLessThanOrEqual(23);
  });

  it('shows overlays/queue above the composer and still fits the terminal', () => {
    const withApproval = buildStickyFooter(
      footerInput({
        state: baseState({
          status: 'awaiting_approval',
          pendingApproval: {
            id: 'req-1',
            tool: 'run_command',
            permission: 'exec',
            target: 'npm test',
            arguments: { command: 'npm test' },
          },
        }),
        overlay: {
          ...overlayBase(),
          pendingApproval: {
            id: 'req-1',
            tool: 'run_command',
            permission: 'exec',
            target: 'npm test',
            arguments: { command: 'npm test' },
          },
        },
      }),
    );
    const text = styledLinesText(withApproval.lines);
    expect(text).toContain('Would you like to run the following command?');
    expect(text).toContain('What can I do for you?');
    expect(withApproval.height).toBeLessThanOrEqual(23);
  });
});

describe('inline sticky app integration', () => {
  it('prints the large OrdoDev banner and width-correct welcome panel at launch without alt screen', async () => {
    const controller = new FakeController();
    const { view } = renderSticky(controller, { columns: 80, rows: 24 });
    await wait(60);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    feed(view, model);
    expect(model.altScreen).toBe(false);
    expect(model.raw()).not.toContain('\x1b[?1049h');
    const all = model.allText();
    expect(all).toContain('OrdoDev 0.12.0');
    expect(all).toContain('Welcome to OrdoDev');
    expect(all).toContain('What can I do for you?');
    expect(all).toContain('? for shortcuts');

    const rows = model.screen.map((_, index) => model.row(index));
    const welcomeTop = rows.findIndex((row) => row.includes('Welcome to OrdoDev') && row.includes('╭'));
    const welcomeBottom = rows.findIndex(
      (row, index) => index > welcomeTop && row.trimEnd().endsWith('╯'),
    );
    const composerTop = rows.findIndex(
      (row, index) => index > welcomeBottom && /^[─-]{8,}$/.test(row.trim()),
    );
    expect(welcomeTop).toBeGreaterThanOrEqual(0);
    expect(welcomeBottom).toBeGreaterThan(welcomeTop);
    expect(composerTop).toBeGreaterThan(welcomeBottom);
    const welcomeWidth = displayWidth(rows[welcomeTop]!.trimEnd());
    const composerWidth = displayWidth(rows[composerTop]!.trimEnd());
    expect(welcomeWidth).toBe(composerWidth);
    for (let index = welcomeTop; index <= welcomeBottom; index += 1) {
      expect(rows[index]!.trimEnd().endsWith('│') || rows[index]!.trimEnd().endsWith('╮') || rows[index]!.trimEnd().endsWith('╯')).toBe(true);
      expect(displayWidth(rows[index]!.trimEnd())).toBe(welcomeWidth);
    }
    expect(model.scrollRegionHistory.at(-1)).toEqual({ top: 1, bottom: 19 });
    expect(model.row(23)).toContain('? for shortcuts');
    view.unmount();
  });

  it('animates the banner in colour TTYs then settles to a static banner without alt screen', async () => {
    const controller = new FakeController();
    const { view } = renderSticky(controller, { columns: 80, rows: 24, animateBanner: true, theme: vivid });
    await wait(40);
    const early = new TerminalModel({ columns: 80, rows: 24 });
    feed(view, early);
    expect(early.altScreen).toBe(false);
    expect(early.allText()).not.toContain('OrdoDev 0.12.0');
    const started = Date.now();
    while (!stripAnsi(view.frames.join('')).includes('OrdoDev 0.12.0') && Date.now() - started < 2000) {
      await wait(40);
    }
    const settled = new TerminalModel({ columns: 80, rows: 24 });
    feed(view, settled);
    expect(settled.altScreen).toBe(false);
    expect(settled.allText()).toContain('OrdoDev 0.12.0');
    expect(settled.allText()).toContain('Welcome to OrdoDev');
    expect(settled.allText().split('OrdoDev 0.12.0').length - 1).toBe(1);
    expect(settled.allText().split('╭─ Welcome to OrdoDev').length - 1).toBe(1);
    view.unmount();
  });

  it('keeps footer rows pinned while N transcript lines are emitted above and typing does not redraw transcript', async () => {
    const controller = new FakeController();
    const entries: TranscriptEntry[] = Array.from({ length: 30 }, (_, index) => ({
      id: `e${index}`,
      kind: index % 2 === 0 ? 'user' : 'assistant',
      text: `entry-${index} content`,
    }));
    controller.setState(baseState({ transcript: entries }));
    const { view } = renderSticky(controller);
    await wait(80);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let next = feed(view, model);
    expect(model.allText()).toContain('entry-0');
    expect(model.allText()).toContain('entry-29');
    expect(model.row(23)).toContain('? for shortcuts');
    expect(model.row(22)).toContain('Ordo');
    expect(model.scrollRegionHistory.at(-1)).toEqual({ top: 1, bottom: 19 });
    const regionBefore = model.scrollRegionHistory.length;

    // Streaming does not rewrite the transcript; typing only repaints the footer.
    view.stdin.write('draft');
    await wait(50);
    const beforeTypingFrames = view.frames.length;
    next = feed(view, model, next);
    const typingDelta = view.frames.slice(beforeTypingFrames).join('');
    expect(typingDelta).not.toContain('entry-0 content');
    expect(typingDelta).not.toContain('entry-29 content');
    expect(model.allText()).toContain('draft');

    controller.setState({
      status: 'streaming',
      transcript: [...entries, { id: 'stream-a', kind: 'assistant', text: 'live answer chunk' }],
    });
    await wait(60);
    next = feed(view, model, next);
    expect(model.allText()).toContain('live answer chunk');
    expect(model.row(23)).toContain('esc to interrupt');
    controller.setState({
      status: 'idle',
      transcript: [...entries, { id: 'stream-a', kind: 'assistant', text: 'live answer chunk' }],
    });
    await wait(60);
    feed(view, model, next);
    expect(model.allText()).toContain('live answer chunk');
    expect(model.row(23)).toContain('? for shortcuts');
    expect(model.scrollRegionHistory.length).toBeGreaterThanOrEqual(regionBefore);
    view.unmount();
  });

  it('clears screen and scrollback and reprints the banner on /new', async () => {
    const controller = new FakeController();
    controller.setState(
      baseState({ transcript: [{ id: 'u1', kind: 'user', text: 'old conversation text' }] }),
    );
    const dispatcher = new FakeDispatcher();
    const { view } = renderSticky(controller, { dispatcher });
    await wait(80);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let next = feed(view, model);
    expect(model.allText()).toContain('old conversation text');
    dispatcher.result = { lines: [], effect: { type: 'new' } };
    view.stdin.write('/new');
    await wait(40);
    view.stdin.write('\r');
    await wait(100);
    next = feed(view, model, next);
    expect(controller.state.sessionId).toBe('sess-new-2');
    expect(model.sawClearScreen).toBe(true);
    expect(model.sawClearScrollback).toBe(true);
    expect(model.allText()).not.toContain('old conversation text');
    expect(model.allText()).toContain('Welcome to OrdoDev');
    expect(model.row(23)).toContain('? for shortcuts');
    view.unmount();
  });

  it('replays attached session transcript into scrollback after clearing', async () => {
    const controller = new FakeMultiController();
    controller.setState(
      baseState({ transcript: [{ id: 'old', kind: 'user', text: 'old session text' }] }),
    );
    const dispatcher = new FakeDispatcher();
    const { view } = renderSticky(controller, { dispatcher });
    await wait(80);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let next = feed(view, model);
    expect(model.allText()).toContain('old session text');
    dispatcher.result = { lines: [], effect: { type: 'attach', sessionId: 'sess-other' } };
    view.stdin.write('/resume sess-other');
    await wait(40);
    view.stdin.write('\r');
    await wait(120);
    feed(view, model, next);
    expect(model.allText()).toContain('replayed user prompt');
    expect(model.allText()).toContain('replayed assistant reply');
    expect(model.allText()).not.toContain('old session text');
    expect(model.altScreen).toBe(false);
    view.unmount();
  });

  it('recomputes the scroll region on resize without duplicating transcript lines', async () => {
    const controller = new FakeController();
    controller.setState(
      baseState({
        transcript: [{ id: 'u1', kind: 'user', text: 'resize transcript line' }],
      }),
    );
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.12.0"
        theme={plain}
        mode="inline"
        sticky
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(80);
    const model = new TerminalModel({ columns: 100, rows: 24 });
    let next = feed(view, model);
    expect(model.allText()).toContain('resize transcript line');

    Object.defineProperty(view.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(view.stdout, 'rows', { value: 24, configurable: true });
    model.resize(80, 24);
    view.stdout.emit('resize');
    await wait(80);
    next = feed(view, model, next);
    expect(model.scrollRegionHistory.at(-1)).toEqual({ top: 1, bottom: 19 });
    expect(model.row(23)).toContain('? for shortcuts');
    expect(model.allText().split('resize transcript line').length - 1).toBe(1);

    Object.defineProperty(view.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(view.stdout, 'rows', { value: 16, configurable: true });
    model.resize(80, 16);
    view.stdout.emit('resize');
    await wait(80);
    next = feed(view, model, next);
    expect(model.scrollRegionHistory.at(-1)).toEqual({ top: 1, bottom: 11 });
    expect(model.row(15)).toContain('? for shortcuts');
    expect(model.row(12)).toContain('What can I do for you');
    expect(model.allText().split('resize transcript line').length - 1).toBe(1);

    Object.defineProperty(view.stdout, 'columns', { value: 40, configurable: true });
    Object.defineProperty(view.stdout, 'rows', { value: 16, configurable: true });
    model.resize(40, 16);
    view.stdout.emit('resize');
    await wait(80);
    next = feed(view, model, next);
    expect(model.scrollRegionHistory.at(-1)!.bottom).toBe(11);
    expect(model.row(15)).toContain('? shortcuts');
    expect(model.row(12)).toContain('What can I do for you');
    expect(model.allText().split('resize transcript line').length - 1).toBe(1);
    view.unmount();
  });

  it('falls back to normal inline output when sticky is disabled', async () => {
    const controller = new FakeController();
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.12.0"
        theme={plain}
        mode="inline"
        sticky={false}
        size={{ columns: 80, rows: 24 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(50);
    const raw = view.frames.join('');
    expect(raw).not.toContain('\x1b[?1049h');
    expect(raw).not.toMatch(/\x1b\[1;\d+r/);
    expect(raw).toContain('OrdoDev 0.12.0');
    expect(raw).toContain('What can I do for you?');
    view.unmount();
  });

  it('handles narrow and small terminals without crashing or losing the composer', async () => {
    for (const [columns, rows] of [
      [80, 4],
      [80, 8],
      [24, 24],
    ] as Array<[number, number]>) {
      const controller = new FakeController();
      const { view } = renderSticky(controller, { columns, rows });
      await wait(50);
      const model = new TerminalModel({ columns, rows });
      feed(view, model);
      expect(() => view.unmount()).not.toThrow();
      expect(model.altScreen).toBe(false);
      expect(model.allText()).toMatch(/What can I do|› /);
      if (rows < 8 || columns < 24) {
        expect(model.raw()).not.toMatch(/\x1b\[1;\d+r/);
      } else {
        expect(model.raw()).toMatch(/\x1b\[1;\d+r/);
        const regionTop = model.scrollRegionHistory.at(-1)!.bottom;
        const footerText = Array.from({ length: rows - regionTop }, (_, offset) =>
          model.row(regionTop + offset),
        ).join('\n');
        expect(footerText).toMatch(/What can I do|› /);
      }
      if (rows < 12) expect(model.text()).not.toContain('? for shortcuts');
    }
  });
});

describe('Ctrl+C and suspend semantics in sticky mode', () => {
  it('quits cleanly when idle and resets the scroll region', async () => {
    const controller = new FakeController();
    let outcome: unknown = null;
    const { view } = renderSticky(controller, { onOutcome: (next) => (outcome = next) });
    await wait(60);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let next = feed(view, model);
    view.stdin.write('\x03');
    await wait(80);
    next = feed(view, model, next);
    expect(controller.quitCalls).toBe(1);
    expect(outcome).toEqual({ type: 'quit' });
    expect(model.regionTop).toBe(1);
    expect(model.regionBottom).toBe(24);
    expect(model.cursorVisible).toBe(true);
    expect(model.autowrap).toBe(true);
    expect(model.raw()).toContain(RESET_SCROLL_REGION);
    expect(model.altScreen).toBe(false);
  });

  it('first Ctrl+C while running cancels the turn, second within 1.5s exits', async () => {
    const controller = new FakeController();
    controller.setState({ status: 'streaming' });
    const { view } = renderSticky(controller);
    await wait(60);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let next = feed(view, model);
    view.stdin.write('\x03');
    await wait(50);
    next = feed(view, model, next);
    expect(controller.interrupted).toBe(1);
    expect(controller.quitCalls).toBe(0);
    expect(model.allText()).toContain('Ctrl+C cancels turn');
    view.stdin.write('\x03');
    await wait(80);
    feed(view, model, next);
    expect(controller.quitCalls).toBe(1);
    expect(model.regionTop).toBe(1);
    expect(model.cursorVisible).toBe(true);
  });

  it('resets the scroll region and cursor on Ctrl+Z suspend', async () => {
    const controller = new FakeController();
    const { view } = renderSticky(controller);
    await wait(60);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let next = feed(view, model);
    expect(model.regionTop).toBe(1);
    expect(model.regionBottom).toBe(19);
    view.stdin.write('\x1a');
    await wait(50);
    next = feed(view, model, next);
    expect(model.regionTop).toBe(1);
    expect(model.regionBottom).toBe(24);
    expect(model.cursorVisible).toBe(true);
    expect(model.autowrap).toBe(true);
    expect(controller.quitCalls).toBe(0);
    view.unmount();
  });
});

describe('render entry signal cleanup', () => {
  class FakeStdout extends EventEmitter {
    chunks: string[] = [];
    isTTY = true;
    _columns: number;
    _rows: number;
    constructor(columns: number, rows: number) {
      super();
      this._columns = columns;
      this._rows = rows;
    }
    get columns(): number {
      return this._columns;
    }
    set columns(value: number) {
      this._columns = value;
    }
    get rows(): number {
      return this._rows;
    }
    set rows(value: number) {
      this._rows = value;
    }
    write = (data: string | Uint8Array): boolean => {
      this.chunks.push(typeof data === 'string' ? data : Buffer.from(data).toString('utf8'));
      return true;
    };
    raw(): string {
      return this.chunks.join('');
    }
  }

  class FakeStdin extends EventEmitter {
    isTTY = true;
    data: string | null = null;
    setEncoding(): void {}
    setRawMode(): void {}
    resume(): void {}
    pause(): void {}
    ref(): void {}
    unref(): void {}
    read = (): string | null => {
      const value = this.data;
      this.data = null;
      return value;
    };
  }

  it('resets the scroll region, cursor and autowrap on SIGINT without alt screen', async () => {
    const controller = new FakeController();
    const stdout = new FakeStdout(80, 24);
    const stdin = new FakeStdin();
    const promise = runInkApp(controller, {
      version: '0.12.0',
      dispatcher: new FakeDispatcher(),
      history: createMemoryHistoryStore(),
      env: { TERM: 'xterm-256color', ORDODEV_STICKY: '1' },
      stdout: stdout as unknown as NodeJS.WriteStream,
      stdin: stdin as unknown as NodeJS.ReadStream,
    });
    await wait(100);
    expect(stdout.raw()).toMatch(/\x1b\[1;\d+r/);
    expect(stdout.raw()).not.toContain('\x1b[?1049h');

    process.emit('SIGINT');
    const outcome = await Promise.race([promise, wait(800).then(() => null)]);
    expect(outcome).toEqual({ type: 'quit' });
    expect(controller.quitCalls).toBe(1);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    for (const chunk of stdout.chunks) model.write(chunk);
    expect(model.regionTop).toBe(1);
    expect(model.regionBottom).toBe(24);
    expect(model.cursorVisible).toBe(true);
    expect(model.autowrap).toBe(true);
    expect(model.altScreen).toBe(false);
    expect(stdout.raw()).toContain(RESET_SCROLL_REGION);
    expect(stdout.raw()).toContain('Goodbye.');
  });
});
