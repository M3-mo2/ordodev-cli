import { describe, expect, it } from 'vitest';
import { displayWidth } from '../src/ui/width.js';
import {
  mascotHeight,
  mascotLookFromCursor,
  mascotLookFromDelta,
  mascotPose,
  mascotVariantFor,
  mascotWidth,
  renderMascotLines,
  shouldAnimateMascot,
} from '../src/ui/mascot.js';
import { resolveTheme } from '../src/ui/theme.js';

const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);
const plain = resolveTheme({ NO_COLOR: '1' }, false);
const ascii = resolveTheme({ ORDODEV_ASCII: '1', COLORTERM: 'truecolor' }, true);
const light = resolveTheme(
  { COLORTERM: 'truecolor', ORDODEV_SCHEME: 'light', ORDODEV_BG: '#ffffff' },
  true,
);

function rows(lines: ReturnType<typeof renderMascotLines>): string[] {
  return lines.map((line) => line.segments.map((segment) => segment.text).join(''));
}

describe('pixel robot mascot', () => {
  it('picks full, compact and hidden variants from terminal size', () => {
    expect(mascotVariantFor(120, 40)).toBe('full');
    expect(mascotVariantFor(80, 24)).toBe('full');
    expect(mascotVariantFor(69, 24)).toBe('compact');
    expect(mascotVariantFor(40, 20)).toBe('compact');
    expect(mascotVariantFor(30, 12)).toBe('none');
    expect(mascotWidth('full')).toBe(26);
    expect(mascotHeight('full')).toBe(11);
    expect(mascotWidth('compact')).toBe(18);
    expect(mascotHeight('compact')).toBe(6);
    expect(mascotWidth('none')).toBe(0);
  });

  it.each(['full', 'compact'] as const)(
    'keeps every %s frame sized and bounded across look and blink states',
    (variant) => {
      const width = mascotWidth(variant);
      const height = mascotHeight(variant);
      for (let tick = 0; tick < 18; tick += 1) {
        const frame = renderMascotLines({ theme: vivid, variant, tick });
        expect(frame.length).toBe(height);
        const widths = rows(frame).map((row) => displayWidth(row));
        expect(Math.max(...widths)).toBeLessThanOrEqual(width);
        expect(Math.max(...widths)).toBeGreaterThan(0);
        for (const row of rows(frame)) expect(row).toBe(row.trim());
      }
      for (const look of ['up-left', 'up', 'up-right', 'left', 'center', 'right', 'down-left', 'down', 'down-right'] as const) {
        const frame = renderMascotLines({ theme: vivid, variant, tick: 0, look });
        expect(frame.length).toBe(height);
        for (const row of rows(frame)) {
          expect(displayWidth(row)).toBeLessThanOrEqual(width);
          expect(row).toBe(row.trim());
        }
      }
    },
  );

  it('maps cursor offsets to a 3x3 gaze direction with a dead zone', () => {
    expect(mascotLookFromDelta(0, 0)).toBe('center');
    expect(mascotLookFromDelta(2, 1)).toBe('center');
    expect(mascotLookFromDelta(-5, 0)).toBe('left');
    expect(mascotLookFromDelta(5, 0)).toBe('right');
    expect(mascotLookFromDelta(0, -5)).toBe('up');
    expect(mascotLookFromDelta(0, 5)).toBe('down');
    expect(mascotLookFromDelta(-6, -4)).toBe('up-left');
    expect(mascotLookFromDelta(6, -4)).toBe('up-right');
    expect(mascotLookFromDelta(-6, 4)).toBe('down-left');
    expect(mascotLookFromDelta(6, 4)).toBe('down-right');
    expect(mascotLookFromCursor(null, { x: 40, y: 20 })).toBeNull();
    expect(mascotLookFromCursor({ x: 10, y: 20 }, { x: 40, y: 20 })).toBe('left');
    expect(mascotLookFromCursor({ x: 70, y: 5 }, { x: 40, y: 20 })).toBe('up-right');
  });

  it('moves the rendered eyes with the cursor and blinks on the idle cycle', () => {
    const left = rows(renderMascotLines({ theme: vivid, variant: 'full', tick: 0, look: 'left' })).join('\n');
    const right = rows(renderMascotLines({ theme: vivid, variant: 'full', tick: 0, look: 'right' })).join('\n');
    expect(left).not.toBe(right);

    expect(mascotPose(0).look).toBe('center');
    expect(mascotPose(3).look).toBe('left');
    expect(mascotPose(6).look).toBe('right');
    expect(mascotPose(10).blink).toBe(true);
    expect(mascotPose(0).blink).toBe(false);
    const blinkFrame = rows(renderMascotLines({ theme: vivid, variant: 'compact', tick: 10 }));
    const openFrame = rows(renderMascotLines({ theme: vivid, variant: 'compact', tick: 0 }));
    expect(blinkFrame.join('\n')).not.toBe(openFrame.join('\n'));
  });

  it('stays static under NO_ANIMATION and disables animation under NO_COLOR/ASCII', () => {
    expect(shouldAnimateMascot(vivid, { COLORTERM: 'truecolor' })).toBe(true);
    expect(shouldAnimateMascot(vivid, { ORDODEV_NO_ANIMATION: '1' })).toBe(false);
    expect(shouldAnimateMascot(plain, { NO_COLOR: '1' })).toBe(false);
    expect(shouldAnimateMascot(ascii, { ORDODEV_ASCII: '1', COLORTERM: 'truecolor' })).toBe(false);
    const resting = renderMascotLines({ theme: vivid, variant: 'full', animate: false, tick: 10, look: 'left' });
    const expected = renderMascotLines({ theme: vivid, variant: 'full', tick: 0, look: 'center' });
    expect(rows(resting)).toEqual(rows(expected));
  });

  it('uses ASCII-only art for the ASCII variant and supports light themes', () => {
    for (const variant of ['full', 'compact'] as const) {
      const asciiRows = rows(renderMascotLines({ theme: ascii, variant, tick: 0 }));
      expect(asciiRows.length).toBeGreaterThan(0);
      for (const row of asciiRows) {
        expect(row).not.toMatch(/[^\x20-\x7e]/);
      }
    }
    const colored = renderMascotLines({ theme: vivid, variant: 'compact', tick: 0 });
    expect(colored.flatMap((line) => line.segments).some((segment) => segment.color !== undefined)).toBe(true);
    const lightLines = renderMascotLines({ theme: light, variant: 'compact', tick: 0 });
    expect(lightLines.flatMap((line) => line.segments).some((segment) => segment.color !== undefined)).toBe(true);
  });
});
