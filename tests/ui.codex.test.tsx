import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { AgentController, AgentState, ApprovalRequest, TranscriptEntry } from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { App } from '../src/ui/app.js';
import { InputBox } from '../src/ui/components/InputBox.js';
import { ApprovalPanel } from '../src/ui/components/ApprovalPanel.js';
import { ActivityBar, StatusBar } from '../src/ui/components/StatusBar.js';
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

describe('fullscreen default and inline fallback', () => {
  it('resolves inline by default on TTYs and fullscreen behind ORDODEV_FULLSCREEN=1', () => {
    expect(resolveUiMode({}, true)).toBe('inline');
    expect(resolveUiMode({ ORDODEV_INLINE: '1' }, true)).toBe('inline');
    expect(resolveUiMode({ ORDODEV_NO_ALT_SCREEN: '1' }, true)).toBe('inline');
    expect(resolveUiMode({ ORDODEV_FULLSCREEN: '0' }, true)).toBe('inline');
    expect(resolveUiMode({ ORDODEV_FULLSCREEN: '1' }, false)).toBe('inline');
    expect(resolveUiMode({ ORDODEV_FULLSCREEN: '1' }, true)).toBe('fullscreen');
    expect(resolveUiMode({ ORDODEV_INLINE: '1' }, false)).toBe('inline');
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
    expect(frame).toContain('Ordo');
    expect(frame).not.toContain('mock-model');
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

  it('streams the complete assistant answer live while tool output stays bounded', async () => {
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
    expect(frame).toContain('stream-line-24');
    expect(frame).not.toContain('+18 lines');
    view.unmount();
  });
});

describe('type and queue while running', () => {
  it('steers on Enter while streaming and shows the steering indicator', async () => {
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
    expect(controller.submitted).toEqual(['follow up']);
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('steering…');
    expect(frame).not.toContain('Queued follow-up inputs');
    expect(frame).toContain('Ask OrdoDev to do anything');
    view.unmount();
  });

  it('queues with Tab while running and edits the last queued message with Shift+Left', async () => {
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
    view.stdin.write('tab queued');
    await wait();
    expect(view.lastFrame()).toContain('tab hold in queue');
    view.stdin.write('\t');
    await wait();
    expect(controller.submitted).toEqual([]);
    expect(view.lastFrame()).toContain('Queued follow-up inputs');
    expect(view.lastFrame()).toContain('tab queued');
    view.stdin.write('\x1b[1;2D');
    await wait();
    const frame = view.lastFrame() ?? '';
    expect(frame).not.toContain('Queued follow-up inputs');
    expect(frame).toContain('tab queued');
    expect(frame).toContain('›');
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
    view.stdin.write('\t');
    await wait();
    view.stdin.write('second queued');
    await wait();
    view.stdin.write('\t');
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
    view.stdin.write('\t');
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
    expect(view.lastFrame()).toContain('Would you like to run the following command?');
    expect(view.lastFrame()).toContain('$ npm test');
    view.stdin.write('hello world');
    await wait();
    expect(view.lastFrame()).toContain('hello world');
    view.stdin.write('\r');
    await wait();
    expect(view.lastFrame()).toContain('steering…');
    expect(view.lastFrame()).not.toContain('Queued follow-up inputs');
    expect(controller.submitted).toEqual(['hello world']);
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

  it('enters with PgUp, shows transcript header/hints and exits on End or Esc', async () => {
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
    expect(view.lastFrame()).toContain('/ T R A N S C R I P T');
    expect(view.lastFrame()).toContain('q close');
    view.stdin.write('\x1b[6~');
    await wait();
    view.stdin.write('\x1b[4~');
    await wait();
    expect(view.lastFrame()).not.toContain('/ T R A N S C R I P T');

    view.stdin.write('\x1b[5~');
    await wait();
    expect(view.lastFrame()).toContain('/ T R A N S C R I P T');
    view.stdin.write('\x1b');
    await wait();
    expect(view.lastFrame()).not.toContain('/ T R A N S C R I P T');

    view.stdin.write('\x15');
    await wait();
    expect(view.lastFrame()).toContain('/ T R A N S C R I P T');
    view.stdin.write('q');
    await wait();
    expect(view.lastFrame()).not.toContain('/ T R A N S C R I P T');

    view.stdin.write('\x14');
    await wait();
    expect(view.lastFrame()).toContain('/ T R A N S C R I P T');
    view.stdin.write('\x14');
    await wait();
    expect(view.lastFrame()).not.toContain('/ T R A N S C R I P T');

    view.stdin.write('\x15');
    await wait();
    expect(view.lastFrame()).toContain('/ T R A N S C R I P T');
    view.stdin.write('new message');
    await wait();
    expect(view.lastFrame()).not.toContain('/ T R A N S C R I P T');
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
    expect(arabic.lastFrame()).toContain('npm test ابحرم');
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
    expect(frame).toContain('Would you like to run the following command?');
    expect(frame).toContain('$ npm test');
    expect(frame).toContain('1. Yes, proceed');
    expect(frame).toContain("2. Yes, and don't ask again for this command in this session");
    expect(frame).toContain('3. No, and tell OrdoDev what to do differently');
    expect(frame).toContain('Press enter to confirm or esc to cancel');
    view.stdin.write('\x1b[B');
    await wait();
    view.stdin.write('\r');
    await wait();
    expect(decisions).toEqual(['always']);
    view.unmount();
  });

  it('ActivityBar shows Codex Working line and StatusBar shows meta/footer', () => {
    const state: AgentState = {
      ...baseState(),
      status: 'streaming',
      model: 'model-x',
      promptTokens: 1200,
      completionTokens: 340,
      lastPromptTokens: 1200,
      lastCompletionTokens: 340,
      contextWindow: 128000,
      balanceCredits: 12,
    costCredits: 0,
    };
    const activityView = render(
      <ActivityBar state={state} startedAt={1000} now={8000} tick={0} theme={theme} width={120} />,
    );
    expect(activityView.lastFrame()).toMatch(/⠋ Working \(7s · ↑1\.5k · esc to interrupt\)/);
    activityView.unmount();
    const view = render(
      <StatusBar state={state} startedAt={1000} now={8000} tick={0} theme={theme} width={120} />,
    );
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('Ordo');
    expect(frame).not.toContain('model-x');
    expect(frame).toContain('/work/project');
    expect(frame).toContain('1.2k / 128k ctx · 1% used');
    expect(frame).toContain('12.00 cr');
    expect(frame).toContain('esc to interrupt');
    expect(frame).not.toContain('context left');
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

  it('quits on Ctrl+C when idle and quits with Ctrl+Q', async () => {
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
    expect(controller.quitCalls).toBe(1);
    view.unmount();
  });

  it('cancels the running turn on first Ctrl+C and exits on the second', async () => {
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
    view.stdin.write('\x03');
    await wait();
    expect(controller.interrupted).toBe(1);
    expect(controller.quitCalls).toBe(0);
    expect(view.lastFrame()).toContain('Ctrl+C cancels turn');
    view.stdin.write('\x03');
    await wait();
    expect(controller.quitCalls).toBe(1);
    view.unmount();
  });

  it('quits with Ctrl+Q', async () => {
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
    view.stdin.write('\x11');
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
    expect(frame).not.toContain('Show commands and keybindings');
    view.stdin.write('\t');
    await wait();
    expect(view.lastFrame()).toContain('/sessions');
    view.unmount();
  });
});

describe('animated banner reveal', () => {
  it('runs a finite reveal on colour TTYs and settles to one static banner', async () => {
    const controller = new FakeController();
    const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.5.0"
        theme={vivid}
        size={{ columns: 100, rows: 30 }}
        animateBanner
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(40);
    expect(view.lastFrame()).not.toContain('OrdoDev 0.5.0');
    expect(view.lastFrame()).not.toContain('\x1b[?1049h');
    await wait(900);
    const frame = view.lastFrame() ?? '';
    expect(frame.split('OrdoDev 0.5.0')).toHaveLength(2);
    expect(frame).toContain('Welcome to OrdoDev');
    view.unmount();
  });
});
