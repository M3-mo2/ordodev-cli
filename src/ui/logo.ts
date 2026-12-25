/** Big figlet "OrdoDev" startup wordmark with responsive, ASCII and reveal-animation variants. */

import { createRequire } from 'node:module';
import type { StyledLine } from './entryLines.js';
import { gradientColors, gradientRowSegments } from './gradient.js';
import { roleColor, roleHex, type Theme } from './theme.js';
import { displayWidth, graphemeWidth, splitGraphemes } from './width.js';

export const WORDMARK = 'OrdoDev';
export const BIG_LOGO_HEIGHT = 6;
export const BIG_LOGO_WIDTH = 59;
export const ASCII_LOGO_HEIGHT = 5;
export const ASCII_LOGO_WIDTH = 49;
export const WIDE_LOGO_MIN_WIDTH = 80;
export const PLAIN_LOGO_MIN_WIDTH = 50;
export const PLAIN_LOGO_WIDTH = 7;
export const COMPACT_UNICODE = '▰  OrdoDev  ▰';
export const COMPACT_ASCII = '+  OrdoDev  +';
export const BANNER_REVEAL_FRAMES = 12;
export const BANNER_REVEAL_FRAME_MS = 45;

export type LogoVariant = 'wide' | 'compact';

const require = createRequire(import.meta.url);

interface FigletLike {
  textSync(text: string, options?: { font?: string }): string;
}

let figletModule: FigletLike | null | undefined;
const rowCache = new Map<string, string[]>();

function loadFiglet(): FigletLike | null {
  if (figletModule !== undefined) return figletModule;
  try {
    const loaded = require('figlet') as FigletLike & { default?: FigletLike };
    figletModule = loaded.default ?? loaded;
  } catch {
    figletModule = null;
  }
  return figletModule;
}

export function logoVariant(width: number): LogoVariant {
  return width >= WIDE_LOGO_MIN_WIDTH ? 'wide' : 'compact';
}

function figletRows(text: string, font: string): string[] | null {
  const figlet = loadFiglet();
  if (!figlet) return null;
  try {
    const rendered = figlet.textSync(text, { font });
    const rows = rendered
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/\s+$/u, ''));
    while (rows.length > 0 && rows[rows.length - 1] === '') rows.pop();
    return rows.length > 0 ? rows : null;
  } catch {
    return null;
  }
}

export function bigLogoRows(ascii = false): string[] {
  const key = ascii ? 'ascii' : 'unicode';
  const cached = rowCache.get(key);
  if (cached) return [...cached];
  const rows = figletRows(WORDMARK, ascii ? 'Standard' : 'ANSI Shadow') ?? [ascii ? WORDMARK : `${COMPACT_UNICODE}`];
  rowCache.set(key, rows);
  return [...rows];
}

export function compactLogoText(ascii = false): string {
  return ascii ? COMPACT_ASCII : COMPACT_UNICODE;
}

export function plainLogoText(ascii = false): string {
  return WORDMARK;
}

export function isPlainLogoWidth(width: number): boolean {
  return width < PLAIN_LOGO_MIN_WIDTH;
}

export function logoRows(width: number, ascii = false): string[] {
  if (isPlainLogoWidth(width)) return [plainLogoText(ascii)];
  return logoVariant(width) === 'wide' ? bigLogoRows(ascii) : [compactLogoText(ascii)];
}

export function logoDimensions(width: number, ascii = false): { rows: number; width: number; variant: LogoVariant } {
  const rows = logoRows(width, ascii);
  return {
    rows: rows.length,
    width: Math.max(...rows.map((row) => displayWidth(row))),
    variant: logoVariant(width),
  };
}

function renderCompactLine(text: string, theme: Theme): StyledLine {
  const start = roleHex(theme, 'gradientStart');
  const end = roleHex(theme, 'gradientEnd');
  const total = displayWidth(text);
  const colors = gradientColors(total, start, end, theme.colorDepth);
  const segments: StyledLine['segments'] = [];
  let column = 0;
  for (const grapheme of splitGraphemes(text)) {
    const color = theme.color ? colors[Math.min(column, colors.length - 1)] : undefined;
    const last = segments[segments.length - 1];
    if (last && last.color === color) {
      last.text += grapheme;
    } else {
      segments.push({ text: grapheme, color });
    }
    column += graphemeWidth(grapheme);
  }
  return { segments: segments.length > 0 ? segments : [{ text }] };
}

export function renderLogoLines(width: number, theme: Theme): StyledLine[] {
  if (isPlainLogoWidth(width)) {
    return [
      {
        segments: [
          {
            text: plainLogoText(theme.ascii),
            bold: true,
            ...(roleColor(theme, 'accent') ? { color: roleColor(theme, 'accent') } : {}),
          },
        ],
      },
    ];
  }
  const variant = logoVariant(width);
  const start = roleHex(theme, 'gradientStart');
  const end = roleHex(theme, 'gradientEnd');
  if (variant === 'wide') {
    const rows = bigLogoRows(theme.ascii);
    const totalWidth = Math.max(1, ...rows.map((row) => displayWidth(row)));
    return rows.map((row) => ({
      segments: gradientRowSegments(row, totalWidth, start, end, theme.colorDepth),
    }));
  }
  return [renderCompactLine(compactLogoText(theme.ascii), theme)];
}

function revealRowSegments(
  row: string,
  totalWidth: number,
  revealColumn: number,
  theme: Theme,
  startHex: string,
  endHex: string,
): StyledLine['segments'] {
  const colors = gradientColors(Math.max(1, totalWidth), startHex, endHex, theme.colorDepth);
  const highlight = roleColor(theme, 'accentAlt');
  const segments: StyledLine['segments'] = [];
  let column = 0;
  for (const grapheme of splitGraphemes(row)) {
    const width = Math.max(1, graphemeWidth(grapheme));
    let color: string | undefined;
    let dim = false;
    if (!theme.color) {
      color = undefined;
    } else if (column + width <= revealColumn) {
      color = colors[Math.min(column, colors.length - 1)];
    } else if (column <= revealColumn) {
      color = highlight ?? colors[Math.min(column, colors.length - 1)];
    } else {
      color = roleColor(theme, 'muted');
      dim = true;
    }
    const last = segments[segments.length - 1];
    if (last && last.color === color && last.dim === dim) {
      last.text += grapheme;
    } else {
      segments.push({ text: grapheme, color, ...(dim ? { dim: true } : {}) });
    }
    column += width;
  }
  return segments.length > 0 ? segments : [{ text: row }];
}

/**
 * Pure, finite reveal frames: a gradient sweep highlights the wordmark from
 * left to right and the final frame equals the static `renderLogoLines` output.
 */
export function logoRevealFrames(
  width: number,
  theme: Theme,
  frameCount = BANNER_REVEAL_FRAMES,
): StyledLine[][] {
  const count = Math.max(1, Math.floor(frameCount));
  if (!theme.color || count === 1) return [renderLogoLines(width, theme)];
  if (isPlainLogoWidth(width)) {
    const rows = [plainLogoText(theme.ascii)];
    const totalWidth = Math.max(1, ...rows.map((row) => displayWidth(row)));
    const accent = roleColor(theme, 'accent');
    const muted = roleColor(theme, 'muted');
    const frames: StyledLine[][] = [];
    for (let frame = 0; frame < count; frame += 1) {
      const revealColumn = Math.round(((frame + 1) / count) * totalWidth);
      frames.push(
        rows.map((row) => {
          const segments: StyledLine['segments'] = [];
          let column = 0;
          for (const grapheme of splitGraphemes(row)) {
            const width = Math.max(1, graphemeWidth(grapheme));
            const revealed = column + width <= revealColumn;
            const color = revealed ? accent : muted;
            const last = segments[segments.length - 1];
            if (last && last.color === color && last.dim === !revealed && last.bold === revealed) {
              last.text += grapheme;
            } else {
              segments.push({
                text: grapheme,
                bold: revealed,
                ...(color ? { color } : {}),
                ...(!revealed ? { dim: true } : {}),
              });
            }
            column += width;
          }
          return { segments };
        }),
      );
    }
    return frames;
  }
  const variant = logoVariant(width);
  const start = roleHex(theme, 'gradientStart');
  const end = roleHex(theme, 'gradientEnd');
  const rows = variant === 'wide' ? bigLogoRows(theme.ascii) : [compactLogoText(theme.ascii)];
  const totalWidth = Math.max(1, ...rows.map((row) => displayWidth(row)));
  const frames: StyledLine[][] = [];
  for (let frame = 0; frame < count; frame += 1) {
    const progress = (frame + 1) / count;
    const revealColumn = Math.round(progress * totalWidth);
    frames.push(
      rows.map((row) => ({
        segments: revealRowSegments(row, totalWidth, revealColumn, theme, start, end),
      })),
    );
  }
  return frames;
}


/** Compact home/launch brand mark (one line) with a calm gradient reveal. */
export function brandRevealFrames(
  width: number,
  theme: Theme,
  frameCount = BANNER_REVEAL_FRAMES,
): StyledLine[][] {
  const text = isPlainLogoWidth(width) ? plainLogoText(theme.ascii) : compactLogoText(theme.ascii);
  const count = Math.max(1, Math.floor(frameCount));
  const totalWidth = Math.max(1, displayWidth(text));
  const start = roleHex(theme, 'gradientStart');
  const end = roleHex(theme, 'gradientEnd');
  if (!theme.color || count === 1) {
    return [
      [
        {
          segments: [
            {
              text,
              bold: true,
              ...(roleColor(theme, 'accent') ? { color: roleColor(theme, 'accent') } : {}),
            },
          ],
        },
      ],
    ];
  }
  const frames: StyledLine[][] = [];
  const muted = roleColor(theme, 'muted');
  for (let frame = 0; frame < count; frame += 1) {
    const revealColumn = Math.round(((frame + 1) / count) * totalWidth);
    const colors = gradientColors(Math.max(1, totalWidth), start, end, theme.colorDepth);
    const segments: StyledLine['segments'] = [];
    let column = 0;
    for (const grapheme of splitGraphemes(text)) {
      const w = Math.max(1, graphemeWidth(grapheme));
      const revealed = column + w <= revealColumn;
      const color = revealed ? colors[Math.min(column, colors.length - 1)] : muted;
      const last = segments[segments.length - 1];
      if (last && last.color === color && last.dim === !revealed && last.bold === revealed) {
        last.text += grapheme;
      } else {
        segments.push({
          text: grapheme,
          bold: revealed,
          ...(color ? { color } : {}),
          ...(!revealed ? { dim: true } : {}),
        });
      }
      column += w;
    }
    frames.push([{ segments }]);
  }
  return frames;
}

export function renderBrandLine(width: number, theme: Theme): StyledLine {
  const frames = brandRevealFrames(width, theme, 1);
  return frames[frames.length - 1]?.[0] ?? { segments: [{ text: WORDMARK }] };
}
