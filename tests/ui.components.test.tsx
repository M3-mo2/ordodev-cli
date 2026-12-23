import React, { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import { Box, Text, useInput } from 'ink';
import type { AgentController, AgentState, ApprovalRequest, TranscriptEntry } from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { App } from '../src/ui/app.js';
import { ApprovalPanel } from '../src/ui/components/ApprovalPanel.js';
import { EntryView } from '../src/ui/components/EntryView.js';
import { StatusBar } from '../src/ui/components/StatusBar.js';
import { CommandPalette, moveSelection } from '../src/ui/palette.js';
import { resolveTheme } from '../src/ui/theme.js';

const theme = resolveTheme({}, false);

function wait(ms = 25): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function baseState(): AgentState {
  return {
    status: 'idle',
    sessionId: 'sess-1',
    cwd: '/work',
    model: 'mock-model',
    balanceCents: 1234,
    promptTokens: 0,
    completionTokens: 0,
    transcript: [],
    pendingApproval: null,
    error: null,
  };
}

class FakeController implements AgentController {
  state: AgentState = baseState();
  listeners = new Set<(state: AgentState) => void>();
  submitted: string[] = [];
  approvals: Array<{ id: string; decision: string }> = [];
  interrupted = 0;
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

  approve(id: string, decision: 'once' | 'always' | 'deny'): void {
    this.approvals.push({ id, decision });
  }

  interrupt(): void {
    this.interrupted += 1;
  }

  async newSession(): Promise<void> {
    this.newSessions += 1;
    this.setState({ transcript: [], sessionId: 'sess-2' });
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

describe('EntryView', () => {
  it('renders user, assistant markdown, reasoning and tool entries', () => {
    const user: TranscriptEntry = { id: 'u1', kind: 'user', text: 'hello there' };
    const userView = render(<EntryView entry={user} width={80} theme={theme} />);
    expect(userView.lastFrame()).toContain('❯ hello there');
    userView.unmount();

    const assistant: TranscriptEntry = {
      id: 'a1',
      kind: 'assistant',
      text: '# Heading\n\nSome **bold** and `code`\n\n- item one\n- item two',
    };
    const assistantView = render(<EntryView entry={assistant} width={80} theme={theme} />);
    const assistantFrame = assistantView.lastFrame() ?? '';
    expect(assistantFrame).toContain('Heading');
    expect(assistantFrame).toContain('bold');
    expect(assistantFrame).toContain('code');
    expect(assistantFrame).toContain('item one');
    assistantView.unmount();

    const reasoning: TranscriptEntry = {
      id: 'r1',
      kind: 'reasoning',
      text: Array.from({ length: 12 }, (_, i) => `reasoning-line-${i}`).join('\n'),
    };
    const collapsed = render(
      <EntryView entry={reasoning} width={80} theme={theme} reasoningElapsedMs={12000} reasoningTokens={1200} />,
    );
    expect(collapsed.lastFrame()).toContain('Thought (12s · 1.2k tokens)');
    expect(collapsed.lastFrame()).not.toContain('reasoning-line-0');
    collapsed.unmount();

    const live = render(
      <EntryView entry={reasoning} width={80} theme={theme} live reasoningElapsedMs={12000} reasoningTokens={1200} />,
    );
    expect(live.lastFrame()).toContain('Thinking…');
    expect(live.lastFrame()).toContain('reasoning-line-0');
    expect(live.lastFrame()).toContain('+4 lines');
    live.unmount();

    const tool: TranscriptEntry = {
      id: 't1',
      kind: 'tool',
      text: 'write_file',
      tool: {
        name: 'write_file',
        arguments: { path: 'src/a.ts', content: 'one\ntwo' },
        status: 'done',
        result: 'Wrote 7 bytes to src/a.ts',
      },
    };
    const toolView = render(<EntryView entry={tool} width={80} theme={theme} />);
    const toolFrame = toolView.lastFrame() ?? '';
    expect(toolFrame).toContain('✓');
    expect(toolFrame).toContain('write_file');
    expect(toolFrame).toContain('src/a.ts');
    expect(toolFrame).toContain('+ one');
    expect(toolFrame).toContain('+ two');
    toolView.unmount();
  });
});

describe('ApprovalPanel', () => {
  const request: ApprovalRequest = {
    id: 'req-1',
    tool: 'run_command',
    permission: 'exec',
    target: 'npm test',
    arguments: { command: 'npm test' },
  };

  it('renders the target and options and handles y/a/n keys', async () => {
    const decisions: string[] = [];
    const view = render(
      <ApprovalPanel request={request} theme={theme} width={80} onDecision={(d) => decisions.push(d)} />,
    );
    await wait();
    expect(view.lastFrame()).toContain('run_command');
    expect(view.lastFrame()).toContain('npm test');
    expect(view.lastFrame()).toContain('[y] allow once');
    view.stdin.write('y');
    await wait();
    view.stdin.write('a');
    await wait();
    view.stdin.write('n');
    await wait();
    expect(decisions).toEqual(['once', 'always', 'deny']);
    view.unmount();
  });

  it('supports arrow navigation plus Enter', async () => {
    const decisions: string[] = [];
    const view = render(
      <ApprovalPanel request={request} theme={theme} width={80} onDecision={(d) => decisions.push(d)} />,
    );
    await wait();
    view.stdin.write('\x1b[B');
    await wait();
    view.stdin.write('\r');
    await wait();
    expect(decisions).toEqual(['always']);
    view.unmount();
  });
});

describe('CommandPalette', () => {
  it('filters commands and handles empty matches', () => {
    const view = render(<CommandPalette query="/se" selectedIndex={0} width={80} theme={theme} />);
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('/sessions');
    expect(frame).not.toContain('/help');
    view.rerender(<CommandPalette query="/zzzz" selectedIndex={0} width={80} theme={theme} />);
    expect(view.lastFrame()).toContain('No matching commands');
    view.unmount();
    expect(moveSelection(0, -1, 3)).toBe(2);
    expect(moveSelection(2, 1, 3)).toBe(0);
  });

  it('navigates with arrow keys in a stateful harness', async () => {
    function Harness() {
      const [selected, setSelected] = useState(0);
      useInput((_input, key) => {
        if (key.downArrow) setSelected((value) => moveSelection(value, 1, 3));
        if (key.upArrow) setSelected((value) => moveSelection(value, -1, 3));
      });
      return (
        <Box flexDirection="column">
          <Text>selected={selected}</Text>
          <CommandPalette query="/" selectedIndex={selected} width={80} theme={theme} />
        </Box>
      );
    }
    const view = render(<Harness />);
    await wait();
    expect(view.lastFrame()).toContain('selected=0');
    view.stdin.write('\x1b[B');
    await wait();
    expect(view.lastFrame()).toContain('selected=1');
    view.stdin.write('\x1b[A');
    await wait();
    expect(view.lastFrame()).toContain('selected=0');
    view.unmount();
  });
});

describe('StatusBar spinner', () => {
  it('shows braille spinner, elapsed seconds and token counters', () => {
    const state = {
      ...baseState(),
      status: 'streaming' as const,
      promptTokens: 1200,
      completionTokens: 340,
    };
    const view = render(
      <StatusBar state={state} startedAt={1000} now={8000} tick={0} theme={theme} width={80} />,
    );
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('⠋ Thinking… (7s · ↑ 1.2k ↓ 340)');
    expect(frame).toContain('Esc interrupt');
    view.unmount();
  });
});

describe('App slash commands and input history', () => {
  it('opens the palette, navigates with arrows and dispatches without sending to the model', async () => {
    const controller = new FakeController();
    const dispatcher = new FakeDispatcher();
    const view = render(
      <App
        controller={controller}
        dispatcher={dispatcher}
        version="0.2.0"
        theme={theme}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    view.stdin.write('/');
    await wait();
    expect(view.lastFrame()).toContain('/help');
    view.stdin.write('\x1b[B');
    await wait();
    view.stdin.write('\r');
    await wait();
    expect(dispatcher.calls[0]?.name).toBe('sessions');
    expect(controller.submitted).toEqual([]);
    view.unmount();
  });

  it('never submits a slash line to the model, even when unknown', async () => {
    const controller = new FakeController();
    const dispatcher = new FakeDispatcher();
    dispatcher.result = { lines: ['Unknown command: /foo — type /help'], error: true };
    const view = render(
      <App
        controller={controller}
        dispatcher={dispatcher}
        version="0.2.0"
        theme={theme}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    view.stdin.write('/foo');
    await wait();
    view.stdin.write('\r');
    await wait();
    expect(controller.submitted).toEqual([]);
    expect(dispatcher.calls[0]?.name).toBe('foo');
    expect(view.lastFrame()).toContain('type /help');
    view.unmount();
  });

  it('recalls submitted input with Up/Down and persists per-session history', async () => {
    const controller = new FakeController();
    const dispatcher = new FakeDispatcher();
    const history = createMemoryHistoryStore({ 'sess-1': ['earlier'] });
    const view = render(
      <App
        controller={controller}
        dispatcher={dispatcher}
        version="0.2.0"
        theme={theme}
        history={history}
      />,
    );
    await wait();
    view.stdin.write('hello');
    await wait();
    view.stdin.write('\r');
    await wait();
    expect(controller.submitted).toEqual(['hello']);
    expect(await history.load('sess-1')).toEqual(['earlier', 'hello']);
    expect(view.lastFrame()).not.toContain('hello');
    view.stdin.write('\x1b[A');
    await wait();
    expect(view.lastFrame()).toContain('hello');
    view.stdin.write('\x1b[A');
    await wait();
    expect(view.lastFrame()).toContain('earlier');
    view.stdin.write('\x1b[B');
    await wait();
    expect(view.lastFrame()).toContain('hello');
    view.unmount();
  });

  it('clears and starts new sessions via dispatcher effects', async () => {
    const controller = new FakeController();
    controller.setState({
      transcript: [{ id: 'u1', kind: 'user', text: 'old message' }],
    });
    const dispatcher = new FakeDispatcher();
    const view = render(
      <App
        controller={controller}
        dispatcher={dispatcher}
        version="0.2.0"
        theme={theme}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    expect(view.lastFrame()).toContain('old message');

    dispatcher.result = { lines: ['Transcript cleared (session continues).'], effect: { type: 'clear' } };
    view.stdin.write('/clear');
    await wait();
    view.stdin.write('\r');
    await wait();
    expect(view.lastFrame()).toContain('Transcript cleared');
    // Inline mode keeps already-printed lines in terminal scrollback; the live view is cleared.
    expect(view.lastFrame()).toContain('old message');

    dispatcher.result = { lines: [], effect: { type: 'new' } };
    view.stdin.write('/new');
    await wait();
    view.stdin.write('\r');
    await wait();
    expect(controller.newSessions).toBe(1);
    view.unmount();
  });
});
