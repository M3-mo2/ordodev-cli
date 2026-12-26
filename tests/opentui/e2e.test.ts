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
      expect(readFileSync(join(out, 'after-cli-exit.txt'), 'utf8')).not.toContain('ExperimentalWarning: FFI');
      expect(readFileSync(join(out, 'approval-80x24.txt'), 'utf8')).toContain('Yes, proceed (y)');
      expect(readFileSync(join(out, 'chat-80x24.txt'), 'utf8')).toContain('hello.py');
      const usageFrame = readFileSync(join(out, 'usage-80x24.txt'), 'utf8');
      expect(usageFrame).toContain('Usage');
      expect(usageFrame).toContain('Balance   18.50 cr');
      const afterUsage = readFileSync(join(out, 'after-usage-80x24.txt'), 'utf8');
      expect(afterUsage).toContain('hello');
      expect(afterUsage).not.toContain('Usage');
      expect(afterUsage).not.toContain('Balance   18.50');
      expect(readFileSync(join(out, 'after-quit.txt'), 'utf8')).toContain('RESTORED:0');
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
