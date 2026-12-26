import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CLAUDE_SPINNER_FRAMES,
  SPINNER_FRAME_MS,
  activityFrame,
  formatActivityLine,
} from '../src/ui/spinner.js';
import { displayWidth } from '../src/ui/width.js';

const state = {
  status: 'streaming' as const,
  promptTokens: 1200,
  completionTokens: 300,
  lastPromptTokens: 1200,
  lastCompletionTokens: 300,
};

describe('animated activity spinner', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('advances the Claude-style spinner glyph every 80–100ms without changing the rest of the line', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    expect(SPINNER_FRAME_MS).toBeGreaterThanOrEqual(80);
    expect(SPINNER_FRAME_MS).toBeLessThanOrEqual(100);
    let tick = 0;
    const timer = setInterval(() => {
      tick += 1;
    }, SPINNER_FRAME_MS);
    const lineAt = () =>
      formatActivityLine(state, { startedAt: 1000, now: 6000, tick, model: 'Ordo' });

    const lines = [lineAt()];
    const glyphs = [lines[0]!.slice(0, 1)];
    for (let index = 1; index < CLAUDE_SPINNER_FRAMES.length; index += 1) {
      vi.advanceTimersByTime(SPINNER_FRAME_MS);
      const next = lineAt();
      lines.push(next);
      glyphs.push(next.slice(0, 1));
    }
    clearInterval(timer);

    expect(glyphs).toEqual([...CLAUDE_SPINNER_FRAMES]);
    expect(new Set(glyphs).size).toBe(CLAUDE_SPINNER_FRAMES.length);
    const rest = lines[0]!.slice(1);
    for (const line of lines) {
      expect(line.slice(1)).toBe(rest);
      expect(line).toContain('Working…');
      expect(line).toContain('(5s · ↑1.5k · esc to interrupt)');
      expect(displayWidth(line)).toBe(displayWidth(lines[0]!));
      expect(displayWidth(line.slice(0, 1))).toBe(1);
    }
    expect(lines[0]).toBe('✻ Working… (5s · ↑1.5k · esc to interrupt) · Ordo');
  });

  it('keeps Thinking static except for its glyph and stops once idle', () => {
    vi.useFakeTimers();
    let tick = 0;
    const timer = setInterval(() => {
      tick += 1;
    }, SPINNER_FRAME_MS);
    const at = () =>
      formatActivityLine(state, {
        startedAt: 1000,
        now: 8000,
        tick,
        label: 'Thinking',
      });
    const first = at();
    vi.advanceTimersByTime(SPINNER_FRAME_MS * 2);
    const later = at();
    clearInterval(timer);
    expect(first).toBe('✻ Thinking… (7s · ↑1.5k · esc to interrupt)');
    expect(later).toBe('✶ Thinking… (7s · ↑1.5k · esc to interrupt)');
    expect(later.slice(1)).toBe(first.slice(1));
    expect(displayWidth(first)).toBe(displayWidth(later));
    expect(formatActivityLine({ ...state, status: 'idle' }, { startedAt: 1000, now: 8000, tick })).toBe('');
  });

  it('uses ASCII-safe frames and ellipsis with stable width', () => {
    const frames = Array.from({ length: 4 }, (_, tick) =>
      formatActivityLine(state, { startedAt: 1000, now: 7000, tick, ascii: true }),
    );
    expect(frames.map((line) => line.slice(0, 1))).toEqual(['|', '/', '-', '\\']);
    expect(new Set(frames.map((line) => line.slice(1))).size).toBe(1);
    expect(new Set(frames.map((line) => displayWidth(line))).size).toBe(1);
    expect(activityFrame(0, true, true)).toBe('*');
  });
});
