import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { AgentController, AgentState, ApprovalRequest, TranscriptEntry } from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { App } from '../src/ui/app.js';
import { InputBox } from '../src/ui/components/InputBox.js';
import { ApprovalPanel } from '../src/ui/components/ApprovalPanel.js';
import { StatusBar } from '../src/ui/components/StatusBar.js';
import { resolveUiMode } from '../src/ui/render.js';
import { resolveTheme } from '../src/ui/theme.js';
import { createInputState } from '../src/ui/inputModel.js';

const theme = resolveTheme({}, false);

function wait(ms = 25): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function baseState(): AgentState {
  return {
    status: 'idle',
    sessionId: 'sess-1234567890',
    cwd: '/work/project',
    model: 'mock-model',
    balanceCents: 36,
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

describe('inline default and opt-in fullscreen', () => {
  it('resolves inline mode by default and only enters fullscreen with opt-in', () => {
    expect(resolveUiMode({}, true)).toBe('inline');
    expect(resolveUiMode({ ORDODEV_NO_ALT_SCREEN: '1' }, true)).toBe('inline');
    expect(resolveUiMode({ ORDODEV_FULLSCREEN: '1' }, false)).toBe('inline');
    expect(resolveUiMode({ ORDODEV_FULLSCREEN: '1' }, true)).toBe('fullscreen');
  });

  it('renders inline without alternate-screen escape sequences and prints banner once', async () => {
    const controller = new FakeController();
    const dispatcher = new FakeDispatcher();
    const view = render(
      <App controller={controller} dispatcher={dispatcher} version="0.3.0" theme={theme} />,
    );
    await wait();
    const frame = view.lastFrame() ?? '';
    expect(frame).not.toContain('\x1b[?1049h');
    expect(frame).toContain('OrdoDev 0.3.0');
    expect(frame).toContain('mock-model');
    expect(frame).toContain('sess-123');
    expect(frame).toContain('/work/project');
    expect(frame.split('OrdoDev 0.3.0').length - 1).toBe(1);
    view.stdin.write('x');
    await wait();
    expect((view.lastFrame() ?? '').split('OrdoDev 0.3.0').length - 1).toBe(1);
    view.unmount();
  });
});

describe('static transcript and bounded live region', () => {
  it('emits finalized entries once and flushes the idle tail', async () => {
    const controller = new FakeController();
    controller.setState({
      transcript: [
        { id: 'u1', kind: 'user', text: 'first question' },
        { id: 'a1', kind: 'assistant', text: 'completed answer' },
      ],
    });
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.3.0"
        theme={theme}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('first question');
    expect(frame).toContain('completed answer');
    expect(frame.split('first question').length - 1).toBe(1);
    view.stdin.write('typing');
    await wait();
    const after = view.lastFrame() ?? '';
    expect(after.split('first question').length - 1).toBe(1);
    expect(after).toContain('typing');
    view.unmount();
  });

  it('streams only a bounded live tail while the rest is static', async () => {
    const controller = new FakeController();
    controller.setState({
      status: 'streaming',
      transcript: [
        { id: 'u1', kind: 'user', text: 'done prompt' },
        {
          id: 'a1',
          kind: 'assistant',
          text: Array.from({ length: 25 }, (_, index) => `stream-line-${index}`).join('\n'),
        },
      ],
    });
    const view = render(
      <App controller={controller} dispatcher={new FakeDispatcher()} version="0.3.0" theme={theme} />,
    );
    await wait();
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('done prompt');
    expect(frame).toContain('stream-line-0');
    expect(frame).not.toContain('stream-line-24');
    expect(frame).toContain('+18 lines');
    view.unmount();
  });
});

describe('type and queue while running', () => {
  it('accepts composer input during streaming and shows the queued message', async () => {
    const controller = new FakeController();
    controller.setState({ status: 'streaming' });
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.3.0"
        theme={theme}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    view.stdin.write('follow up');
    await wait();
    expect(view.lastFrame()).toContain('follow up');
    view.stdin.write('\r');
    await wait();
    expect(controller.submitted).toEqual([]);
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('queued:');
    expect(frame).toContain('follow up');
    expect(frame).toContain('Ask OrdoDev to do anything');
    view.unmount();
  });

  it('auto-submits the first queued message when the turn becomes idle', async () => {
    const controller = new FakeController();
    controller.setState({ status: 'streaming' });
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.3.0"
        theme={theme}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    view.stdin.write('first queued');
    await wait();
    view.stdin.write('\r');
    await wait();
    view.stdin.write('second queued');
    await wait();
    view.stdin.write('\r');
    await wait();
    expect(controller.submitted).toEqual([]);
    controller.setState({ status: 'idle' });
    await wait(40);
    expect(controller.submitted).toEqual(['first queued']);
    view.unmount();
  });

  it('Esc interrupts and the queued prompt is sent once idle', async () => {
    const controller = new FakeController();
    controller.setState({ status: 'streaming' });
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.3.0"
        theme={theme}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    view.stdin.write('after stop');
    await wait();
    view.stdin.write('\r');
    await wait();
    view.stdin.write('\x1b');
    await wait();
    expect(controller.interrupted).toBe(1);
    controller.setState({ status: 'idle' });
    await wait(40);
    expect(controller.submitted).toEqual(['after stop']);
    view.unmount();
  });

  it('allows typing into the queue during approval while y/a/n still decide', async () => {
    const controller = new FakeController();
    const request: ApprovalRequest = {
      id: 'req-1',
      tool: 'run_command',
      permission: 'exec',
      target: 'npm test',
      arguments: { command: 'npm test' },
    };
    controller.setState({ status: 'awaiting_approval', pendingApproval: request });
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.3.0"
        theme={theme}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    expect(view.lastFrame()).toContain('Allow OrdoDev to run: npm test?');
    view.stdin.write('hello world');
    await wait();
    expect(view.lastFrame()).toContain('hello world');
    view.stdin.write('\r');
    await wait();
    expect(view.lastFrame()).toContain('queued:');
    expect(controller.approvals).toEqual([]);
    view.stdin.write('y');
    await wait();
    expect(controller.approvals).toEqual([{ id: 'req-1', decision: 'once' }]);
    controller.setState({ status: 'idle', pendingApproval: null });
    await wait(40);
    expect(controller.submitted).toEqual(['hello world']);
    view.unmount();
  });
});

describe('transcript scroll mode', () => {
  function manyEntries(): TranscriptEntry[] {
    return Array.from({ length: 30 }, (_, index) => ({
      id: `e${index}`,
      kind: index % 2 === 0 ? 'user' : 'assistant',
      text: `transcript entry number ${index}`,
    }));
  }

  it('enters with PgUp, shows scrollback hint and exits on End or Esc', async () => {
    const controller = new FakeController();
    controller.setState({ transcript: manyEntries() });
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.3.0"
        theme={theme}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    view.stdin.write('\x1b[5~');
    await wait();
    expect(view.lastFrame()).toContain('scrollback');
    expect(view.lastFrame()).toContain('End to return');
    view.stdin.write('\x1b[6~');
    await wait();
    view.stdin.write('\x1b[4~');
    await wait();
    expect(view.lastFrame()).not.toContain('End to return');

    view.stdin.write('\x1b[5~');
    await wait();
    expect(view.lastFrame()).toContain('End to return');
    view.stdin.write('\x1b');
    await wait();
    expect(view.lastFrame()).not.toContain('End to return');

    view.stdin.write('\x15');
    await wait();
    expect(view.lastFrame()).toContain('End to return');
    view.stdin.write('new message');
    await wait();
    expect(view.lastFrame()).not.toContain('End to return');
    expect(view.lastFrame()).toContain('new message');
    view.unmount();
  });
});

describe('Codex-style components', () => {
  it('InputBox renders the prompt glyph, placeholder and Arabic text', () => {
    const empty = render(
      <InputBox state={createInputState()} width={60} theme={theme} />,
    );
    expect(empty.lastFrame()).toContain('›');
    expect(empty.lastFrame()).toContain('Ask OrdoDev to do anything');
    empty.unmount();

    const arabic = render(
      <InputBox state={createInputState('مرحبا npm test')} width={60} theme={theme} />,
    );
    expect(arabic.lastFrame()).toContain('مرحبا npm test');
    expect(arabic.lastFrame()).toContain('›');
    arabic.unmount();
  });

  it('ApprovalPanel shows the Codex-style question and numbered options', async () => {
    const request: ApprovalRequest = {
      id: 'req-2',
      tool: 'run_command',
      permission: 'exec',
      target: 'npm test',
      arguments: { command: 'npm test' },
    };
    const decisions: string[] = [];
    const view = render(
      <ApprovalPanel request={request} theme={theme} width={80} onDecision={(d) => decisions.push(d)} />,
    );
    await wait();
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('Allow OrdoDev to run: npm test?');
    expect(frame).toContain('1. Yes');
    expect(frame).toContain('2. Yes, always for this session');
    expect(frame).toContain('3. No');
    view.stdin.write('\x1b[B');
    await wait();
    view.stdin.write('\r');
    await wait();
    expect(decisions).toEqual(['always']);
    view.unmount();
  });

  it('StatusBar includes model, cwd, tokens, balance and active spinner', () => {
    const state: AgentState = {
      ...baseState(),
      status: 'streaming',
      model: 'model-x',
      promptTokens: 1200,
      completionTokens: 340,
      balanceCents: 36,
    };
    const view = render(
      <StatusBar state={state} startedAt={1000} now={8000} tick={0} theme={theme} width={120} />,
    );
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('⠋ Thinking… (7s');
    expect(frame).toContain('model-x');
    expect(frame).toContain('/work/project');
    expect(frame).toContain('1.5k tok');
    expect(frame).toContain('ctx');
    expect(frame).toContain('$0.36');
    expect(frame).toContain('? for shortcuts');
    view.unmount();
  });

  it('uses ASCII glyphs when ORDODEV_ASCII is set', () => {
    const asciiTheme = resolveTheme({ ORDODEV_ASCII: '1' }, true);
    const view = render(
      <InputBox state={createInputState()} width={60} theme={asciiTheme} />,
    );
    expect(view.lastFrame()).toContain('>');
    expect(view.lastFrame()).toContain('Ask OrdoDev to do anything');
    view.unmount();
  });
});

describe('app composer flows and slash palette', () => {
  it('supports backslash continuation and Ctrl+J newline', async () => {
    const controller = new FakeController();
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.3.0"
        theme={theme}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    view.stdin.write('first\\');
    await wait();
    view.stdin.write('\r');
    await wait();
    view.stdin.write('second');
    await wait();
    view.stdin.write('\r');
    await wait();
    expect(controller.submitted).toEqual(['first\nsecond']);

    view.stdin.write('line one');
    await wait();
    view.stdin.write('\n');
    await wait();
    expect(view.lastFrame()).toContain('line one');
    view.unmount();
  });

  it('arms Ctrl+C once and quits on the second press', async () => {
    const controller = new FakeController();
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.3.0"
        theme={theme}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    view.stdin.write('\x03');
    await wait();
    expect(view.lastFrame()).toContain('Press Ctrl+C again to quit');
    view.stdin.write('\x03');
    await wait();
    expect(controller.quitCalls).toBe(1);
    view.unmount();
  });

  it('filters the slash palette case-insensitively and completes with Tab', async () => {
    const controller = new FakeController();
    const dispatcher = new FakeDispatcher();
    const view = render(
      <App
        controller={controller}
        dispatcher={dispatcher}
        version="0.3.0"
        theme={theme}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    view.stdin.write('/SE');
    await wait();
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('/sessions');
    expect(frame).not.toContain('/help');
    view.stdin.write('\t');
    await wait();
    expect(view.lastFrame()).toContain('/sessions');
    view.unmount();
  });
});
