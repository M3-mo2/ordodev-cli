import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import { Text } from 'ink';
import type { AgentController, AgentState, TranscriptEntry } from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { App } from '../src/ui/app.js';
import { EntryView } from '../src/ui/components/EntryView.js';
import { SessionPicker } from '../src/ui/components/SessionPicker.js';
import { CommandPalette } from '../src/ui/commandPalette.js';
import { resolveTheme } from '../src/ui/theme.js';
import { RESIZE_DEBOUNCE_MS, useTerminalSize } from '../src/ui/useTerminalSize.js';

const theme = resolveTheme({}, false);

function wait(ms = 25): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function baseState(overrides: Partial<AgentState> = {}): AgentState {
  return {
    status: 'idle',
    sessionId: 'sess-1',
    cwd: '/work',
    model: 'mock-model',
    balanceCredits: 411.333333,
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
  newSessions = 0;
  quitCalls = 0;
  getState(): AgentState {
    return this.state;
  }
  subscribe(listener: (state: AgentState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  async submit(text: string): Promise<void> {
    this.submitted.push(text);
  }
  approve(): void {}
  interrupt(): void {}
  async newSession(): Promise<void> {
    this.newSessions += 1;
    this.setState(
      baseState({
        sessionId: 'sess-2',
        transcript: [],
        balanceCredits: null,
        costCredits: 0,
        promptTokens: 0,
        completionTokens: 0,
        lastPromptTokens: 0,
        lastCompletionTokens: 0,
        contextWindow: null,
      }),
    );
  }
  quit(): void {
    this.quitCalls += 1;
    this.setState({ status: 'exited' });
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

describe('/new clears the visible conversation', () => {
  it('removes old entries, shows the banner again and resets the status line', async () => {
    const controller = new FakeController();
    controller.setState({
      transcript: [{ id: 'u1', kind: 'user', text: 'old conversation text' }],
      promptTokens: 900,
      lastPromptTokens: 900,
      contextWindow: 4000,
      balanceCredits: 411.333333,
      costCredits: 0,
    });
    const dispatcher = new FakeDispatcher();
    const view = render(
      <App
        controller={controller}
        dispatcher={dispatcher}
        version="0.8.0"
        theme={theme}
        size={{ columns: 80, rows: 24 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    expect(view.lastFrame()).toContain('old conversation text');

    dispatcher.result = { lines: [], effect: { type: 'new' } };
    view.stdin.write('/new');
    await wait();
    view.stdin.write('\r');
    await wait(60);
    expect(controller.newSessions).toBe(1);
    const frame = view.lastFrame() ?? '';
    expect(frame).not.toContain('old conversation text');
    expect(frame).toContain('OrdoDev 0.8.0');
    expect(frame).not.toContain('900 tok');
    expect(frame).not.toContain('$12.34');
    view.unmount();
  });
});


describe('parallel tool rows in the UI', () => {
  it('shows several running tool rows concurrently and then settles them', async () => {
    const controller = new FakeController();
    const running: TranscriptEntry[] = [
      {
        id: 'tool:c1',
        kind: 'tool',
        text: 'read_file',
        tool: { name: 'read_file', arguments: { path: 'a.txt' }, status: 'running' },
      },
      {
        id: 'tool:c2',
        kind: 'tool',
        text: 'read_file',
        tool: { name: 'read_file', arguments: { path: 'b.txt' }, status: 'running' },
      },
    ];
    controller.setState(baseState({ status: 'streaming', transcript: running }));
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.8.0"
        theme={theme}
        size={{ columns: 80, rows: 24 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(40);
    let frame = view.lastFrame() ?? '';
    expect(frame).toContain('read_file a.txt');
    expect(frame).toContain('read_file b.txt');

    controller.setState({
      transcript: running.map((entry) => ({
        ...entry,
        tool: { ...entry.tool!, status: 'done' as const, result: 'ok: content' },
      })),
      status: 'idle',
    });
    await wait(60);
    frame = view.lastFrame() ?? '';
    expect(frame).toContain('read_file a.txt');
    expect(frame).toContain('read_file b.txt');
    view.unmount();
  });
});

describe('terminal resize', () => {
  it('updates terminal dimensions immediately on stdout resize events', async () => {
    function Probe() {
      const { columns, rows } = useTerminalSize();
      return <Text>{`${columns}x${rows}`}</Text>;
    }
    const view = render(<Probe />);
    await wait();
    expect(view.lastFrame()).toContain('100x24');
    Object.defineProperty(view.stdout, 'columns', { value: 40, configurable: true });
    Object.defineProperty(view.stdout, 'rows', { value: 12, configurable: true });
    view.stdout.emit('resize');
    await wait(0);
    expect(RESIZE_DEBOUNCE_MS).toBe(0);
    expect(view.lastFrame()).toContain('40x12');
    view.unmount();
  });

  it('reflows through a resize sequence while streaming and preserves the draft', async () => {
    const controller = new FakeController();
    controller.setState(
      baseState({
        status: 'streaming',
        transcript: [
          { id: 'u1', kind: 'user', text: 'please inspect the very long conversation line that should wrap at narrow width' },
          {
            id: 'a1',
            kind: 'assistant',
            text: 'streaming response with several words that reflows at each terminal width without breaking',
          },
        ],
      }),
    );
    const history = createMemoryHistoryStore();
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.8.0"
        theme={theme}
        size={{ columns: 80, rows: 24 }}
        history={history}
      />,
    );
    await wait();
    view.stdin.write('draft-resize-text');
    await wait();
    const seenWidths: string[] = [];
    for (const size of [
      { columns: 40, rows: 12 },
      { columns: 120, rows: 40 },
      { columns: 20, rows: 5 },
      { columns: 10, rows: 3 },
      { columns: 80, rows: 24 },
    ]) {
      expect(() =>
        view.rerender(
          <App
            controller={controller}
            dispatcher={new FakeDispatcher()}
            version="0.8.0"
            theme={theme}
            size={size}
            history={history}
          />,
        ),
      ).not.toThrow();
      await wait(30);
      const frame = view.lastFrame() ?? '';
      expect(frame.length).toBeGreaterThan(0);
      expect(frame.replace(/\s+/g, '')).toContain('draft-resize-text');
      seenWidths.push(frame);
    }
    expect(new Set(seenWidths).size).toBeGreaterThan(1);
    expect(controller.getState().status).toBe('streaming');
    view.unmount();
  });

  it('re-renders markdown tables at a new width', () => {
    const entry: TranscriptEntry = {
      id: 'a1',
      kind: 'assistant',
      text: '| Name | Value | Notes |\n| --- | --- | --- |\n| alpha | 12345 | long description here |\n| beta | 67890 | another description |',
    };
    const view = render(<EntryView entry={entry} width={80} theme={theme} />);
    const wide = view.lastFrame() ?? '';
    expect(wide).toContain('alpha');
    expect(wide).toContain('┼');
    expect(() => view.rerender(<EntryView entry={entry} width={28} theme={theme} />)).not.toThrow();
    const narrow = view.lastFrame() ?? '';
    expect(narrow).toContain('alpha');
    expect(narrow).not.toEqual(wide);
    expect(() => view.rerender(<EntryView entry={entry} width={12} theme={theme} />)).not.toThrow();
    expect((view.lastFrame() ?? '').length).toBeGreaterThan(0);
    view.unmount();
  });

  it('clamps palette and session picker at narrow widths', () => {
    const palette = render(<CommandPalette query="/" selectedIndex={999} width={20} theme={theme} />);
    expect((palette.lastFrame() ?? '').length).toBeGreaterThan(0);
    palette.unmount();

    const sessions = Array.from({ length: 20 }, (_, index) => ({
      id: `sess-${index}`,
      title: `Very long session title number ${index}`,
      updatedAt: '2026-01-01T00:00:00.000Z',
      messageCount: index + 1,
    }));
    const picker = render(
      <SessionPicker sessions={sessions} selectedIndex={999} width={20} theme={theme} />,
    );
    expect((picker.lastFrame() ?? '').length).toBeGreaterThan(0);
    picker.unmount();
  });

  it('shows a full output path hint for truncated tool results', () => {
    const entry: TranscriptEntry = {
      id: 't1',
      kind: 'tool',
      text: 'read_file',
      tool: {
        name: 'read_file',
        arguments: { path: 'big.txt' },
        status: 'done',
        result:
          '1: line one\n2: line two\n… [output truncated: 50 more lines — full output saved to /tmp/ordodev-output-c1.txt; read it in chunks with read_file]',
      },
    };
    const view = render(<EntryView entry={entry} width={100} theme={theme} />);
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('full output: /tmp/ordodev-output-c1.txt');
    expect(frame).toContain('read_file big.txt');
    view.unmount();
  });
});
