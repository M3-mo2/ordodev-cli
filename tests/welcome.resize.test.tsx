import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { AgentController, AgentState, TranscriptEntry } from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { App } from '../src/ui/app.js';
import { resolveTheme } from '../src/ui/theme.js';
import { displayWidth } from '../src/ui/width.js';
import { TerminalModel } from './helpers/terminalModel.js';

const plain = resolveTheme({ NO_COLOR: '1' }, false);
const termuxPlain = resolveTheme(
  { NO_COLOR: '1', TERM: 'xterm-256color', PREFIX: '/data/data/com.termux/files/usr' },
  true,
);

function wait(ms = 40): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function baseState(overrides: Partial<AgentState> = {}): AgentState {
  return {
    status: 'idle',
    sessionId: 'sess-storm',
    cwd: '/data/data/com.termux/files/home/project',
    model: 'Ordo',
    balanceCredits: 49.85,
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

class StormController implements AgentController {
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

class Dispatcher implements CommandDispatcher {
  async dispatch(_invocation: SlashInvocation): Promise<CommandResult> {
    return { lines: [] };
  }
}

afterEach(() => cleanup());

function feed(view: { frames: string[] }, model: TerminalModel, from: number): number {
  for (let index = from; index < view.frames.length; index += 1) {
    model.write(view.frames[index]!);
  }
  return view.frames.length;
}

function applySize(
  view: ReturnType<typeof render>,
  model: TerminalModel,
  columns: number,
  rows: number,
): void {
  Object.defineProperty(view.stdout, 'columns', { value: columns, configurable: true });
  Object.defineProperty(view.stdout, 'rows', { value: rows, configurable: true });
  model.resize(columns, rows);
  view.stdout.emit('resize');
}

function screenRows(model: TerminalModel): string[] {
  return Array.from({ length: model.rows }, (_, index) => model.row(index));
}

function assertValidFrame(model: TerminalModel, columns: number, rows: number): void {
  expect(model.rows).toBe(rows);
  expect(model.columns).toBe(columns);
  expect(model.altScreen).toBe(false);
  const rowsText = screenRows(model);
  for (const row of rowsText) {
    expect(displayWidth(row)).toBeLessThanOrEqual(columns);
  }
  const joined = rowsText.join('\n');
  // Composer/footer remains visible and sane at every size.
  expect(joined).toMatch(/What can I do for you|Ordo \/|› |\? (?:for )?shortcuts|Ctrl\+C/);
  // Never multiple composer borders stacked by a stale geometry.
  const composerRows = rowsText.filter((row) => row.includes('What can I do for you?'));
  expect(composerRows.length).toBeLessThanOrEqual(1);
  const topBorders = rowsText.filter((row) => row.trimEnd().endsWith('╮'));
  expect(topBorders.length).toBeLessThanOrEqual(2);
}

describe('TUI sticky-footer resize storm on Termux-like environment', () => {
  it('keeps valid geometry through 120x40 → 40x20 → 80x24 → 30x12 → 120x40 and rotation toggles', async () => {
    const previous = {
      TERM: process.env.TERM,
      PREFIX: process.env.PREFIX,
      ORDODEV_STICKY: process.env.ORDODEV_STICKY,
    };
    process.env.TERM = 'xterm-256color';
    process.env.PREFIX = '/data/data/com.termux/files/usr';
    delete process.env.ORDODEV_STICKY;
    const controller = new StormController();
    controller.setState(
      baseState({
        transcript: [{ id: 'u1', kind: 'user', text: 'storm transcript marker' }],
        status: 'streaming',
      }),
    );
    try {
      const view = render(
        <App
          controller={controller}
          dispatcher={new Dispatcher()}
          version="0.15.0"
          theme={termuxPlain}
          mode="inline"
          sticky
          animateBanner={false}
          history={createMemoryHistoryStore()}
        />,
      );
      await wait(80);
      const model = new TerminalModel({ columns: 120, rows: 40 });
      let next = feed(view, model, 0);
      expect(model.text()).toMatch(/OrdoDev|Welcome to OrdoDev/);
      expect(model.allText()).toContain('storm transcript marker');
      assertValidFrame(model, 120, 40);

      const sequence: Array<[number, number]> = [
        [40, 20],
        [80, 24],
        [30, 12],
        [120, 40],
        // quick rotation-like toggles coalesced into a frame
        [40, 20],
        [120, 40],
        [40, 20],
        [120, 40],
        [30, 12],
        [120, 40],
      ];
      for (const [columns, rows] of sequence) {
        applySize(view, model, columns, rows);
        await wait(45);
        next = feed(view, model, next);
        assertValidFrame(model, columns, rows);
      }

      // Rapid storm with no waits between emits: every resulting frame stays valid.
      for (const [columns, rows] of [
        [40, 20],
        [120, 40],
        [30, 12],
        [80, 24],
        [120, 40],
      ] as Array<[number, number]>) {
        applySize(view, model, columns, rows);
        await wait(25);
        next = feed(view, model, next);
        assertValidFrame(model, columns, rows);
      }

      // The visible screen is not duplicated by resize handling.
      const visible = screenRows(model).join('\n');
      expect(visible.split('storm transcript marker').length - 1).toBeLessThanOrEqual(1);
      expect(visible.split('What can I do for you?').length - 1).toBeLessThanOrEqual(1);
      // Final 120x40 footer is laid out for the current width.
      const footer = model.row(model.rows - 1);
      expect(footer.length).toBeLessThanOrEqual(120);
      expect(footer).toMatch(/\? for shortcuts|ctx|cr|esc to interrupt/);
      view.unmount();
    } finally {
      for (const key of ['TERM', 'PREFIX', 'ORDODEV_STICKY'] as const) {
        const value = previous[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('keeps valid frames when launched after welcome with the banner skipped', async () => {
    const controller = new StormController();
    const view = render(
      <App
        controller={controller}
        dispatcher={new Dispatcher()}
        version="0.15.0"
        theme={termuxPlain}
        mode="inline"
        sticky
        showBanner={false}
        animateBanner={false}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(60);
    const model = new TerminalModel({ columns: 40, rows: 20 });
    let next = feed(view, model, 0);
    expect(model.allText()).not.toContain('Welcome to OrdoDev');
    expect(model.allText()).not.toContain('OrdoDev 0.15.0 · Ordo');
    assertValidFrame(model, 40, 20);
    applySize(view, model, 120, 40);
    await wait(45);
    next = feed(view, model, next);
    assertValidFrame(model, 120, 40);
    expect(model.allText()).not.toContain('Welcome to OrdoDev');
    view.unmount();
  });
});
