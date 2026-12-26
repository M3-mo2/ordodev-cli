import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { AgentController, AgentState, SessionRecord, SessionSummary, TranscriptEntry } from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { App } from '../src/ui/app.js';
import { resolveTheme } from '../src/ui/theme.js';
import { createInputState } from '../src/ui/inputModel.js';
import { createTranscriptState } from '../src/ui/transcript.js';
import { createQueue } from '../src/ui/queue.js';
import {
  ReflowCache,
  buildFullscreenFrame,
  renderFrameRows,
  stripAnsi,
} from '../src/ui/fullscreen.js';
import { renderEntryLines, styledLineText, styledLinesText } from '../src/ui/entryLines.js';
import { displayWidth } from '../src/ui/width.js';
import type { LiveSessionSummary } from '../src/daemon/protocol.js';

const plain = resolveTheme({ NO_COLOR: '1' }, true);
const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);

function wait(ms = 30): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitUntil timed out');
    await wait(10);
  }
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

function frameInput(
  overrides: Partial<Parameters<typeof buildFullscreenFrame>[0]> = {},
): Parameters<typeof buildFullscreenFrame>[0] {
  const state = overrides.state ?? baseState();
  const entries = overrides.entries ?? state.transcript;
  return {
    state,
    size: { columns: 80, rows: 24 },
    version: '0.11.1',
    theme: plain,
    input: createInputState(),
    queue: createQueue(),
    transcriptState: createTranscriptState(),
    entries,
    liveFromIndex: entries.length,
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
    cache: new ReflowCache(overrides.theme ?? plain),
    ...overrides,
  };
}

function plainRows(lines: readonly { segments: Array<{ text: string }> }[]): string[] {
  return lines.map((line) => stripAnsi(styledLineText(line)));
}

interface AnsiCell {
  char: string;
  fg: string;
  bg: string;
  bold: boolean;
  inverse: boolean;
}

function parseAnsiCells(row: string): AnsiCell[] {
  let fg = '';
  let bg = '';
  let bold = false;
  let inverse = false;
  const cells: AnsiCell[] = [];
  let index = 0;
  while (index < row.length) {
    if (row[index] === '\x1b') {
      const match = /^\x1b\[([0-9;]*)m/.exec(row.slice(index));
      if (match) {
        const codes = match[1] === '' ? ['0'] : match[1]!.split(';');
        for (let i = 0; i < codes.length; i += 1) {
          const code = codes[i]!;
          if (code === '0') {
            fg = '';
            bg = '';
            bold = false;
            inverse = false;
          } else if (code === '1') bold = true;
          else if (code === '7') inverse = true;
          else if (code === '22') bold = false;
          else if (code === '27') inverse = false;
          else if (code === '38' || code === '48') {
            const isBg = code === '48';
            if (codes[i + 1] === '2') {
              const value = `${code};2;${codes[i + 2]};${codes[i + 3]};${codes[i + 4]}`;
              if (isBg) bg = value;
              else fg = value;
              i += 4;
            } else if (codes[i + 1] === '5') {
              const value = `${codes[i]};${codes[i + 2]}`;
              if (isBg) bg = value;
              else fg = value;
              i += 2;
            }
          } else if (Number(code) >= 40 && Number(code) <= 47) {
            bg = code;
          } else if (Number(code) >= 100 && Number(code) <= 107) {
            bg = code;
          } else if (Number(code) >= 30 && Number(code) <= 37) {
            fg = code;
          } else if (Number(code) >= 90 && Number(code) <= 97) {
            fg = code;
          }
        }
        index += match[0].length;
        continue;
      }
    }
    cells.push({ char: row[index]!, fg, bg, bold, inverse });
    index += 1;
  }
  return cells;
}

function accentAnsi(theme: ReturnType<typeof resolveTheme>, role: 'accent' | 'user'): string {
  const hex = theme.roles[role];
  if (!hex.startsWith('#')) return hex;
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  return `38;2;${r};${g};${b}`;
}

class FakeController implements AgentController {
  state: AgentState = baseState();
  listeners = new Set<(state: AgentState) => void>();
  submitted: string[] = [];
  newSessionGate: Promise<void> | null = null;
  newSessionResolve: (() => void) | null = null;
  async submit(text: string): Promise<void> {
    this.submitted.push(text);
  }
  approve(): void {}
  interrupt(): void {}
  async newSession(): Promise<void> {
    if (this.newSessionGate) {
      await this.newSessionGate;
      this.newSessionGate = null;
    }
    this.setState(baseState({ sessionId: 'sess-new-2', transcript: [] }));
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

class FakeMultiController extends FakeController {
  multiSession = true as const;
  attachedSessionId = 'sess-old';
  attachGate: Promise<void> | null = null;
  async listSessions(): Promise<LiveSessionSummary[]> {
    return [];
  }
  subscribeSessions(): () => void {
    return () => undefined;
  }
  async attachSession(sessionId: string): Promise<void> {
    this.attachedSessionId = sessionId;
    this.setState({
      ...baseState({ sessionId }),
      transcript: [],
      loading: true,
      activity: 'Loading session…',
    });
    if (this.attachGate) await this.attachGate;
    this.setState({
      transcript: [
        { id: 'old-u', kind: 'user', text: 'old session prompt' },
        { id: 'old-a', kind: 'assistant', text: 'old session reply' },
      ],
      loading: false,
      activity: null,
    });
  }
}

class FakeDispatcher implements CommandDispatcher {
  result: CommandResult = { lines: [] };
  async dispatch(_invocation: SlashInvocation): Promise<CommandResult> {
    return this.result;
  }
}

afterEach(() => {
  cleanup();
});

describe('fullscreen first-launch layout and pinned footer', () => {
  it('draws the welcome panel at the same width as the composer and pins footer to bottom at 80x24', () => {
    const frame = buildFullscreenFrame(frameInput());
    const rows = plainRows(frame.lines);
    expect(rows).toHaveLength(24);
    for (const row of rows) expect(displayWidth(row)).toBe(80);

    const welcomeTopIndex = rows.findIndex((row) => row.includes('Welcome to OrdoDev') && row.includes('╭'));
    const welcomeBottomIndex = rows.findIndex((row, index) => index > welcomeTopIndex && row.trimEnd().endsWith('╯'));
    const composerTopIndex = rows.findIndex(
      (row, index) => index > welcomeBottomIndex && row.trim().length > 8 && /^[─-]{8,}$/.test(row.trim()),
    );
    expect(welcomeTopIndex).toBeGreaterThanOrEqual(0);
    expect(welcomeBottomIndex).toBeGreaterThan(welcomeTopIndex);
    expect(composerTopIndex).toBeGreaterThan(welcomeBottomIndex);

    const welcomeWidth = displayWidth(rows[welcomeTopIndex]!.trimEnd());
    const composerWidth = displayWidth(rows[composerTopIndex]!.trimEnd());
    expect(welcomeWidth).toBe(composerWidth);
    expect(welcomeWidth).toBeLessThanOrEqual(80);
    for (let index = welcomeTopIndex; index <= welcomeBottomIndex; index += 1) {
      expect(displayWidth(rows[index]!.trimEnd())).toBe(welcomeWidth);
      expect(rows[index]!.trimEnd().endsWith('│') || rows[index]!.trimEnd().endsWith('╮') || rows[index]!.trimEnd().endsWith('╯')).toBe(true);
    }
    expect(rows[23]).toContain('? for shortcuts');
    expect(rows[22]).toContain('Ordo');
    expect(rows.join('\n')).toContain('What can I do for you?');
  });

  it('keeps the footer pinned when the transcript is long and at tiny sizes', () => {
    const entries: TranscriptEntry[] = Array.from({ length: 40 }, (_, index) => ({
      id: `e${index}`,
      kind: index % 2 === 0 ? 'user' : 'assistant',
      text: `entry-${index} with some content`,
    }));
    const frame = buildFullscreenFrame(frameInput({ entries, state: baseState({ transcript: entries }) }));
    const rows = plainRows(frame.lines);
    expect(rows[rows.length - 1]).toContain('? for shortcuts');
    expect(rows[rows.length - 2]).toContain('Ordo');
    expect(rows.join('\n')).toContain('entry-39');

    const tiny = buildFullscreenFrame(frameInput({ size: { columns: 80, rows: 4 } }));
    const tinyRows = plainRows(tiny.lines);
    expect(tinyRows).toHaveLength(4);
    expect(tinyRows[3]).toContain('? for shortcuts');
    expect(tinyRows.join('\n')).toContain('What can I do for you?');

    const short = buildFullscreenFrame(frameInput({ size: { columns: 80, rows: 10 } }));
    const shortText = plainRows(short.lines).join('\n');
    expect(shortText).not.toContain('Welcome to OrdoDev');
    expect(shortText).toContain('OrdoDev 0.11.1');
    expect(shortText).toContain('What can I do for you?');
    expect(shortText).toContain('? for shortcuts');
  });

  it('fills the body with a placeholder instead of blank cells when there is nothing to show', () => {
    const frame = buildFullscreenFrame(
      frameInput({ entries: [], state: baseState({ transcript: [] }), size: { columns: 80, rows: 8 } }),
    );
    const text = plainRows(frame.lines).join('\n');
    expect(text).toContain('OrdoDev 0.11.1');
    expect(text).toContain('What can I do for you?');
    expect(text).toContain('No messages yet');
    expect(frame.lines.length).toBe(8);
  });
});

describe('prompt and marker styling', () => {
  it('renders the user marker › and following space with the prompt accent over the tinted block', () => {
    const lines = renderEntryLines({ id: 'u1', kind: 'user', text: 'explore my project' }, 50, vivid);
    const row = renderFrameRows(lines, 50, 1, vivid)[0]!;
    const cells = parseAnsiCells(row);
    const glyphIndex = cells.findIndex((cell) => cell.char === '›');
    expect(glyphIndex).toBeGreaterThanOrEqual(0);
    const glyph = cells[glyphIndex]!;
    const gap = cells[glyphIndex + 1]!;
    const text = cells[glyphIndex + 2]!;
    expect(glyph.char).toBe('›');
    expect(gap.char).toBe(' ');
    expect(glyph.fg).toBe(accentAnsi(vivid, 'accent'));
    expect(gap.fg).toBe(glyph.fg);
    expect(glyph.bold).toBe(true);
    expect(gap.bold).toBe(true);
    expect(text.fg).toBe('');
    const userBg = vivid.roles.userBg;
    const r = Number.parseInt(userBg.slice(1, 3), 16);
    const g = Number.parseInt(userBg.slice(3, 5), 16);
    const b = Number.parseInt(userBg.slice(5, 7), 16);
    const bgAnsi = `48;2;${r};${g};${b}`;
    expect(glyph.bg).toBe(bgAnsi);
    expect(gap.bg).toBe(bgAnsi);
    expect(text.bg).toBe(bgAnsi);
  });

  it('renders composer prompt cells and assistant bullet with no background', () => {
    const frame = buildFullscreenFrame(frameInput({ theme: vivid }));
    const rows = renderFrameRows(frame.lines, 80, 24, vivid);
    const promptRow = rows.find((row) => stripAnsi(row).includes('What can I do for you'))!;
    const cells = parseAnsiCells(promptRow);
    const glyphIndex = cells.findIndex((cell) => cell.char === '›');
    expect(glyphIndex).toBeGreaterThanOrEqual(0);
    expect(cells[glyphIndex]!.fg).toBe(accentAnsi(vivid, 'accent'));
    expect(cells[glyphIndex + 1]!.fg).toBe(cells[glyphIndex]!.fg);
    expect(cells[glyphIndex]!.bg).toBe('');
    expect(cells[glyphIndex + 1]!.bg).toBe('');
    expect(cells[glyphIndex]!.bold).toBe(true);
    expect(cells[glyphIndex + 1]!.bold).toBe(true);

    const assistant = renderFrameRows(
      renderEntryLines({ id: 'a1', kind: 'assistant', text: 'hello there' }, 40, vivid),
      40,
      1,
      vivid,
    )[0]!;
    const assistantCells = parseAnsiCells(assistant);
    const bullet = assistantCells.find((cell) => cell.char === '*');
    expect(bullet).toBeDefined();
    expect(bullet!.fg).toBe(accentAnsi(vivid, 'accent'));
    expect(bullet!.bg).toBe('');
  });
});

describe('session switch and attach frames', () => {
  it('paints the new-session welcome immediately on /new even while the switch is in flight', async () => {
    const controller = new FakeController();
    controller.setState(
      baseState({ transcript: [{ id: 'u1', kind: 'user', text: 'old conversation text' }] }),
    );
    let resolveNew!: () => void;
    controller.newSessionGate = new Promise<void>((resolve) => {
      resolveNew = resolve;
    });
    const dispatcher = new FakeDispatcher();
    dispatcher.result = { lines: [], effect: { type: 'new' } };
    const view = render(
      <App
        controller={controller}
        dispatcher={dispatcher}
        version="0.11.1"
        theme={plain}
        mode="fullscreen"
        size={{ columns: 80, rows: 24 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(120);
    expect(stripAnsi(view.lastFrame() ?? '')).toContain('old conversation text');
    view.stdin.write('/new');
    await wait();
    view.stdin.write('\r');
    await waitUntil(() => stripAnsi(view.lastFrame() ?? '').includes('Welcome to OrdoDev'));
    const mid = stripAnsi(view.lastFrame() ?? '');
    expect(mid).not.toContain('old conversation text');
    expect(mid).toContain('Welcome to OrdoDev');
    expect(mid).toContain('What can I do for you?');
    expect(mid).toContain('? for shortcuts');
    resolveNew();
    await wait(50);
    const after = stripAnsi(view.lastFrame() ?? '');
    expect(after).toContain('Welcome to OrdoDev');
    expect(after).not.toContain('old conversation text');
    view.unmount();
  });

  it('shows loading chrome while attaching then paints the replayed transcript without blank frames', async () => {
    const controller = new FakeMultiController();
    let resolveAttach!: () => void;
    controller.attachGate = new Promise<void>((resolve) => {
      resolveAttach = resolve;
    });
    const dispatcher = new FakeDispatcher();
    dispatcher.result = { lines: [], effect: { type: 'attach', sessionId: 'old-session' } };
    const view = render(
      <App
        controller={controller}
        dispatcher={dispatcher}
        version="0.11.1"
        theme={plain}
        mode="fullscreen"
        size={{ columns: 80, rows: 24 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    view.stdin.write('/resume old-session');
    await wait();
    view.stdin.write('\r');
    await waitUntil(() => stripAnsi(view.lastFrame() ?? '').includes('Loading session…'));
    const loading = stripAnsi(view.lastFrame() ?? '');
    expect(loading).toContain('OrdoDev 0.11.1');
    expect(loading).toContain('Loading session…');
    expect(loading).toContain('What can I do for you?');
    expect(loading).toContain('? for shortcuts');

    Object.defineProperty(view.stdout, 'columns', { value: 40, configurable: true });
    Object.defineProperty(view.stdout, 'rows', { value: 12, configurable: true });
    view.stdout.emit('resize');
    await waitUntil(() => {
      const frame = stripAnsi(view.lastFrame() ?? '');
      return frame.includes('Loading session…') && frame.includes('What can I do for you?');
    });
    await wait(20);
    const resized = stripAnsi(view.lastFrame() ?? '');
    expect(resized).toContain('Loading session…');
    expect(resized).toContain('What can I do for you?');
    expect(resized).not.toContain('Welcome to OrdoDev');

    resolveAttach();
    await waitUntil(() => stripAnsi(view.lastFrame() ?? '').includes('old session reply'));
    const replayed = stripAnsi(view.lastFrame() ?? '');
    expect(replayed).toContain('old session prompt');
    expect(replayed).toContain('old session reply');
    expect(replayed).toContain('What can I do for you?');
    expect(replayed).toContain('? for shortcuts');
    view.unmount();
  });

  it('keeps header, loading body, composer and footer at every size during a switch', () => {
    for (const [columns, rows] of [
      [80, 24],
      [40, 12],
      [20, 5],
      [80, 4],
    ] as Array<[number, number]>) {
      const frame = buildFullscreenFrame(
        frameInput({
          size: { columns, rows },
          entries: [],
          loadingSession: true,
          state: baseState({ transcript: [], loading: true }),
        }),
      );
      const text = plainRows(frame.lines).join('\n');
      expect(text.length).toBeGreaterThan(0);
      expect(text).toMatch(/What can I do|› /);
      expect(text.includes('? for shortcuts') || text.includes('? shortcuts')).toBe(true);
      for (const line of frame.lines) expect(displayWidth(styledLineText(line))).toBeLessThanOrEqual(columns);
      if (rows >= 12) expect(text).toContain('Loading session…');
    }
  });
});
