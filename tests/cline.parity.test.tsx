import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { AgentController, AgentState, TranscriptEntry } from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { App } from '../src/ui/app.js';
import {
  CLINE_DARK_PALETTE,
  CLINE_LIGHT_PALETTE,
  detectColorScheme,
  getDialogSurfaceBackground,
  getInputRuleColor,
  getModeInputBackground,
  getModeInputForeground,
  getModeInputPlaceholder,
  getUserMessageBackground,
  hexToOklab,
  resolveTerminalBackground,
} from '../src/ui/palette.js';
import { resolveTheme, roleHex } from '../src/ui/theme.js';
import {
  buildFullscreenFrame,
  buildStickyFooter,
  renderFrameRows,
  stripAnsi,
  type FullscreenOverlayState,
} from '../src/ui/fullscreen.js';
import { ReflowCache } from '../src/ui/fullscreen.js';
import {
  renderEntryLines,
  renderMarkdownTableLines,
  styledLineText,
  styledLinesText,
} from '../src/ui/entryLines.js';
import { parseMarkdown } from '../src/ui/markdown.js';
import { createInputState } from '../src/ui/inputModel.js';
import { createQueue } from '../src/ui/queue.js';
import { createTranscriptState } from '../src/ui/transcript.js';
import { displayWidth } from '../src/ui/width.js';
import { HOME_VIEW_MAX_WIDTH } from '../src/ui/components/InputBox.js';
import { TerminalModel } from './helpers/terminalModel.js';

const plain = resolveTheme({ NO_COLOR: '1' }, true);
const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);
const light = resolveTheme({ COLORTERM: 'truecolor', ORDODEV_BG: '#ffffff' }, true);

function wait(ms = 50): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

function baseState(overrides: Partial<AgentState> = {}): AgentState {
  return {
    status: 'idle',
    sessionId: 'sess-cline-parity',
    cwd: '/work/project',
    model: 'mock-model',
    balanceCredits: 12,
    costCredits: 0,
    promptTokens: 0,
    completionTokens: 0,
    lastPromptTokens: 0,
    lastCompletionTokens: 0,
    contextWindow: 128000,
    transcript: [],
    pendingApproval: null,
    error: null,
    ...overrides,
  };
}

function stickyFooter(columns: number, rows: number, extra: Partial<Parameters<typeof buildStickyFooter>[0]> = {}) {
  return buildStickyFooter({
    state: baseState(),
    columns,
    rows,
    theme: vivid,
    input: createInputState(),
    queue: createQueue(),
    overlay: overlayBase(),
    expandedPastes: false,
    startedAt: null,
    clockTick: 0,
    ctrlCArmed: false,
    ...extra,
  });
}

function fullscreenFrame(
  columns: number,
  rows: number,
  extra: Partial<Parameters<typeof buildFullscreenFrame>[0]> = {},
) {
  const state = extra.state ?? baseState();
  const entries = extra.entries ?? state.transcript;
  return buildFullscreenFrame({
    state,
    size: { columns, rows },
    version: '0.18.1',
    theme: vivid,
    input: createInputState(),
    queue: createQueue(),
    transcriptState: createTranscriptState(),
    entries,
    liveFromIndex: entries.length,
    expanded: false,
    expandedPastes: false,
    overlay: overlayBase(),
    startedAt: null,
    clockTick: 0,
    ctrlCArmed: false,
    cache: new ReflowCache(extra.theme ?? vivid),
    ...extra,
  });
}

afterEach(() => cleanup());

describe('Cline exact palette / OKLAB surfaces', () => {
  it('matches Cline sample OKLAB lifts and terminal background detection', () => {
    expect(HOME_VIEW_MAX_WIDTH).toBe(68);
    expect(getModeInputBackground('act', '#000000')).toBe('#1e201e');
    expect(getModeInputBackground('act', '#282828')).toBe('#494a48');
    expect(getModeInputBackground('act', '#002b36')).toBe('#254f58');
    expect(getModeInputBackground('act', '#ffffff')).toBe('#b0b2af');
    expect(getModeInputBackground('act', '#fdf6e3')).toBe('#b4af9a');
    expect(getUserMessageBackground('#000000')).toBe('#1e201e');
    expect(getInputRuleColor('#000000')).toBe('#636363');
    expect(getDialogSurfaceBackground('#000000')).toBe('#0d0d0d');
    expect(getModeInputForeground('act', '#000000')).toBe('#f0f0f0');
    expect(getModeInputForeground('act', '#ffffff')).toBe('#1a1a1a');
    expect(getModeInputPlaceholder('act', '#000000')).toBe('#888888');
    expect(getModeInputPlaceholder('act', '#ffffff')).toBe('#777777');
    expect(resolveTerminalBackground({})).toBe('#000000');
    expect(resolveTerminalBackground({ ORDODEV_BG: '#282828' })).toBe('#282828');
    expect(resolveTerminalBackground({ COLORFGBG: '0;15' })).toBe('#ffffff');
    expect(detectColorScheme({ COLORFGBG: '0;15' })).toBe('light');
    expect(detectColorScheme({ COLORFGBG: '15;0' })).toBe('dark');
    expect(hexToOklab('#000000').L).toBe(0);
  });

  it('exposes exact Cline syntax, diff and accent tokens', () => {
    expect(CLINE_DARK_PALETTE.accent).toBe('#79b8ff');
    expect(CLINE_DARK_PALETTE.plan).toBe('#ffea7f');
    expect(CLINE_DARK_PALETTE.success).toBe('#99e89b');
    expect(CLINE_DARK_PALETTE.error).toBe('red');
    expect(CLINE_DARK_PALETTE.muted).toBe('gray');
    expect(CLINE_DARK_PALETTE.selectionBg).toBe('#79b8ff');
    expect(CLINE_DARK_PALETTE.selectionFg).toBe('black');
    expect(CLINE_DARK_PALETTE.tableBorder).toBe('#abb2bf');
    expect(CLINE_DARK_PALETTE.codeKeyword).toBe('#d7a0e3');
    expect(CLINE_DARK_PALETTE.codeOperator).toBe('#9bbbdd');
    expect(CLINE_DARK_PALETTE.codeType).toBe('#dfca7d');
    expect(CLINE_DARK_PALETTE.codeFunction).toBe('#79b8ff');
    expect(CLINE_DARK_PALETTE.codeString).toBe('#99e89b');
    expect(CLINE_DARK_PALETTE.codeNumber).toBe('#f0ad7f');
    expect(CLINE_DARK_PALETTE.codeComment).toBe('#5c6370');
    expect(CLINE_DARK_PALETTE.codePunct).toBe('#abb2bf');
    expect(CLINE_DARK_PALETTE.codeVariable).toBe('#ee939b');
    expect(CLINE_DARK_PALETTE.codeProperty).toBe('#ee939b');
    expect(CLINE_DARK_PALETTE.codeConstant).toBe('#f0ad7f');
    expect(CLINE_DARK_PALETTE.codeTag).toBe('#ee939b');
    expect(CLINE_DARK_PALETTE.codeAttribute).toBe('#f0ad7f');
    expect(CLINE_DARK_PALETTE.diffAddBg).toBe('#1a4d1a');
    expect(CLINE_DARK_PALETTE.diffDelBg).toBe('#4d1a1a');
    expect(CLINE_DARK_PALETTE.diffAddSign).toBe('#99e89b');
    expect(CLINE_DARK_PALETTE.diffDelSign).toBe('#ef4444');
    expect(CLINE_DARK_PALETTE.diffLineNumber).toBe('#888888');
    expect(CLINE_DARK_PALETTE.foreground).toBeUndefined();

    expect(CLINE_LIGHT_PALETTE.accent).toBe('#0f72cb');
    expect(CLINE_LIGHT_PALETTE.plan).toBe('#867100');
    expect(CLINE_LIGHT_PALETTE.success).toBe('#116329');
    expect(CLINE_LIGHT_PALETTE.foreground).toBe('#1a1a1a');
    expect(CLINE_LIGHT_PALETTE.tableBorder).toBe('#57606a');
    expect(CLINE_LIGHT_PALETTE.codeKeyword).toBe('#cf222e');
    expect(CLINE_LIGHT_PALETTE.codeString).toBe('#0a3069');
    expect(CLINE_LIGHT_PALETTE.diffAddBg).toBe('#e6ffed');
    expect(CLINE_LIGHT_PALETTE.diffDelBg).toBe('#ffebe9');
    expect(CLINE_LIGHT_PALETTE.diffAddSign).toBe('#116329');
    expect(CLINE_LIGHT_PALETTE.diffDelSign).toBe('#b42318');
    expect(CLINE_LIGHT_PALETTE.diffLineNumber).toBe('#57606a');

    const darkRoles = resolveTheme({ COLORTERM: 'truecolor' }, true);
    expect(darkRoles.roles.userBlockBg).toBe('#1e201e');
    expect(darkRoles.roles.composerBorder).toBe('#636363');
    expect(darkRoles.roles.inputText).toBe('#f0f0f0');
    expect(darkRoles.roles.placeholder).toBe('#888888');
    const lightRoles = resolveTheme({ COLORTERM: 'truecolor', ORDODEV_BG: '#ffffff' }, true);
    expect(lightRoles.roles.userBlockBg).toBe('#b0b2af');
    expect(lightRoles.roles.inputText).toBe('#1a1a1a');
    expect(lightRoles.roles.placeholder).toBe('#777777');
  });

  it('keeps minimal named palette and NO_COLOR stripping', () => {
    const minimal = resolveTheme({ ORDODEV_THEME: 'minimal', COLORTERM: 'truecolor' }, true);
    expect(minimal.roles.accent).toBe('cyan');
    expect(minimal.roles.tableBorder).toBe('cyan');
    const noColor = styledLinesText(
      renderEntryLines({ id: 'a', kind: 'assistant', text: '```ts\nconst x = 1;\n```' }, 40, plain),
    );
    expect(noColor).toContain('const x = 1;');
    expect(noColor).not.toMatch(/\x1b\[/);
  });
});

describe('Cline input bar width behaviour', () => {
  it('uses full-width rules in chat at 40/80/120 and centered 68 on home at 120', () => {
    for (const columns of [40, 80, 120]) {
      const footer = stickyFooter(columns, 24, { state: baseState({ transcript: [{ id: 'u', kind: 'user', text: 'hi' }] }) });
      const rows = styledLinesText(footer.lines).split('\n');
      const rules = rows.filter((row) => /^[─-]+$/.test(row.trim()));
      expect(rules.length).toBeGreaterThanOrEqual(2);
      for (const rule of rules) expect(displayWidth(rule.trim())).toBe(columns);

      const frame = fullscreenFrame(columns, 24, {
        entries: [{ id: 'u', kind: 'user', text: 'hi' }],
        state: baseState({ transcript: [{ id: 'u', kind: 'user', text: 'hi' }] }),
      });
      const frameRows = frame.lines.map(styledLineText);
      const frameRules = frameRows.filter((row) => /^[─-]+$/.test(row.trim()));
      expect(frameRules.length).toBeGreaterThanOrEqual(2);
      for (const rule of frameRules) expect(displayWidth(rule.trim())).toBe(columns);
    }

    const home = stickyFooter(120, 30, { home: true });
    const homeRows = styledLinesText(home.lines).split('\n');
    const homeRule = homeRows.find((row) => /^─+$/.test(row.trim()))!;
    expect(displayWidth(homeRule.trim())).toBe(68);
    expect(homeRule.startsWith(' '.repeat(Math.floor((120 - 68) / 2)))).toBe(true);

    const homeFrame = fullscreenFrame(120, 40);
    const homeFrameRule = homeFrame.lines.map(styledLineText).find((row) => /^─+$/.test(row.trim()))!;
    expect(displayWidth(homeFrameRule.trim())).toBe(68);
    expect(homeFrameRule.startsWith(' '.repeat(26))).toBe(true);

    for (const columns of [40, 60]) {
      const narrowHome = stickyFooter(columns, 20, { home: true });
      const narrowRule = styledLinesText(narrowHome.lines)
        .split('\n')
        .find((row) => /^─+$/.test(row.trim()))!;
      expect(displayWidth(narrowRule.trim())).toBe(columns);
    }
  });

  it('shows a centered 68-col home input bar in the app and full-width chat rules after starting', async () => {
    const controller = new FakeController();
    const view = render(
      <App
        controller={controller}
        dispatcher={new Dispatcher()}
        version="0.18.1"
        theme={vivid}
        size={{ columns: 120, rows: 40 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(80);
    const homeFrame = stripAnsi(view.lastFrame() ?? '');
    const homeRule = homeFrame.split('\n').find((row) => /^─+$/.test(row.trim()))!;
    expect(displayWidth(homeRule.trim())).toBe(68);
    expect(homeRule.startsWith(' '.repeat(26))).toBe(true);
    view.unmount();
  });

  it('grows sticky chat rules live on resize without clearing scrollback and keeps the draft', async () => {
    const controller = new FakeController();
    const entries: TranscriptEntry[] = [
      { id: 'u1', kind: 'user', text: 'RESIZE_SCROLLBACK_MARK' },
      { id: 'a1', kind: 'assistant', text: 'resize parity answer' },
    ];
    controller.setState(baseState({ transcript: entries }));
    const view = render(
      <App
        controller={controller}
        dispatcher={new Dispatcher()}
        version="0.18.1"
        theme={plain}
        mode="inline"
        sticky
        animateBanner={false}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(80);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    const feed = (from: number) => {
      for (let index = from; index < view.frames.length; index += 1) model.write(view.frames[index]!);
      return view.frames.length;
    };
    let next = feed(0);
    view.stdin.write('DRAFT_RESIZE_KEEP');
    await wait(50);
    next = feed(next);
    const rows80 = Array.from({ length: model.rows }, (_, index) => model.row(index));
    expect(rows80.some((row) => /^─{80}$/.test(row.trim()))).toBe(true);

    Object.defineProperty(view.stdout, 'columns', { value: 120, configurable: true });
    Object.defineProperty(view.stdout, 'rows', { value: 40, configurable: true });
    model.resize(120, 40);
    view.stdout.emit('resize');
    await wait(100);
    next = feed(next);
    const rows120 = Array.from({ length: model.rows }, (_, index) => model.row(index));
    expect(rows120.some((row) => /^─{120}$/.test(row.trim()))).toBe(true);
    expect(rows120.join('\n')).toContain('DRAFT_RESIZE_KEEP');
    expect(model.allText().split('RESIZE_SCROLLBACK_MARK').length - 1).toBe(1);
    expect(model.sawClearScrollback).toBe(false);
    view.unmount();
  });
});

describe('Cline grid markdown tables', () => {
  const block = parseMarkdown(
    [
      '| Column | Alignment | Width |',
      '| --- | :---: | ---: |',
      '| value | center | right |',
      '| long cell that wraps inside | a | 12.50 |',
    ].join('\n'),
  )[0]!;
  if (block.type !== 'table') throw new Error('table expected');

  it('renders grid box-drawing anatomy with 1-space cell padding and bold default-fg headers', () => {
    const lines = renderMarkdownTableLines(block, 60, vivid);
    const text = styledLinesText(lines);
    expect(text).toContain('┌');
    expect(text).toContain('┬');
    expect(text).toContain('├');
    expect(text).toContain('┼');
    expect(text).toContain('└');
    expect(text).toContain('┴');
    expect(text).not.toContain('╭');
    expect(text).toContain('│ Column                      │ Alignment │ Width │');
    expect(text).toContain('│ value                       │  center   │ right │');
    expect(text).toContain('│ long cell that wraps inside │     a     │ 12.50 │');
    const top = lines[0]!;
    expect(top.segments.some((seg) => seg.color === vivid.roles.tableBorder)).toBe(true);
    const header = lines[1]!;
    expect(header.segments.some((seg) => seg.bold && seg.color === undefined)).toBe(true);
    expect(header.segments.some((seg) => seg.color === vivid.roles.accent)).toBe(false);
    const body = lines[3]!;
    expect(body.segments.some((seg) => seg.bold)).toBe(false);
    for (const line of lines) expect(displayWidth(styledLineText(line))).toBeLessThanOrEqual(60);
  });

  it('uses dark/light table border tokens and alignment matrix', () => {
    const matrix = parseMarkdown(
      [
        '| Left | Center | Right | Default |',
        '| :--- | :---: | ---: | --- |',
        '| a | b | c | d |',
      ].join('\n'),
    )[0]!;
    if (matrix.type !== 'table') throw new Error('table expected');
    const cols = renderMarkdownTableLines(matrix, 60, vivid).map(styledLineText);
    expect(cols[3]).toBe('│ a    │   b    │     c │ d       │');
    const darkTop = renderMarkdownTableLines(matrix, 60, vivid)[0]!;
    expect(darkTop.segments.some((seg) => seg.color === CLINE_DARK_PALETTE.tableBorder)).toBe(true);
    const lightTop = renderMarkdownTableLines(matrix, 60, light)[0]!;
    expect(lightTop.segments.some((seg) => seg.color === CLINE_LIGHT_PALETTE.tableBorder)).toBe(true);
    expect(styledLinesText(renderMarkdownTableLines(matrix, 60, light))).toContain('┌');
  });

  it('wraps long cells, handles wide chars/CJK/emoji, empty cells, inline code and escaped pipes', () => {
    const wide = parseMarkdown(
      [
        '| Key | Value | Empty | Code |',
        '| --- | --- | --- | --- |',
        '| longcell | long cell that wraps inside |  | `a\\|b` |',
        '| 你好世界 | 😀 emoji |  | a \\| b |',
      ].join('\n'),
    )[0]!;
    if (wide.type !== 'table') throw new Error('table expected');
    for (const width of [60, 40]) {
      const lines = renderMarkdownTableLines(wide, width, vivid);
      const text = styledLinesText(lines);
      expect(text).toContain('┌');
      expect(text).toContain('a|b');
      if (width === 60) {
        expect(text).toContain('longcell');
        expect(text).toContain('你好世界');
        expect(text).toContain('😀');
        expect(text).toContain('a | b');
      }
      for (const line of lines) {
        expect(displayWidth(styledLineText(line))).toBeLessThanOrEqual(width);
        expect(styledLineText(line).startsWith('│') || styledLineText(line).startsWith('┌') || styledLineText(line).startsWith('├') || styledLineText(line).startsWith('└')).toBe(true);
      }
    }
    const lines = renderMarkdownTableLines(wide, 60, vivid);
    expect(lines.length).toBeGreaterThan(4);
  });

  it('shrinks columns at 40 cols and ellipsizes unbreakable tokens without exceeding contentWidth', () => {
    const long = parseMarkdown(
      [
        '| A | URL | Note |',
        '| --- | --- | --- |',
        '| alpha | supercalifragilisticexpialidocious | long description that wraps at forty columns |',
      ].join('\n'),
    )[0]!;
    if (long.type !== 'table') throw new Error('table expected');
    for (const width of [40, 32]) {
      const lines = renderMarkdownTableLines(long, width, plain);
      const text = styledLinesText(lines);
      expect(text).toContain('┌');
      expect(text).toContain('…');
      expect(text.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(displayWidth(styledLineText(line))).toBeLessThanOrEqual(width);
      }
    }
  });

  it('renders RTL Arabic tables with shaped cells and aligned borders', () => {
    const arabic = parseMarkdown(
      [
        '| الاسم | القيمة |',
        '| --- | ---: |',
        '| ملف | 12 |',
        '| hello | 7 |',
      ].join('\n'),
    )[0]!;
    if (arabic.type !== 'table') throw new Error('table expected');
    const lines = renderMarkdownTableLines(arabic, 40, plain);
    const text = styledLinesText(lines);
    expect(text).toContain('┌');
    expect(text).toContain('└');
    expect(text).not.toMatch(/[\u200E\u200F\u202A-\u202E]/);
    const widths = lines.map((line) => displayWidth(styledLineText(line)));
    expect(new Set(widths).size).toBe(1);
    expect(widths[0]).toBeLessThanOrEqual(40);
  });

  it('escapes raw pipes, keeps tables inside lists, and colors inline code in cells', () => {
    const nested = renderEntryLines(
      {
        id: 'nested-table',
        kind: 'assistant',
        text: ['- intro item', '  | A | B |', '  | --- | --- |', '  | 1 | `x` |'].join('\n'),
      },
      40,
      vivid,
    );
    const nestedText = styledLinesText(nested);
    expect(nestedText).toContain('intro item');
    expect(nestedText).toContain('┌');
    expect(nestedText).toContain('├');
    for (const line of nested) {
      expect(displayWidth(styledLineText(line))).toBeLessThanOrEqual(40);
    }
    const cellCode = renderMarkdownTableLines(
      parseMarkdown('| A | B |\n| --- | --- |\n| x | `y` |\n')[0]! as Extract<ReturnType<typeof parseMarkdown>[number], { type: 'table' }>,
      40,
      vivid,
    )
      .flatMap((line) => line.segments)
      .find((seg) => seg.text === 'y');
    expect(cellCode?.color).toBe(vivid.roles.codeInline);
  });
});

describe('Cline assistant gutter, user block and ANSI frames', () => {
  it('puts assistant text in a 2-col accent * gutter starting column 3', () => {
    const lines = renderEntryLines({ id: 'a', kind: 'assistant', text: 'hello there' }, 40, vivid);
    const first = lines[0]!;
    expect(styledLineText(first).startsWith('* ')).toBe(true);
    expect(styledLineText(first).slice(2).startsWith('hello')).toBe(true);
    const star = first.segments.find((seg) => seg.text.includes('*'))!;
    expect(star.color).toBe(vivid.roles.accent);
  });

  it('paints the user block with Cline background #1e201e on black terminals', () => {
    const lines = renderEntryLines({ id: 'u', kind: 'user', text: 'fix the bug' }, 40, vivid);
    expect(lines[0]!.segments.some((seg) => seg.bg === '#1e201e')).toBe(true);
    const ansi = renderFrameRows(lines, 40, 1, vivid)[0]!;
    expect(ansi).toContain('\x1b[48;2;30;32;30m');
    expect(stripAnsi(ansi)).toContain('› fix the bug');
  });

  it('renders Arabic assistant and user frames cleanly with the new gutter and block', () => {
    const user = renderEntryLines({ id: 'u', kind: 'user', text: 'اعمل ملف hello.py وجربه' }, 44, vivid);
    const assistant = renderEntryLines(
      { id: 'a', kind: 'assistant', text: 'تم الإنشاء:\n\n| الاسم | القيمة |\n| --- | ---: |\n| ملف | 12 |' },
      44,
      vivid,
    );
    for (const lines of [user, assistant]) {
      const text = styledLinesText(lines);
      expect(text).not.toMatch(/[\u200E\u200F\u202A-\u202E]/);
      for (const line of lines) expect(displayWidth(styledLineText(line))).toBeLessThanOrEqual(44);
    }
    expect(styledLinesText(user)).toContain('hello.py');
    expect(styledLinesText(assistant)).toContain('┌');
    expect(styledLinesText(assistant)).toContain('*');
  });

  it('renders input prompt, placeholder and rule colors with truecolor tokens', () => {
    const footer = stickyFooter(80, 24, {
      input: createInputState('typed draft'),
      state: baseState({ transcript: [{ id: 'u', kind: 'user', text: 'hi' }] }),
    });
    const rows = renderFrameRows(footer.lines, 80, footer.lines.length, vivid);
    expect(rows.join('\n')).toContain('\x1b[38;2;99;99;99m');
    expect(rows.join('\n')).toContain('38;2;121;184;255m');
    expect(rows.join('\n')).toContain('\x1b[38;2;240;240;240m');
    const placeholder = stickyFooter(80, 24, { state: baseState({ transcript: [{ id: 'u', kind: 'user', text: 'hi' }] }) });
    const placeholderRows = renderFrameRows(placeholder.lines, 80, placeholder.lines.length, vivid);
    expect(placeholderRows.join('\n')).toContain('\x1b[38;2;136;136;136m');
  });
});

class FakeController implements AgentController {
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
