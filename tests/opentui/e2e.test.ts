import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function hasTmux(): boolean {
  try {
    execFileSync('tmux', ['-V'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('OpenTUI PTY/tmux e2e', () => {
  it.skipIf(!hasTmux())('boots the real OpenTUI app, streams Arabic chat, shows approval/palette, resizes and restores terminal', () => {
    const out = mkdtempSync(join(tmpdir(), 'ordodev-opentui-snap-'));
    try {
      const result = execFileSync('bash', [join(root, 'scripts/e2e-opentui.sh')], {
        cwd: root,
        env: { ...process.env, CAPTURE_DIR: out },
        encoding: 'utf8',
        timeout: 180000,
      });
      expect(result).toContain('OpenTUI e2e passed');
      const expected = [
        'launch-80x24.txt',
        'launch-80x24.ans',
        'launch-120x40.txt',
        'launch-resized-80x24.txt',
        'launch-40x20.txt',
        'cursor-80x24.txt',
        'cursor-moved-80x24.txt',
        'arabic-draft-80x24.txt',
        'esc-once-80x24.txt',
        'esc-expired-80x24.txt',
        'esc-rearmed-80x24.txt',
        'esc-twice-80x24.txt',
        'ctrlc-once-80x24.txt',
        'ctrlc-twice-80x24.txt',
        'ctrlc-active-once-80x24.txt',
        'ctrlc-arabic-once-80x24.txt',
        'ctrlc-arabic-twice-80x24.txt',
        'ctrlc-arabic-active-once-80x24.txt',
        'ctrlc-arabic-active-twice-80x24.txt',
        'auto-launch-80x24.txt',
        'auto-tool-80x24.txt',
        'auto-approve-80x24.txt',
        'auto-toggle-80x24.txt',
        'expand-collapsed-80x24.txt',
        'expand-ctrl-o-80x24.txt',
        'expand-clicked-80x24.txt',
        'copy-80x24.txt',
        'selection-prefill-100x40.txt',
        'selection-single-click-100x40.txt',
        'selection-highlight.ans',
        'selection-wrap-expected.txt',
        'selection-arabic-expected.txt',
        'selection-scrolled-80x24.txt',
        'selection-resize-wrap-expected.txt',
        'selection-clamp-expected.txt',
        'selection-streaming-80x24.txt',
        'after-cli-exit.txt',
        'palette-80x24.txt',
        'palette-80x24.ans',
        'palette-120x40.txt',
        'palette-active-80x24.txt',
        'mention-80x24.txt',
        'approval-80x24.txt',
        'chat-80x24.txt',
        'usage-80x24.txt',
        'after-usage-80x24.txt',
        'palette-40x20.txt',
        'chat-40x20.txt',
        'resize-120x40.txt',
        'resize-40x20.txt',
        'todo-80x24.txt',
        'todo-live-80x24.txt',
        'todo-120x40.txt',
        'welcome-80x24.txt',
        'after-quit.txt',
      ];
      for (const file of expected) {
        expect(existsSync(join(out, file)), file).toBe(true);
        expect(readFileSync(join(out, file), 'utf8').trim().length, file).toBeGreaterThan(0);
      }
      const expectIdleFooterAttached = (file: string) => {
        const frame = readFileSync(join(out, file), 'utf8').replace(/\n+$/, '');
        const lines = frame.split('\n');
        const inputIndex = lines.findIndex((line) => line.includes('What can I do for you?'));
        expect(inputIndex, `${file} input visible`).toBeGreaterThanOrEqual(0);
        expect(lines[inputIndex + 1], `${file} input bottom border`).toMatch(/^\s*─+\s*$/);
        const status = lines[inputIndex + 2] ?? '';
        const hints = lines[inputIndex + 3] ?? '';
        expect(status, `${file} compact status directly under input`).toMatch(/^\s*Ordo · ctx 1% · 18\.50 cr\s*$/);
        expect(status, `${file} compact status omits cwd/session`).not.toContain('…/');
        expect(hints, `${file} hints attached under status`).toContain('? for shortcuts');
        expect(status.search(/\S/), `${file} footer aligned with input`).toBe(
          lines[inputIndex]!.search(/\S/),
        );
        const promptLine = lines[inputIndex]!;
        expect(promptLine, `${file} prompt glyph`).toContain('❯  ▏What can I do for you?');
        expect(frame).toContain('Welcome to OrdoDev');
        expect(frame).toContain('▒');
        return { frame, lines, inputIndex };
      };
      for (const file of ['launch-80x24.txt', 'launch-120x40.txt', 'launch-resized-80x24.txt']) {
        expectIdleFooterAttached(file);
      }
      const launchAnsi = readFileSync(join(out, 'launch-80x24.ans'), 'utf8');
      const promptIndex = launchAnsi.indexOf('❯');
      expect(promptIndex).toBeGreaterThan(0);
      const promptStyle = launchAnsi.slice(Math.max(0, promptIndex - 80), promptIndex);
      expect(promptStyle).toContain('\x1b[1m');
      expect(promptStyle).toContain('38;2;121;184;255');
      const launch40 = readFileSync(join(out, 'launch-40x20.txt'), 'utf8').replace(/\n+$/, '');
      const lines40 = launch40.split('\n');
      expect(lines40[lines40.length - 1]).toContain('? shortcuts');
      expect(lines40[lines40.length - 2]).toMatch(/Ordo · ctx 1% · 18\.50 cr/);
      expect(lines40[lines40.length - 2]!.search(/\S/)).toBeLessThanOrEqual(1);
      expect(launch40).toContain('Welcome to OrdoDev');
      expect(launch40).toContain('❯  ▏What can I do for you?');

      const expectPaletteAnchored = (file: string) => {
        const frame = readFileSync(join(out, file), 'utf8').replace(/\n+$/, '');
        const lines = frame.split('\n');
        const inputIndex = lines.findIndex((line) => line.includes('❯  /'));
        expect(inputIndex, `${file} input visible`).toBeGreaterThan(0);
        let paletteBottom = -1;
        for (let index = inputIndex - 1; index >= 0; index -= 1) {
          const line = lines[index] ?? '';
          if (line.includes('╰') && line.includes('╯')) {
            paletteBottom = index;
            break;
          }
        }
        expect(paletteBottom, `${file} palette visible`).toBeGreaterThanOrEqual(0);
        expect(inputIndex, `${file} palette sits directly above input`).toBe(paletteBottom + 2);
        expect(lines[paletteBottom + 1], `${file} input top border between palette and prompt`).toMatch(/^\s*─+\s*$/);
        expect(lines[paletteBottom]!.search(/\S/), `${file} palette left bound matches input`).toBe(
          lines[paletteBottom + 1]!.search(/\S/),
        );
        let paletteTop = -1;
        for (let index = paletteBottom - 1; index >= 0; index -= 1) {
          const line = lines[index] ?? '';
          if (line.includes('╭') && line.includes('╮')) {
            paletteTop = index;
            break;
          }
        }
        const itemCount = paletteBottom - paletteTop - 1;
        expect(itemCount, `${file} palette max ~8 rows`).toBeGreaterThan(0);
        expect(itemCount, `${file} palette max ~8 rows`).toBeLessThanOrEqual(8);
        return { frame, lines };
      };
      expectPaletteAnchored('palette-80x24.txt');
      expectPaletteAnchored('palette-120x40.txt');
      expectPaletteAnchored('palette-active-80x24.txt');

      const paletteAnsi = readFileSync(join(out, 'palette-80x24.ans'), 'utf8');
      const paletteAnsiLines = paletteAnsi.split('\n');
      const selectedPaletteLine = paletteAnsiLines.find((line) => line.includes('/help')) ?? '';
      expect(selectedPaletteLine).toContain('38;2;121;184;255');
      expect(selectedPaletteLine).toContain('48;2;30;32;30');
      const neutralPaletteLine = paletteAnsiLines.find((line) => line.includes('/sessions')) ?? '';
      expect(neutralPaletteLine).toContain('38;2;240;240;240');
      expect(neutralPaletteLine).not.toContain('38;2;121;184;255');
      const blueItemLines = paletteAnsiLines.filter(
        (line) =>
          line.includes('│') && line.includes('/') && line.includes('38;2;121;184;255'),
      );
      expect(blueItemLines).toHaveLength(1);
      expect(blueItemLines[0]).toContain('/help');
      expect(readFileSync(join(out, 'palette-80x24.txt'), 'utf8')).not.toContain('▏');

      const cursorFrame = readFileSync(join(out, 'cursor-80x24.txt'), 'utf8');
      expect(cursorFrame).toContain('❯  hello▏');
      expect(readFileSync(join(out, 'cursor-moved-80x24.txt'), 'utf8')).toContain('❯  hel▏lo');
      const arabicDraft = readFileSync(join(out, 'arabic-draft-80x24.txt'), 'utf8');
      const arabicLine = arabicDraft.split('\n').find((line) => line.includes('لامش هد')) ?? '';
      expect(arabicLine).toContain('❯');
      expect(arabicLine).toContain('▏لامش هد');
      expect(arabicLine).not.toContain('█');
      expect(readFileSync(join(out, 'esc-once-80x24.txt'), 'utf8')).toContain('esc again to quit');
      expect(readFileSync(join(out, 'esc-once-80x24.txt'), 'utf8')).not.toContain('ESC_EXIT:');
      expect(readFileSync(join(out, 'esc-expired-80x24.txt'), 'utf8')).not.toContain('esc again to quit');
      expect(readFileSync(join(out, 'esc-rearmed-80x24.txt'), 'utf8')).toContain('esc again to quit');
      expect(readFileSync(join(out, 'esc-twice-80x24.txt'), 'utf8')).toContain('ESC_EXIT:0');
      expect(readFileSync(join(out, 'ctrlc-once-80x24.txt'), 'utf8')).toContain('Ctrl+C again to quit');
      expect(readFileSync(join(out, 'ctrlc-once-80x24.txt'), 'utf8')).not.toContain('CTRLC_EXIT:');
      expect(readFileSync(join(out, 'ctrlc-twice-80x24.txt'), 'utf8')).toContain('CTRLC_EXIT:0');
      const activeCtrlC = readFileSync(join(out, 'ctrlc-active-once-80x24.txt'), 'utf8');
      expect(activeCtrlC).toContain('Ctrl+C again to quit');
      expect(activeCtrlC).toContain('esc twice to interrupt');
      expect(activeCtrlC).not.toContain('ACTIVE_CTRLC_EXIT:');
      const arabicCtrlC = readFileSync(join(out, 'ctrlc-arabic-once-80x24.txt'), 'utf8');
      expect(arabicCtrlC).toContain('Ctrl+C again to quit');
      expect(arabicCtrlC).not.toContain('ARABIC_CTRLC_EXIT:');
      expect(readFileSync(join(out, 'ctrlc-arabic-twice-80x24.txt'), 'utf8')).toContain(
        'ARABIC_CTRLC_EXIT:0',
      );
      const arabicActiveCtrlC = readFileSync(
        join(out, 'ctrlc-arabic-active-once-80x24.txt'),
        'utf8',
      );
      expect(arabicActiveCtrlC).toContain('Ctrl+C again to quit');
      expect(arabicActiveCtrlC).toContain('esc twice to interrupt');
      expect(arabicActiveCtrlC).not.toContain('ARABIC_ACTIVE_CTRLC_EXIT:');
      expect(
        readFileSync(join(out, 'ctrlc-arabic-active-twice-80x24.txt'), 'utf8'),
      ).toContain('ARABIC_ACTIVE_CTRLC_EXIT:0');
      const autoLaunch = readFileSync(join(out, 'auto-launch-80x24.txt'), 'utf8');
      expect(autoLaunch).toContain('auto-approve');
      const autoToolFrame = readFileSync(join(out, 'auto-tool-80x24.txt'), 'utf8');
      expect(autoToolFrame).toContain('Run "python hello.py"');
      expect(autoToolFrame).not.toContain('Auto-approved');
      expect(autoToolFrame).not.toContain('Would you like to run');
      const autoFrame = readFileSync(join(out, 'auto-approve-80x24.txt'), 'utf8');
      expect(autoFrame).toContain('auto-approve');
      expect(autoFrame).not.toContain('Auto-approved');
      expect(autoFrame).toContain('python hello.py');
      expect(autoFrame).not.toContain('Would you like to run');
      expect(autoFrame).not.toMatch(/┬╖|╖/);
      const autoToggle = readFileSync(join(out, 'auto-toggle-80x24.txt'), 'utf8');
      expect(autoToggle).toContain('Auto-approve on');
      expect(autoToggle).toContain('auto-approve');
      for (const [file, frame] of [
        ['launch-80x24.txt', readFileSync(join(out, 'launch-80x24.txt'), 'utf8')],
        ['auto-launch-80x24.txt', autoLaunch],
        ['auto-toggle-80x24.txt', autoToggle],
      ] as const) {
        expect(frame, file).not.toMatch(/┬|╖|├|┤/);
        expect(frame, file).toContain('·');
        expect(frame, file).not.toContain('Auto-approved');
      }
      const collapsed = readFileSync(join(out, 'expand-collapsed-80x24.txt'), 'utf8');
      expect(collapsed).toContain('Run "python hello.py"');
      expect(collapsed).toContain('▸ 2 lines hidden');
      const expandedByKey = readFileSync(join(out, 'expand-ctrl-o-80x24.txt'), 'utf8');
      expect(expandedByKey).toContain('line 1');
      expect(expandedByKey).toContain('▾ hide');
      expect(expandedByKey).not.toContain('lines hidden');
      const expandedByClick = readFileSync(join(out, 'expand-clicked-80x24.txt'), 'utf8');
      expect(expandedByClick).toContain('line 1');
      expect(expandedByClick).toContain('▾ hide');
      const copyFrame = readFileSync(join(out, 'copy-80x24.txt'), 'utf8');
      expect(copyFrame).toContain('lines hidden');
      expect(copyFrame).toMatch(/Copied to clipboard|Unable to copy selection/);
      const wrapExpected = readFileSync(join(out, 'selection-wrap-expected.txt'), 'utf8');
      expect(wrapExpected).toContain('SELECT_WRAP');
      expect(wrapExpected).toContain('END_WRAP');
      expect(wrapExpected).not.toMatch(/\n$/);
      expect(readFileSync(join(out, 'selection-arabic-expected.txt'), 'utf8')).toContain('SELECT_ARABIC');
      for (const file of ['approval-80x24.txt', 'chat-80x24.txt', 'auto-approve-80x24.txt', 'expand-collapsed-80x24.txt']) {
        const frame = readFileSync(join(out, file), 'utf8');
        expect(frame, file).not.toMatch(/run_command|read_file|write_file|edit_file|list_files|todowrite|todoread|\bgrep\b/);
      }
      expect(readFileSync(join(out, 'after-cli-exit.txt'), 'utf8')).not.toContain('ExperimentalWarning: FFI');
      expect(readFileSync(join(out, 'approval-80x24.txt'), 'utf8')).toContain('Yes, proceed (y)');
      expect(readFileSync(join(out, 'approval-80x24.txt'), 'utf8')).toContain('Write hello.py');
      const chatFrame = readFileSync(join(out, 'chat-80x24.txt'), 'utf8').replace(/\n+$/, '');
      const chatLines = chatFrame.split('\n');
      expect(chatFrame).toContain('hello.py');
      expect(chatLines[chatLines.length - 1]).toContain('? for shortcuts');
      expect(chatLines[chatLines.length - 2]).toMatch(/Ordo · .*\/.*ctx/);
      expect(chatLines[chatLines.length - 2]!.search(/\S/)).toBeLessThanOrEqual(1);
      const launch80Lines = readFileSync(join(out, 'launch-80x24.txt'), 'utf8')
        .replace(/\n+$/, '')
        .split('\n');
      expect(chatLines.findIndex((line) => line.includes('What can I do for you?'))).toBe(
        launch80Lines.findIndex((line) => line.includes('What can I do for you?')),
      );
      const usageFrame = readFileSync(join(out, 'usage-80x24.txt'), 'utf8');
      expect(usageFrame).toContain('Usage');
      expect(usageFrame).toContain('Balance   18.50 cr');
      const afterUsage = readFileSync(join(out, 'after-usage-80x24.txt'), 'utf8');
      expect(afterUsage).toContain('hello');
      expect(afterUsage).not.toContain('Usage');
      expect(afterUsage).not.toContain('Balance   18.50');
      expect(readFileSync(join(out, 'after-quit.txt'), 'utf8')).toContain('RESTORED:0');
      const todoFrame = readFileSync(join(out, 'todo-80x24.txt'), 'utf8');
      expect(todoFrame).toContain('Tasks');
      expect(todoFrame).toContain('[✓]');
      expect(todoFrame).toContain('[•]');
      expect(todoFrame).toContain('[ ]');
      expect(todoFrame).toContain('[-]');
      expect(todoFrame).toContain('Design todo schema');
      expect(todoFrame).toContain('Write tests');
      expect(todoFrame).not.toMatch(/todowrite|todoread/);
      const todoLive = readFileSync(join(out, 'todo-live-80x24.txt'), 'utf8');
      expect(todoLive).toContain('Tasks');
      expect(todoLive).toContain('Write tests');
      expect(todoLive).toContain('2/4 completed');
      expect(todoLive).not.toMatch(/todowrite|todoread/);
      const todoWide = readFileSync(join(out, 'todo-120x40.txt'), 'utf8');
      expect(todoWide).toContain('Tasks');
      expect(todoWide).toContain('Design todo schema');
      expect(todoWide).not.toMatch(/todowrite|todoread/);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
