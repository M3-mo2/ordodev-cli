/** P0/P1 audit: geometry jumps, sticky footer relayout, fallback Ink clears, resize, notices, banner. */
import { EventEmitter } from 'node:events';
import React from 'react';
import { describe, it } from 'vitest';
import { render as inkRender } from 'ink';
import {
  AuditController,
  AuditDispatcher,
  baseState,
  mountAudit,
  Recorder,
  nonEmptyRows,
  resizeView,
  wait,
} from './harness.js';
import type { TranscriptEntry } from '../../src/core/types.js';
import { App } from '../../src/ui/app.js';
import { resolveTheme } from '../../src/ui/theme.js';
import { createMemoryHistoryStore } from '../../src/cli/history.js';
import { TerminalModel } from '../helpers/terminalModel.js';

const plain = resolveTheme({ NO_COLOR: '1' }, true);
const user: TranscriptEntry = { id: 'u1', kind: 'user', text: 'hello' };

function newlineCount(writes: readonly string[]): number {
  return writes.reduce((sum, w) => sum + (w.match(/\n/g)?.length ?? 0), 0);
}

function footerTopRow(rows: readonly string[]): number {
  const composer = rows.findIndex((row) => row.includes('What can I do for you'));
  if (composer >= 0) return Math.max(0, composer - 2);
  return rows.findIndex((row) => /^[─-]{10,}$/.test(row.trim()));
}

function blankBandBeforeFooter(rows: readonly string[]): { footerTop: number; lastContent: number; blank: number } {
  const footerTop = footerTopRow(rows);
  let lastContent = 0;
  for (let i = footerTop - 1; i >= 0; i -= 1) {
    if (rows[i]!.trim() !== '') {
      lastContent = i;
      break;
    }
  }
  return { footerTop, lastContent, blank: Math.max(0, footerTop - lastContent - 1) };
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

describe('AUDIT P0-2 geometry and footer volatility', () => {
  it('first streaming frame grows the reserved region 5→14 and scrolls the visible transcript up 8 rows', async () => {
    const previous: TranscriptEntry[] = [
      { id: 'u0', kind: 'user', text: 'PREV_USER_MARK' },
      { id: 'a0', kind: 'assistant', text: 'Previous answer that should stay on screen. '.repeat(4) },
    ];
    const c = new AuditController(baseState({ transcript: previous }));
    const v = mountAudit(c, { columns: 80, rows: 24 });
    await wait(100);
    const rec = new Recorder(v, { columns: 80, rows: 24 });
    const f0 = rec.feed();
    const beforeRow = f0.rows.findIndex((row) => row.includes('PREV_USER_MARK'));
    c.setState({ status: 'streaming', activity: 'Connecting…', transcript: [...previous, user] });
    await wait(90);
    const f1 = rec.feed();
    const afterRow = f1.rows.findIndex((row) => row.includes('PREV_USER_MARK'));
    const newlines = newlineCount(f1.writes);
    console.log(
      `AUDIT P0-2 submit: region ${f0.regionTop}-${f0.regionBottom} -> ${f1.regionTop}-${f1.regionBottom}, newlines=${newlines}, PREV_USER row ${beforeRow}->${afterRow}, scrollback ${f0.scrollback.length}->${f1.scrollback.length}`,
    );
    if (!(beforeRow >= 0 && afterRow === beforeRow)) {
      throw new Error(`Submit must keep the visible transcript row stable (${beforeRow}->${afterRow})`);
    }
    if (newlines !== 0) throw new Error(`Submit must not emit newline scrolls (${newlines})`);
    if (f1.regionTop !== f0.regionTop || f1.regionBottom !== f0.regionBottom) {
      throw new Error('Submit must not change the scroll region');
    }
    if (f1.scrollback.length !== f0.scrollback.length) {
      throw new Error('Submit must not flush scrollback');
    }
    v.unmount();
  });

  it('short reply finalize relocates content to scrollback and leaves an 11-row blank band at 80x24', async () => {
    const c = new AuditController(baseState());
    const v = mountAudit(c, { columns: 80, rows: 24 });
    await wait(100);
    const rec = new Recorder(v, { columns: 80, rows: 24 });
    rec.feed();
    let text = 'Answer line one\n';
    const a: TranscriptEntry = { id: 'a1', kind: 'assistant', text };
    c.setState({ status: 'streaming', transcript: [user, a] });
    await wait(80);
    rec.feed();
    for (let i = 0; i < 5; i += 1) {
      text += `line ${i}\n`;
      c.setState({ transcript: [user, { ...a, text }] });
      await wait(60);
      rec.feed();
    }
    const live = rec.feed();
    const liveFirst = nonEmptyRows(live.rows).find(([, r]) => r.includes('Answer line one'))?.[0] ?? -1;
    c.setState({ status: 'idle', transcript: [user, { ...a, text }] });
    await wait(120);
    const final = rec.feed();
    const finalFirst = nonEmptyRows(final.rows).find(([, r]) => r.includes('Answer line one'))?.[0] ?? -1;
    const band = blankBandBeforeFooter(final.rows);
    console.log(
      `AUDIT P0-2 finalize: Answer row ${liveFirst}->${finalFirst}, footerTop=${band.footerTop}, lastContent=${band.lastContent}, blankBand=${band.blank}, bytes=${final.bytes}, scrollback=${final.scrollback.length}`,
    );
    if (band.blank >= 2) throw new Error(`Finalize left a blank band (${band.blank} rows)`);
    if (liveFirst >= 0 && finalFirst > liveFirst) throw new Error('Finalize moved content DOWN');
    v.unmount();
  });

  it('records footer-height triggers: slash palette, multi-line composer, queue, steering, approval', async () => {
    const base: TranscriptEntry[] = [
      { id: 'u0', kind: 'user', text: 'BG_USER_MARK' },
      { id: 'a0', kind: 'assistant', text: 'BG_REPLY_MARK\nline2\nline3\nline4\nline5\nline6' },
    ];
    const make = async () => {
      const c = new AuditController(baseState({ transcript: base }));
      const v = mountAudit(c, { columns: 80, rows: 24 });
      await wait(100);
      const rec = new Recorder(v, { columns: 80, rows: 24 });
      rec.feed();
      return { c, v, rec };
    };

    // slash palette
    {
      const { v, rec } = await make();
      const f0 = rec.feed();
      const row0 = f0.rows.findIndex((r) => r.includes('BG_REPLY_MARK'));
      v.stdin.write('/');
      await wait(90);
      const f1 = rec.feed();
      const row1 = f1.rows.findIndex((r) => r.includes('BG_REPLY_MARK'));
      console.log(
        `AUDIT P0-2 palette: region ${f0.regionTop}-${f0.regionBottom}->${f1.regionTop}-${f1.regionBottom} newlines=${newlineCount(f1.writes)} BG row ${row0}->${row1} sb ${f0.scrollback.length}->${f1.scrollback.length}`,
      );
      v.unmount();
    }
    // multi-line composer
    {
      const { v, rec } = await make();
      v.stdin.write('line1');
      await wait(60);
      rec.feed();
      const f0 = rec.feed();
      v.stdin.write('\x1b\r');
      await wait(90);
      const f1 = rec.feed();
      console.log(
        `AUDIT P0-2 composer newline: region ${f0.regionTop}-${f0.regionBottom}->${f1.regionTop}-${f1.regionBottom} newlines=${newlineCount(f1.writes)} sb ${f0.scrollback.length}->${f1.scrollback.length}`,
      );
      v.unmount();
    }
    // queue while streaming
    {
      const { c, v, rec } = await make();
      c.setState({ status: 'streaming', transcript: [...base, { id: 'a1', kind: 'assistant', text: 'Streaming answer\nline2' }] });
      await wait(80);
      rec.feed();
      const f0 = rec.feed();
      v.stdin.write('follow up one');
      await wait(60);
      rec.feed();
      v.stdin.write('\t');
      await wait(120);
      const f1 = rec.feed();
      console.log(
        `AUDIT P0-2 queue: region ${f0.regionTop}-${f0.regionBottom}->${f1.regionTop}-${f1.regionBottom} newlines=${newlineCount(f1.writes)} bytes=${f1.bytes}`,
      );
      v.unmount();
    }
    // steering while streaming
    {
      const { c, v, rec } = await make();
      c.setState({ status: 'streaming', transcript: [...base, { id: 'a1', kind: 'assistant', text: 'Streaming answer\nline2' }] });
      await wait(80);
      rec.feed();
      const f0 = rec.feed();
      v.stdin.write('steer now');
      await wait(60);
      rec.feed();
      v.stdin.write('\r');
      await wait(120);
      const f1 = rec.feed();
      console.log(
        `AUDIT P0-2 steering: region ${f0.regionTop}-${f0.regionBottom}->${f1.regionTop}-${f1.regionBottom} newlines=${newlineCount(f1.writes)} sb ${f0.scrollback.length}->${f1.scrollback.length}`,
      );
      v.unmount();
    }
    // approval panel grows reserved to 23 and never shrinks after resolve
    {
      const { c, v, rec } = await make();
      c.setState({ status: 'streaming', transcript: [...base, { id: 'a1', kind: 'assistant', text: 'Streaming before tool' }] });
      await wait(80);
      rec.feed();
      const f0 = rec.feed();
      c.setState({
        status: 'awaiting_approval',
        pendingApproval: { id: 'ap1', tool: 'run_command', target: 'npm test', permission: 'exec', arguments: { command: 'npm test' } },
      });
      await wait(110);
      const f1 = rec.feed();
      c.setState({ status: 'idle', pendingApproval: null });
      await wait(120);
      const f2 = rec.feed();
      const blankAfter = blankBandBeforeFooter(f2.rows).blank;
      console.log(
        `AUDIT P0-2 approval: region ${f0.regionTop}-${f0.regionBottom}->${f1.regionTop}-${f1.regionBottom}->${f2.regionTop}-${f2.regionBottom} newlines=${newlineCount(f1.writes)} bytes=${f1.bytes} nonblank=${nonEmptyRows(f2.rows).length} blankBandAfter=${blankAfter}`,
      );
      if (!(f0.regionTop === f1.regionTop && f1.regionTop === f2.regionTop && f0.regionBottom === f1.regionBottom && f1.regionBottom === f2.regionBottom)) {
        throw new Error('Approval must not change the scroll region');
      }
      if (newlineCount(f1.writes) !== 0) throw new Error('Approval overlay must not emit newline scrolls');
      if (blankAfter >= 2) throw new Error('Approval close left a blank band');
      if (!rec.model.allText().includes('BG_REPLY_MARK')) throw new Error('Approval hid transcript content permanently');
      v.unmount();
    }
  });

  it('non-sticky fallback (sticky disabled/Windows legacy) emits clearTerminal on every render once reply exceeds rows', async () => {
    const c = new AuditController(baseState({ transcript: [user] }));
    const stdout = new FakeStdout(80, 12);
    const stdin = new FakeStdin();
    const stderr = new FakeStdout(80, 12);
    const instance = inkRender(
      <App
        controller={c}
        dispatcher={new AuditDispatcher()}
        version="0.17.1"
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
    await wait(100);
    c.setState({ status: 'streaming', transcript: [user] });
    await wait(80);
    let text = 'Starting reply line\n';
    for (let i = 0; i < 25; i += 1) {
      text += `line ${i} with enough text to wrap the reply beyond the terminal height\n`;
      c.setState({ transcript: [user, { id: 'a1', kind: 'assistant', text }] });
      await wait(45);
    }
    const all = stdout.frames.join('');
    const clears = stdout.frames.filter((w) => w.includes('\x1b[2J')).length;
    const scrollbackClears = stdout.frames.filter((w) => w.includes('\x1b[3J')).length;
    const model = new TerminalModel({ columns: 80, rows: 12 });
    for (const frame of stdout.frames) model.write(frame);
    console.log(
      `AUDIT P0-3 non-sticky Ink: frames=${stdout.frames.length} bytes=${all.length} clear2J=${clears} clear3J=${scrollbackClears} modelSawClear=${model.sawClearScreen}`,
    );
    console.log('AUDIT P0-3 clear sample: ' + JSON.stringify(stdout.frames.find((w) => w.includes('\x1b[2J'))?.slice(0, 110)));
    if (clears !== 0 || scrollbackClears !== 0 || model.sawClearScreen) {
      throw new Error('Non-sticky fallback must not emit clearTerminal');
    }
    instance.unmount();
  });

  it('resize mid-stream and keyboard/rotation storm: invariants hold but reserved band shrinks transcript area and drains scrollback', async () => {
    const c = new AuditController(baseState({ transcript: [user, { id: 'a0', kind: 'assistant', text: 'RESIZE_MARK '.repeat(30) }] }));
    const v = mountAudit(c, { omitSize: true, columns: 100, rows: 24, sticky: true });
    const rec = new Recorder(v, { columns: 100, rows: 24 });
    await wait(120);
    resizeView(v, 80, 24);
    rec.model.resize(80, 24);
    await wait(90);
    rec.feed();
    c.setState({ status: 'streaming', transcript: [user, { id: 'a1', kind: 'assistant', text: 'Streaming reply line one\n' }] });
    await wait(90);
    rec.feed();
    const sizes: Array<[number, number]> = [[40, 20], [30, 12], [20, 6], [120, 40], [24, 11], [80, 24]];
    const results: string[] = [];
    let issues = 0;
    let duplicates = 0;
    for (const [cols, rows] of sizes) {
      rec.model.resize(cols, rows);
      resizeView(v, cols, rows);
      await wait(110);
      const f = rec.feed();
      issues += f.boundsIssues.length;
      duplicates += rec.model.consecutiveDuplicateRows().length;
      results.push(
        `${cols}x${rows}:region=${f.regionTop}-${f.regionBottom},sb=${f.scrollback.length},bytes=${f.bytes},issues=${f.boundsIssues.length}`,
      );
    }
    console.log('AUDIT P1 resize storm: ' + results.join(' | '));
    if (!(issues === 0 && duplicates === 0)) throw new Error('Resize storm broke terminal invariants');
    // Keyboard open during streaming: rows 24 -> 11
    rec.model.resize(80, 11);
    resizeView(v, 80, 11);
    await wait(120);
    const withKeyboard = rec.feed();
    console.log(
      `AUDIT P1 keyboard 24->11 while streaming: region=${withKeyboard.regionTop}-${withKeyboard.regionBottom} scrollRows=${Math.max(0, withKeyboard.regionBottom)} nonblank=${nonEmptyRows(withKeyboard.rows).length}`,
    );
    if (!(withKeyboard.regionBottom >= 4 && nonEmptyRows(withKeyboard.rows).length >= 3)) {
      throw new Error('Keyboard-open streaming must keep transcript rows visible');
    }
    v.unmount();
  });

  it('update notice and /context output flushed mid-stream scroll the visible transcript', async () => {
    let resolveUpdate: (value: string | null) => void = () => undefined;
    const updateCheck = () => new Promise<string | null>((resolve) => { resolveUpdate = resolve; });
    const dispatcher = new AuditDispatcher();
    dispatcher.lines = Array.from({ length: 12 }, (_, i) => `CONTEXT_LINE_${i} ${'ctx '.repeat(10)}`);
    const c = new AuditController(baseState({ transcript: [user, { id: 'a0', kind: 'assistant', text: 'NOTICE_BG_MARK\nline2\nline3' }] }));
    const v = mountAudit(c, { columns: 80, rows: 24, dispatcher, updateCheck });
    await wait(100);
    const rec = new Recorder(v, { columns: 80, rows: 24 });
    rec.feed();
    c.setState({ status: 'streaming', transcript: [user, { id: 'a1', kind: 'assistant', text: 'Reply streaming\nline2' }] });
    await wait(80);
    const n0 = rec.feed();
    resolveUpdate('Update available 0.17.1 → 0.18.0 · npm i -g ordodev@latest');
    await wait(120);
    const n1 = rec.feed();
    v.stdin.write('/context');
    await wait(60);
    rec.feed();
    const n2 = rec.feed();
    v.stdin.write('\r');
    await wait(160);
    const n3 = rec.feed();
    console.log(
      `AUDIT P1 notices: update region=${n1.regionTop}-${n1.regionBottom} sb ${n0.scrollback.length}->${n1.scrollback.length} bytes=${n1.bytes}; /context region=${n2.regionTop}-${n2.regionBottom}->${n3.regionTop}-${n3.regionBottom} sb ${n2.scrollback.length}->${n3.scrollback.length} bytes=${n3.bytes}`,
    );
    if (n1.scrollback.length !== n0.scrollback.length || n3.scrollback.length !== n2.scrollback.length) {
      throw new Error('Notices/local output must not flush into scrollback mid-stream');
    }
    if (n1.regionTop !== n0.regionTop || n3.regionTop !== n2.regionTop) {
      throw new Error('Notices must not change the scroll region mid-stream');
    }
    c.setState({ status: 'idle' });
    await wait(140);
    const n4 = rec.feed();
    const allAfterIdle = rec.model.allText();
    if (!(allAfterIdle.includes('Update available') && allAfterIdle.includes('CONTEXT_LINE_0'))) {
      throw new Error('Queued notices/local output must appear after idle');
    }
    void n4;
    v.unmount();
  });

  it('banner reveal emits many truecolor full-width frames and then flushes to scrollback', async () => {
    const theme = resolveTheme({ COLORTERM: 'truecolor' }, true);
    const c = new AuditController(baseState());
    const v = mountAudit(c, { columns: 80, rows: 24, theme });
    // remount with animation enabled
    v.unmount();
    const { render } = await import('ink-testing-library');
    const animated = render(
      <App
        controller={c}
        dispatcher={new AuditDispatcher()}
        version="0.17.1"
        theme={theme}
        mode="inline"
        sticky
        size={{ columns: 80, rows: 24 }}
        animateBanner
        showBanner
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(1400);
    const rec = new Recorder(animated, { columns: 80, rows: 24 });
    const f = rec.feed();
    const hasBanner = f.rows.some((r) => r.includes('Welcome')) || f.scrollback.some((r) => r.includes('Welcome'));
    console.log(
      `AUDIT P2 banner: writes=${f.writes.length} bytes=${f.bytes} regions=${JSON.stringify(rec.model.scrollRegionHistory)} hasBanner=${hasBanner}`,
    );
    if (!hasBanner) throw new Error('Banner did not settle');
    if (f.bytes > 20_000) throw new Error(`Banner animation too expensive (${f.bytes} bytes)`);
    if (rec.model.scrollRegionHistory.length > 3) throw new Error('Banner animation thrashed the scroll region');
    animated.unmount();
  });
});
