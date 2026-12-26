import { describe, expect, it, vi } from 'vitest';
import { Selection } from '@opentui/core';
import { renderEntryLines, styledLineText } from '../src/ui/entryLines.js';
import { resolveTheme } from '../src/ui/theme.js';
import {
  copyTextToSystemClipboard,
  createSelectionCopyHandler,
  type SelectionCopyDeps,
} from '../opentui/src/selectionCopy.js';

const theme = resolveTheme({ COLORTERM: 'truecolor', ORDODEV_SCHEME: 'dark' }, true);

function makeSelection(text: string): { getSelectedText: () => string } {
  return { getSelectedText: () => text };
}

function createTestDeps(options: { osc52Returns?: boolean } = {}) {
  const showToast = vi.fn();
  const copyToClipboardOSC52 = vi.fn().mockReturnValue(options.osc52Returns ?? false);
  const pending: Array<{ signal: AbortSignal; resolve: (copied: boolean) => void }> = [];
  const copyTextToSystemClipboardImpl = vi.fn(
    (_text: string, opts?: { signal?: AbortSignal }) =>
      new Promise<boolean>((resolve) => {
        pending.push({ signal: opts?.signal as AbortSignal, resolve });
      }),
  );
  return {
    deps: {
      copyToClipboardOSC52,
      showToast,
      copyTextToSystemClipboardImpl,
    } satisfies SelectionCopyDeps,
    pending,
    showToast,
    copyToClipboardOSC52,
  };
}

describe('Cline-style mouse selection copy handler', () => {
  it('ignores empty selections without copying or toasting', () => {
    const { deps, pending, showToast, copyToClipboardOSC52 } = createTestDeps();
    const { handleSelection } = createSelectionCopyHandler(deps);

    handleSelection(makeSelection(''));
    handleSelection({});
    handleSelection({ getSelectedText: () => { throw new Error('disposed'); } });

    expect(copyToClipboardOSC52).not.toHaveBeenCalled();
    expect(deps.copyTextToSystemClipboardImpl).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    expect(pending).toHaveLength(0);
  });

  it('copies on selection (mouse-up), attempts both OSC 52 and system clipboard, and toasts', async () => {
    const { deps, pending, showToast, copyToClipboardOSC52 } = createTestDeps({ osc52Returns: true });
    const { handleSelection } = createSelectionCopyHandler(deps);

    const payload = 'hello\nمرحبا ✅';
    handleSelection(makeSelection(payload));

    expect(copyToClipboardOSC52).toHaveBeenCalledWith(payload);
    expect(deps.copyTextToSystemClipboardImpl).toHaveBeenCalledWith(
      payload,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(showToast).not.toHaveBeenCalled();

    pending[0]?.resolve(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(showToast).toHaveBeenCalledWith('Copied to clipboard', 'success');
  });

  it('reports success when OSC 52 succeeds even if the system clipboard fails', async () => {
    const { deps, pending, showToast } = createTestDeps({ osc52Returns: true });
    const { handleSelection } = createSelectionCopyHandler(deps);

    handleSelection(makeSelection('hello'));
    pending[0]?.resolve(false);
    await Promise.resolve();
    await Promise.resolve();

    expect(showToast).toHaveBeenCalledWith('Copied to clipboard', 'success');
  });

  it('falls back to system clipboard and reports failure when neither backend succeeds', async () => {
    const { deps, pending, showToast } = createTestDeps();
    const { handleSelection } = createSelectionCopyHandler(deps);

    handleSelection(makeSelection('text-A'));
    pending[0]?.resolve(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(showToast).toHaveBeenLastCalledWith('Copied to clipboard', 'success');

    handleSelection(makeSelection('text-B'));
    pending[1]?.resolve(false);
    await Promise.resolve();
    await Promise.resolve();
    expect(showToast).toHaveBeenLastCalledWith('Unable to copy selection', 'error');
  });

  it('aborts the previous in-flight fallback and suppresses stale toasts', async () => {
    const { deps, pending, showToast } = createTestDeps();
    const { handleSelection } = createSelectionCopyHandler(deps);

    handleSelection(makeSelection('text-A'));
    const firstSignal = pending[0]?.signal;
    expect(firstSignal?.aborted).toBe(false);

    handleSelection(makeSelection('text-B'));
    expect(firstSignal?.aborted).toBe(true);
    expect(pending).toHaveLength(2);

    pending[0]?.resolve(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(showToast).not.toHaveBeenCalled();

    pending[1]?.resolve(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith('Copied to clipboard', 'success');
  });

  it('dispose aborts in-flight copies and suppresses later toasts', async () => {
    const { deps, pending, showToast } = createTestDeps();
    const { handleSelection, dispose } = createSelectionCopyHandler(deps);

    handleSelection(makeSelection('text-A'));
    const signal = pending[0]?.signal;
    expect(signal?.aborted).toBe(false);

    dispose();
    expect(signal?.aborted).toBe(true);
    pending[0]?.resolve(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(showToast).not.toHaveBeenCalled();
  });

  it('system clipboard fallback honors abort signal and SSH remote skip', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(
      await copyTextToSystemClipboard('hello', {
        env: {},
        platform: 'linux',
        signal: controller.signal,
        isAvailable: () => true,
        runCommand: async () => true,
      }),
    ).toBe(false);
    expect(
      await copyTextToSystemClipboard('hello', {
        env: { SSH_CONNECTION: '1 2 3 4' },
        platform: 'linux',
        isAvailable: () => true,
        runCommand: async () => true,
      }),
    ).toBe(false);
    expect(
      await copyTextToSystemClipboard('hello', {
        env: { SSH_CONNECTION: '1 2 3 4', ORDODEV_CLIPBOARD_FALLBACK_REMOTE: '1' },
        platform: 'linux',
        isAvailable: () => true,
        runCommand: async () => true,
      }),
    ).toBe(true);
  });
});

describe('selectable content layer policy (rules/borders/timers are skipped)', () => {
  const lineFlags = (entry: Parameters<typeof renderEntryLines>[0], width = 60) =>
    renderEntryLines(entry, width, theme).map((line) => ({
      text: styledLineText(line),
      selectable: line.selectable !== false && line.interactive !== true,
      interactive: line.interactive === true,
    }));

  it('keeps assistant text, tables cells and code rows selectable but skips code/table borders and rules', () => {
    const entry = {
      id: 'policy-assistant',
      kind: 'assistant' as const,
      text: [
        'SELECT_MESSAGE',
        '',
        '---',
        '',
        '| A | B |',
        '| --- | --- |',
        '| CELL_A | CELL_B |',
        '',
        '```ts',
        'const SELECT_CODE = 1;',
        '```',
      ].join('\n'),
    };
    const lines = lineFlags(entry, 60);
    const byText = (needle: string) => lines.find((line) => line.text.includes(needle));
    expect(byText('SELECT_MESSAGE')?.selectable).toBe(true);
    expect(byText('SELECT_CODE')?.selectable).toBe(true);
    expect(byText('CELL_A')?.selectable).toBe(true);
    expect(lines.find((line) => line.text.trim() === '────')?.selectable).toBe(false);
    expect(lines.find((line) => line.text.includes('┌'))?.selectable).toBe(false);
    expect(lines.find((line) => line.text.includes('├'))?.selectable).toBe(false);
    expect(lines.find((line) => line.text.includes('└'))?.selectable).toBe(false);
    expect(lines.find((line) => line.text.includes('╭'))?.selectable).toBe(false);
    expect(lines.find((line) => line.text.includes('╰'))?.selectable).toBe(false);
  });

  it('keeps tool output selectable but marks hidden-output affordances non-selectable', () => {
    const entry = {
      id: 'policy-tool',
      kind: 'tool' as const,
      text: '',
      tool: {
        name: 'run_command',
        arguments: { command: 'echo hi' },
        status: 'done' as const,
        result: 'ok: SELECT_LINE_1\nSELECT_LINE_2\nSELECT_LINE_3\nSELECT_LINE_4\nSELECT_LINE_5',
      },
    };
    const lines = lineFlags(entry, 60);
    expect(lines.find((line) => line.text.includes('Run'))?.selectable).toBe(true);
    expect(lines.find((line) => line.text.includes('SELECT_LINE_3'))?.selectable).toBe(true);
    const affordance = lines.find((line) => line.text.includes('lines hidden'));
    expect(affordance?.interactive).toBe(true);
    expect(affordance?.selectable).toBe(false);
  });

  it('skips reasoning spinner/timer headers while keeping thought body selectable', () => {
    const entry = {
      id: 'policy-reasoning',
      kind: 'reasoning' as const,
      text: 'SELECT_THOUGHT_BODY',
      status: 'done',
    };
    const live = renderEntryLines(entry, 60, theme, { live: true, tick: 0, terminalRows: 24 }).map((line) => ({ text: styledLineText(line), selectable: line.selectable !== false && line.interactive !== true, interactive: line.interactive === true }));
    expect(live.find((line) => line.text.includes('Thinking'))?.selectable).toBe(false);
    expect(live.find((line) => line.text.includes('SELECT_THOUGHT_BODY'))?.selectable).toBe(true);

    const settled = lineFlags({ id: 'policy-reasoning-settled', kind: 'reasoning' as const, text: 'SELECT_THOUGHT_BODY' }, 60);
    expect(settled.find((line) => line.text.includes('Thought'))?.selectable).toBe(false);
  });

  it('skips help/usage/error card borders while keeping card content selectable', () => {
    const help = lineFlags({ id: 'policy-help', kind: 'help', text: 'Commands:\n  /help  Show commands' }, 60);
    expect(help.find((line) => line.text.includes('╭'))?.selectable).toBe(false);
    expect(help.find((line) => line.text.includes('Commands'))?.selectable).toBe(true);
    expect(help.find((line) => line.text.includes('╰'))?.selectable).toBe(false);

    const usage = lineFlags(
      { id: 'policy-usage', kind: 'system', text: 'Usage\nBalance   18.50 cr\nSession   1200' },
      60,
    );
    expect(usage.find((line) => line.text.includes('╭'))?.selectable).toBe(false);
    expect(usage.find((line) => line.text.includes('Balance'))?.selectable).toBe(true);
    expect(usage.find((line) => line.text.includes('╰'))?.selectable).toBe(false);

    const error = lineFlags({ id: 'policy-error', kind: 'error', text: 'SELECT_ERROR_TEXT' }, 60);
    expect(error.find((line) => line.text.includes('╭'))?.selectable).toBe(false);
    expect(error.find((line) => line.text.includes('SELECT_ERROR_TEXT'))?.selectable).toBe(true);
    expect(error.find((line) => line.text.includes('╰'))?.selectable).toBe(false);
  });
});

describe('OpenTUI selection payload format (same Selection class as Cline)', () => {
  it('joins selected rows top-to-bottom, same-row segments left-to-right, without trailing newline', () => {
    const anchorRenderable = { x: 0, y: 0 };
    const selection = new Selection(
      anchorRenderable as never,
      { x: 0, y: 0 },
      { x: 0, y: 2 },
    );
    const segment = (x: number, y: number, text: string) => ({
      x,
      y,
      getSelectedText: () => text,
      isDestroyed: false,
    });
    selection.updateSelectedRenderables([
      segment(0, 2, 'السطر الثالث ✅'),
      segment(0, 0, 'first line'),
      segment(4, 0, ' + tail'),
      segment(0, 1, 'second line'),
    ] as never);
    expect(selection.getSelectedText()).toBe(
      'first line + tail\nsecond line\nالسطر الثالث ✅',
    );
  });

  it('returns empty text when no renderable contributed a selection', () => {
    const selection = new Selection({ x: 0, y: 0 } as never, { x: 0, y: 0 }, { x: 0, y: 0 });
    selection.updateSelectedRenderables([
      { x: 0, y: 0, getSelectedText: () => '', isDestroyed: false },
    ] as never);
    expect(selection.getSelectedText()).toBe('');
  });
});
