/** Deterministic recorded-frame audit harness (reuses TerminalModel + App/StickyInline). */
import React from 'react';
import { render } from 'ink-testing-library';
import type { AgentController, AgentState, ApprovalDecision } from '../../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../../src/cli/history.js';
import { App } from '../../src/ui/app.js';
import { resolveTheme, type Theme } from '../../src/ui/theme.js';
import { displayWidth } from '../../src/ui/width.js';
import { TerminalModel } from '../helpers/terminalModel.js';

export class AuditController implements AgentController {
  state: AgentState;
  listeners = new Set<(state: AgentState) => void>();
  submitted: string[] = [];
  approved: Array<{ id: string; decision: ApprovalDecision }> = [];
  interrupts = 0;
  quits = 0;
  constructor(state: AgentState) {
    this.state = state;
  }
  async submit(text: string): Promise<void> {
    this.submitted.push(text);
  }
  steer(text: string): boolean {
    this.submitted.push(text);
    return true;
  }
  approve(id: string, decision: ApprovalDecision): void {
    this.approved.push({ id, decision });
  }
  interrupt(): void {
    this.interrupts += 1;
  }
  async newSession(): Promise<void> {}
  quit(): void {
    this.quits += 1;
  }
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

export class AuditDispatcher implements CommandDispatcher {
  lines: string[] = [];
  calls: SlashInvocation[] = [];
  async dispatch(invocation: SlashInvocation): Promise<CommandResult> {
    this.calls.push(invocation);
    return { lines: this.lines };
  }
}

export function baseState(overrides: Partial<AgentState> = {}): AgentState {
  return {
    status: 'idle',
    sessionId: 'sess-audit-0001',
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
    ...overrides,
  };
}

export const wait = (ms = 45) => new Promise((resolve) => setTimeout(resolve, ms));
export const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');

export interface MountOptions {
  omitSize?: boolean;
  columns?: number;
  rows?: number;
  mode?: 'inline' | 'fullscreen';
  sticky?: boolean;
  theme?: Theme;
  dispatcher?: CommandDispatcher;
  updateCheck?: () => Promise<string | null>;
}

export function mountAudit(controller: AuditController, options: MountOptions = {}) {
  const columns = options.columns ?? 80;
  const rows = options.rows ?? 24;
  const theme = options.theme ?? resolveTheme({ NO_COLOR: '1' }, true);
  const view = render(
    <App
      controller={controller}
      dispatcher={options.dispatcher ?? new AuditDispatcher()}
      version="0.17.1"
      theme={theme}
      mode={options.mode ?? 'inline'}
      sticky={options.sticky ?? ((options.mode ?? 'inline') === 'inline' ? true : undefined)}
      size={options.omitSize ? undefined : { columns, rows }}
      animateBanner={false}
      showBanner={false}
      updateCheck={options.updateCheck}
      history={createMemoryHistoryStore()}
    />,
  );
  if (!options.omitSize) {
    Object.defineProperty(view.stdout, 'columns', { value: columns, configurable: true });
    Object.defineProperty(view.stdout, 'rows', { value: rows, configurable: true });
  }
  return view;
}

interface ResizeTarget {
  columns?: number;
  rows?: number;
  emit(event: string): boolean;
}

export function resizeView(view: { stdout: ResizeTarget }, columns: number, rows: number): void {
  Object.defineProperty(view.stdout, 'columns', { value: columns, configurable: true });
  Object.defineProperty(view.stdout, 'rows', { value: rows, configurable: true });
  view.stdout.emit('resize');
}

export interface FrameCapture {
  index: number;
  writes: string[];
  bytes: number;
  screen: string[][];
  rows: string[];
  scrollback: string[];
  regionTop: number;
  regionBottom: number;
  scrollRegions: number;
  cursorRow: number;
  cursorCol: number;
  boundsIssues: string[];
  scrollbackAppends: number;
}

export class Recorder {
  model: TerminalModel;
  fed = 0;
  frames: FrameCapture[] = [];
  constructor(
    private view: { frames: readonly string[] },
    options: { columns?: number; rows?: number } = {},
  ) {
    this.model = new TerminalModel({ columns: options.columns ?? 80, rows: options.rows ?? 24 });
  }
  feed(): FrameCapture {
    const start = this.fed;
    for (let i = start; i < this.view.frames.length; i += 1) this.model.write(this.view.frames[i]!);
    const writes = this.view.frames.slice(start);
    this.fed = this.view.frames.length;
    const rows = Array.from({ length: this.model.rows }, (_, r) => this.model.row(r));
    const capture: FrameCapture = {
      index: this.frames.length,
      writes,
      bytes: writes.reduce((sum, w) => sum + w.length, 0),
      screen: [...this.model.screen],
      rows,
      scrollback: [...this.model.scrollback],
      regionTop: this.model.regionTop,
      regionBottom: this.model.regionBottom,
      scrollRegions: this.model.scrollRegionHistory.length,
      cursorRow: this.model.cursorRow,
      cursorCol: this.model.cursorCol,
      boundsIssues: this.model.boundsIssues(),
      scrollbackAppends: this.model.scrollbackAppendCount,
    };
    this.frames.push(capture);
    return capture;
  }
}

export function nonEmptyRows(rows: readonly string[]): Array<[number, string]> {
  return rows.map((row, index) => [index, row] as [number, string]).filter(([, row]) => row.trim() !== '');
}

export function rowWidthIssues(rows: readonly string[], columns: number): string[] {
  const issues: string[] = [];
  rows.forEach((row, index) => {
    const width = displayWidth(stripAnsi(row));
    if (width > columns) issues.push(`row ${index} width ${width} > ${columns}`);
  });
  return issues;
}

