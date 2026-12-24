import React from 'react';
import { describe, expect, it } from 'vitest';
import { render } from 'ink-testing-library';
import type { AgentController, AgentState } from '../src/core/types.js';
import { App } from '../src/ui/app.js';
import { resolveTheme } from '../src/ui/theme.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import type { CommandDispatcher } from '../src/cli/commands/types.js';

const plain = resolveTheme({ NO_COLOR: '1' }, true);

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await wait(5);
  }
}

describe('update notice UI line', () => {
  it('prints the update line after the startup banner without blocking the UI', async () => {
    const state: AgentState = {
      status: 'idle',
      sessionId: 'sess-1',
      cwd: '/work/project',
      model: 'Ordo',
      balanceCredits: 50,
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
    const listeners = new Set<(next: AgentState) => void>();
    const controller = {
      getState: () => state,
      subscribe(listener: (next: AgentState) => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      submit: async () => undefined,
      approve: () => undefined,
      interrupt: () => undefined,
      newSession: async () => undefined,
      quit: () => undefined,
    } as unknown as AgentController;
    const dispatcher: CommandDispatcher = { dispatch: async () => ({ lines: [] }) };
    const view = render(
      <App
        controller={controller}
        dispatcher={dispatcher}
        version="0.17.0"
        theme={plain}
        mode="inline"
        sticky={false}
        size={{ columns: 80, rows: 24 }}
        history={createMemoryHistoryStore()}
        updateCheck={async () => 'Update available 0.16.0 → 0.17.0 · npm i -g ordodev@latest'}
      />,
    );
    try {
      await waitFor(() => (view.lastFrame() ?? '').includes('Update available 0.16.0 → 0.17.0'));
      const frame = view.lastFrame() ?? '';
      const bannerIndex = frame.indexOf('Welcome to OrdoDev');
      const noticeIndex = frame.indexOf('Update available');
      expect(bannerIndex).toBeGreaterThanOrEqual(0);
      expect(noticeIndex).toBeGreaterThan(bannerIndex);
      expect(frame).toContain('npm i -g ordodev@latest');
    } finally {
      view.unmount();
    }
  });
});
