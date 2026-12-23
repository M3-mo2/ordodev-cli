/** Small pure bidi/direction helper using RLM/LRM isolation marks. */

import { splitGraphemes } from './width.js';

export const LRM = '\u200E';
export const RLM = '\u200F';
export const LRI = '\u2066';
export const RLI = '\u2067';
export const PDI = '\u2069';

export type Direction = 'ltr' | 'rtl' | 'neutral';

function codePointAtGrapheme(grapheme: string): number {
  return grapheme.codePointAt(0) ?? 0;
}

export function isStrongRtlCodePoint(cp: number): boolean {
  return (
    (cp >= 0x0590 && cp <= 0x05ff) ||
    (cp >= 0x0600 && cp <= 0x06ff) ||
    (cp >= 0x0750 && cp <= 0x077f) ||
    (cp >= 0x08a0 && cp <= 0x08ff) ||
    (cp >= 0xfb1d && cp <= 0xfdff) ||
    (cp >= 0xfe70 && cp <= 0xfeff) ||
    (cp >= 0x1ee00 && cp <= 0x1eeff)
  );
}

export function isStrongLtrCodePoint(cp: number): boolean {
  return (
    (cp >= 0x0041 && cp <= 0x005a) ||
    (cp >= 0x0061 && cp <= 0x007a) ||
    (cp >= 0x00c0 && cp <= 0x02b8) ||
    (cp >= 0x0370 && cp <= 0x058f) ||
    (cp >= 0x0900 && cp <= 0x1fff) ||
    (cp >= 0x2c00 && cp <= 0x2fff) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0x3400 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff)
  );
}

function isDigitCodePoint(cp: number): boolean {
  return (cp >= 0x0030 && cp <= 0x0039) || (cp >= 0x0660 && cp <= 0x0669) || (cp >= 0x06f0 && cp <= 0x06f9);
}

export function graphemeDirection(grapheme: string): Direction {
  for (const ch of Array.from(grapheme)) {
    const cp = ch.codePointAt(0)!;
    if (isStrongRtlCodePoint(cp)) return 'rtl';
    if (isStrongLtrCodePoint(cp) || isDigitCodePoint(cp)) return 'ltr';
  }
  return 'neutral';
}

export function getParagraphDirection(text: string): Direction {
  for (const grapheme of splitGraphemes(text)) {
    const cp = codePointAtGrapheme(grapheme);
    if (isStrongRtlCodePoint(cp)) return 'rtl';
    if (isStrongLtrCodePoint(cp)) return 'ltr';
  }
  return 'neutral';
}

export function hasRtl(text: string): boolean {
  for (const grapheme of splitGraphemes(text)) {
    if (graphemeDirection(grapheme) === 'rtl') return true;
  }
  return false;
}

function classify(text: string): Array<{ grapheme: string; dir: Direction }> {
  const graphemes = splitGraphemes(text);
  const dirs: Direction[] = graphemes.map((g) => graphemeDirection(g));
  const result: Direction[] = [...dirs];
  for (let index = 0; index < result.length; index += 1) {
    if (dirs[index] !== 'neutral') continue;
    let prev: Direction = 'neutral';
    for (let back = index - 1; back >= 0; back -= 1) {
      if (dirs[back] !== 'neutral') {
        prev = dirs[back]!;
        break;
      }
    }
    let next: Direction = 'neutral';
    for (let ahead = index + 1; ahead < dirs.length; ahead += 1) {
      if (dirs[ahead] !== 'neutral') {
        next = dirs[ahead]!;
        break;
      }
    }
    if (prev !== 'neutral' && prev === next) result[index] = prev;
  }
  return graphemes.map((grapheme, index) => ({ grapheme, dir: result[index] ?? 'neutral' }));
}

function isolate(text: string, base: 'ltr' | 'rtl'): string {
  const classified = classify(text);
  const markerFor = (dir: Direction) => (dir === 'ltr' ? LRM : RLM);
  let output = '';
  let index = 0;
  while (index < classified.length) {
    const current = classified[index]!;
    if (current.dir === 'neutral' || current.dir === base) {
      output += current.grapheme;
      index += 1;
      continue;
    }
    let run = '';
    while (index < classified.length && classified[index]!.dir === current.dir) {
      run += classified[index]!.grapheme;
      index += 1;
    }
    const marker = markerFor(current.dir);
    output += `${marker}${run}${marker}`;
  }
  return output;
}

export interface BidiOptions {
  direction?: 'auto' | 'ltr' | 'rtl';
  /** Force LTR context (code blocks, paths, commands). */
  forceLtr?: boolean;
}

export function bidiText(text: string, options: BidiOptions = {}): string {
  if (!text) return text;
  const base: Direction = options.forceLtr
    ? 'ltr'
    : options.direction && options.direction !== 'auto'
      ? options.direction
      : getParagraphDirection(text);
  if (base === 'neutral') return text;
  if (base === 'ltr' && !hasRtl(text)) return text;
  let output = isolate(text, base);
  if (base === 'rtl' && /[\s.,;:!?)\]}،؛؟]$/u.test(output)) {
    output += RLM;
  }
  return output;
}

/** Strip the invisible bidi marks emitted by bidiText (useful in tests). */
export function stripBidiMarks(text: string): string {
  return text.replace(/[\u200E\u200F\u2066\u2067\u2069]/g, '');
}
