import React from 'react';
import { describe, it } from 'vitest';
import { render } from 'ink-testing-library';
import type { AgentController, AgentState } from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { App } from '../src/ui/app.js';

const state: AgentState = {
  status: 'streaming',
  sessionId: '2af7c2f2-aaaa-bbbb',
  cwd: 'C:\\Users\\shrif\\Desktop\\projectlap',
  model: 'deepseek-v4.1-flash',
  balanceCredits: 36,
  costCredits: 0,
  promptTokens: 1200,
  completionTokens: 340,
  lastPromptTokens: 1200,
  lastCompletionTokens: 340,
  contextWindow: null,
  transcript: [
    { id: 'u1', kind: 'user', text: 'اعمل ملف hello.py يطبع hi وجرب تشغله' },
    { id: 'r1', kind: 'reasoning', text: 'I will create hello.py and run it to verify output.' },
    {
      id: 't1', kind: 'tool', text: 'write_file', tool: {
        name: 'write_file', arguments: { path: 'hello.py', content: "print('hi')\n" },
        status: 'done', result: 'ok: wrote hello.py (11 bytes)',
      },
    },
    {
      id: 'a1', kind: 'assistant', text: 'تم إنشاء الملف:\n\n```python\nprint("hi")\n```\n\nدلوقتي هشغله:\n- الخطوة 1\n- الخطوة 2',
    },
    {
      id: 't2', kind: 'tool', text: 'run_command', tool: {
        name: 'run_command', arguments: { command: 'python hello.py' },
        status: 'done', result: 'hi',
      },
    },
  ],
  pendingApproval: null,
  error: null,
};

class FakeController implements AgentController {
  state: AgentState = state;
  listeners = new Set<(s: AgentState) => void>();
  getState() { return this.state; }
  subscribe(l: (s: AgentState) => void) { this.listeners.add(l); return () => this.listeners.delete(l); }
  async submit() {}
  approve() {}
  interrupt() {}
  async newSession() {}
  quit() {}
}

const dispatcher: CommandDispatcher = {
  async dispatch(_inv: SlashInvocation): Promise<CommandResult> { return { lines: [] }; },
};

describe('frame', () => {
  it('prints', () => {
    const view = render(
      <App controller={new FakeController()} dispatcher={dispatcher} version="0.3.0" history={createMemoryHistoryStore()} mode="inline" size={{ columns: 100, rows: 30 }} />,
    );
    console.log('\n=====FRAME=====\n' + (view.lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '') + '\n=====END=====');
    view.unmount();
  });
});
