import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { AgentController, AgentState, TranscriptEntry } from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { App } from '../src/ui/app.js';
import { formatBannerLines, formatBannerText } from '../src/ui/banner.js';
import { InputBox, COMPOSER_PLACEHOLDER, composerBorderStyle } from '../src/ui/components/InputBox.js';
import { StatusBar } from '../src/ui/components/StatusBar.js';
import { renderEntryLines, styledLineText, styledLinesText } from '../src/ui/entryLines.js';
import { createInputState } from '../src/ui/inputModel.js';
import { buildFullscreenFrame, ReflowCache, buildStickyFooter, stripAnsi } from '../src/ui/fullscreen.js';
import { createQueue } from '../src/ui/queue.js';
import { createTranscriptState } from '../src/ui/transcript.js';
import { detectColorScheme, CLINE_DARK_PALETTE, CLINE_LIGHT_PALETTE } from '../src/ui/palette.js';
import { resolveTheme, getRoles } from '../src/ui/theme.js';
import { displayWidth } from '../src/ui/width.js';
import { queuePreviewLines } from '../src/ui/queue.js';

const plain = resolveTheme({ NO_COLOR: '1' }, true);
const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);
const ascii = resolveTheme({ ORDODEV_ASCII: '1', COLORS: '1', COLORTERM: 'truecolor' }, true);

function wait(ms = 30): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class FakeController implements AgentController {
  state: AgentState = {
    status: 'idle',
    sessionId: 'sess-cline-ui-1234',
    cwd: '/work/cline-demo',
    model: 'mock-model',
    balanceCredits: 18.5,
    costCredits: 0.12,
    promptTokens: 1200,
    completionTokens: 300,
    lastPromptTokens: 1200,
    lastCompletionTokens: 300,
    contextWindow: 128000,
    transcript: [],
    pendingApproval: null,
    error: null,
  };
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

describe('Cline-inspired design tokens', () => {
  it('maps dark/light palettes onto semantic theme roles and detects COLORFGBG', () => {
    expect(detectColorScheme({})).toBe('dark');
    expect(detectColorScheme({ COLORFGBG: '15;0' })).toBe('dark');
    expect(detectColorScheme({ COLORFGBG: '0;15' })).toBe('light');
    expect(detectColorScheme({ ORDODEV_SCHEME: 'light' })).toBe('light');
    expect(resolveTheme({}, true).scheme).toBe('dark');
    expect(resolveTheme({ COLORFGBG: '0;15' }, true).scheme).toBe('light');

    expect(CLINE_DARK_PALETTE.accent).toBe('#79b8ff');
    expect(CLINE_DARK_PALETTE.plan).toBe('#ffea7f');
    expect(CLINE_DARK_PALETTE.success).toBe('#99e89b');
    expect(CLINE_DARK_PALETTE.error).toBe('red');
    expect(CLINE_DARK_PALETTE.muted).toBe('gray');
    expect(CLINE_DARK_PALETTE.selectionBg).toBe('#79b8ff');
    expect(CLINE_DARK_PALETTE.selectionFg).toBe('black');
    expect(CLINE_DARK_PALETTE.foreground).toBeUndefined();
    expect(CLINE_LIGHT_PALETTE.accent).toBe('#0f72cb');
    expect(CLINE_LIGHT_PALETTE.plan).toBe('#867100');
    expect(CLINE_LIGHT_PALETTE.success).toBe('#116329');
    expect(CLINE_LIGHT_PALETTE.foreground).toBe('#1a1a1a');
    expect(CLINE_LIGHT_PALETTE.codePunct).toBe('#57606a');
    expect(CLINE_DARK_PALETTE.codeKeyword).toBe('#d7a0e3');
    expect(CLINE_LIGHT_PALETTE.accent).not.toBe(CLINE_DARK_PALETTE.accent);

    const dark = getRoles('vivid', 'dark');
    expect(dark.accent).toBe('#79b8ff');
    expect(dark.plan).toBe('#ffea7f');
    expect(dark.blockBg).toBeTruthy();
    expect(dark.userBlockBg).toBeTruthy();
    expect(dark.codeFunction).toBeTruthy();
    expect(dark.codeOperator).toBeTruthy();
    expect(dark.codeType).toBeTruthy();
    expect(dark.codeInline).toBeTruthy();
    expect(dark.codeBorder).toBeTruthy();
    expect(dark.user).toBeTruthy();
    expect(dark.assistant).toBeUndefined();
    expect(dark.tool).toBeTruthy();
    expect(dark.border).toBeTruthy();

    const light = getRoles('vivid', 'light');
    expect(light.accent).toBe(CLINE_LIGHT_PALETTE.accent);
    expect(light.codeKeyword).toBe(CLINE_LIGHT_PALETTE.codeKeyword);
    const minimal = getRoles('minimal');
    expect(minimal.accent).toBe('cyan');
    expect(minimal.plan).toBe('yellow');
    expect(minimal.blockBg).toBeTruthy();
  });
});

describe('Cline-inspired launch/home screen', () => {
  it('renders a centered compact brand header, tagline, panel and placeholder at 120 and 80 cols', () => {
    const wide = formatBannerLines({
      version: '0.18.0',
      model: 'mock-model',
      cwd: '/work/project',
      sessionId: 'sess-12345678',
      balanceCredits: 12,
      width: 120,
      theme: vivid,
    }).map(styledLineText);
    const wideText = wide.join('\n');
    expect(wideText).toContain('▰  OrdoDev  ▰');
    expect(wideText).toContain('OrdoDev 0.18.0 · Ordo');
    expect(wideText).toContain('Welcome to OrdoDev');
    expect(wideText).toContain('cwd /work/project');
    expect(wideText).not.toContain('██████╗');
    const top = wide.find((line) => line.includes('╭─ Welcome'))!;
    expect(displayWidth(top.trim())).toBeLessThanOrEqual(88);
    expect(top.startsWith(' ')).toBe(true);

    const narrow = formatBannerText({
      version: '0.18.0',
      model: 'mock-model',
      cwd: '/work/project',
      sessionId: 'sess-12345678',
      balanceCredits: 12,
      width: 80,
      theme: plain,
    });
    expect(narrow).toContain('OrdoDev 0.18.0');
    expect(narrow).toContain('Welcome to OrdoDev');
    for (const line of narrow.split('\n')) {
      expect(displayWidth(line)).toBeLessThanOrEqual(80);
    }

    const box = render(<InputBox state={createInputState()} width={120} theme={vivid} home />);
    const frame = stripAnsi(box.lastFrame() ?? '');
    expect(frame).toContain(COMPOSER_PLACEHOLDER);
    expect(frame.split('\n')[0]!.trim()).toMatch(/^─+$/);
    const ruleLine = frame.split('\n')[0]!;
    expect(displayWidth(ruleLine.trim())).toBe(68);
    expect(ruleLine.startsWith(' '.repeat(26))).toBe(true);
    box.unmount();

    const chatBox = render(<InputBox state={createInputState()} width={120} theme={vivid} />);
    const chatFrame = stripAnsi(chatBox.lastFrame() ?? '');
    expect(displayWidth(chatFrame.split('\n')[0]!.trim())).toBe(120);
    chatBox.unmount();
  });

  it('renders the sign-in launch screen Arabic and English cleanly with the new palette', async () => {
    const { buildWelcomeScreen, formatWelcomeText } = await import('../src/ui/welcomeView.js');
    const lines = buildWelcomeScreen({
      width: 80,
      height: 24,
      theme: vivid,
      flow: {
        phase: 'waiting',
        verificationUrl: 'https://t.me/OrdoLabsBot?start=dev_abc',
        deviceCode: 'dev_abc',
        message: 'بانتظار الموافقة',
      },
      elapsedMs: 2000,
    });
    const text = formatWelcomeText(lines);
    expect(text).toContain('OrdoDev');
    expect(text).toContain('Sign in to OrdoDev');
    expect(text).toContain('Waiting');
    for (const line of lines) {
      expect(displayWidth(line.segments.map((seg) => seg.text).join(''))).toBeLessThanOrEqual(80);
    }
  });
});

describe('Cline-inspired input bar', () => {
  it('uses top/bottom rules, accent prompt, placeholder and accent on focus', () => {
    expect(composerBorderStyle(vivid, false, false).color).toBe(vivid.roles.composerBorder);
    expect(composerBorderStyle(vivid, false, false).dim).toBe(false);
    expect(composerBorderStyle(vivid, true, false).color).toBe(vivid.roles.composerBorder);
    expect(composerBorderStyle(vivid, true, false).dim).toBe(false);
    expect(composerBorderStyle(vivid, false, true).color).toBe(vivid.roles.composerBorder);

    const view = render(<InputBox state={createInputState()} width={72} theme={vivid} />);
    const frame = stripAnsi(view.lastFrame() ?? '');
    expect(frame).toContain('›');
    expect(frame).toContain(COMPOSER_PLACEHOLDER);
    expect(frame.split('\n')[0]).toMatch(/^─+$/);
    expect(frame.split('\n').at(-1)).toMatch(/^─+$/);
    expect(frame).not.toContain('│');
    view.unmount();

    const asciiView = render(<InputBox state={createInputState()} width={72} theme={ascii} />);
    const asciiFrame = stripAnsi(asciiView.lastFrame() ?? '');
    expect(asciiFrame).toContain('>');
    expect(asciiFrame).not.toMatch(/[─╭╮╰╯│]/);
    expect(asciiFrame.split('\n')[0]).toMatch(/^-+$/);
    asciiView.unmount();
  });

  it('keeps RTL typed text, mentions and paste chips while growing up to the row cap', () => {
    const state = createInputState('اكتب رسالة عربية فيها npm test');
    const view = render(<InputBox state={state} width={72} theme={plain} />);
    expect(view.lastFrame()).toContain('npm test');
    expect(view.lastFrame()).toContain('›');
    view.unmount();

    const multiline = render(
      <InputBox
        state={createInputState('arabic ' + 'سطر '.repeat(8) + '\n' + 'line '.repeat(40))}
        width={50}
        theme={plain}
      />,
    );
    const rows = stripAnsi(multiline.lastFrame() ?? '').split('\n');
    expect(rows.length).toBeLessThanOrEqual(9);
    expect(rows.some((row) => row.includes('+') && row.includes('lines'))).toBe(true);
    multiline.unmount();
  });
});

describe('Cline-inspired message rendering', () => {
  it('renders a tinted user block with an accent marker', () => {
    const lines = renderEntryLines({ id: 'u1', kind: 'user', text: 'fix the bug' }, 50, vivid);
    const text = styledLinesText(lines);
    expect(text).toContain('› fix the bug');
    expect(lines[0]!.segments.some((seg) => seg.bg === vivid.roles.userBlockBg)).toBe(true);
    expect(lines.every((line) => displayWidth(styledLineText(line)) === 50)).toBe(true);
    const noColor = styledLinesText(renderEntryLines({ id: 'u2', kind: 'user', text: 'fix the bug' }, 50, plain));
    expect(noColor).toContain('› fix the bug');
  });

  it('renders markdown headings, lists, tables and fenced code blocks with language label and accent bar', () => {
    const text = [
      '# Title',
      '',
      'Paragraph with `inline` and **bold**.',
      '',
      '- one',
      '- two',
      '',
      '```ts',
      'const answer = 42;',
      '```',
      '',
      '| Name | Value |',
      '| --- | ---: |',
      '| alpha | 12 |',
    ].join('\n');
    const lines = renderEntryLines({ id: 'a1', kind: 'assistant', text }, 72, vivid);
    const rendered = styledLinesText(lines);
    expect(rendered).toContain('Title');
    expect(rendered).toContain('inline');
    expect(rendered).toContain('• one');
    expect(rendered).toContain('─ ts ─');
    expect(rendered).toContain('const answer = 42;');
    expect(rendered).toContain('╭');
    expect(rendered).toContain('┼');
    for (const line of lines) {
      expect(displayWidth(styledLineText(line))).toBeLessThanOrEqual(72);
    }
    const codeKeyword = lines.flatMap((line) => line.segments).find((seg) => seg.text === 'const');
    expect(codeKeyword?.color).toBe(vivid.roles.codeKeyword);
    const codeNumber = lines.flatMap((line) => line.segments).find((seg) => seg.text === '42');
    expect(codeNumber?.color).toBe(vivid.roles.codeNumber);
    const codeFunction = renderEntryLines(
      { id: 'a2', kind: 'assistant', text: '```ts\nfunction greet() { return "hi"; }\n```' },
      64,
      vivid,
    )
      .flatMap((line) => line.segments)
      .find((seg) => seg.text === 'greet');
    expect(codeFunction?.color).toBe(vivid.roles.codeFunction);
  });

  it('renders nested markdown lists with indented sub-bullets', () => {
    const lines = renderEntryLines(
      { id: 'nested', kind: 'assistant', text: '- parent\n  - child\n  - second\n- sibling' },
      48,
      vivid,
    );
    const text = styledLinesText(lines);
    expect(text).toContain('• parent');
    expect(text).toContain('› child');
    expect(text).toContain('› second');
    expect(text).toContain('• sibling');
    const childLine = lines.find((line) => styledLineText(line).includes('child'))!;
    expect(styledLineText(childLine).indexOf('›')).toBeGreaterThan(0);
  });

  it('renders compact tool rows with status glyphs, args, result meta, collapsed output and errors', () => {
    const done: TranscriptEntry = {
      id: 't1',
      kind: 'tool',
      text: 'read_file',
      tool: { name: 'read_file', arguments: { path: 'src/app.ts' }, status: 'done', result: 'ok: a\nb\nc\nd\ne' },
    };
    const doneText = styledLinesText(renderEntryLines(done, 80, vivid));
    expect(doneText).toContain('✓ Read src/app.ts');
    expect(doneText).toContain('5 lines');
    expect(doneText).toContain('▸ 2 lines hidden');
    expect(doneText).not.toContain('a\nb\nc');

    const running: TranscriptEntry = {
      id: 't2',
      kind: 'tool',
      text: 'run_command',
      tool: { name: 'run_command', arguments: { command: 'npm test' }, status: 'running' },
    };
    const runningLines = renderEntryLines(running, 80, vivid, { live: true, tick: 0 });
    expect(styledLinesText(runningLines)).toContain('Run');
    expect(styledLinesText(runningLines)).not.toContain('run_command');
    expect(['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']).toContain(styledLinesText(runningLines)[0]);

    const failed: TranscriptEntry = {
      id: 't3',
      kind: 'tool',
      text: 'run_command',
      tool: { name: 'run_command', arguments: { command: 'false' }, status: 'error', result: 'error: boom' },
    };
    const failedText = styledLinesText(renderEntryLines(failed, 80, vivid));
    expect(failedText).toContain('✗ Run');
    expect(failedLinesHaveColor(renderEntryLines(failed, 80, vivid), vivid.roles.error)).toBe(true);
  });

  it('renders reasoning ticker, error cards, usage cards and compaction dividers in the new palette', () => {
    const reasoning = renderEntryLines(
      { id: 'r1', kind: 'reasoning', text: 'line 1\\nline 2\\nline 3\\nline 4\\nline 5\\nline 6' },
      60,
      vivid,
      { live: true, tick: 2, reasoningRows: 4, terminalRows: 24 },
    );
    expect(styledLinesText(reasoning)).toContain('Thinking');
    expect(styledLinesText(reasoning)).not.toMatch(/\\+\\d+ lines/);
    expect(reasoning.some((line) => line.segments.some((seg) => seg.dim))).toBe(true);

    const errorLines = renderEntryLines({ id: 'e1', kind: 'error', text: 'Something broke' }, 60, vivid);
    const errorText = styledLinesText(errorLines);
    expect(errorText).toContain('╭─ Error');
    expect(errorText).toContain('Something broke');
    expect(errorLines.some((line) => line.segments.some((seg) => seg.color === vivid.roles.error))).toBe(true);

    const usage = renderEntryLines(
      { id: 'u1', kind: 'system', text: 'Balance   $13.32 (443.9 cr)\\nSession   10 in / 2 out tokens' },
      60,
      vivid,
    );
    expect(styledLinesText(usage)).toContain('╭─ Usage');
    expect(styledLinesText(usage)).toContain('$13.32');

    const compact = renderEntryLines(
      { id: 's1', kind: 'system', text: 'Compacted 12 messages' },
      40,
      vivid,
    );
    expect(styledLinesText(compact)).toContain('Compacted 12 messages');
    expect(styledLineText(compact[0]!)).toContain('─');

    const queue = queuePreviewLines(['next question'], 60, vivid);
    expect(queue[0]?.text).toContain('Queued follow-up inputs');
    expect(queue.some((line) => line.text.includes('next question'))).toBe(true);
  });

  it('keeps Arabic RTL content correct for every entry type including LTR code and tables', () => {
    const entries: TranscriptEntry[] = [
      { id: 'u', kind: 'user', text: 'اعمل ملف hello.py وجربه' },
      {
        id: 'a',
        kind: 'assistant',
        text: 'تم الإنشاء:\n\n```python\nprint("hi")\n```\n\n| الاسم | القيمة |\n| --- | --- |\n| ملف | 12 |',
      },
      { id: 'r', kind: 'reasoning', text: 'أفكر في إنشاء الملف ثم تشغيله' },
      {
        id: 't',
        kind: 'tool',
        text: 'write_file',
        tool: { name: 'write_file', arguments: { path: 'hello.py', content: "print('hi')" }, status: 'done', result: 'ok' },
      },
      { id: 'e', kind: 'error', text: 'فشل الاتصال بالخادم' },
      { id: 's', kind: 'system', text: 'Session 12 in / 4 out tokens' },
      { id: 'c', kind: 'system', text: 'Compacted 4 messages' },
    ];
    for (const entry of entries) {
      const lines = renderEntryLines(entry, 48, vivid);
      const full = styledLinesText(lines);
      expect(full).not.toMatch(/[\u200E\u200F\u202A-\u202E]/);
      for (const line of lines) {
        expect(displayWidth(styledLineText(line))).toBeLessThanOrEqual(48);
      }
      expect(full.length).toBeGreaterThan(0);
    }
    const user = renderEntryLines(entries[0]!, 48, plain);
    expect(styledLineText(user[0]!).trimEnd().endsWith('›')).toBe(true);
    const assistant = styledLinesText(renderEntryLines(entries[1]!, 48, plain));
    expect(assistant).toContain('print("hi")');
    expect(assistant).toContain('12');
    const tool = styledLinesText(renderEntryLines(entries[3]!, 48, plain));
    expect(tool).toContain('Write');
    expect(tool).not.toContain('write_file');
    expect(tool).toContain('+1 -0 lines');
  });
});

function failedLinesHaveColor(
  lines: ReturnType<typeof renderEntryLines>,
  color: string,
): boolean {
  return lines.some((line) => line.segments.some((seg) => seg.color === color));
}

describe('Cline-inspired status bar and frame mocks', () => {
  const state: AgentState = {
    status: 'streaming',
    sessionId: 'sess-1234567890',
    cwd: '/work/project',
    model: 'mock-model',
    balanceCredits: 12,
    costCredits: 0.5,
    promptTokens: 3400,
    completionTokens: 200,
    lastPromptTokens: 3400,
    lastCompletionTokens: 200,
    contextWindow: 128000,
    transcript: [],
    pendingApproval: null,
    error: null,
  };

  it('shows chips, context bar, credits, session and cwd and degrades at 40 cols', () => {
    const view = render(
      <StatusBar state={state} startedAt={1000} now={8000} tick={0} theme={vivid} width={120} />,
    );
    const frame = stripAnsi(view.lastFrame() ?? '');
    expect(frame).toContain('Ordo');
    expect(frame).toContain('/work/project');
    expect(frame).toContain('3.4k / 128k ctx · 3% used');
    expect(frame).toContain('▰▱▱▱');
    expect(frame).toContain('12.00 cr');
    expect(frame).toContain('sess sess-123');
    view.rerender(
      <StatusBar state={state} startedAt={1000} now={8000} tick={0} theme={vivid} width={40} />,
    );
    const narrow = stripAnsi(view.lastFrame() ?? '');
    expect(narrow).toContain('Ordo');
    expect(narrow).toContain('ctx 3%');
    expect(narrow).toContain('▰▱▱▱');
    expect(narrow).toContain('12.00 cr');
    for (const row of narrow.split('\n')) {
      expect(displayWidth(row)).toBeLessThanOrEqual(40);
    }
    view.unmount();
  });

  it('builds clean 120x40, 40x20 and 30x12 frame mocks with tools, reasoning and markdown', () => {
    const entries: TranscriptEntry[] = [
      { id: 'u1', kind: 'user', text: 'اعمل ملف hello.py وجربه' },
      { id: 'r1', kind: 'reasoning', text: 'Thinking about the implementation' },
      {
        id: 't1',
        kind: 'tool',
        text: 'write_file',
        tool: { name: 'write_file', arguments: { path: 'hello.py', content: 'print("hi")' }, status: 'done', result: 'ok' },
      },
      { id: 'a1', kind: 'assistant', text: '# Done\\n\\nCreated **hello.py** with `print("hi")`.' },
    ];
    for (const [columns, rows] of [
      [120, 40],
      [40, 20],
      [30, 12],
    ] as Array<[number, number]>) {
      const frame = buildFullscreenFrame({
        state: { ...state, transcript: entries },
        size: { columns, rows },
        version: '0.18.0',
        theme: vivid,
        input: createInputState(),
        queue: createQueue(),
        transcriptState: createTranscriptState(),
        entries,
        liveFromIndex: entries.length,
        expanded: false,
        expandedPastes: false,
        overlay: {
          pendingApproval: null,
          approvalSelection: 0,
          picker: null,
          confirmLogout: false,
          paletteOpen: false,
          paletteSelection: 0,
          mentionCandidates: [],
          mentionSelection: 0,
          mentionQuery: null,
        },
        startedAt: 1000,
        clockTick: 0,
        ctrlCArmed: false,
        cache: new ReflowCache(vivid),
      });
      expect(frame.lines).toHaveLength(rows);
      for (const line of frame.lines) {
        expect(displayWidth(styledLineText(line))).toBeLessThanOrEqual(columns);
      }
      const text = stripAnsi(styledLinesText(frame.lines));
      expect(text.length).toBeGreaterThan(0);
      if (columns >= 40) expect(text).toContain('›');
    }

    const footer = buildStickyFooter({
      state: { ...state, status: 'idle' },
      columns: 40,
      rows: 20,
      theme: vivid,
      input: createInputState(),
      queue: createQueue(),
      overlay: {
        pendingApproval: null,
        approvalSelection: 0,
        picker: null,
        confirmLogout: false,
        paletteOpen: false,
        paletteSelection: 0,
        mentionCandidates: [],
        mentionSelection: 0,
        mentionQuery: null,
      },
      expandedPastes: false,
      startedAt: null,
      clockTick: 0,
      ctrlCArmed: false,
    });
    const footerText = styledLinesText(footer.lines);
    expect(footerText).toContain('›');
    expect(footerText).toContain('Ordo');
    expect(footer.height).toBeLessThanOrEqual(19);
  });

  it('renders the home app frame with the new placeholder and status chips', async () => {
    const controller = new FakeController();
    const view = render(
      <App
        controller={controller}
        dispatcher={new Dispatcher()}
        version="0.18.0"
        theme={vivid}
        size={{ columns: 120, rows: 40 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(60);
    const frame = stripAnsi(view.lastFrame() ?? '');
    expect(frame).toContain('OrdoDev 0.18.0');
    expect(frame).toContain('Welcome to OrdoDev');
    expect(frame).toContain('What can I do for you?');
    expect(frame).toContain('Ordo');
    expect(frame).toContain('18.50 cr');
    view.unmount();
  });
});
