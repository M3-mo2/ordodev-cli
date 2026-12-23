import { describe, expect, it } from 'vitest';
import {
  ansi256ToRgb,
  ansiColorCode,
  gradientAnsi,
  gradientColors,
  gradientRowSegments,
  interpolateRgb,
  parseHex,
  quantizeColor,
  resolveColorDepth,
  rgbToAnsi256,
  rgbToHex,
  shimmerSegments,
} from '../src/ui/gradient.js';

describe('gradient and colour depth', () => {
  it('resolves truecolor, 256 and NO_COLOR depth', () => {
    expect(resolveColorDepth({ COLORTERM: 'truecolor' }, true)).toBe('truecolor');
    expect(resolveColorDepth({ COLORTERM: '24bit' }, true)).toBe('truecolor');
    expect(resolveColorDepth({}, true)).toBe('256');
    expect(resolveColorDepth({ NO_COLOR: '1', COLORTERM: 'truecolor' }, true)).toBe('none');
    expect(resolveColorDepth({ COLORTERM: 'truecolor' }, false)).toBe('none');
  });

  it('parses and interpolates RGB colours and maps to xterm-256', () => {
    expect(parseHex('#000000')).toEqual({ r: 0, g: 0, b: 0 });
    expect(parseHex('#fff')).toEqual({ r: 255, g: 255, b: 255 });
    expect(parseHex('nope')).toBeNull();
    expect(rgbToHex({ r: 255, g: 0, b: 128 })).toBe('#ff0080');
    expect(interpolateRgb({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 }, 0.5)).toEqual({
      r: 128,
      g: 128,
      b: 128,
    });
    expect(rgbToAnsi256({ r: 255, g: 0, b: 0 })).toBe(196);
    expect(rgbToAnsi256({ r: 0, g: 0, b: 0 })).toBe(16);
    expect(rgbToAnsi256({ r: 255, g: 255, b: 255 })).toBe(231);
    expect(ansi256ToRgb(196)).toEqual({ r: 255, g: 0, b: 0 });
    expect(quantizeColor('#ff0000', 'truecolor')).toBe('#ff0000');
    expect(quantizeColor('#ff0000', '256')).toBe('#ff0000');
    expect(quantizeColor('#ff0000', 'none')).toBeUndefined();
  });

  it('builds gradient colours, row segments and ANSI escapes for each depth', () => {
    const truecolor = gradientColors(4, '#000000', '#ffffff', 'truecolor');
    expect(truecolor).toHaveLength(4);
    expect(truecolor[0]).toBe('#000000');
    expect(truecolor[3]).toBe('#ffffff');
    expect(truecolor.every((color) => color?.startsWith('#'))).toBe(true);
    const fallback = gradientColors(4, '#000000', '#ffffff', '256');
    expect(fallback.every((color) => color?.startsWith('#'))).toBe(true);
    expect(gradientColors(2, '#000000', '#ffffff', 'none')).toEqual([undefined, undefined]);

    const segments = gradientRowSegments('ab cd', 5, '#000000', '#ffffff', 'truecolor');
    expect(segments.map((segment) => segment.text).join('')).toBe('ab cd');
    expect(segments.some((segment) => segment.color !== undefined)).toBe(true);

    expect(ansiColorCode('#ff0000', 'truecolor')).toBe('38;2;255;0;0');
    expect(ansiColorCode('#ff0000', '256')).toBe('38;5;196');
    expect(ansiColorCode('#ff0000', 'none')).toBeUndefined();
    expect(gradientAnsi('ab', '#000000', '#ffffff', 'truecolor')).toContain('\x1b[38;2;');
    expect(gradientAnsi('ab', '#000000', '#ffffff', '256')).toContain('\x1b[38;5;');
    expect(gradientAnsi('ab', '#000000', '#ffffff', 'none')).toBe('ab');
  });

  it('moves a shimmer highlight band across the text', () => {
    const first = shimmerSegments('running command', 4, '#111111', '#ffffff', 'truecolor', 4);
    const later = shimmerSegments('running command', 9, '#111111', '#ffffff', 'truecolor', 4);
    expect(first.map((segment) => segment.text).join('')).toBe('running command');
    expect(first.some((segment) => segment.color === '#ffffff')).toBe(true);
    expect(later.some((segment) => segment.color === '#ffffff')).toBe(true);
    const highlightedFirst = first.filter((segment) => segment.color === '#ffffff').map((s) => s.text).join('');
    const highlightedLater = later.filter((segment) => segment.color === '#ffffff').map((s) => s.text).join('');
    expect(highlightedFirst).not.toBe(highlightedLater);
  });
});
