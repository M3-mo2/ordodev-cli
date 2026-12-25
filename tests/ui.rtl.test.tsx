import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { AgentController, AgentState } from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { App } from '../src/ui/app.js';
import { InputBox, composerBorderStyle } from '../src/ui/components/InputBox.js';
import { StatusBar } from '../src/ui/components/StatusBar.js';
import { createInputState, insertMention, insertPaste } from '../src/ui/inputModel.js';
import { resolveTheme } from '../src/ui/theme.js';
import { makeTempDir } from './helpers/fakes.js';

const plain = resolveTheme({ NO_COLOR: '1' }, true);
const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);

function wait(ms = 30): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function baseState(cwd = '/work/project'): AgentState {
  return {
    status: 'idle',
    sessionId: 'sess-1',
    cwd,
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
  async submit(text: string): Promise<void> {
    this.submitted.push(text);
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

class FakeDispatcher implements CommandDispatcher {
  calls: SlashInvocation[] = [];
  result: CommandResult = { lines: [] };
  async dispatch(invocation: SlashInvocation): Promise<CommandResult> {
    this.calls.push(invocation);
    return this.result;
  }
}

afterEach(() => cleanup());

function arabicCount(text: string): number {
  return (text.match(/[\u0600-\u06FF]/g) ?? []).length;
}

describe('luminous composer', () => {
  it('uses the dedicated bright composerBorder role, dim idle and brighter when active', () => {
    const idle = composerBorderStyle(vivid, false, false);
    expect(idle.colorRole).toBe('composerBorder');
    expect(idle.color).toBe(vivid.roles.composerBorder);
    expect(vivid.roles.composerBorder).toMatch(/^#[0-9a-f]{6}$/);
    expect(idle.bold).toBe(false);
    expect(idle.dim).toBe(false);
    expect(composerBorderStyle(vivid, true, false).color).toBe(vivid.roles.composerBorder);
    expect(composerBorderStyle(vivid, false, true).color).toBe(vivid.roles.composerBorder);
    expect(composerBorderStyle(plain, false, false).color).toBeUndefined();
    const view = render(<InputBox state={createInputState()} width={60} theme={vivid} />);
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('─');
    expect(frame).not.toContain('╭');
    expect(frame).not.toContain('╰');
    expect(frame).toContain('What can I do for you?');
    view.unmount();
  });

  it('renders 200-char Arabic without clipping and keeps mention/paste chips intact', () => {
    const text = 'مرحبا بالعالم '.repeat(16).trim();
    const view = render(<InputBox state={createInputState(text)} width={60} theme={plain} />);
    const frame = view.lastFrame() ?? '';
    expect(frame).not.toContain('…');
    expect(arabicCount(frame)).toBe(arabicCount(text));
    view.unmount();

    let state = createInputState('اعمل ');
    state = insertMention(state, 5, 5, 'src/code.py');
    state = insertTextSafe(state, ' وجربه');
    state = insertPaste(state, 'line1\nline2\nline3\nline4');
    const mixed = render(<InputBox state={state} width={72} theme={plain} />);
    const mixedFrame = mixed.lastFrame() ?? '';
    expect(mixedFrame).toContain('@src/code.py');
    expect(mixedFrame).toContain('[Pasted text #1');
    mixed.unmount();
  });
});

function insertTextSafe(state: ReturnType<typeof createInputState>, text: string) {
  return { ...state, text: state.text + text, cursor: state.text.length + text.length };
}

describe('pasting through the app', () => {
  it('inserts bracketed multi-line paste as one chip and submits the full text', async () => {
    const controller = new FakeController();
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.6.0"
        theme={plain}
        size={{ columns: 90, rows: 30 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    const pasted = 'line one\nline two\nline three\nline four';
    view.stdin.write(`\x1b[200~${pasted.replace(/\n/g, '\r\n')}\x1b[201~`);
    await wait();
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('[Pasted text #1 +3 lines]');
    expect(frame).not.toContain('line four');
    expect(controller.submitted).toEqual([]);
    view.stdin.write('\r');
    await wait(60);
    expect(controller.submitted).toEqual([pasted]);
    view.unmount();
  });

  it('buffers a bracketed paste split across terminal chunks and handles giant pastes', async () => {
    const controller = new FakeController();
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.6.0"
        theme={plain}
        size={{ columns: 90, rows: 30 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    view.stdin.write('\x1b[200~line one\nli');
    await wait();
    view.stdin.write('ne two\nline three\nline four\x1b[201~');
    await wait();
    expect(view.lastFrame()).toContain('[Pasted text #1');
    view.stdin.write('\r');
    await wait(60);
    expect(controller.submitted).toEqual(['line one\nline two\nline three\nline four']);

    const giant = 'z'.repeat(50 * 1024);
    view.stdin.write(`\x1b[200~${giant}\x1b[201~`);
    await wait(80);
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('[Pasted text #1');
    expect(frame).not.toContain(giant.slice(0, 100));
    view.unmount();
  });

  it('caps a 210 KB paste with a notice', async () => {
    const controller = new FakeController();
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.6.0"
        theme={plain}
        size={{ columns: 90, rows: 30 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    view.stdin.write(`\x1b[200~${'q'.repeat(210 * 1024)}\x1b[201~`);
    await wait(100);
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('Paste truncated to 200 KB.');
    view.unmount();
  });
});

describe('@ mentions through the app', () => {
  it('completes paths under cwd, picks with Tab and expands file content on submit', async () => {
    const temp = await makeTempDir('ordodev-mentions-');
    try {
      await mkdir(join(temp.dir, 'src'), { recursive: true });
      await mkdir(join(temp.dir, 'docs'), { recursive: true });
      await writeFile(join(temp.dir, 'src', 'code.py'), 'print("hello")\n');
      await writeFile(join(temp.dir, 'src', 'util.ts'), 'export const x = 1;\n');
      await writeFile(join(temp.dir, 'docs', 'readme.md'), '# Docs\n');
      const controller = new FakeController();
      controller.state = baseState(temp.dir);
      const view = render(
        <App
          controller={controller}
          dispatcher={new FakeDispatcher()}
          version="0.6.0"
          theme={plain}
          size={{ columns: 100, rows: 30 }}
          history={createMemoryHistoryStore()}
        />,
      );
      await wait();
      view.stdin.write('@');
      await wait(100);
      expect(view.lastFrame()).toContain('@src/');
      view.stdin.write('src/co');
      await wait(100);
      expect(view.lastFrame()).toContain('@src/code.py');
      view.stdin.write('\t');
      await wait(40);
      expect(view.lastFrame()).toContain('@src/code.py');
      view.stdin.write(' وجربه');
      await wait();
      view.stdin.write('\r');
      await wait(100);
      expect(controller.submitted).toHaveLength(1);
      const sent = controller.submitted[0]!;
      expect(sent).toContain('@src/code.py وجربه');
      expect(sent).toContain('<file path="src/code.py">');
      expect(sent).toContain('print("hello")');
      view.unmount();
    } finally {
      await temp.cleanup();
    }
  });

  it('does not open the mention popup alongside the slash palette', async () => {
    const controller = new FakeController();
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.6.0"
        theme={plain}
        size={{ columns: 100, rows: 30 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    view.stdin.write('/');
    await wait();
    expect(view.lastFrame()).toContain('/help');
    view.stdin.write('@');
    await wait();
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('no matches');
    expect(frame).not.toContain('@src/');
    view.unmount();
  });

  it('excludes missing mentions from attachments and shows a clear error', async () => {
    const controller = new FakeController();
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.6.0"
        theme={plain}
        size={{ columns: 100, rows: 30 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait();
    view.stdin.write('اعمل @missing.txt ');
    await wait();
    view.stdin.write('\r');
    await wait(80);
    expect(controller.submitted).toEqual(['اعمل @missing.txt ']);
    expect(view.lastFrame()).toContain('Mention not found: missing.txt');
    view.unmount();
  });
});

describe('final answer and context meter frames', () => {
  it('shows all 80 lines while streaming and finalizes once without +N lines', async () => {
    const controller = new FakeController();
    const answer = Array.from({ length: 80 }, (_, i) => `final-line-${i}`).join('\n');
    controller.setState({
      status: 'streaming',
      transcript: [
        { id: 'u1', kind: 'user', text: 'write it all' },
        { id: 'a1', kind: 'assistant', text: answer },
      ],
    });
    const view = render(
      <App
        controller={controller}
        dispatcher={new FakeDispatcher()}
        version="0.6.0"
        theme={plain}
        size={{ columns: 100, rows: 120 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(50);
    const streaming = view.lastFrame() ?? '';
    expect(streaming).toContain('final-line-0');
    expect(streaming).toContain('final-line-79');
    expect(streaming).not.toContain('+N lines');
    expect(streaming).not.toMatch(/\+\d+ lines/);
    controller.setState({ status: 'idle' });
    await wait(80);
    const finalized = view.lastFrame() ?? '';
    expect(finalized).toContain('final-line-0');
    expect(finalized).toContain('final-line-79');
    expect(finalized.split('final-line-0').length - 1).toBe(1);
    expect(finalized).not.toMatch(/\+\d+ lines/);
    view.unmount();
  });

  it('shows 40k / 1M · 4% used from lastPromptTokens, and no percent without a window', () => {
    const state: AgentState = {
      ...baseState(),
      promptTokens: 999_000,
      completionTokens: 50_000,
      lastPromptTokens: 40_000,
      lastCompletionTokens: 2_000,
      contextWindow: 1_000_000,
    };
    const view = render(
      <StatusBar state={state} startedAt={1000} now={8000} tick={0} theme={plain} width={120} />,
    );
    const frame = view.lastFrame() ?? '';
    expect(frame).toContain('40k / 1M ctx · 4% used');
    expect(frame).toContain('▰▱▱▱');
    expect(frame).not.toContain('999');
    expect(frame).not.toContain('context left');
    view.rerender(
      <StatusBar state={{ ...state, contextWindow: null }} startedAt={1000} now={8000} tick={0} theme={plain} width={120} />,
    );
    const noWindow = view.lastFrame() ?? '';
    expect(noWindow).toContain('40k tok');
    expect(noWindow).not.toContain('%');
    expect(noWindow).not.toContain('▰');
    expect(noWindow).not.toContain('ctx');
    view.rerender(
      <StatusBar
        state={{ ...state, lastPromptTokens: 2_000_000, contextWindow: 1_000_000 }}
        startedAt={1000}
        now={8000}
        tick={0}
        theme={plain}
        width={120}
      />,
    );
    const clamped = view.lastFrame() ?? '';
    expect(clamped).toContain('100% used');
    expect(clamped).toContain('▰▰▰▰');
    view.rerender(
      <StatusBar
        state={{ ...state, lastPromptTokens: 0, contextWindow: 1_000_000 }}
        startedAt={1000}
        now={8000}
        tick={0}
        theme={plain}
        width={120}
      />,
    );
    const zero = view.lastFrame() ?? '';
    expect(zero).toContain('0 / 1M ctx · 0% used');
    expect(zero).toContain('▱▱▱▱');
    view.unmount();
  });
});
