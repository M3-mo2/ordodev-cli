/** Unicode Bidi Algorithm (UAX #9) via bidi-js, with grapheme-safe reordering and mirroring. */

import bidiFactory from 'bidi-js';
import { splitGraphemes } from './width.js';

const bidi = bidiFactory();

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

export function resolveParagraphDirection(text: string, options: BidiOptions = {}): Direction {
  const base = resolveBase(options);
  if (base === 'ltr') return 'ltr';
  if (base === 'rtl') return 'rtl';
  return getParagraphDirection(text);
}

const RTL_CHAR = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/u;

export function hasRtl(text: string): boolean {
  return RTL_CHAR.test(text);
}

export interface BidiOptions {
  direction?: 'auto' | 'ltr' | 'rtl';
  /** Force LTR context (code blocks, paths, commands). */
  forceLtr?: boolean;
}

export interface BidiClusterResult {
  order: number[];
  mirrored: Map<number, string>;
  direction: Direction;
  changed: boolean;
}

function resolveBase(options: BidiOptions): 'ltr' | 'rtl' | undefined {
  if (options.forceLtr) return 'ltr';
  if (options.direction === 'ltr' || options.direction === 'rtl') return options.direction;
  return undefined;
}

/**
 * Reorder pre-split grapheme clusters with the real Unicode Bidi Algorithm.
 * The returned `order` indexes into the original cluster array; `mirrored`
 * maps original cluster indices to mirrored glyph text when required.
 */
export function bidiClusters(clusters: readonly string[], options: BidiOptions = {}): BidiClusterResult {
  const count = clusters.length;
  const identity = Array.from({ length: count }, (_, index) => index);
  if (count === 0) return { order: identity, mirrored: new Map(), direction: 'neutral', changed: false };
  const text = clusters.join('');
  const base = resolveBase(options);
  if (base !== 'rtl' && !RTL_CHAR.test(text)) {
    return {
      order: identity,
      mirrored: new Map(),
      direction: base === 'ltr' ? 'ltr' : getParagraphDirection(text),
      changed: false,
    };
  }
  const paragraphDirection: Direction =
    base ?? (getParagraphDirection(text) === 'rtl' ? 'rtl' : getParagraphDirection(text) === 'ltr' ? 'ltr' : 'neutral');
  const embedding = bidi.getEmbeddingLevels(text, base);
  const levels: number[] = [];
  const clusterStarts: number[] = [];
  let offset = 0;
  for (const cluster of clusters) {
    clusterStarts.push(offset);
    let level = embedding.levels[offset] ?? 0;
    for (let index = 1; index < cluster.length; index += 1) {
      level = Math.max(level, embedding.levels[offset + index] ?? level);
    }
    levels.push(level);
    offset += cluster.length;
  }
  const order = [...identity];
  let maxLevel = 0;
  let minOdd = Number.POSITIVE_INFINITY;
  for (const level of levels) {
    maxLevel = Math.max(maxLevel, level);
    if (level % 2 === 1) minOdd = Math.min(minOdd, level);
  }
  let changed = false;
  if (Number.isFinite(minOdd)) {
    for (let level = maxLevel; level >= minOdd; level -= 1) {
      let start = 0;
      while (start < order.length) {
        if (levels[order[start]!]! < level) {
          start += 1;
          continue;
        }
        let end = start;
        while (end + 1 < order.length && levels[order[end + 1]!]! >= level) end += 1;
        if (end > start) {
          let left = start;
          let right = end;
          while (left < right) {
            const temp = order[left]!;
            order[left] = order[right]!;
            order[right] = temp;
            left += 1;
            right -= 1;
          }
          changed = true;
        }
        start = end + 1;
      }
    }
  }
  const mirrored = new Map<number, string>();
  for (let index = 0; index < count; index += 1) {
    if (levels[index]! % 2 !== 1) continue;
    const cluster = clusters[index]!;
    let replaced = '';
    let any = false;
    for (const ch of Array.from(cluster)) {
      const mirror = bidi.getMirroredCharacter(ch);
      if (mirror) {
        replaced += mirror;
        any = true;
      } else {
        replaced += ch;
      }
    }
    if (any) mirrored.set(index, replaced);
  }
  for (let index = 0; index < order.length; index += 1) {
    if (order[index] !== index) changed = true;
  }
  if (mirrored.size > 0) changed = true;
  void clusterStarts;
  return { order, mirrored, direction: paragraphDirection, changed };
}

/**
 * Convert logical text to terminal visual order using UAX #9. Pure LTR text
 * without RTL runs is returned unchanged.
 */
function bidiSingleLine(text: string, options: BidiOptions, forcedDirection?: 'ltr' | 'rtl'): string {
  const clean = stripBidiMarks(text);
  if (!clean) return '';
  const clusters = splitGraphemes(clean);
  const effective: BidiOptions =
    forcedDirection !== undefined
      ? { ...options, direction: forcedDirection, forceLtr: false }
      : options;
  const result = bidiClusters(clusters, effective);
  if (!result.changed) return stripBidiMarks(clean);
  let output = '';
  for (const index of result.order) {
    output += result.mirrored.get(index) ?? clusters[index] ?? '';
  }
  return stripBidiMarks(output);
}

export function bidiText(text: string, options: BidiOptions = {}): string {
  if (!text) return text;
  const clean = stripBidiMarks(text);
  if (clean.includes('\n')) {
    const paragraphDirection = resolveParagraphDirection(clean, options);
    const forced =
      paragraphDirection === 'rtl' || paragraphDirection === 'ltr' ? paragraphDirection : undefined;
    return clean
      .split('\n')
      .map((line) => bidiSingleLine(line, options, forced))
      .join('\n');
  }
  return bidiSingleLine(clean, options);
}

/** Return true when a logical string should be right-aligned as an RTL paragraph. */
export function isRtlParagraph(text: string, options: BidiOptions = {}): boolean {
  const base = resolveBase(options);
  if (base === 'rtl') return true;
  if (base === 'ltr') return false;
  return getParagraphDirection(text) === 'rtl';
}

/** Strip invisible bidi control marks so final cell output never carries them. */
export function stripBidiMarks(text: string): string {
  return text.replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '');
}
