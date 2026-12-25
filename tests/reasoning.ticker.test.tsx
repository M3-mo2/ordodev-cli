import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { AgentController, AgentState, TranscriptEntry } from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { App } from '../src/ui/app.js';
import { resolveTheme } from '../src/ui/theme.js';
import { displayWidth } from '../src/ui/width.js';
import {
  REASONING_WINDOW_ROWS,
  renderEntryLines,
  resolveReasoningWindowRows,
  styledLinesText,
} from '../src/ui/entryLines.js';
import { TerminalModel } from './helpers/terminalModel.js';

const plain = resolveTheme({ NO_COLOR: '1' }, false);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');

function baseState(overrides: Partial<AgentState> = {}): AgentState {
  return {
    status: 'idle',
    sessionId: 'sess-ticker',
    cwd: '/work/project',
    model: 'Ordo',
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

class TickerController implements AgentController {
  state: AgentState = baseState();
  listeners = new Set<(state: AgentState) => void>();
  async submit(): Promise<void> {}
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
  delete process.env.ORDODEV_REASONING_ROWS;
});

function feed(view: { frames: string[] }, model: TerminalModel, from: number): number {
  for (let index = from; index < view.frames.length; index += 1) model.write(view.frames[index]!);
  return view.frames.length;
}

async function waitForFrame(view: { frames: string[] }, from: number, marker: string): Promise<void> {
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    if (stripAnsi(view.frames.slice(from).join('')).includes(marker)) return;
    await wait(5);
  }
}

describe('live reasoning ticker window', () => {
  it('renders exactly the last N visual lines, no +N marker, and stable height across 60 deltas', async () => {
    const controller = new TickerController();
    const reasoning: TranscriptEntry = { id: 'r1', kind: 'reasoning', text: 'reasoning line 0\n' };
    controller.setState({ status: 'streaming', transcript: [reasoning] });
    const view = render(
      <App
        controller={controller}
        dispatcher={new Dispatcher()}
        version="0.15.1"
        theme={plain}
        mode="inline"
        sticky
        size={{ columns: 80, rows: 24 }}
        animateBanner={false}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(90);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let fed = feed(view, model, 0);
    const rows: Array<{ region: number; footer: number; status: number; scrollback: number }> = [];
    const writesDuring: string[] = [];
    const N = resolveReasoningWindowRows({ terminalRows: 24 });
    expect(N).toBe(REASONING_WINDOW_ROWS);

    let text = 'reasoning line 0';
    for (let index = 1; index <= 60; index += 1) {
      const before = view.frames.length;
      text = `${text}\nreasoning line ${index}`;
      controller.setState({
        status: 'streaming',
        transcript: [{ id: 'r1', kind: 'reasoning', text }],
      });
      await waitForFrame(view, before, `reasoning line ${index}`);
      const writes = view.frames.slice(before).filter((write) => write.length > 0);
      writesDuring.push(...writes);
      fed = feed(view, model, fed);
      const screen = Array.from({ length: model.rows }, (_, row) => model.row(row));
      rows.push({
        region: model.regionBottom,
        footer: screen.findIndex((row) => row.includes('What can I do for you')),
        status: screen.findIndex((row) => row.includes('esc to interrupt')),
        scrollback: model.scrollback.length,
      });
      const frame = stripAnsi(model.text());
      expect(frame).toContain(`reasoning line ${index}`);
      expect(frame).not.toContain(`reasoning line ${index - N}`);
      expect(frame).not.toMatch(/\+\d+ (?:lines|more)/);
      expect(frame).not.toContain('+N lines');
    }

    const streamRaw = writesDuring.join('');
    expect(streamRaw).not.toContain('\x1b[2J');
    expect(streamRaw).not.toContain('\x1b[3J');
    expect(streamRaw).not.toMatch(/\x1b\[\d+;\d+H/);
    expect(streamRaw).not.toMatch(/\x1b\[\d+;\d+r/);
    expect(streamRaw).not.toContain('\x1b[r');
    expect(streamRaw).toContain('\x1b[2K');
    expect(streamRaw).toContain('\x1b[1B');
    for (const row of rows) {
      expect(row.region).toBe(rows[0]!.region);
      expect(row.footer).toBe(rows[0]!.footer);
      expect(row.status).toBe(rows[0]!.status);
      expect(row.scrollback).toBe(rows[0]!.scrollback);
    }
    for (const row of Array.from({ length: model.rows }, (_, i) => model.row(i))) {
      expect(displayWidth(row)).toBeLessThanOrEqual(80);
    }

    // Finalize: committed reasoning appears once in transcript, no ticker duplicate.
    const full = text;
    controller.setState({
      status: 'idle',
      transcript: [{ id: 'r1', kind: 'reasoning', text: full }],
    });
    await wait(110);
    fed = feed(view, model, fed);
    expect(controller.getState().transcript.filter((entry) => entry.kind === 'reasoning')).toHaveLength(1);
    expect(controller.getState().transcript[0]!.text).toBe(full);
    const all = stripAnsi(model.allText());
    expect(all.split('Thought').length - 1).toBe(1);
    expect(all).not.toMatch(/\+\d+ (?:lines|more)/);
    expect(all.split('reasoning line 60').length - 1).toBeLessThanOrEqual(2);
    view.unmount();
  });

  it('counts wrapped long lines by visual rows and keeps RTL order correct', () => {
    const long = [
      ...Array.from({ length: 11 }, (_, index) =>
        `LONG-${String(index).padStart(2, '0')} ` + 'word '.repeat(12),
      ),
      'LONG-11 tail',
    ].join('\n');
    const lines = renderEntryLines(
      { id: 'long', kind: 'reasoning', text: long },
      30,
      plain,
      { live: true, reasoningRows: 4, terminalRows: 24 },
    );
    const text = styledLinesText(lines);
    expect(text).toContain('Thinking');
    expect(lines).toHaveLength(5);
    for (const line of lines) {
      expect(displayWidth(styledLinesText([line]))).toBeLessThanOrEqual(30);
    }
    expect(text).toContain('LONG-11');
    expect(text).not.toContain('LONG-00');
    expect(text).toContain('LONG-10');
    expect(text).not.toMatch(/\+\d+ (?:lines|more)/);
    expect(lines.slice(1).every((line) => styledLinesText([line]).trim() !== '')).toBe(true);

    const rtl = Array.from({ length: 15 }, (_, i) => `سطر التفكير رقم ${i}`).join('\n');
    const rtlLines = renderEntryLines(
      { id: 'rtl', kind: 'reasoning', text: rtl },
      40,
      resolveTheme({ NO_COLOR: '1' }, true),
      { live: true, reasoningRows: 5, terminalRows: 24 },
    );
    const rtlText = styledLinesText(rtlLines);
    expect(rtlLines).toHaveLength(6);
    const rtlBody = rtlLines.slice(1).map((line) => styledLinesText([line]));
    expect(rtlBody.some((line) => line.includes('14'))).toBe(true);
    expect(rtlBody.some((line) => line.includes('10'))).toBe(true);
    expect(rtlBody.some((line) => /(?:^|\s)9(?:\s|$)/.test(line))).toBe(false);
    expect(rtlBody.every((line) => line.startsWith(' '))).toBe(true);
    for (const line of rtlLines) expect(displayWidth(styledLinesText([line]))).toBeLessThanOrEqual(40);
    expect(rtlText).not.toMatch(/\+\d+/);
  });

  it('clamps the reasoning window to 2 rows on tiny terminals and honours ORDODEV_REASONING_ROWS', () => {
    expect(resolveReasoningWindowRows({ env: { ORDODEV_REASONING_ROWS: '7' }, terminalRows: 24 })).toBe(7);
    expect(resolveReasoningWindowRows({ env: { ORDODEV_REASONING_ROWS: '99' }, terminalRows: 24 })).toBe(8);
    expect(resolveReasoningWindowRows({ env: { ORDODEV_REASONING_ROWS: '1' }, terminalRows: 24 })).toBe(2);
    expect(resolveReasoningWindowRows({ env: {}, terminalRows: 6 })).toBe(2);
    const lines = renderEntryLines(
      { id: 'tiny', kind: 'reasoning', text: 'a\nb\nc\nd\ne' },
      20,
      plain,
      { live: true, terminalRows: 4 },
    );
    expect(lines).toHaveLength(2);
    expect(styledLinesText(lines)).toContain('d');
    expect(styledLinesText(lines)).toContain('e');
    expect(styledLinesText(lines)).not.toContain('+');
    for (const line of lines) expect(displayWidth(styledLinesText([line]))).toBeLessThanOrEqual(20);
  });

  it('does not duplicate short reasoning on finalize', async () => {
    const controller = new TickerController();
    controller.setState({
      status: 'streaming',
      transcript: [{ id: 'r-short', kind: 'reasoning', text: 'step one\nstep two' }],
    });
    const view = render(
      <App
        controller={controller}
        dispatcher={new Dispatcher()}
        version="0.15.1"
        theme={plain}
        mode="inline"
        sticky
        size={{ columns: 80, rows: 24 }}
        animateBanner={false}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(80);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let fed = feed(view, model, 0);
    controller.setState({ status: 'idle' });
    await wait(100);
    fed = feed(view, model, fed);
    const all = stripAnsi(model.allText());
    expect(all.split('step one').length - 1).toBe(1);
    expect(all.split('step two').length - 1).toBe(1);
    expect(all.split('Thought').length - 1).toBe(1);
    view.unmount();
  });
});
