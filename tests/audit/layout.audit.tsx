/** Audit: layout/geometry invariants, small terminals, overlays, typography, ANSI widths. */
import { describe, it } from 'vitest';
import {
  AuditController,
  AuditDispatcher,
  baseState,
  mountAudit,
  Recorder,
  nonEmptyRows,
  resizeView,
  rowWidthIssues,
  stripAnsi,
  wait,
} from './harness.js';
import type { AgentState, ApprovalRequest, ContextReport, TranscriptEntry } from '../../src/core/types.js';
import { buildFullscreenFrame, buildStickyFooter, ReflowCache, type FullscreenOverlayState } from '../../src/ui/fullscreen.js';
import { renderEntryLines, styledLineText } from '../../src/ui/entryLines.js';
import { buildWelcomeScreen } from '../../src/ui/welcomeView.js';
import { renderContextLines } from '../../src/ui/contextView.js';
import { createInputState, insertText } from '../../src/ui/inputModel.js';
import { createQueue } from '../../src/ui/queue.js';
import { createTranscriptState } from '../../src/ui/transcript.js';
import { resolveTheme } from '../../src/ui/theme.js';
import { displayWidth } from '../../src/ui/width.js';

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

function footerFor(state: AgentState, columns: number, rows: number, overlay: Partial<FullscreenOverlayState> = {}) {
  return buildStickyFooter({
    state,
    columns,
    rows,
    theme: plain,
    input: createInputState(),
    queue: createQueue(),
    overlay: { ...overlayBase(), ...overlay },
    expandedPastes: false,
    startedAt: Date.now(),
    clockTick: 0,
    ctrlCArmed: false,
  });
}

describe('AUDIT P1/P2 layout and geometry', () => {
  it('compact sticky (<8 rows or <24 cols) keeps transcript/reply visible at 20x6', async () => {
    const entries: TranscriptEntry[] = [
      { id: 'u', kind: 'user', text: 'TRANSCRIPT_MARK مرحبا hello' },
      { id: 'a', kind: 'assistant', text: '# عنوان\n\nANSWER_MARK نص عربي and emoji 😀👨‍👩‍👧 a\u0301' },
    ];
    const c = new AuditController(baseState({ transcript: entries }));
    const v = mountAudit(c, { columns: 20, rows: 6 });
    await wait(120);
    const rec = new Recorder(v, { columns: 20, rows: 6 });
    const f = rec.feed();
    const text = f.rows.join('\n');
    console.log(
      `AUDIT P1 compact 20x6: issues=${JSON.stringify(f.boundsIssues)} overWide=${rowWidthIssues(f.rows, 20).length} nonblank=${nonEmptyRows(f.rows).length} showsTranscript=${text.includes('TRANSCRIPT_MARK')} showsAnswer=${text.includes('ANSWER_MARK')} rows=${JSON.stringify(f.rows.map((r) => r.trimEnd()))}`,
    );
    if (!(text.includes('ANSWER_MARK') || text.includes('TRANSCRIPT_MARK'))) {
      throw new Error('Compact mode must keep transcript or reply content visible');
    }
    v.unmount();
  });

  it('sticky frame invariants hold across 80x24, 40x20, 120x40, 30x12, 20x6, 200x60', async () => {
    const entries: TranscriptEntry[] = [
      { id: 'u', kind: 'user', text: 'اعمل ملف hello.py يطبع hi 😀👨‍👩‍👧 a\u0301' },
      {
        id: 'a',
        kind: 'assistant',
        text:
          '# عنوان\n\nنص عربي طويل مع hello world و https://example.com/' +
          'seg'.repeat(20) +
          '\n\n- عنصر\n- item with combining a\u0301\n\n| الاسم | Value |\n| --- | ---: |\n| تجربة | 12 |\n\n```ts\nconst x = 1;\n```',
      },
    ];
    const results: string[] = [];
    for (const [cols, rows] of [[80, 24], [40, 20], [120, 40], [30, 12], [20, 6], [200, 60]] as const) {
      const c = new AuditController(baseState({ transcript: entries }));
      const v = mountAudit(c, { columns: cols, rows, theme: plain });
      await wait(120);
      const rec = new Recorder(v, { columns: cols, rows });
      const f = rec.feed();
      const over = rowWidthIssues(f.rows, cols);
      const dup = rec.model.consecutiveDuplicateRows();
      results.push(
        `${cols}x${rows}: issues=${f.boundsIssues.length} overWide=${over.length} dup=${dup.length} maxW=${Math.max(...f.rows.map((r) => displayWidth(r)))} nonblank=${nonEmptyRows(f.rows).length}`,
      );
      if (f.boundsIssues.length > 0 || over.length > 0 || dup.length > 0) {
        throw new Error(`Frame invariant failed at ${cols}x${rows}: ${[...f.boundsIssues, ...over, ...dup].join('; ')}`);
      }
      v.unmount();
    }
    console.log('AUDIT layout sticky matrix: ' + results.join(' | '));
  });

  it('fullscreen frame matrix has exact heights and zero over-wide rows (30x12, 20x6, 200x60)', () => {
    const entries: TranscriptEntry[] = [
      { id: 'u', kind: 'user', text: 'مرحبا hello 😀👨‍👩‍👧 a\u0301' },
      {
        id: 'a',
        kind: 'assistant',
        text: '# Heading\n\nParagraph with `code` and https://example.com/' + 'seg'.repeat(25) + '\n\n| Name | القيمة |\n| --- | ---: |\n| alpha | 12 |\n\n```ts\nconst x = 1;\n```',
      },
    ];
    const results: string[] = [];
    for (const [cols, rows] of [[80, 24], [40, 20], [120, 40], [30, 12], [20, 6], [200, 60]] as const) {
      const cache = new ReflowCache(plain);
      const frame = buildFullscreenFrame({
        state: baseState({ status: 'streaming', transcript: entries }),
        size: { columns: cols, rows },
        version: '0.17.1',
        theme: plain,
        input: createInputState('مسودة draft'),
        queue: createQueue(),
        transcriptState: createTranscriptState(),
        entries,
        liveFromIndex: 1,
        expanded: false,
        expandedPastes: false,
        overlay: overlayBase(),
        startedAt: Date.now(),
        clockTick: 0,
        ctrlCArmed: false,
        cache,
      });
      const texts = frame.lines.map((line) => line.segments.map((seg) => seg.text).join(''));
      const over = texts.filter((line) => displayWidth(line) > cols).length;
      results.push(`${cols}x${rows}: height=${frame.lines.length}/${rows} overWide=${over}`);
      if (frame.lines.length !== rows || over > 0) throw new Error(`Fullscreen frame invariant failed at ${cols}x${rows}`);
    }
    console.log('AUDIT layout fullscreen matrix: ' + results.join(' | '));
  });

  it('welcome screen fits 120x40..20x6 and never drops the sign-in URL', () => {
    const results: string[] = [];
    for (const [width, height] of [[80, 24], [40, 20], [30, 12], [20, 6], [120, 40]] as const) {
      const lines = buildWelcomeScreen({
        width,
        height,
        theme: plain,
        flow: {
          phase: 'waiting',
          verificationUrl: 'https://t.me/ordodev_bot?start=abcdefghijklmnopqrstuvwxyz0123456789',
          deviceCode: 'abc',
        },
      });
      const texts = lines.map((line) => line.segments.map((seg) => seg.text).join(''));
      const over = texts.filter((text) => displayWidth(text) > width).length;
      const hasUrl = texts.join('').includes('t.me');
      results.push(`${width}x${height}: lines=${lines.length} overWide=${over} hasUrl=${hasUrl}`);
      if (over > 0 || !hasUrl) throw new Error(`Welcome layout failed at ${width}x${height}`);
    }
    console.log('AUDIT layout welcome: ' + results.join(' | '));
  });

  it('/context grid stays within narrow widths (80..20)', () => {
    const report: ContextReport = {
      window: 128000,
      total: 50000,
      usedPercent: 39,
      estimated: false,
      categories: [
        { key: 'system', label: 'System prompt', tokens: 12000, percent: 9 },
        { key: 'tools', label: 'Tools', tokens: 8000, percent: 6 },
        { key: 'messages', label: 'Messages', tokens: 20000, percent: 16 },
        { key: 'free', label: 'Free space', tokens: 88000, percent: 69 },
      ],
    };
    const results: string[] = [];
    for (const width of [80, 50, 49, 40, 30, 20]) {
      const lines = renderContextLines(report, width, plain, { all: false }).map((line) =>
        line.segments.map((seg) => seg.text).join(''),
      );
      const over = lines.filter((line) => displayWidth(line) > width).length;
      results.push(`w=${width}:lines=${lines.length},overWide=${over},maxW=${Math.max(...lines.map(displayWidth))}`);
      if (over > 0) throw new Error(`Context grid overflow at width ${width}`);
    }
    console.log('AUDIT layout context grid: ' + results.join(' | '));
  });

  it('approval overlay keeps options/border/hint at 30x12 and stays compact without orphan border at 20x6', () => {
    const request: ApprovalRequest = { id: 'ap', tool: 'run_command', target: 'npm test -- --watch=false', permission: 'exec', arguments: { command: 'npm test -- --watch=false' } };
    const state = baseState({ status: 'awaiting_approval', pendingApproval: request });
    const results: string[] = [];
    for (const [cols, rows] of [[80, 24], [40, 20], [30, 12], [20, 6]] as const) {
      const footer = footerFor(state, cols, rows, { pendingApproval: request });
      const texts = footer.lines.map((line) => line.segments.map((seg) => seg.text).join(''));
      const joined = texts.join('\n');
      const hasYes = joined.includes('Yes, proceed');
      const hasAlways = joined.includes('Always') || joined.includes("don't ask again");
      const hasDeny = joined.includes('tell OrdoDev') || joined.includes('Deny');
      const hasPress = joined.includes('Press') || joined.includes('Enter');
      const borders = texts.filter((line) => line.includes('╭') || line.includes('╰')).length;
      results.push(
        `${cols}x${rows}: lines=${texts.length} yes=${hasYes} always=${hasAlways} deny=${hasDeny} press=${hasPress} borderRows=${borders}`,
      );
      if (cols === 30 && rows === 12) console.log('AUDIT P1 approval 30x12 frame:\n' + texts.map((t) => t.trimEnd()).join('\n'));
      if (cols === 20 && rows === 6) console.log('AUDIT P1 approval 20x6 frame:\n' + texts.map((t) => t.trimEnd()).join('\n'));
    }
    console.log('AUDIT P1 approval clipping: ' + results.join(' | '));
    const at30 = footerFor(state, 30, 12, { pendingApproval: request }).lines.map((l) => l.segments.map((s) => s.text).join(''));
    const at20 = footerFor(state, 20, 6, { pendingApproval: request }).lines.map((l) => l.segments.map((s) => s.text).join(''));
    const at30Text = at30.join('\n');
    const at20Text = at20.join('\n');
    if (!(at30Text.includes('Yes') && at30Text.includes('Always') && at30Text.includes('tell OrdoDev') && at30Text.includes('Press'))) {
      throw new Error('Approval options/border/hint must be visible at 30x12');
    }
    const borderRows30 = at30.filter((line) => line.includes('╭') || line.includes('╰')).length;
    const borderRows20 = at20.filter((line) => line.includes('╭') || line.includes('╰')).length;
    if (borderRows30 !== 2) throw new Error('Approval border must be complete at 30x12');
    if (!(at20Text.includes('Yes') || at20Text.includes('Always') || at20Text.includes('Deny'))) {
      throw new Error('Approval options must remain visible at 20x6');
    }
    if (borderRows20 === 1) throw new Error('Approval overlay must not leave an orphan border at 20x6');
  });

  it('records typography defects: double list markers, orphan URL bullet, soft-newline indent, table RTL', () => {
    const list = renderEntryLines({ id: 'a', kind: 'assistant', text: '- first\n- second' }, 40, plain).map(styledLineText);
    const ordered = renderEntryLines({ id: 'b', kind: 'assistant', text: '1. first\n2. second' }, 40, plain).map(styledLineText);
    const url = renderEntryLines(
      { id: 'c', kind: 'assistant', text: 'https://example.com/' + 'segment'.repeat(12) },
      30,
      plain,
    ).map(styledLineText);
    const soft = renderEntryLines({ id: 'd', kind: 'assistant', text: 'soft line one\nsoft line two' }, 50, plain).map(
      styledLineText,
    );
    const table = renderEntryLines(
      { id: 'e', kind: 'assistant', text: '| الاسم | Value |\n| --- | ---: |\n| تجربة | 12 |' },
      40,
      plain,
    ).map(styledLineText);
    console.log('AUDIT P2 typography lists: ' + JSON.stringify({ unordered: list, ordered }));
    console.log('AUDIT P2 typography url: ' + JSON.stringify(url) + ' widths=' + JSON.stringify(url.map(displayWidth)));
    console.log('AUDIT P2 typography soft break: ' + JSON.stringify(soft));
    console.log('AUDIT P2 typography rtl table: ' + JSON.stringify(table));
    const tableOver = table.filter((line) => displayWidth(line) > 40);
    if (tableOver.length > 0) throw new Error('RTL table over-wide');
    if (!(list[0]?.startsWith('* ') || list[0]?.startsWith('• '))) {
      throw new Error('Expected single assistant/list marker');
    }
    void ordered;
    void url;
  });

  it('ORDODEV_REASONING_ROWS=8 clamps the total ticker (including header) to 8 rows', () => {
    const previous = process.env.ORDODEV_REASONING_ROWS;
    process.env.ORDODEV_REASONING_ROWS = '8';
    try {
      const lines = renderEntryLines(
        { id: 'r', kind: 'reasoning', text: Array.from({ length: 10 }, (_, i) => `reason line ${i}`).join('\n') },
        60,
        plain,
        { live: true, terminalRows: 24, tick: 0 },
      ).map(styledLineText);
      console.log(`AUDIT P2 reasoning rows=8: lines=${lines.length} first=${JSON.stringify(lines[0])}`);
      if (lines.length > 8) throw new Error('Reasoning ticker exceeded live budget');
      if (!lines[0]?.includes('Thinking')) throw new Error('Reasoning ticker lost its header');
    } finally {
      if (previous === undefined) delete process.env.ORDODEV_REASONING_ROWS;
      else process.env.ORDODEV_REASONING_ROWS = previous;
    }
  });

  it('non-sticky width resize preserves screen and scrollback without 2J/3J', async () => {
    const c = new AuditController(baseState({ transcript: [{ id: 'u', kind: 'user', text: 'KEEP_MARK answer' }] }));
    const v = mountAudit(c, { omitSize: true, columns: 100, rows: 24, sticky: false });
    await wait(120);
    const rec = new Recorder(v, { columns: 100, rows: 24 });
    rec.feed();
    resizeView(v, 60, 24);
    await wait(120);
    const f = rec.feed();
    const raw = f.writes.join('');
    const clears = { clear2J: raw.includes('\x1b[2J'), clear3J: raw.includes('\x1b[3J') };
    console.log(
      `AUDIT P1 non-sticky resize: clear2J=${clears.clear2J} clear3J=${clears.clear3J} keepVisible=${rec.model.allText().includes('KEEP_MARK')} writes=${f.writes.length}`,
    );
    if (clears.clear2J || clears.clear3J) throw new Error('Non-sticky resize must not clear screen/scrollback');
    if (!rec.model.allText().includes('KEEP_MARK')) throw new Error('Non-sticky resize lost visible content');
    v.unmount();
  });
});

describe('AUDIT environment ASCII/RTL width sanity', () => {
  it('ASCII/locale theme keeps glyph widths and rows within 40x20', async () => {
    const asciiTheme = resolveTheme({ ORDODEV_ASCII: '1' }, true);
    const c = new AuditController(baseState({ transcript: [{ id: 'u', kind: 'user', text: 'ASCII_MODE_MARK' }] }));
    const v = mountAudit(c, { columns: 40, rows: 20, theme: asciiTheme });
    await wait(100);
    const rec = new Recorder(v, { columns: 40, rows: 20 });
    const f = rec.feed();
    console.log(
      `AUDIT ASCII 40x20: overWide=${rowWidthIssues(f.rows, 40).length} issues=${f.boundsIssues.length} hasBox=${stripAnsi(f.rows.join('\n')).includes('+')}`,
    );
    if (rowWidthIssues(f.rows, 40).length > 0) throw new Error('ASCII frame over-wide');
    v.unmount();
  });
});
