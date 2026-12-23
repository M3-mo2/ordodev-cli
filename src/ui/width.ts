/** Unicode-aware display width, grapheme segmentation and word wrapping. */

import sliceAnsi from 'slice-ansi';
import stringWidth from 'string-width';
import wrapAnsi from 'wrap-ansi';

const graphemeSegmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

const ASCII_NO_CR = /^[^\r\x80-\uffff]*$/;

export function splitGraphemes(text: string): string[] {
  if (text === '') return [];
  if (ASCII_NO_CR.test(text)) return text.split('');
  if (graphemeSegmenter) {
    const result: string[] = [];
    for (const part of graphemeSegmenter.segment(text)) result.push(part.segment);
    return result;
  }
  return Array.from(text);
}

const ZERO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}]$/u;
const EMOJI = /\p{Extended_Pictographic}/u;

function isWideCodePoint(cp: number): boolean {
  return (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1f64f) ||
      (cp >= 0x1f900 && cp <= 0x1f9ff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  );
}

export function codePointWidth(codePoint: number): number {
  if (codePoint === 0) return 0;
  if (codePoint < 32 || (codePoint >= 0x7f && codePoint < 0xa0)) return 0;
  const ch = String.fromCodePoint(codePoint);
  if (ZERO_WIDTH.test(ch)) return 0;
  if (isWideCodePoint(codePoint)) return 2;
  const cp = codePoint;
  if (
    (cp >= 0x1160 && cp <= 0x11ff) ||
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2060 && cp <= 0x206f) ||
    cp === 0xfeff ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xe0100 && cp <= 0xe01ef)
  ) {
    return 0;
  }
  return 1;
}

export function graphemeWidth(grapheme: string): number {
  if (grapheme === '') return 0;
  if (grapheme.length === 1) {
    const code = grapheme.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) return 1;
  }
  if (grapheme.includes('\u200d') || EMOJI.test(grapheme)) return 2;
  return Math.max(0, stringWidth(grapheme));
}

export function displayWidth(text: string): number {
  if (text === '') return 0;
  if (/^[\x20-\x7e]*$/.test(text)) return text.length;
  return Math.max(0, stringWidth(text));
}

/** ANSI-aware wrap (used for already-styled strings and table/terminal output). */
export function wrapAnsiText(text: string, width: number): string[] {
  if (width <= 0) return [text];
  if (!text.includes('\x1b')) return wrapText(text, width);
  return wrapAnsi(text, width, { hard: true, trim: false, wordWrap: true }).split('\n');
}

/** ANSI-aware column slice. */
export function sliceAnsiText(text: string, start: number, end: number): string {
  return sliceAnsi(text, start, end);
}

export function takeWidth(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  let width = 0;
  let result = '';
  for (const grapheme of splitGraphemes(text)) {
    const w = graphemeWidth(grapheme);
    if (width + w > maxWidth) break;
    result += grapheme;
    width += w;
  }
  return result;
}

export function truncateDisplay(text: string, width: number, ellipsis = '…'): string {
  if (width <= 0) return '';
  if (displayWidth(text) <= width) return text;
  const ellipsisWidth = displayWidth(ellipsis);
  if (width <= ellipsisWidth) return takeWidth(ellipsis, width);
  const available = width - ellipsisWidth;
  if (text.includes('\x1b')) {
    return `${sliceAnsi(text, 0, available)}${ellipsis}`;
  }
  const prefix = takeWidth(text, available);
  return `${prefix}${ellipsis}`;
}

export function truncateMiddleDisplay(text: string, width: number, ellipsis = '…'): string {
  if (width <= 0) return '';
  if (displayWidth(text) <= width) return text;
  const ellipsisWidth = displayWidth(ellipsis);
  if (width <= ellipsisWidth + 1) return truncateDisplay(text, width, ellipsis);
  const available = width - ellipsisWidth;
  const leftBudget = Math.ceil(available / 2);
  const rightBudget = Math.floor(available / 2);
  const graphemes = splitGraphemes(text);
  let left = '';
  let used = 0;
  for (const grapheme of graphemes) {
    const w = graphemeWidth(grapheme);
    if (used + w > leftBudget) break;
    left += grapheme;
    used += w;
  }
  let right = '';
  used = 0;
  for (let index = graphemes.length - 1; index >= 0; index -= 1) {
    const grapheme = graphemes[index]!;
    const w = graphemeWidth(grapheme);
    if (used + w > rightBudget) break;
    right = grapheme + right;
    used += w;
  }
  return `${left}${ellipsis}${right}`;
}

export function padEndDisplay(text: string, width: number): string {
  const missing = width - displayWidth(text);
  return missing > 0 ? `${text}${' '.repeat(missing)}` : text;
}

const CLOSING_PUNCTUATION = /^[.,;:!?)\]}»،؛؟]+$/u;

function splitLongToken(token: string, width: number): string[] {
  const parts: string[] = [];
  let current = '';
  let currentWidth = 0;
  for (const grapheme of splitGraphemes(token)) {
    const w = graphemeWidth(grapheme);
    if (current !== '' && currentWidth + w > width) {
      parts.push(current);
      current = '';
      currentWidth = 0;
    }
    current += grapheme;
    currentWidth += w;
  }
  if (current !== '') parts.push(current);
  return parts;
}

export function wrapText(text: string, width: number): string[] {
  if (width <= 0) return [text];
  if (text.includes('\x1b')) {
    return wrapAnsi(text, width, { hard: true, trim: false, wordWrap: true }).split('\n');
  }
  const normalized = text.replace(/\r\n?/g, '\n');
  const output: string[] = [];
  for (const rawLine of normalized.split('\n')) {
    if (rawLine === '') {
      output.push('');
      continue;
    }
    if (displayWidth(rawLine) <= width) {
      output.push(rawLine);
      continue;
    }
    const words = rawLine.trim().split(/\s+/).filter((word) => word.length > 0);
    if (words.length === 0) {
      output.push('');
      continue;
    }
    const tokens: string[] = [];
    for (const word of words) {
      if (tokens.length > 0 && CLOSING_PUNCTUATION.test(word)) {
        tokens[tokens.length - 1] = `${tokens[tokens.length - 1]}${word}`;
      } else {
        tokens.push(word);
      }
    }
    let current = '';
    for (const token of tokens) {
      if (current === '') {
        if (displayWidth(token) <= width) {
          current = token;
        } else {
          const parts = splitLongToken(token, width);
          const last = parts.pop();
          for (const part of parts) output.push(part);
          current = last ?? '';
        }
        continue;
      }
      const candidate = `${current} ${token}`;
      if (displayWidth(candidate) <= width) {
        current = candidate;
        continue;
      }
      output.push(current);
      if (displayWidth(token) <= width) {
        current = token;
      } else {
        const parts = splitLongToken(token, width);
        const last = parts.pop();
        for (const part of parts) output.push(part);
        current = last ?? '';
      }
    }
    if (current !== '') output.push(current);
  }
  return output.length > 0 ? output : [''];
}

export function moveToGraphemeBoundary(text: string, index: number, direction: -1 | 1): number {
  const clamped = Math.max(0, Math.min(text.length, index));
  if (direction === 1) {
    if (clamped >= text.length) return text.length;
    let offset = 0;
    for (const grapheme of splitGraphemes(text)) {
      const next = offset + grapheme.length;
      if (clamped < next) return next;
      offset = next;
    }
    return text.length;
  }
  if (clamped <= 0) return 0;
  let offset = 0;
  for (const grapheme of splitGraphemes(text)) {
    const next = offset + grapheme.length;
    if (next >= clamped) return offset;
    offset = next;
  }
  return 0;
}

export function previousGraphemeBoundary(text: string, index: number): number {
  return moveToGraphemeBoundary(text, index, -1);
}

export function nextGraphemeBoundary(text: string, index: number): number {
  return moveToGraphemeBoundary(text, index, 1);
}

export function graphemeAt(text: string, index: number): string {
  if (index < 0 || index >= text.length) return '';
  const end = nextGraphemeBoundary(text, index);
  return text.slice(index, end);
}
