/** Colour parsing/encoding and SGR style transitions for the v2 renderer. */

import { ansi256ToRgb, parseHex, rgbToAnsi256, type ColorDepth, type Rgb } from '../ui/gradient.js';

export type RendererColorDepth = 'truecolor' | '256' | '16' | 'none';

export interface EngineStyle {
  color?: string | number;
  backgroundColor?: string | number;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  inverse?: boolean;
}

export const DEFAULT_STYLE: EngineStyle = Object.freeze({});

export const DEFAULT_STYLE_KEY = '';

export function styleKey(style: EngineStyle | undefined): string {
  if (!style) return DEFAULT_STYLE_KEY;
  const parts: string[] = [];
  if (style.color !== undefined) parts.push(`f:${String(style.color)}`);
  if (style.backgroundColor !== undefined) parts.push(`b:${String(style.backgroundColor)}`);
  if (style.bold) parts.push('B');
  if (style.dim) parts.push('D');
  if (style.italic) parts.push('I');
  if (style.underline) parts.push('U');
  if (style.strikethrough) parts.push('S');
  if (style.inverse) parts.push('V');
  return parts.join(';');
}

export interface StyleInput {
  color?: string | number;
  backgroundColor?: string | number;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  inverse?: boolean;
}

export function normalizeStyle(input: StyleInput | undefined): EngineStyle {
  if (!input) return DEFAULT_STYLE;
  const style: EngineStyle = {};
  if (input.color !== undefined && input.color !== '') style.color = input.color;
  if (input.backgroundColor !== undefined && input.backgroundColor !== '') {
    style.backgroundColor = input.backgroundColor;
  }
  if (input.bold) style.bold = true;
  if (input.dim) style.dim = true;
  if (input.italic) style.italic = true;
  if (input.underline) style.underline = true;
  if (input.strikethrough) style.strikethrough = true;
  if (input.inverse) style.inverse = true;
  return styleKey(style) === '' ? DEFAULT_STYLE : style;
}

export function mergeStyles(base: EngineStyle | undefined, override: StyleInput | undefined): EngineStyle {
  return normalizeStyle({ ...(base ?? {}), ...(override ?? {}) });
}

const NAMED_16: Record<string, number> = {
  black: 0,
  red: 1,
  green: 2,
  yellow: 3,
  blue: 4,
  magenta: 5,
  cyan: 6,
  white: 7,
  gray: 8,
  grey: 8,
  brightblack: 8,
  brightred: 9,
  brightgreen: 10,
  brightyellow: 11,
  brightblue: 12,
  brightmagenta: 13,
  brightcyan: 14,
  brightwhite: 15,
  gray_dark: 8,
};

const BASIC_16_RGB: readonly Rgb[] = [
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

export type ParsedColor =
  | { type: 'basic'; index: number }
  | { type: 'indexed'; index: number }
  | { type: 'rgb'; rgb: Rgb };

export function parseColor(value: string | number | undefined): ParsedColor | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const index = Math.max(0, Math.min(255, Math.floor(value)));
    return index < 16 ? { type: 'basic', index } : { type: 'indexed', index };
  }
  const raw = value.trim();
  if (raw === '') return null;
  if (raw.startsWith('#')) {
    const rgb = parseHex(raw);
    return rgb ? { type: 'rgb', rgb } : null;
  }
  const rgbMatch = /^rgba?\(\s*([0-9.]+)\s*[, ]\s*([0-9.]+)\s*[, ]\s*([0-9.]+)(?:\s*[,/]\s*[0-9.]+%?)?\s*\)$/i.exec(raw);
  if (rgbMatch) {
    const clamp = (token: string | undefined) =>
      Math.max(0, Math.min(255, Math.round(Number.parseFloat(token ?? '0'))));
    return { type: 'rgb', rgb: { r: clamp(rgbMatch[1]), g: clamp(rgbMatch[2]), b: clamp(rgbMatch[3]) } };
  }
  const indexed = /^(?:color)?256[:-](\d{1,3})$/i.exec(raw) ?? /^(\d{1,3})$/.exec(raw);
  if (indexed) {
    const index = Math.max(0, Math.min(255, Number.parseInt(indexed[1] ?? '0', 10)));
    return index < 16 ? { type: 'basic', index } : { type: 'indexed', index };
  }
  const lower = raw.toLowerCase().replace(/[-_\s]/g, '');
  const basic = NAMED_16[lower];
  if (basic !== undefined) return { type: 'basic', index: basic };
  return null;
}

function nearestBasic16(rgb: Rgb): number {
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < BASIC_16_RGB.length; index += 1) {
    const candidate = BASIC_16_RGB[index]!;
    const dr = candidate.r - rgb.r;
    const dg = candidate.g - rgb.g;
    const db = candidate.b - rgb.b;
    const distance = dr * dr + dg * dg + db * db;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  }
  return best;
}

export function encodeColor(color: ParsedColor, depth: RendererColorDepth, background = false): string | null {
  if (depth === 'none') return null;
  const base = background ? 40 : 30;
  if (color.type === 'basic') {
    if (depth === 'truecolor' || depth === '256' || depth === '16') {
      const index = color.index;
      if (index < 8) return String(base + index);
      return String((background ? 100 : 90) + (index - 8));
    }
    return null;
  }
  if (color.type === 'indexed') {
    if (depth === 'truecolor' || depth === '256') {
      return `${background ? 48 : 38};5;${color.index}`;
    }
    const rgb = ansi256ToRgb(color.index);
    const basic = nearestBasic16(rgb);
    return basic < 8 ? String(base + basic) : String((background ? 100 : 90) + (basic - 8));
  }
  if (depth === 'truecolor') {
    const { r, g, b } = color.rgb;
    return `${background ? 48 : 38};2;${r};${g};${b}`;
  }
  if (depth === '256') {
    return `${background ? 48 : 38};5;${rgbToAnsi256(color.rgb)}`;
  }
  const basic = nearestBasic16(color.rgb);
  return basic < 8 ? String(base + basic) : String((background ? 100 : 90) + (basic - 8));
}

export interface EncodeStyleOptions {
  depth: RendererColorDepth;
  colorEnabled?: boolean;
}

/** Encode a full SGR sequence (including a leading reset) for a style, or '' for default. */
export function encodeStyle(style: EngineStyle, options: EncodeStyleOptions): string {
  const colorEnabled = options.colorEnabled !== false && options.depth !== 'none';
  if (!colorEnabled) return '';
  const codes: string[] = [];
  if (style.bold) codes.push('1');
  if (style.dim) codes.push('2');
  if (style.italic) codes.push('3');
  if (style.underline) codes.push('4');
  if (style.inverse) codes.push('7');
  if (style.strikethrough) codes.push('9');
  const fg = encodeColor(parseColor(style.color) ?? { type: 'basic', index: 7 }, options.depth, false);
  if (fg && style.color !== undefined) codes.push(fg);
  const bg = encodeColor(parseColor(style.backgroundColor) ?? { type: 'basic', index: 0 }, options.depth, true);
  if (bg && style.backgroundColor !== undefined) codes.push(bg);
  if (codes.length === 0) return '\x1b[0m';
  return `\x1b[0;${codes.join(';')}m`;
}

export function hasVisibleAttributes(style: EngineStyle): boolean {
  return Boolean(
    style.color !== undefined ||
      style.backgroundColor !== undefined ||
      style.bold ||
      style.dim ||
      style.italic ||
      style.underline ||
      style.strikethrough ||
      style.inverse,
  );
}

/** Style pool: integer ids make the packed screen cells cheap to compare. */
export class StylePool {
  private readonly styles: EngineStyle[] = [DEFAULT_STYLE];
  private readonly keys = new Map<string, number>([[DEFAULT_STYLE_KEY, 0]]);

  intern(style: EngineStyle | undefined): number {
    const normalized = normalizeStyle(style);
    const key = styleKey(normalized);
    const existing = this.keys.get(key);
    if (existing !== undefined) return existing;
    const id = this.styles.length;
    this.styles.push(normalized);
    this.keys.set(key, id);
    return id;
  }

  get(id: number): EngineStyle {
    return this.styles[id] ?? DEFAULT_STYLE;
  }

  size(): number {
    return this.styles.length;
  }
}

export function nearest16Rgb(index: number): Rgb {
  return BASIC_16_RGB[index] ?? { r: 0, g: 0, b: 0 };
}

export function toDepth(value: string | undefined): ColorDepth | undefined {
  if (value === 'truecolor' || value === '256' || value === 'none') return value;
  return undefined;
}
