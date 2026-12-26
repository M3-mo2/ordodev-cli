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
        timeout: 110000,
      });
      expect(result).toContain('OpenTUI e2e passed');
      const expected = [
        'launch-80x24.txt',
        'launch-120x40.txt',
        'launch-40x20.txt',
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
        'after-cli-exit.txt',
        'palette-80x24.txt',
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
      for (const file of ['launch-80x24.txt', 'launch-120x40.txt']) {
        const frame = readFileSync(join(out, file), 'utf8').replace(/\n+$/, '');
        const lines = frame.split('\n');
        expect(lines[lines.length - 1], `${file} hints at bottom`).toContain('? for shortcuts');
        expect(lines[lines.length - 2], `${file} status above hints`).toMatch(/Ordo ·|ctx|cr/);
        expect(lines[lines.length - 2]!.search(/\S/), `${file} status left aligned`).toBeLessThanOrEqual(1);
        expect(frame).toContain('Welcome to OrdoDev');
        expect(frame).toContain('▒');
      }
      const launch40 = readFileSync(join(out, 'launch-40x20.txt'), 'utf8').replace(/\n+$/, '');
      const lines40 = launch40.split('\n');
      expect(lines40[lines40.length - 1]).toContain('? shortcuts');
      expect(lines40[lines40.length - 2]).toMatch(/Ordo ·|ctx|cr/);
      expect(lines40[lines40.length - 2]!.search(/\S/)).toBeLessThanOrEqual(1);
      expect(launch40).toContain('Welcome to OrdoDev');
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
      expect(copyFrame).toMatch(/Copied [0-9]+ chars|Clipboard unavailable/);
      for (const file of ['approval-80x24.txt', 'chat-80x24.txt', 'auto-approve-80x24.txt', 'expand-collapsed-80x24.txt']) {
        const frame = readFileSync(join(out, file), 'utf8');
        expect(frame, file).not.toMatch(/run_command|read_file|write_file|edit_file|list_files|todowrite|todoread|\bgrep\b/);
      }
      expect(readFileSync(join(out, 'after-cli-exit.txt'), 'utf8')).not.toContain('ExperimentalWarning: FFI');
      expect(readFileSync(join(out, 'approval-80x24.txt'), 'utf8')).toContain('Yes, proceed (y)');
      expect(readFileSync(join(out, 'approval-80x24.txt'), 'utf8')).toContain('Write hello.py');
      expect(readFileSync(join(out, 'chat-80x24.txt'), 'utf8')).toContain('hello.py');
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
