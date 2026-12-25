/** Pure colour gradients, 256-colour quantisation and shimmer helpers. */

import { splitGraphemes } from './width.js';

export type ColorDepth = 'truecolor' | '256' | '16' | 'none';

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface GradientSegment {
  text: string;
  color?: string;
}

export function resolveColorDepth(
  env: NodeJS.ProcessEnv = process.env,
  isTTY: boolean = Boolean(process.stdout.isTTY),
): ColorDepth {
  const noColor = env.NO_COLOR !== undefined && env.NO_COLOR !== '';
  if (!isTTY || noColor) return 'none';
  const term = (env.TERM ?? '').toLowerCase();
  if (term === 'dumb' || term === 'unknown') return 'none';
  const colorterm = (env.COLORTERM ?? '').toLowerCase();
  if (colorterm === 'truecolor' || colorterm === '24bit') return 'truecolor';
  if (term === 'linux') return '16';
  if (term === 'ansi' || term === 'vt100' || term === 'vt220') return '16';
  if (env.ORDODEV_COLOR_DEPTH === '16') return '16';
  if (env.ORDODEV_COLOR_DEPTH === '256') return '256';
  return '256';
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function parseHex(hex: string): Rgb | null {
  const value = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(value)) {
    const r = Number.parseInt(value[0]! + value[0]!, 16);
    const g = Number.parseInt(value[1]! + value[1]!, 16);
    const b = Number.parseInt(value[2]! + value[2]!, 16);
    return { r, g, b };
  }
  if (/^[0-9a-fA-F]{6}$/.test(value)) {
    return {
      r: Number.parseInt(value.slice(0, 2), 16),
      g: Number.parseInt(value.slice(2, 4), 16),
      b: Number.parseInt(value.slice(4, 6), 16),
    };
  }
  return null;
}

export function rgbToHex(rgb: Rgb): string {
  const channel = (value: number): string =>
    Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
  return `#${channel(rgb.r)}${channel(rgb.g)}${channel(rgb.b)}`;
}

export function interpolateRgb(start: Rgb, end: Rgb, t: number): Rgb {
  const amount = clamp01(t);
  return {
    r: Math.round(start.r + (end.r - start.r) * amount),
    g: Math.round(start.g + (end.g - start.g) * amount),
    b: Math.round(start.b + (end.b - start.b) * amount),
  };
}

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];
const BASIC_16: readonly Rgb[] = [
  { r: 0, g: 0, b: 0 },
  { r: 128, g: 0, b: 0 },
  { r: 0, g: 128, b: 0 },
  { r: 128, g: 128, b: 0 },
  { r: 0, g: 0, b: 128 },
  { r: 128, g: 0, b: 128 },
  { r: 0, g: 128, b: 128 },
  { r: 192, g: 192, b: 192 },
  { r: 128, g: 128, b: 128 },
  { r: 255, g: 0, b: 0 },
  { r: 0, g: 255, b: 0 },
  { r: 255, g: 255, b: 0 },
  { r: 0, g: 0, b: 255 },
  { r: 255, g: 0, b: 255 },
  { r: 0, g: 255, b: 255 },
  { r: 255, g: 255, b: 255 },
];

export function rgbToAnsi256(rgb: Rgb): number {
  const r = Math.max(0, Math.min(255, Math.round(rgb.r)));
  const g = Math.max(0, Math.min(255, Math.round(rgb.g)));
  const b = Math.max(0, Math.min(255, Math.round(rgb.b)));
  if (r === g && g === b) {
    if (r < 8) return 16;
    if (r > 248) return 231;
    return Math.round(((r - 8) / 247) * 24) + 232;
  }
  const component = (value: number): number => {
    if (value < 48) return 0;
    if (value < 115) return 1;
    return Math.max(0, Math.min(5, Math.round((value - 35) / 40)));
  };
  return 16 + 36 * component(r) + 6 * component(g) + component(b);
}

export function ansi256ToRgb(index: number): Rgb {
  const safe = Math.max(0, Math.min(255, Math.floor(index)));
  if (safe >= 232) {
    const level = 8 + (safe - 232) * 10;
    return { r: level, g: level, b: level };
  }
  if (safe >= 16) {
    const offset = safe - 16;
    const r = Math.floor(offset / 36) % 6;
    const g = Math.floor(offset / 6) % 6;
    const b = offset % 6;
    return { r: CUBE_LEVELS[r]!, g: CUBE_LEVELS[g]!, b: CUBE_LEVELS[b]! };
  }
  return BASIC_16[safe] ?? { r: 0, g: 0, b: 0 };
}

function nearestBasic16(rgb: Rgb): number {
  let best = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  BASIC_16.forEach((candidate, index) => {
    const dr = rgb.r - candidate.r;
    const dg = rgb.g - candidate.g;
    const db = rgb.b - candidate.b;
    const dist = dr * dr * 2 + dg * dg * 4 + db * db;
    if (dist < bestDist) {
      bestDist = dist;
      best = index;
    }
  });
  return best;
}

export function quantizeColor(color: string, depth: ColorDepth): string | undefined {
  if (depth === 'none') return undefined;
  if (!color.startsWith('#')) return color;
  const rgb = parseHex(color);
  if (!rgb) return color;
  if (depth === 'truecolor') return rgbToHex(rgb);
  if (depth === '16') return rgbToHex(BASIC_16[nearestBasic16(rgb)]!);
  return rgbToHex(ansi256ToRgb(rgbToAnsi256(rgb)));
}

export function gradientColors(
  count: number,
  startHex: string,
  endHex: string,
  depth: ColorDepth,
): Array<string | undefined> {
  const total = Math.max(0, Math.floor(count));
  if (total === 0) return [];
  if (depth === 'none') return Array.from({ length: total }, () => undefined);
  const start = parseHex(startHex) ?? { r: 56, g: 189, b: 248 };
  const end = parseHex(endHex) ?? { r: 192, g: 132, b: 252 };
  return Array.from({ length: total }, (_, index) => {
    const t = total === 1 ? 0 : index / (total - 1);
    return quantizeColor(rgbToHex(interpolateRgb(start, end, t)), depth);
  });
}

/**
 * Style each column of a logo row with a horizontal gradient. `totalWidth` is
 * the full art width so all rows share the same colour ramp.
 */
export function gradientRowSegments(
  row: string,
  totalWidth: number,
  startHex: string,
  endHex: string,
  depth: ColorDepth,
): GradientSegment[] {
  if (depth === 'none') return [{ text: row }];
  const columns = Math.max(1, totalWidth);
  const colors = gradientColors(columns, startHex, endHex, depth);
  const segments: GradientSegment[] = [];
  let column = 0;
  for (const grapheme of splitGraphemes(row)) {
    const color = colors[Math.min(column, colors.length - 1)];
    const text = grapheme === '\t' ? '  ' : grapheme;
    const last = segments[segments.length - 1];
    if (last && last.color === color) {
      last.text += text;
    } else {
      segments.push({ text, color });
    }
    column += 1;
  }
  return segments.length > 0 ? segments : [{ text: row }];
}

/** A moving highlight band for the Tool-running row. */
export function shimmerSegments(
  text: string,
  tick: number,
  baseColor: string | undefined,
  highlightColor: string | undefined,
  depth: ColorDepth = 'truecolor',
  bandWidth = 4,
): GradientSegment[] {
  const graphemes = splitGraphemes(text);
  if (graphemes.length === 0) return [{ text }];
  const width = Math.max(1, Math.floor(bandWidth));
  const cycle = graphemes.length + width * 2;
  const position = (((Math.floor(tick) % cycle) + cycle) % cycle) - width;
  const segments: GradientSegment[] = [];
  graphemes.forEach((grapheme, index) => {
    const inBand = index >= position && index < position + width;
    const raw = inBand ? highlightColor ?? baseColor : baseColor;
    const color = raw === undefined ? undefined : quantizeColor(raw, depth);
    const last = segments[segments.length - 1];
    if (last && last.color === color) {
      last.text += grapheme;
    } else {
      segments.push({ text: grapheme, color });
    }
  });
  return segments;
}

export function ansiColorCode(hex: string, depth: ColorDepth, background = false): string | undefined {
  if (depth === 'none') return undefined;
  const rgb = parseHex(hex);
  if (!rgb) return undefined;
  if (depth === '16') {
    const index = nearestBasic16(rgb);
    if (index < 8) return String((background ? 40 : 30) + index);
    return String((background ? 100 : 90) + (index - 8));
  }
  const prefix = background ? 48 : 38;
  if (depth === 'truecolor') return `${prefix};2;${rgb.r};${rgb.g};${rgb.b}`;
  return `${prefix};5;${rgbToAnsi256(rgb)}`;
}

export function gradientAnsi(
  text: string,
  startHex: string,
  endHex: string,
  depth: ColorDepth,
): string {
  if (depth === 'none') return text;
  const graphemes = splitGraphemes(text);
  const colors = gradientColors(graphemes.length, startHex, endHex, depth);
  return graphemes
    .map((grapheme, index) => {
      const color = colors[index];
      if (!color) return grapheme;
      const code = ansiColorCode(color, depth);
      return code ? `\x1b[${code}m${grapheme}\x1b[0m` : grapheme;
    })
    .join('');
}
