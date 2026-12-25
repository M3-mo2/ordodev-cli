import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { AgentController, AgentState, ApprovalRequest, TranscriptEntry } from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { helpHandler } from '../src/cli/commands/handlers.js';
import { App } from '../src/ui/app.js';
import { ApprovalPanel } from '../src/ui/components/ApprovalPanel.js';
import { DiffView } from '../src/ui/components/DiffView.js';
import { InputBox } from '../src/ui/components/InputBox.js';
import { SessionPicker } from '../src/ui/components/SessionPicker.js';
import { StatusBar } from '../src/ui/components/StatusBar.js';
import { CommandPalette } from '../src/ui/commandPalette.js';
import { resolveTheme } from '../src/ui/theme.js';
import { createInputState } from '../src/ui/inputModel.js';
import { buildDiff } from '../src/ui/diff.js';
import { tokenizeCodeLine } from '../src/ui/markdown.js';
import {
  activityFrame,
  animatedEllipsis,
  formatActivityLine,
  formatContextBar,
} from '../src/ui/spinner.js';
import { renderEntryLines, styledLinesText } from '../src/ui/entryLines.js';
import { appendScrollbar, scrollbarChars } from '../src/ui/viewport.js';

const theme = resolveTheme({}, false);
const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);
const asciiTheme = resolveTheme({ ORDODEV_ASCII: '1' }, true);

function wait(ms = 25): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function baseState(): AgentState {
  return {
    status: 'idle',
    sessionId: 'sess-1',
    cwd: '/work/project',
    model: 'model-x',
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
  };
}

class FakeController implements AgentController {
  state: AgentState = baseState();
  listeners = new Set<(state: AgentState) => void>();
  async submit(): Promise<void> {}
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

describe('animation and context bar primitives', () => {
  it('cycles braille/star frames, ellipsis and token-aware activity text', () => {
    expect(activityFrame(0)).toBe('⠋');
    expect(activityFrame(1)).toBe('⠙');
    expect(activityFrame(0, true)).toBe('|');
    expect(activityFrame(0, false, true)).toBe('✻');
    expect(activityFrame(1, false, true)).toBe('✽');
    expect(animatedEllipsis(0)).toBe('');
    expect(animatedEllipsis(3)).toBe('…');
    expect(animatedEllipsis(3, true)).toBe('...');
    const state = {
      ...baseState(),
      status: 'streaming' as const,
      promptTokens: 1200,
      completionTokens: 0,
      lastPromptTokens: 1200,
      lastCompletionTokens: 0,
    };
    expect(formatActivityLine(state, { startedAt: 1000, now: 8000, tick: 0 })).toBe(
      '⠋ Working (7s · ↑1.2k · esc to interrupt)',
    );
    expect(
      formatActivityLine(state, { startedAt: 1000, now: 8000, tick: 3, label: 'Thinking' }),
    ).toBe('✳ Thinking… (7s · ↑1.2k · esc to interrupt)');
    expect(
      formatActivityLine(state, { startedAt: 1000, now: 7000, tick: 0, ascii: true }),
    ).toBe('| Working (6s | ^1.2k | esc to interrupt)');
  });

  it('draws a transcript scrollbar thumb that moves with scroll position', () => {
    const top = scrollbarChars(40, 10, 0);
    const bottom = scrollbarChars(40, 10, 30);
    expect(top).toHaveLength(10);
    expect(top).toContain('█');
    expect(top).toContain('│');
    expect(top.indexOf('█')).toBeLessThan(bottom.indexOf('█'));
    expect(scrollbarChars(40, 10, 0, true).join('')).toMatch(/^[#|]+$/);
    expect(scrollbarChars(5, 10, 0).join('').trim()).toBe('');
    const lines = appendScrollbar(
      [{ segments: [{ text: 'hello world' }] }],
      { totalLines: 40, scrollTop: 0 },
      10,
      30,
      theme,
    );
    expect(lines).toHaveLength(1);
    expect(styledLinesText(lines)).toContain('hello world');
    expect(styledLinesText(lines)).toContain('█');
  });

  it('renders unicode and ASCII context bars', () => {
    expect(formatContextBar({ promptTokens: 3400, completionTokens: 0 }, 5000)).toBe('▰▰▰▱');
    expect(formatContextBar({ promptTokens: 0, completionTokens: 0 }, 5000)).toBe('▱▱▱▱');
    expect(formatContextBar({ promptTokens: 3400, completionTokens: 0 }, 5000, { ascii: true })).toBe('[###-]');
    expect(formatContextBar({ promptTokens: 5000, completionTokens: 0 }, 5000)).toBe('▰▰▰▰');
  });
});

describe('syntax highlighter and diff colours', () => {
  it('highlights python, javascript, json, bash and unknown fences', () => {
    const python = tokenizeCodeLine('def greet(name):  # note "x"', 'python');
    expect(python.some((token) => token.type === 'keyword' && token.text === 'def')).toBe(true);
    expect(python.some((token) => token.type === 'comment' && token.text === '# note "x"')).toBe(true);
    const pyString = tokenizeCodeLine('name = "OrdoDev"', 'py');
    expect(pyString.some((token) => token.type === 'string' && token.text === '"OrdoDev"')).toBe(true);

    const js = tokenizeCodeLine('const x = "hi"; // note', 'javascript');
    expect(js.some((token) => token.type === 'keyword' && token.text === 'const')).toBe(true);
    expect(js.some((token) => token.type === 'string' && token.text === '"hi"')).toBe(true);
    expect(js.some((token) => token.type === 'comment' && token.text === '// note')).toBe(true);

    const json = tokenizeCodeLine('{"ok": true, "n": 42}', 'json');
    expect(json.some((token) => token.type === 'string' && token.text === '"ok"')).toBe(true);
    expect(json.some((token) => token.type === 'keyword' && token.text === 'true')).toBe(true);
    expect(json.some((token) => token.type === 'number' && token.text === '42')).toBe(true);

    const bash = tokenizeCodeLine('if [ "$x" = "y" ]; then # done', 'bash');
    expect(bash.some((token) => token.type === 'keyword' && token.text === 'if')).toBe(true);
    expect(bash.some((token) => token.type === 'string' && token.text === '"$x"')).toBe(true);
    expect(bash.some((token) => token.type === 'comment' && token.text === '# done')).toBe(true);

    const unknown = tokenizeCodeLine('let y = 42 # mystery', '');
    expect(unknown.some((token) => token.type === 'keyword' && token.text === 'let')).toBe(true);
    expect(unknown.some((token) => token.type === 'number' && token.text === '42')).toBe(true);
    expect(unknown.some((token) => token.type === 'comment' && token.text === '# mystery')).toBe(true);
  });

  it('colours added and removed diff lines with role colours and backgrounds', () => {
    const diff = buildDiff('edit_file', {
      path: 'src/a.ts',
      old_string: 'one\ntwo',
      new_string: 'one\nTWO',
    });
    expect(diff).not.toBeNull();
    const lines = renderEntryLines(
      {
        id: 't1',
        kind: 'tool',
        text: 'edit_file',
        tool: {
          name: 'edit_file',
          arguments: { path: 'src/a.ts', old_string: 'one\ntwo', new_string: 'one\nTWO' },
          status: 'done',
          result: 'ok',
        },
      },
      80,
      vivid,
    );
    expect(lines[0]!.segments.some((segment) => segment.bold)).toBe(true);
    expect(styledLinesText([lines[0]!])).toContain('✓ edit_file src/a.ts');
    expect(styledLinesText([lines[0]!])).toContain('+2 -2 lines');
    const added = lines.find((line) => styledLinesText([line]).includes('+TWO'));
    expect(added).toBeDefined();
    expect(added!.segments.some((segment) => segment.color === vivid.roles.diffAdd)).toBe(true);
    expect(added!.segments.some((segment) => segment.bg === vivid.roles.diffAddBg)).toBe(true);
    const removed = lines.find((line) => styledLinesText([line]).includes('-two'));
    expect(removed!.segments.some((segment) => segment.color === vivid.roles.diffDel)).toBe(true);
    expect(removed!.segments.some((segment) => segment.bg === vivid.roles.diffDelBg)).toBe(true);

    const view = render(
      <DiffView
        lines={diff!.lines}
        hidden={diff!.hidden}
        theme={vivid}
      />,
    );
    expect(view.lastFrame()).toContain('+TWO');
    expect(view.lastFrame()).toContain('-two');
    view.unmount();
  });
});

describe('rich component rendering snapshots', () => {
  it('renders the slash palette in a rounded box with aligned descriptions', () => {
    const view = render(<CommandPalette query="/se" selectedIndex={0} width={72} theme={theme} />);
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('╭');
    expect(frame).toContain('╰');
    expect(frame).toContain('› /sessions');
    expect(frame).toContain('List and resume saved sessions');
    expect(frame).not.toContain('/help');
    view.rerender(<CommandPalette query="/zzzz" selectedIndex={0} width={72} theme={theme} />);
    const empty = view.lastFrame() ?? '';
    expect(empty).toContain('no matches');
    expect(empty).toContain('╭');
    view.unmount();
  });

  it('renders approval and session picker panels with borders and focus markers', () => {
    const request: ApprovalRequest = {
      id: 'req-1',
      tool: 'run_command',
      permission: 'exec',
      target: 'npm test',
      arguments: { command: 'npm test' },
    };
    const approval = render(<ApprovalPanel request={request} theme={theme} width={72} />);
    const approvalFrame = approval.lastFrame() ?? '';
    expect(approvalFrame).toContain('╭');
    expect(approvalFrame).toContain('╰');
    expect(approvalFrame).toContain('› 1. Yes, proceed (y)');
    expect(approvalFrame).toContain('Would you like to run the following command?');
    approval.unmount();

    const picker = render(
      <SessionPicker
        sessions={[
          { id: 'sess-1', title: 'First session', updatedAt: '2026-01-01T00:00:00.000Z', messageCount: 2 },
          { id: 'sess-2', title: 'Second session', updatedAt: '2026-01-02T00:00:00.000Z', messageCount: 4 },
        ]}
        selectedIndex={1}
        width={72}
        theme={theme}
        now={new Date('2026-01-03T00:00:00.000Z')}
      />,
    );
    const pickerFrame = picker.lastFrame() ?? '';
    expect(pickerFrame).toContain('╭');
    expect(pickerFrame).toContain('Sessions');
    expect(pickerFrame).toContain('› sess-2');
    expect(pickerFrame).toContain('First session');
    picker.unmount();
  });

  it('renders the rounded composer, collapsing to borderless on narrow widths', () => {
    const wide = render(<InputBox state={createInputState()} width={60} theme={theme} />);
    const wideFrame = wide.lastFrame() ?? '';
    expect(wideFrame).toContain('─');
    expect(wideFrame).not.toContain('╭');
    expect(wideFrame).not.toContain('│');
    expect(wideFrame).toContain('What can I do for you?');
    wide.unmount();

    const narrow = render(<InputBox state={createInputState()} width={32} theme={theme} />);
    const narrowFrame = narrow.lastFrame() ?? '';
    expect(narrowFrame).not.toContain('╭');
    expect(narrowFrame).toContain('What can I do for you?');
    narrow.unmount();

    const ascii = render(<InputBox state={createInputState()} width={60} theme={asciiTheme} />);
    const asciiFrame = ascii.lastFrame() ?? '';
    expect(asciiFrame).not.toMatch(/[╭╮╰╯─│]/);
    expect(asciiFrame).toContain('-');
    expect(asciiFrame).toContain('>');
    expect(asciiFrame).toContain('What can I do for you?');
    ascii.unmount();
  });

  it('renders coloured status chips with a context bar', () => {
    const state: AgentState = {
      ...baseState(),
      status: 'streaming',
      promptTokens: 3400,
      completionTokens: 0,
      lastPromptTokens: 3400,
      lastCompletionTokens: 0,
      contextWindow: 128000,
    };
    const view = render(
      <StatusBar state={state} startedAt={1000} now={8000} tick={0} theme={theme} width={120} />,
    );
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('Ordo');
    expect(frame).not.toContain('model-x');
    expect(frame).toContain('/work/project');
    expect(frame).toContain('3.4k / 128k ctx · 3% used');
    expect(frame).toContain('▰▱▱▱');
    expect(frame).toContain('12.00 cr');
    view.rerender(
      <StatusBar state={state} startedAt={1000} now={8000} tick={0} theme={asciiTheme} width={120} />,
    );
    expect(view.lastFrame()).toContain('[#---]');
    view.unmount();
  });

  it('renders /help as a styled box with aligned command table and key list', () => {
    const helpLines = helpHandler().out;
    const lines = renderEntryLines(
      { id: 'help-1', kind: 'help', text: helpLines.join('\n') },
      80,
      theme,
    );
    const text = styledLinesText(lines);
    expect(text).toContain('╭─ Help');
    expect(text).toContain('Commands');
    expect(text).toContain('/sessions');
    expect(text).toContain('Show commands and keybindings');
    expect(text).not.toContain('/model');
    expect(text).toContain('Keys');
    expect(text).toContain('╰');

    const ascii = styledLinesText(
      renderEntryLines({ id: 'help-2', kind: 'help', text: helpLines.join('\n') }, 80, asciiTheme),
    );
    expect(ascii).not.toContain('╭');
    expect(ascii).toContain('+- Help');
  });
});

describe('markdown paragraph spacing in the TUI', () => {
  it('renders a blank line between two assistant paragraphs in the frame', async () => {
    const controller = new FakeController();
    controller.setState({
      transcript: [
        { id: 'a1', kind: 'assistant', text: 'First paragraph here.\n\nSecond paragraph here.' },
      ],
    });
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.16.0"
        theme={theme}
        size={{ columns: 80, rows: 30 }}
        showBanner={false}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(60);
    const frame = view.lastFrame() ?? '';
    const rows = frame.split('\n');
    const first = rows.findIndex((row) => row.includes('First paragraph here.'));
    const second = rows.findIndex((row) => row.includes('Second paragraph here.'));
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThan(first + 1);
    const between = rows.slice(first + 1, second);
    expect(between.length).toBeGreaterThanOrEqual(1);
    expect(between.every((row) => row.trim() === '')).toBe(true);
    view.unmount();
  });
});

describe('app banner reprint and /help integration', () => {
  it('prints the banner once statically and treats /logo as an unknown command', async () => {
    const controller = new FakeController();
    const dispatcher = new FakeDispatcher();
    const view = render(
      <App
        controller={controller}
        dispatcher={dispatcher}
        version="0.4.0"
        theme={theme}
        size={{ columns: 100, rows: 30 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    const initial = view.lastFrame() ?? '';
    expect(initial).toContain('Welcome to OrdoDev');
    expect(initial.split('OrdoDev 0.4.0')).toHaveLength(2);
    dispatcher.result = { lines: ['Unknown command: /logo — type /help'], error: true };
    view.stdin.write('/logo');
    await wait();
    view.stdin.write('\r');
    await wait(40);
    expect(dispatcher.calls[0]?.name).toBe('logo');
    const after = view.lastFrame() ?? '';
    expect(after).toContain('Unknown command: /logo');
    expect(after.split('OrdoDev 0.4.0')).toHaveLength(2);
    view.unmount();
  });

  it('renders /help through the dispatcher as a styled help box', async () => {
    const controller = new FakeController();
    const dispatcher = new FakeDispatcher();
    dispatcher.result = { lines: helpHandler().out };
    const view = render(
      <App
        controller={controller}
        dispatcher={dispatcher}
        version="0.4.0"
        theme={theme}
        size={{ columns: 100, rows: 30 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    view.stdin.write('/help');
    await wait();
    view.stdin.write('\r');
    await wait(40);
    expect(dispatcher.calls[0]?.name).toBe('help');
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('╭─ Help');
    expect(frame).toContain('/sessions');
    expect(frame).toContain('Ctrl+O');
    view.unmount();
  });
});
