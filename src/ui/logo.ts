/** Big blocky "OrdoDev" startup wordmark with responsive and ASCII variants. */

import type { StyledLine } from './entryLines.js';
import { gradientColors, gradientRowSegments } from './gradient.js';
import { roleHex, type Theme } from './theme.js';
import { displayWidth } from './width.js';

const LETTERS: Record<string, readonly string[]> = {
  O: ['█████', '█   █', '█   █', '█   █', '█████'],
  r: ['     ', '████ ', '█   █', '█    ', '█    '],
  d: ['    █', '    █', '█████', '█   █', '█████'],
  o: ['     ', '████ ', '█   █', '█   █', '████ '],
  D: ['████ ', '█   █', '█   █', '█   █', '████ '],
  e: ['     ', '████ ', '█████', '█    ', '████ '],
  v: ['     ', '█   █', '█   █', ' █ █ ', '  █  '],
};

export const WORDMARK = 'OrdoDev';
export const BIG_LOGO_HEIGHT = 5;
export const BIG_LOGO_WIDTH = 41;
export const WIDE_LOGO_MIN_WIDTH = 80;
export const COMPACT_UNICODE = '▰  OrdoDev  ▰';
export const COMPACT_ASCII = '+  OrdoDev  +';

export type LogoVariant = 'wide' | 'compact';

export function logoVariant(width: number): LogoVariant {
  return width >= WIDE_LOGO_MIN_WIDTH ? 'wide' : 'compact';
}

function asciiRow(row: string): string {
  return row.replace(/█/g, '#');
}

export function bigLogoRows(ascii = false): string[] {
  const rows = Array.from({ length: BIG_LOGO_HEIGHT }, () => [] as string[]);
  const glyphs = WORDMARK.split('');
  glyphs.forEach((letter, letterIndex) => {
    const grid = LETTERS[letter];
    if (!grid) return;
    for (let row = 0; row < BIG_LOGO_HEIGHT; row += 1) {
      const chunk = grid[row] ?? '     ';
      rows[row]!.push(ascii ? asciiRow(chunk) : chunk);
    }
  });
  return rows.map((parts) => parts.join(' '));
}

export function compactLogoText(ascii = false): string {
  return ascii ? COMPACT_ASCII : COMPACT_UNICODE;
}

export function logoRows(width: number, ascii = false): string[] {
  return logoVariant(width) === 'wide'
    ? bigLogoRows(ascii)
    : [compactLogoText(ascii)];
}

export function logoDimensions(width: number, ascii = false): { rows: number; width: number; variant: LogoVariant } {
  const rows = logoRows(width, ascii);
  return {
    rows: rows.length,
    width: Math.max(...rows.map((row) => displayWidth(row))),
    variant: logoVariant(width),
  };
}

export function renderLogoLines(width: number, theme: Theme): StyledLine[] {
  const variant = logoVariant(width);
  const start = roleHex(theme, 'gradientStart');
  const end = roleHex(theme, 'gradientEnd');
  if (variant === 'wide') {
    const rows = bigLogoRows(theme.ascii);
    return rows.map((row) => ({
      segments: gradientRowSegments(row, BIG_LOGO_WIDTH, start, end, theme.colorDepth),
    }));
  }
  const text = compactLogoText(theme.ascii);
  const colors = gradientColors(displayWidth(text), start, end, theme.colorDepth);
  const segments: StyledLine['segments'] = [];
  let column = 0;
  for (const grapheme of text) {
    const color = theme.color ? colors[Math.min(column, colors.length - 1)] : undefined;
    const last = segments[segments.length - 1];
    if (last && last.color === color) {
      last.text += grapheme;
    } else {
      segments.push({ text: grapheme, color });
    }
    column += 1;
  }
  return [{ segments: segments.length > 0 ? segments : [{ text }] }];
}
