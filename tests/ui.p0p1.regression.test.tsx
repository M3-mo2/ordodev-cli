import { EventEmitter } from 'node:events';
import React from 'react';
import { describe, expect, it } from 'vitest';
import { render as inkRender } from 'ink';
import {
  AuditController,
  AuditDispatcher,
  baseState,
  mountAudit,
  nonEmptyRows,
  Recorder,
  resizeView,
  wait,
} from './audit/harness.js';
import type { ApprovalRequest, TranscriptEntry } from '../src/core/types.js';
import { App } from '../src/ui/app.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { buildStickyFooter, type FullscreenOverlayState } from '../src/ui/fullscreen.js';
import { createInputState, insertText } from '../src/ui/inputModel.js';
import { createQueue } from '../src/ui/queue.js';
import { resolveTheme } from '../src/ui/theme.js';
import { parseInputChunk } from '../src/ui/useTerminalInput.js';
import { renderEntryLines } from '../src/ui/entryLines.js';
import { TranscriptProjection } from '../src/core/transcript.js';
import { displayWidth } from '../src/ui/width.js';
import { TerminalModel } from './helpers/terminalModel.js';

const plain = resolveTheme({ NO_COLOR: '1' }, true);

function overlayBase(): FullscreenOverlayState {
  return {
    pendingApproval: null,
    approvalSelection: 0,
    picker: null,
    confirmLogout: false,
    paletteOpen: false,
    paletteSelection: 0,
    mentionCandidates: [],
    mentionSelection: 0,
    mentionQuery: null,
  };
}

function newlineCount(writes: readonly string[]): number {
  return writes.reduce((sum, write) => sum + (write.match(/\n/g)?.length ?? 0), 0);
}

function footerTopRow(rows: readonly string[]): number {
  const composer = rows.findIndex((row) => row.includes('What can I do for you'));
  if (composer >= 0) return Math.max(0, composer - 2);
  return rows.findIndex((row) => /^[─-]{10,}$/.test(row.trim()));
}

function blankBandBeforeFooter(rows: readonly string[]): number {
  const footerTop = footerTopRow(rows);
  let lastContent = 0;
  for (let index = footerTop - 1; index >= 0; index -= 1) {
    if (rows[index]!.trim() !== '') {
      lastContent = index;
      break;
    }
  }
  return Math.max(0, footerTop - lastContent - 1);
}

class FakeStdout extends EventEmitter {
  isTTY = true;
  columns: number;
  rows: number;
  frames: string[] = [];
  constructor(columns: number, rows: number) {
    super();
    this.columns = columns;
    this.rows = rows;
  }
  write = (data: string | Uint8Array): boolean => {
    this.frames.push(typeof data === 'string' ? data : Buffer.from(data).toString('utf8'));
    return true;
  };
}

class FakeStdin extends EventEmitter {
  isTTY = true;
  data: string | null = null;
  setEncoding(): void {}
  setRawMode(): void {}
  resume(): void {}
  pause(): void {}
  ref(): void {}
  unref(): void {}
  read = (): string | null => {
    const value = this.data;
    this.data = null;
    return value;
  };
}

function sgrCounts(raw: string): { truecolor: number; ansi256: number; basic: number; total: number } {
  const sgr = raw.match(/\x1b\[[0-9;]+m/g) ?? [];
  return {
    truecolor: sgr.filter((s) => s.includes('38;2') || s.includes('48;2')).length,
    ansi256: sgr.filter((s) => s.includes('38;5') || s.includes('48;5')).length,
    basic: sgr.filter((s) => !s.includes('38;') && !s.includes('48;') && /\[(3[0-7]|9[0-7])(;|m)/.test(s)).length,
    total: sgr.length,
  };
}

describe('UI audit P0/P1 regressions', () => {
  it('P0-1 streaming keeps rendered rows stable, commits incrementally and finalizes without a jump', async () => {
    for (const [columns, rows] of [[44, 20], [80, 24]] as Array<[number, number]>) {
      const user: TranscriptEntry = { id: 'u1', kind: 'user', text: 'hello' };
      const c = new AuditController(baseState());
      const view = mountAudit(c, { columns, rows });
      await wait(90);
      const rec = new Recorder(view, { columns, rows });
      rec.feed();
      c.setState({ status: 'streaming', transcript: [user] });
      await wait(70);
      rec.feed();
      const assistant: TranscriptEntry = { id: 'a1', kind: 'assistant', text: '' };
      const snapshots: Array<{ rows: Array<[number, string]>; scrollback: number }> = [];
      const set = async (text: string) => {
        c.setState({ transcript: [user, { ...assistant, text }] });
        await wait(55);
        const frame = rec.feed();
        snapshots.push({ rows: nonEmptyRows(frame.rows), scrollback: frame.scrollback.length });
      };
      await set('Here is the result see [the docs page](https://example.com/some/very/long/path');
      const linkOpen = snapshots.at(-1)!.rows.find(([, row]) => row.includes('Here is the result'))?.[0] ?? -1;
      await set('Here is the result see [the docs page](https://example.com/some/very/long/path)');
      const linkClose = snapshots.at(-1)!.rows.find(([, row]) => row.includes('Here is the result'))?.[0] ?? -1;
      expect(linkOpen).toBeGreaterThanOrEqual(0);
      expect(linkClose).toBeLessThanOrEqual(linkOpen);

      await set('\n\n1. first item that is long enough to wrap at forty four columns\n2');
      const listStart = snapshots.at(-1)!.rows.find(([, row]) => row.includes('first item'))?.[0] ?? -1;
      await set('\n\n1. first item that is long enough to wrap at forty four columns\n2. second');
      const listDot = snapshots.at(-1)!.rows.find(([, row]) => row.includes('first item'))?.[0] ?? -1;
      expect(listStart).toBeGreaterThanOrEqual(0);
      expect(listDot).toBeLessThanOrEqual(listStart);

      let longText = '';
      for (let index = 0; index < 30; index += 1) {
        longText += `assistant line ${String(index).padStart(2, '0')} with enough words to occupy a row\n`;
      }
      longText += 'FINAL_UNIQUE_MARK';
      const longEntry: TranscriptEntry = { id: 'long', kind: 'assistant', text: longText };
      c.setState({ status: 'streaming', transcript: [user, longEntry] });
      await wait(90);
      const live = rec.feed();
      const liveAll = [...live.scrollback, ...live.rows].join('\n');
      expect(liveAll).toContain('line 00');
      expect(liveAll).toContain('FINAL_UNIQUE_MARK');
      const scrollBeforeFinal = live.scrollback.length;
      c.setState({ status: 'idle', transcript: [user, longEntry] });
      await wait(100);
      const final = rec.feed();
      expect(final.scrollback.length).toBeGreaterThanOrEqual(scrollBeforeFinal);
      expect(blankBandBeforeFooter(final.rows)).toBeLessThan(2);
      expect(final.bytes).toBeLessThan(2500);
      const all = rec.model.allText();
      expect(all.split('line 00').length - 1).toBe(1);
      expect(all.split('FINAL_UNIQUE_MARK').length - 1).toBe(1);
      view.unmount();
    }
  });

  it('P0-1 table streaming rewrites only a bounded number of rows and never moves rows down', async () => {
    const c = new AuditController(baseState());
    const view = mountAudit(c, { columns: 60, rows: 20 });
    await wait(90);
    const rec = new Recorder(view, { columns: 60, rows: 20 });
    rec.feed();
    const user: TranscriptEntry = { id: 'u', kind: 'user', text: 'table' };
    c.setState({ status: 'streaming', transcript: [user] });
    await wait(60);
    rec.feed();
    const assistant: TranscriptEntry = { id: 'a', kind: 'assistant', text: '' };
    const full = '| Name | Value | Notes |\n| --- | ---: | --- |\n| alpha | 12 | first row description here |\n| beta | 34 | second |';
    const prefix = '| Name | Value | Notes |\n| --- | ---: | --- |\n| ';
    c.setState({ transcript: [user, { ...assistant, text: prefix }] });
    await wait(55);
    let previous = rec.feed().rows;
    let maxChanged = 0;
    let downMoves = 0;
    for (let index = prefix.length; index < full.length; index += 1) {
      c.setState({ transcript: [user, { ...assistant, text: full.slice(0, index + 1) }] });
      await wait(22);
      const current = rec.feed().rows;
      let changed = 0;
      for (let row = 0; row < current.length; row += 1) {
        if (current[row] !== previous[row]) changed += 1;
      }
      maxChanged = Math.max(maxChanged, changed);
      const previousIndex = new Map(previous.map((row, rowIndex) => [row, rowIndex]));
      for (let row = 0; row < current.length; row += 1) {
        const text = current[row]!.trimEnd();
        if (text === '') continue;
        const old = previousIndex.get(text);
        if (old !== undefined && old < row) downMoves += 1;
      }
      previous = current;
    }
    expect(maxChanged).toBeLessThanOrEqual(6);
    expect(downMoves).toBe(0);
    view.unmount();
  });

  it('P0-2 keeps scroll geometry stable across submit, palette, composer newline, approval and restore', async () => {
    const previous: TranscriptEntry[] = [
      { id: 'u0', kind: 'user', text: 'PREV_USER_MARK' },
      { id: 'a0', kind: 'assistant', text: 'BG_REPLY_MARK\nline2\nline3\nline4\nline5\nline6' },
    ];
    const c = new AuditController(baseState({ transcript: previous }));
    const view = mountAudit(c, { columns: 80, rows: 24 });
    await wait(90);
    const rec = new Recorder(view, { columns: 80, rows: 24 });
    const before = rec.feed();
    const region = `${before.regionTop}-${before.regionBottom}`;
    const prevRow = before.rows.findIndex((row) => row.includes('PREV_USER_MARK'));
    const sbBefore = before.scrollback.length;

    c.setState({ status: 'streaming', activity: 'Connecting…', transcript: [...previous, { id: 'u1', kind: 'user', text: 'hello' }] });
    await wait(70);
    const streaming = rec.feed();
    expect(`${streaming.regionTop}-${streaming.regionBottom}`).toBe(region);
    expect(newlineCount(streaming.writes)).toBe(0);
    expect(streaming.rows.findIndex((row) => row.includes('PREV_USER_MARK'))).toBe(prevRow);
    expect(streaming.scrollback.length).toBe(sbBefore);

    view.stdin.write('/');
    await wait(70);
    const palette = rec.feed();
    expect(`${palette.regionTop}-${palette.regionBottom}`).toBe(region);
    expect(newlineCount(palette.writes)).toBe(0);
    expect(palette.scrollback.length).toBe(sbBefore);
    view.stdin.write('\x1b');
    await wait(70);
    rec.feed();

    view.stdin.write('\x1b\r');
    await wait(60);
    const multiline = rec.feed();
    expect(`${multiline.regionTop}-${multiline.regionBottom}`).toBe(region);
    expect(newlineCount(multiline.writes)).toBe(0);

    const approval: ApprovalRequest = {
      id: 'ap',
      tool: 'run_command',
      target: 'npm test',
      permission: 'exec',
      arguments: { command: 'npm test' },
    };
    c.setState({ status: 'awaiting_approval', pendingApproval: approval });
    await wait(80);
    const approved = rec.feed();
    expect(`${approved.regionTop}-${approved.regionBottom}`).toBe(region);
    expect(newlineCount(approved.writes)).toBe(0);
    expect(rec.model.allText()).toContain('Would you like to run');
    c.setState({ status: 'idle', pendingApproval: null });
    await wait(90);
    const resolved = rec.feed();
    expect(`${resolved.regionTop}-${resolved.regionBottom}`).toBe(region);
    expect(blankBandBeforeFooter(resolved.rows)).toBeLessThan(2);
    expect(rec.model.allText()).toContain('BG_REPLY_MARK');
    view.unmount();
  });

  it('P0-3 non-sticky fallback never emits clearTerminal while streaming beyond the viewport', async () => {
    const c = new AuditController(baseState({ transcript: [{ id: 'u', kind: 'user', text: 'hello' }] }));
    const stdout = new FakeStdout(80, 12);
    const stdin = new FakeStdin();
    const stderr = new FakeStdout(80, 12);
    const instance = inkRender(
      <App
        controller={c}
        dispatcher={new AuditDispatcher()}
        version="0.18.2"
        theme={plain}
        mode="inline"
        sticky={false}
        size={{ columns: 80, rows: 12 }}
        animateBanner={false}
        showBanner={false}
        history={createMemoryHistoryStore()}
      />,
      {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stdin: stdin as unknown as NodeJS.ReadStream,
        stderr: stderr as unknown as NodeJS.WriteStream,
        debug: false,
        exitOnCtrlC: false,
        patchConsole: false,
      },
    );
    await wait(80);
    c.setState({ status: 'streaming', transcript: [{ id: 'u', kind: 'user', text: 'hello' }] });
    await wait(60);
    let text = 'Starting reply line\n';
    for (let index = 0; index < 16; index += 1) {
      text += `line ${index} with enough text to wrap beyond the terminal height\n`;
      c.setState({ transcript: [{ id: 'u', kind: 'user', text: 'hello' }, { id: 'a', kind: 'assistant', text }] });
      await wait(35);
    }
    await wait(80);
    const raw = stdout.frames.join('');
    expect(raw).not.toContain('\x1b[2J');
    expect(raw).not.toContain('\x1b[3J');
    expect(raw).not.toContain('\x1b[H\x1b[2J');
    expect(raw).toContain('line 15');
    instance.unmount();
  });

  it('P1-1/P1-2/P1-3 approval panels, compact transcripts and keyboard-open heights stay visible', async () => {
    const request: ApprovalRequest = {
      id: 'ap',
      tool: 'run_command',
      target: 'npm test -- --watch=false',
      permission: 'exec',
      arguments: { command: 'npm test -- --watch=false' },
    };
    const state = baseState({ status: 'awaiting_approval', pendingApproval: request });
    for (const [columns, rows] of [[30, 12], [20, 6]] as Array<[number, number]>) {
      const footer = buildStickyFooter({
        state,
        columns,
        rows,
        theme: plain,
        input: createInputState(),
        queue: createQueue(),
        overlay: { ...overlayBase(), pendingApproval: request },
        expandedPastes: false,
        startedAt: Date.now(),
        clockTick: 0,
        ctrlCArmed: false,
      });
      const texts = footer.lines.map((line) => line.segments.map((seg) => seg.text).join(''));
      const joined = texts.join('\n');
      expect(joined).toContain('Yes');
      expect(joined).toContain('Always');
      expect(joined.includes('Deny') || joined.includes('tell OrdoDev')).toBe(true);
      const borders = texts.filter((line) => line.includes('╭') || line.includes('╰')).length;
      expect(borders === 0 || borders === 2).toBe(true);
      if (columns === 30) expect(joined).toContain('Press');
      for (const line of texts) expect(displayWidth(line)).toBeLessThanOrEqual(columns);
    }
    const compactEntries: TranscriptEntry[] = [
      { id: 'u', kind: 'user', text: 'TRANSCRIPT_MARK hello' },
      { id: 'a', kind: 'assistant', text: 'ANSWER_MARK reply at twenty by six' },
    ];
    const compactController = new AuditController(baseState({ transcript: compactEntries }));
    const compactView = mountAudit(compactController, { columns: 20, rows: 6 });
    await wait(90);
    const compactRec = new Recorder(compactView, { columns: 20, rows: 6 });
    const compactFrame = compactRec.feed();
    expect(compactRec.model.allText()).toMatch(/ANSWER_MARK|TRANSCRIPT_MARK/);
    expect(compactFrame.boundsIssues).toEqual([]);
    for (const row of compactFrame.rows) expect(displayWidth(row)).toBeLessThanOrEqual(20);
    compactView.unmount();

    const streaming = new AuditController(
      baseState({ status: 'streaming', transcript: [{ id: 'u', kind: 'user', text: 'STREAM_Q' }, { id: 'r', kind: 'reasoning', text: Array.from({ length: 40 }, (_, i) => `reason-${i}`).join('\n') }] }),
    );
    const resized = mountAudit(streaming, { omitSize: true, columns: 80, rows: 24 });
    const rec = new Recorder(resized, { columns: 80, rows: 24 });
    await wait(100);
    rec.feed();
    rec.model.resize(80, 11);
    resizeView(resized, 80, 11);
    await wait(100);
    const frame = rec.feed();
    expect(frame.regionBottom).toBeGreaterThanOrEqual(4);
    expect(frame.boundsIssues).toEqual([]);
    expect(rec.model.allText()).toContain('reason-39');
    expect(rec.model.allText()).toContain('STREAM_Q');
    resized.unmount();
  });

  it('P1-4 parses CSI/SS3, buffers split escapes/paste starts and distinguishes burst Enter', async () => {
    expect(parseInputChunk('\x1b[Z')).toEqual([{ type: 'shift-tab' }]);
    expect(parseInputChunk('\x1b[1;5D')).toEqual([]);
    expect(parseInputChunk('\x1b[I')).toEqual([]);
    expect(parseInputChunk('send me\r')).toEqual([
      { type: 'text', text: 'send me' },
      { type: 'enter' },
    ]);
    expect(parseInputChunk('\x1b[200~hello\nworld\x1b[201~')).toEqual([
      { type: 'paste', text: 'hello\nworld' },
    ]);

    const c = new AuditController(baseState());
    const view = mountAudit(c, { columns: 80, rows: 24 });
    await wait(80);
    view.stdin.write('hello');
    await wait(40);
    view.stdin.write('\x1b[1;5');
    await wait(40);
    view.stdin.write('D');
    await wait(50);
    view.stdin.write('\x1b[20');
    await wait(40);
    view.stdin.write('0~pasted text\x1b[201~');
    await wait(70);
    const rec = new Recorder(view, { columns: 80, rows: 24 });
    rec.feed();
    const text = rec.model.allText();
    expect(text).not.toContain('[1;5D');
    expect(text).not.toContain('[20');
    expect(text).not.toContain('[201~');
    expect(text).toContain('hello');
    expect(text).toContain('pasted text');
    view.unmount();
  });

  it('P1-5 approval shortcuts require empty draft and edit-queued preserves the composer draft', async () => {
    const pending = { id: 'ap', tool: 'run_command', target: 'ls', permission: 'exec' as const, arguments: { command: 'ls' } };
    const approval = new AuditController(baseState({ status: 'awaiting_approval', pendingApproval: pending }));
    const view = mountAudit(approval, { columns: 80, rows: 24 });
    await wait(80);
    view.stdin.write('ask');
    await wait(40);
    view.stdin.write('y');
    await wait(50);
    expect(approval.approved).toEqual([]);
    view.stdin.write('\x7f\x7f\x7f\x7f');
    await wait(40);
    view.stdin.write('y');
    await wait(50);
    expect(approval.approved).toEqual([{ id: 'ap', decision: 'once' }]);
    view.unmount();

    const queued = new AuditController(baseState({ status: 'streaming', transcript: [{ id: 'u', kind: 'user', text: 'hi' }] }));
    const qView = mountAudit(queued, { columns: 80, rows: 24 });
    await wait(80);
    qView.stdin.write('queued message');
    await wait(40);
    qView.stdin.write('\t');
    await wait(80);
    qView.stdin.write('my current draft');
    await wait(50);
    qView.stdin.write('\x1b[1;2D');
    await wait(90);
    const rec = new Recorder(qView, { columns: 80, rows: 24 });
    rec.feed();
    const text = rec.model.allText();
    expect(text).toContain('queued message');
    expect(text).toContain('my current draft');
    qView.stdin.write('\x1b');
    await wait(60);
    const rec2 = new Recorder(qView, { columns: 80, rows: 24 });
    rec2.feed();
    expect(rec2.model.allText()).toContain('my current draft');
    qView.unmount();
  });

  it('P1-6 sticky renderer honors truecolor/256/16/no-colour depth and TERM=dumb', async () => {
    const envs: Array<[string, NodeJS.ProcessEnv, 'truecolor' | '256' | '16' | 'none']> = [
      ['truecolor', { COLORTERM: 'truecolor', TERM: 'xterm-256color' }, 'truecolor'],
      ['256', { TERM: 'xterm-256color' }, '256'],
      ['16', { TERM: 'linux' }, '16'],
      ['dark', { TERM: 'dumb' }, 'none'],
      ['nocolor', { NO_COLOR: '1', COLORTERM: 'truecolor' }, 'none'],
    ];
    for (const [name, env, expected] of envs) {
      const theme = resolveTheme(env, true);
      expect(theme.colorDepth).toBe(expected);
      if (name === 'dark') {
        expect(theme.color).toBe(false);
        continue;
      }
      const c = new AuditController(baseState({ transcript: [{ id: 'a', kind: 'assistant', text: 'COLOR_MARK hello' }] }));
      const view = mountAudit(c, { columns: 80, rows: 24, theme });
      await wait(70);
      const counts = sgrCounts(view.frames.join(''));
      if (expected === 'truecolor') {
        expect(counts.truecolor).toBeGreaterThan(0);
        expect(counts.ansi256).toBe(0);
      } else if (expected === '256') {
        expect(counts.truecolor).toBe(0);
        expect(counts.ansi256).toBeGreaterThan(0);
      } else if (expected === '16') {
        expect(counts.truecolor).toBe(0);
        expect(counts.ansi256).toBe(0);
        expect(counts.basic).toBeGreaterThan(0);
      } else {
        expect(counts.total).toBe(0);
      }
      view.unmount();
    }
  });

  it('P1-7 holds update notices and local command output until idle instead of shifting mid-stream', async () => {
    let resolveUpdate: (value: string | null) => void = () => undefined;
    const updateCheck = () => new Promise<string | null>((resolve) => { resolveUpdate = resolve; });
    const dispatcher = new AuditDispatcher();
    dispatcher.lines = Array.from({ length: 8 }, (_, i) => `CONTEXT_LINE_${i}`);
    const c = new AuditController(
      baseState({ transcript: [{ id: 'u', kind: 'user', text: 'hi' }, { id: 'a0', kind: 'assistant', text: 'NOTICE_BG_MARK' }] }),
    );
    const view = mountAudit(c, { columns: 80, rows: 24, dispatcher, updateCheck });
    await wait(90);
    const rec = new Recorder(view, { columns: 80, rows: 24 });
    rec.feed();
    c.setState({ status: 'streaming', transcript: [{ id: 'u', kind: 'user', text: 'hi' }, { id: 'a1', kind: 'assistant', text: 'streaming reply' }] });
    await wait(60);
    const before = rec.feed();
    resolveUpdate('Update available 0.18.1 → 0.18.2 · npm i -g ordodev@latest');
    await wait(80);
    const afterUpdate = rec.feed();
    expect(afterUpdate.scrollback.length).toBe(before.scrollback.length);
    view.stdin.write('/context');
    await wait(40);
    rec.feed();
    view.stdin.write('\r');
    await wait(90);
    const afterContext = rec.feed();
    expect(afterContext.scrollback.length).toBe(before.scrollback.length);
    expect(`${afterContext.regionTop}-${afterContext.regionBottom}`).toBe(`${before.regionTop}-${before.regionBottom}`);
    c.setState({ status: 'idle' });
    await wait(120);
    rec.feed();
    const all = rec.model.allText();
    expect(all).toContain('Update available');
    expect(all).toContain('CONTEXT_LINE_0');
    view.unmount();
  });

  it('P1-8 keeps per-delta ledger/render work inside the 16ms frame budget for a 500-entry transcript', async () => {
    const entries: TranscriptEntry[] = [];
    for (let index = 0; index < 250; index += 1) {
      entries.push({ id: `u${index}`, kind: 'user', text: `question ${index} with some words` });
      entries.push({ id: `a${index}`, kind: 'assistant', text: `answer ${index} with **bold** and \`code\`` });
    }
    const ledger = new TranscriptProjection();
    ledger.sync([...entries, { id: 'live', kind: 'assistant', text: 'stream 0' }]);
    let maxLedger = 0;
    for (let index = 1; index <= 40; index += 1) {
      const start = performance.now();
      ledger.sync([...entries, { id: 'live', kind: 'assistant', text: `stream ${index}` }]);
      maxLedger = Math.max(maxLedger, performance.now() - start);
    }
    expect(maxLedger).toBeLessThan(16);

    const prefix = 'Paragraph with **bold** and `code` and enough words to wrap at eighty columns.\n\n';
    renderEntryLines({ id: 'perf-warmup', kind: 'assistant', text: prefix }, 78, plain, { live: true });
    let maxRender = 0;
    const renderTimes: number[] = [];
    for (let index = 1; index <= 12; index += 1) {
      const text = prefix.repeat(index * 4);
      const start = performance.now();
      renderEntryLines({ id: `perf-${index}`, kind: 'assistant', text }, 78, plain, { live: true });
      const elapsed = performance.now() - start;
      renderTimes.push(elapsed);
      maxRender = Math.max(maxRender, elapsed);
    }
    expect(renderTimes.reduce((sum, value) => sum + value, 0) / renderTimes.length).toBeLessThan(16);
    expect(maxRender).toBeLessThan(32);

    const c = new AuditController(baseState({ transcript: entries }));
    const view = mountAudit(c, { columns: 80, rows: 24 });
    await wait(120);
    const rec = new Recorder(view, { columns: 80, rows: 24 });
    rec.feed();
    let text = 'streaming start\n';
    let writes = 0;
    let bytes = 0;
    const started = performance.now();
    for (let index = 0; index < 20; index += 1) {
      text += `chunk ${index} with some words to wrap across the terminal width\n`;
      c.setState({ status: 'streaming', transcript: [...entries, { id: 'live', kind: 'assistant', text }] });
      await wait(20);
      const frame = rec.feed();
      writes += frame.writes.length;
      bytes += frame.bytes;
    }
    const elapsed = performance.now() - started;
    expect(writes).toBeGreaterThan(0);
    expect(bytes / Math.max(1, writes)).toBeLessThan(1500);
    expect(elapsed).toBeLessThan(3500);
    view.unmount();
  });

  it('P1-9 non-sticky width resize preserves scrollback without 2J/3J', async () => {
    const c = new AuditController(baseState({ transcript: [{ id: 'u', kind: 'user', text: 'KEEP_MARK answer' }] }));
    const view = mountAudit(c, { omitSize: true, columns: 100, rows: 24, sticky: false });
    await wait(100);
    const rec = new Recorder(view, { columns: 100, rows: 24 });
    rec.feed();
    resizeView(view, 60, 24);
    await wait(100);
    const frame = rec.feed();
    const raw = frame.writes.join('');
    expect(raw).not.toContain('\x1b[2J');
    expect(raw).not.toContain('\x1b[3J');
    expect(rec.model.allText()).toContain('KEEP_MARK');
    view.unmount();
  });
});
