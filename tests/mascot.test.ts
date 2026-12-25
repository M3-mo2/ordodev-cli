import { describe, expect, it } from 'vitest';
import { displayWidth } from '../src/ui/width.js';
import {
  mascotPose,
  mascotVariantFor,
  renderMascotLines,
  shouldAnimateMascot,
} from '../src/ui/mascot.js';
import { resolveTheme } from '../src/ui/theme.js';

const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);
const plain = resolveTheme({ NO_COLOR: '1' }, false);
const ascii = resolveTheme({ ORDODEV_ASCII: '1', COLORTERM: 'truecolor' }, true);

function rows(lines: ReturnType<typeof renderMascotLines>): string[] {
  return lines.map((line) => line.segments.map((segment) => segment.text).join(''));
}

describe('launch mascot', () => {
  it('picks full, compact and hidden variants from terminal size', () => {
    expect(mascotVariantFor(120, 40)).toBe('full');
    expect(mascotVariantFor(80, 24)).toBe('full');
    expect(mascotVariantFor(40, 20)).toBe('compact');
    expect(mascotVariantFor(30, 12)).toBe('none');
  });

  it.each(['full', 'compact'] as const)(
    'keeps every %s frame centered and bounded across the idle pose cycle',
    (variant) => {
      const expectedWidth = variant === 'full' ? 19 : 11;
      const heights = new Set<number>();
      for (let tick = 0; tick < 18; tick += 1) {
        const frame = renderMascotLines({ theme: vivid, variant, tick });
        heights.add(frame.length);
        const widths = rows(frame).map((row) => displayWidth(row));
        expect(Math.max(...widths)).toBeLessThanOrEqual(expectedWidth);
        expect(Math.max(...widths)).toBeGreaterThan(0);
        for (const row of rows(frame)) {
          expect(row).toBe(row.trim());
        }
      }
      expect(heights.size).toBe(1);
    },
  );

  it('animates eyes and bob but stays static under NO_COLOR, ASCII and NO_ANIMATION', () => {
    expect(mascotPose(0).eyes).toBe('center');
    expect(mascotPose(10).eyes).toBe('blink');
    expect(mascotPose(3).eyes).toBe('left');
    expect(mascotPose(6).eyes).toBe('right');
    expect(new Set([0, 3, 6, 10].map((tick) => rows(renderMascotLines({ theme: vivid, variant: 'compact', tick }))[2])).size).toBeGreaterThan(1);

    expect(shouldAnimateMascot(vivid, { COLORTERM: 'truecolor' })).toBe(true);
    expect(shouldAnimateMascot(vivid, { ORDODEV_NO_ANIMATION: '1' })).toBe(false);
    expect(shouldAnimateMascot(plain, { NO_COLOR: '1' })).toBe(false);
    expect(shouldAnimateMascot(ascii, { ORDODEV_ASCII: '1', COLORTERM: 'truecolor' })).toBe(false);
  });

  it('uses ASCII-only art for the ASCII variant and colors for the vivid variant', () => {
    const asciiRows = rows(renderMascotLines({ theme: ascii, variant: 'full', tick: 0 }));
    expect(asciiRows.length).toBeGreaterThan(0);
    for (const row of asciiRows) {
      expect(row).not.toMatch(/[^\x20-\x7e]/);
    }
    const colored = renderMascotLines({ theme: vivid, variant: 'compact', tick: 0 });
    expect(colored.flatMap((line) => line.segments).some((segment) => segment.color !== undefined)).toBe(true);
  });
});
