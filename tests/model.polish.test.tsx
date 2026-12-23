import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { AgentController, AgentState } from '../src/core/types.js';
import { displayModel, MODEL_LABEL, sanitizeModelText } from '../src/core/modelLabel.js';
import { formatCliError } from '../src/cli/errorFormat.js';
import { formatBannerLines } from '../src/ui/banner.js';
import { ActivityBar, StatusBar } from '../src/ui/components/StatusBar.js';
import { resolveTheme } from '../src/ui/theme.js';
import { styledLineText, renderEntryLines, styledLinesText } from '../src/ui/entryLines.js';

const theme = resolveTheme({ COLORTERM: 'truecolor' }, true);

function weirdState(): AgentState {
  return {
    status: 'streaming',
    sessionId: 'sess-1',
    cwd: '/work',
    model: 'deepseek-v4.1-flash',
    balanceCredits: 12,
    costCredits: 0,
    promptTokens: 120,
    completionTokens: 30,
    lastPromptTokens: 120,
    lastCompletionTokens: 30,
    contextWindow: null,
    transcript: [],
    pendingApproval: null,
    error: null,
  };
}

class FakeController implements AgentController {
  state = weirdState();
  listeners = new Set<(state: AgentState) => void>();
  getState(): AgentState {
    return this.state;
  }
  subscribe(listener: (state: AgentState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  async submit(): Promise<void> {}
  approve(): void {}
  interrupt(): void {}
  async newSession(): Promise<void> {}
  quit(): void {}
}

afterEach(() => cleanup());

describe('model label hiding', () => {
  it('always returns the literal Ordo and sanitizes model ids in text', () => {
    expect(MODEL_LABEL).toBe('Ordo');
    expect(displayModel('deepseek-v4.1-flash')).toBe('Ordo');
    expect(displayModel()).toBe('Ordo');
    expect(sanitizeModelText('using deepseek-v4.1-flash failed')).toContain('Ordo');
    expect(sanitizeModelText('using deepseek-v4.1-flash failed')).not.toContain('deepseek');
    expect(sanitizeModelText('provider gpt-5-codex error')).toBe('provider Ordo error');
    expect(sanitizeModelText('raw secret-model-id', ['secret-model-id'])).toBe('raw Ordo');
    expect(formatCliError(new Error('claude-sonnet failed'), false)).toBe('Ordo failed');
  });

  it('renders Ordo in banner, status and activity for a weird model name', () => {
    const state = weirdState();
    const banner = formatBannerLines({
      version: '0.5.0',
      model: state.model,
      cwd: state.cwd,
      sessionId: state.sessionId,
      balanceCredits: state.balanceCredits,
      width: 100,
      theme,
    })
      .map(styledLineText)
      .join('\n');
    expect(banner).toContain('Ordo');
    expect(banner).not.toContain('deepseek');
    expect(banner).not.toContain('deepseek-v4.1-flash');

    const status = render(<StatusBar state={state} startedAt={1000} now={2000} tick={0} theme={theme} width={120} />);
    expect(status.lastFrame()).toContain('Ordo');
    expect(status.lastFrame()).not.toContain('deepseek');
    status.unmount();

    const activity = render(
      <ActivityBar state={state} startedAt={1000} now={2000} tick={0} theme={theme} width={120} />,
    );
    expect(activity.lastFrame()).toContain('Ordo');
    expect(activity.lastFrame()).not.toContain('deepseek');
    activity.unmount();
  });

  it('never prints raw model names in rendered transcript entries', () => {
    const lines = renderEntryLines(
      { id: 'e1', kind: 'error', text: 'server error: deepseek-v4.1-flash failed' },
      80,
      theme,
    );
    const text = styledLinesText(lines);
    expect(text).not.toContain('deepseek');
    expect(text).toContain('Ordo');
  });

  it('does not access state.model anywhere in UI modules', async () => {
    const root = join(process.cwd(), 'src', 'ui');
    const files: string[] = [];
    const walk = async (dir: string) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) await walk(path);
        else if (/\.(ts|tsx)$/.test(entry.name)) files.push(path);
      }
    };
    await walk(root);
    for (const file of files) {
      const content = await readFile(file, 'utf8');
      expect(content, file).not.toMatch(/state\.model/);
      expect(content, file).not.toMatch(/\$\{[^}]*(?:state|next|prev)\.model[^}]*\}/);
    }
  });
});
