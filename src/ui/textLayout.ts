/** Terminal-aware text layout: styled grapheme clusters -> library bidi -> cluster reorder -> wrap -> align. */

import { resolveBidi, shapeArabic } from '@bidiscope/core';
import { traceEnd, traceStart } from '../system/perfTrace.js';
import { displayWidth, graphemeWidth, splitGraphemes } from './width.js';

export type TextDirection = 'ltr' | 'rtl';
export type ParagraphAlign = 'left' | 'right' | 'center' | 'none';

export interface TextStyle {
  color?: string;
  href?: string;
  bg?: string;
  dim?: boolean;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  inverse?: boolean;
  strike?: boolean;
}

export interface StyledGrapheme {
  text: string;
  width: number;
  style: TextStyle;
}

export interface ParagraphLayoutOptions {
  direction?: 'auto' | 'ltr' | 'rtl';
  forceLtr?: boolean;
  align?: 'auto' | ParagraphAlign;
  alignRtl?: boolean;
  codeContext?: boolean;
  softwareBidi?: boolean;
  shaping?: boolean;
  continuationIndent?: number;
}

export interface ParagraphLayout {
  lines: StyledGrapheme[][];
  direction: TextDirection;
  align: 'left' | 'right' | 'center';
}

export interface TextRenderPolicy {
  softwareBidi: boolean;
  shaping: boolean;
  reason: string;
}

export interface BidiReorderResult {
  order: number[];
  levels: number[];
  mirrored: Map<number, string>;
  direction: 'ltr' | 'rtl' | 'neutral';
  changed: boolean;
}

export const LRM = '\u200E';
export const RLM = '\u200F';
export const LRI = '\u2066';
export const RLI = '\u2067';
export const PDI = '\u2069';

const BIDI_MARKS = /[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const RTL_CHAR = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/u;

export function stripBidiMarks(text: string): string {
  if (text.length === 0) return text;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0xfeff || (code >= 0x200e && code <= 0x2069)) {
      return text.replace(BIDI_MARKS, '');
    }
  }
  return text;
}

export function hasRtl(text: string): boolean {
  return RTL_CHAR.test(text);
}

function isStrongRtlCodePoint(cp: number): boolean {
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

function isStrongLtrCodePoint(cp: number): boolean {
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

const ASCII_TEXT = /^[\x00-\x7f]*$/;
const ASCII_LETTER = /[A-Za-z]/;

export function getParagraphDirection(text: string): 'ltr' | 'rtl' | 'neutral' {
  if (ASCII_TEXT.test(text)) return ASCII_LETTER.test(text) ? 'ltr' : 'neutral';
  for (const grapheme of splitGraphemes(text)) {
    for (const ch of Array.from(grapheme)) {
      const cp = ch.codePointAt(0) ?? 0;
      if (isStrongRtlCodePoint(cp)) return 'rtl';
      if (isStrongLtrCodePoint(cp)) return 'ltr';
    }
  }
  return 'neutral';
}

export function resolveParagraphDirection(
  text: string,
  options: { direction?: 'auto' | 'ltr' | 'rtl'; forceLtr?: boolean } = {},
): 'ltr' | 'rtl' | 'neutral' {
  if (options.forceLtr) return 'ltr';
  if (options.direction === 'ltr' || options.direction === 'rtl') return options.direction;
  return getParagraphDirection(stripBidiMarks(text));
}

export function isRtlParagraph(
  text: string,
  options: { direction?: 'auto' | 'ltr' | 'rtl'; forceLtr?: boolean } = {},
): boolean {
  return resolveParagraphDirection(text, options) === 'rtl';
}

const MIRROR_MAP: Record<string, string> = {
  '(': ')',
  ')': '(',
  '[': ']',
  ']': '[',
  '{': '}',
  '}': '{',
  '<': '>',
  '>': '<',
  '«': '»',
  '»': '«',
  '⟨': '⟩',
  '⟩': '⟨',
  '（': '）',
  '）': '（',
  '［': '］',
  '］': '［',
  '｛': '｝',
  '｝': '｛',
};

export function mirrorCharacter(ch: string): string | undefined {
  return MIRROR_MAP[ch];
}

function mirrorText(text: string): string {
  let result = '';
  let changed = false;
  for (const ch of Array.from(text)) {
    const mirror = MIRROR_MAP[ch];
    if (mirror !== undefined) {
      result += mirror;
      changed = true;
    } else {
      result += ch;
    }
  }
  return changed ? result : text;
}

function nativeShapingTerminal(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): boolean {
  if (env.WT_SESSION) return true;
  const program = (env.TERM_PROGRAM ?? '').toLowerCase();
  if (program === 'vscode') return true;
  if (program === 'apple_terminal' || program === 'iterm.app' || program === 'iterm2') return true;
  if (program === 'wezterm' || program === 'ghostty' || program === 'kitty') return true;
  const term = (env.TERM ?? '').toLowerCase();
  if (term.includes('iterm') || term.includes('apple')) return true;
  if (term.includes('xterm-kitty') || term.includes('alacritty') || term.includes('wezterm')) return true;
  if (term === 'dumb') return false;
  if (platform === 'win32') return false;
  return false;
}

function nativeBidiTerminal(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): boolean {
  if (platform === 'win32') return false;
  if (env.WT_SESSION) return false;
  const program = (env.TERM_PROGRAM ?? '').toLowerCase();
  if (program === 'vscode') return false;
  if (program === 'apple_terminal' || program === 'iterm.app' || program === 'iterm2') return true;
  const term = (env.TERM ?? '').toLowerCase();
  if (term.includes('iterm') || term.includes('apple')) return true;
  return false;
}

function hasRtlLocale(env: NodeJS.ProcessEnv): boolean {
  const locale = `${env.LC_ALL ?? ''} ${env.LC_CTYPE ?? ''} ${env.LANG ?? ''}`.toLowerCase();
  return /(^|[\s_.@-])(ar|he|iw|fa|ur|ps|sd|yi)([\s_.@-]|$)/.test(locale);
}

const policyCache = new Map<string, TextRenderPolicy>();

export function resolveTextRenderPolicy(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): TextRenderPolicy {
  const cacheKey = `${platform}\u0000${env.ORDODEV_BIDI ?? ''}\u0000${env.ORDODEV_SHAPING ?? ''}\u0000${env.WT_SESSION ?? ''}\u0000${env.TERM_PROGRAM ?? ''}\u0000${env.TERM ?? ''}\u0000${env.LC_ALL ?? ''}\u0000${env.LC_CTYPE ?? ''}\u0000${env.LANG ?? ''}`;
  const cached = policyCache.get(cacheKey);
  if (cached) return cached;
  const bidiOverride = (env.ORDODEV_BIDI ?? 'auto').toLowerCase();
  const shapingOverride = (env.ORDODEV_SHAPING ?? 'auto').toLowerCase();

  let softwareBidi: boolean;
  let reason: string;
  if (bidiOverride === 'on') {
    softwareBidi = true;
    reason = 'ORDODEV_BIDI=on';
  } else if (bidiOverride === 'off') {
    softwareBidi = false;
    reason = 'ORDODEV_BIDI=off';
  } else if (platform === 'win32') {
    softwareBidi = true;
    reason = 'win32';
  } else if (env.WT_SESSION) {
    softwareBidi = true;
    reason = 'WT_SESSION';
  } else if ((env.TERM_PROGRAM ?? '').toLowerCase() === 'vscode') {
    softwareBidi = true;
    reason = 'TERM_PROGRAM=vscode';
  } else if (nativeBidiTerminal(env, platform)) {
    softwareBidi = false;
    reason = 'native-bidi-terminal';
  } else if (hasRtlLocale(env)) {
    softwareBidi = true;
    reason = 'rtl-locale';
  } else {
    softwareBidi = true;
    reason = 'default-terminal';
  }

  let shaping: boolean;
  if (shapingOverride === 'on') {
    shaping = true;
  } else if (shapingOverride === 'off') {
    shaping = false;
  } else if (!softwareBidi) {
    shaping = false;
  } else if (nativeShapingTerminal(env, platform)) {
    shaping = false;
  } else if (env.TERM === 'dumb') {
    shaping = true;
  } else if (platform === 'win32' && !env.WT_SESSION && !env.TERM_PROGRAM) {
    shaping = true;
  } else {
    shaping = false;
  }

  const policy = { softwareBidi, shaping, reason };
  if (policyCache.size >= 32) policyCache.clear();
  policyCache.set(cacheKey, policy);
  return policy;
}

function baseDirectionOption(options: ParagraphLayoutOptions): 'auto' | 'ltr' | 'rtl' {
  if (options.forceLtr) return 'ltr';
  if (options.direction === 'ltr' || options.direction === 'rtl') return options.direction;
  return 'auto';
}

function isLamAlefLigature(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return cp >= 0xfef5 && cp <= 0xfefc;
}

function isLam(ch: string): boolean {
  return ch === '\u0644';
}

function isAlef(ch: string): boolean {
  return ch === '\u0627' || ch === '\u0623' || ch === '\u0625' || ch === '\u0622';
}

function shapeClusters(clusters: StyledGrapheme[]): StyledGrapheme[] {
  const plain = clusters.map((cluster) => cluster.text).join('');
  if (!plain || !hasRtl(plain)) return clusters;
  const shaped = shapeArabic(plain);
  if (shaped === plain) return clusters;
  const shapedCps = Array.from(shaped);
  const result: StyledGrapheme[] = [];
  let shapedIndex = 0;
  for (let index = 0; index < clusters.length; index += 1) {
    const cluster = clusters[index]!;
    const original = Array.from(cluster.text);
    const next = clusters[index + 1];
    if (
      original.length === 1 &&
      isLam(original[0]!) &&
      next &&
      isAlef(Array.from(next.text)[0] ?? '') &&
      shapedIndex < shapedCps.length &&
      isLamAlefLigature(shapedCps[shapedIndex]!)
    ) {
      const text = shapedCps[shapedIndex]!;
      result.push({ ...cluster, text, width: graphemeWidth(text) });
      shapedIndex += 1;
      index += 1;
      continue;
    }
    const take = original.length;
    if (shapedIndex + take > shapedCps.length) {
      return clusters.map((item) => {
        const text = shapeArabic(item.text);
        return { ...item, text, width: graphemeWidth(text) };
      });
    }
    const text = shapedCps.slice(shapedIndex, shapedIndex + take).join('');
    shapedIndex += take;
    result.push({ ...cluster, text, width: graphemeWidth(text) });
  }
  if (shapedIndex !== shapedCps.length) {
    return clusters.map((item) => {
      const text = shapeArabic(item.text);
      return { ...item, text, width: graphemeWidth(text) };
    });
  }
  return result;
}

interface LeveledCluster extends StyledGrapheme {
  level: number;
}

function resolveClusterLevels(
  clusters: readonly StyledGrapheme[],
  baseDirection: 'auto' | 'ltr' | 'rtl',
  codeContext: boolean,
): { levels: number[]; direction: TextDirection } {
  const plain = clusters.map((cluster) => cluster.text).join('');
  if (plain === '') return { levels: clusters.map(() => 0), direction: baseDirection === 'rtl' ? 'rtl' : 'ltr' };
  if (baseDirection !== 'rtl' && ASCII_TEXT.test(plain)) {
    return { levels: clusters.map(() => 0), direction: 'ltr' };
  }
  const result = resolveBidi(plain, {
    baseDirection,
    codeContext,
    shaping: false,
    preserveAnsi: false,
  });
  const levels: number[] = [];
  let offset = 0;
  for (const cluster of clusters) {
    const cpCount = Array.from(cluster.text).length;
    let level = result.levels[offset] ?? 0;
    for (let index = 1; index < cpCount; index += 1) {
      level = Math.max(level, result.levels[offset + index] ?? level);
    }
    levels.push(level);
    offset += cpCount;
  }
  const direction = result.paragraphDirection === 'rtl' ? 'rtl' : 'ltr';
  for (let index = 0; index < clusters.length; index += 1) {
    const cluster = clusters[index]!;
    if (cluster.text !== '@') continue;
    const next = clusters[index + 1]?.text ?? '';
    if (!/^[A-Za-z0-9_./\\-]/.test(next)) continue;
    levels[index] = direction === 'rtl' ? 2 : 0;
  }
  return { levels, direction };
}

function reorderIndices(levels: readonly number[], identity: boolean): number[] {
  const count = levels.length;
  const order = Array.from({ length: count }, (_, index) => index);
  if (identity || count === 0) return order;
  let maxLevel = 0;
  let minOdd = Number.POSITIVE_INFINITY;
  for (const level of levels) {
    maxLevel = Math.max(maxLevel, level);
    if (level % 2 === 1) minOdd = Math.min(minOdd, level);
  }
  if (!Number.isFinite(minOdd)) return order;
  for (let level = maxLevel; level >= minOdd; level -= 1) {
    let start = 0;
    while (start < count) {
      if (levels[order[start]!]! < level) {
        start += 1;
        continue;
      }
      let end = start;
      while (end + 1 < count && levels[order[end + 1]!]! >= level) end += 1;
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
      }
      start = end + 1;
    }
  }
  return order;
}

function lineFromClusters(
  clusters: LeveledCluster[],
  softwareBidi: boolean,
): StyledGrapheme[] {
  const levels = clusters.map((cluster) => cluster.level);
  const order = reorderIndices(levels, !softwareBidi);
  const visual: StyledGrapheme[] = [];
  for (const index of order) {
    const cluster = clusters[index]!;
    let text = cluster.text;
    if (softwareBidi && cluster.level % 2 === 1) text = mirrorText(text);
    visual.push({ text, width: cluster.width, style: cluster.style });
  }
  return visual;
}

function wrapLogicalClusters(
  clusters: readonly LeveledCluster[],
  width: number,
  indent: number,
): LeveledCluster[][] {
  const limit = Math.max(1, Math.floor(width));
  if (clusters.length === 0) return [[]];
  const lines: LeveledCluster[][] = [];
  let current: LeveledCluster[] = [];
  let currentWidth = 0;
  let lineIndex = 0;
  const capacity = () => Math.max(1, limit - (lineIndex > 0 ? Math.max(0, Math.floor(indent)) : 0));
  let pending = 0;
  let guard = 0;
  while (pending < clusters.length) {
    guard += 1;
    if (guard > clusters.length * 8 + 32) break;
    const cluster = clusters[pending]!;
    const clusterWidth = cluster.width;
    if (current.length === 0 || currentWidth + clusterWidth <= capacity()) {
      if (current.length === 0 && cluster.text === ' ' && lines.length > 0 && lineIndex > 0) {
        pending += 1;
        continue;
      }
      current.push(cluster);
      currentWidth += clusterWidth;
      pending += 1;
      continue;
    }
    let spaceIndex = -1;
    for (let index = current.length - 1; index >= 0; index -= 1) {
      if (current[index]!.text === ' ') {
        spaceIndex = index;
        break;
      }
    }
    if (spaceIndex > 0) {
      const head = current.slice(0, spaceIndex);
      const tail = current.slice(spaceIndex + 1);
      lines.push(head);
      current = tail;
      currentWidth = tail.reduce((sum, item) => sum + item.width, 0);
      lineIndex += 1;
      continue;
    }
    lines.push(current);
    current = [];
    currentWidth = 0;
    lineIndex += 1;
  }
  if (current.length > 0) lines.push(current);
  return lines.length > 0 ? lines : [[]];
}

function alignLine(
  clusters: StyledGrapheme[],
  width: number,
  align: 'left' | 'right' | 'center' | 'none',
): StyledGrapheme[] {
  if (align === 'none') return clusters;
  const limit = Math.max(1, Math.floor(width));
  const used = clusters.reduce((sum, cluster) => sum + cluster.width, 0);
  const missing = Math.max(0, limit - used);
  if (missing === 0) return clusters;
  const space = (count: number): StyledGrapheme[] => {
    if (count <= 0) return [];
    return [{ text: ' '.repeat(count), width: count, style: {} }];
  };
  if (align === 'right') return [...space(missing), ...clusters];
  if (align === 'center') {
    const left = Math.floor(missing / 2);
    const right = missing - left;
    return [...space(left), ...clusters, ...space(right)];
  }
  return clusters;
}

export function layoutParagraph(
  styledGraphemes: readonly StyledGrapheme[],
  width: number,
  options: ParagraphLayoutOptions = {},
): ParagraphLayout {
  const trace = traceStart();
  const policy = resolveTextRenderPolicy();
  const softwareBidi = options.softwareBidi ?? policy.softwareBidi;
  const shaping = options.shaping ?? policy.shaping;
  const baseDirection = baseDirectionOption(options);
  const codeContext = options.codeContext ?? true;

  let clusters: StyledGrapheme[] = [];
  for (const grapheme of styledGraphemes) {
    const text = stripBidiMarks(grapheme.text);
    if (text === '') continue;
    if (text === grapheme.text && grapheme.width > 0) {
      clusters.push(grapheme);
      continue;
    }
    clusters.push({
      text,
      width: grapheme.width > 0 ? grapheme.width : graphemeWidth(text),
      style: grapheme.style,
    });
  }
  if (shaping) clusters = shapeClusters(clusters);

  if (clusters.length === 0) {
    const direction: TextDirection = baseDirection === 'rtl' ? 'rtl' : 'ltr';
    return { lines: [[]], direction, align: direction === 'rtl' ? 'right' : 'left' };
  }

  const { levels, direction } = resolveClusterLevels(clusters, baseDirection, codeContext);
  const leveled: LeveledCluster[] = clusters.map((cluster, index) => ({
    ...cluster,
    level: levels[index] ?? 0,
  }));

  const indent = options.continuationIndent ?? 0;
  const wrapped = wrapLogicalClusters(leveled, width, indent);
  const baseLevel = direction === 'rtl' ? 1 : 0;
  const lines: StyledGrapheme[][] = [];
  for (let lineIndex = 0; lineIndex < wrapped.length; lineIndex += 1) {
    let lineClusters = wrapped[lineIndex]!;
    if (lineIndex > 0 && indent > 0) {
      const spaces: LeveledCluster[] = Array.from({ length: Math.max(0, Math.floor(indent)) }, () => ({
        text: ' ',
        width: 1,
        style: {},
        level: baseLevel,
      }));
      lineClusters = softwareBidi
        ? [...spaces, ...lineClusters]
        : direction === 'rtl'
          ? [...lineClusters, ...spaces]
          : [...spaces, ...lineClusters];
    }
    lines.push(lineFromClusters(lineClusters, softwareBidi));
  }

  const requestedAlign = options.align ?? 'auto';
  const align: 'left' | 'right' | 'center' =
    requestedAlign === 'auto' || requestedAlign === undefined
      ? direction === 'rtl'
        ? 'right'
        : 'left'
      : requestedAlign === 'none'
        ? direction === 'rtl'
          ? 'right'
          : 'left'
        : requestedAlign;
  const effectiveAlign = requestedAlign === 'none' ? 'none' : align;
  const aligned = lines.map((line) => alignLine(line, width, effectiveAlign));
  traceEnd(trace, 'text.layoutParagraph', {
    width,
    direction,
    lines: aligned.length,
    clusters: styledGraphemes.length,
  });
  return { lines: aligned, direction, align };
}

export function reorderAtomicTexts(
  texts: readonly string[],
  options: {
    direction?: 'auto' | 'ltr' | 'rtl';
    forceLtr?: boolean;
    codeContext?: boolean;
    softwareBidi?: boolean;
  } = {},
): BidiReorderResult {
  const count = texts.length;
  const identity = Array.from({ length: count }, (_, index) => index);
  if (count === 0) return { order: identity, levels: [], mirrored: new Map(), direction: 'neutral', changed: false };
  const policy = resolveTextRenderPolicy();
  const softwareBidi = options.softwareBidi ?? policy.softwareBidi;
  const baseDirection = options.forceLtr
    ? 'ltr'
    : options.direction === 'ltr' || options.direction === 'rtl'
      ? options.direction
      : 'auto';
  const plain = texts.join('');
  const result = resolveBidi(plain, {
    baseDirection,
    codeContext: options.codeContext ?? true,
    shaping: false,
    preserveAnsi: false,
  });
  const levels: number[] = [];
  let offset = 0;
  for (const text of texts) {
    const cpCount = Array.from(text).length;
    let level = result.levels[offset] ?? 0;
    for (let index = 1; index < cpCount; index += 1) {
      level = Math.max(level, result.levels[offset + index] ?? level);
    }
    levels.push(level);
    offset += cpCount;
  }
  const directionForMention: 'ltr' | 'rtl' =
    result.paragraphDirection === 'rtl' ? 'rtl' : 'ltr';
  for (let index = 0; index < count; index += 1) {
    if (texts[index] !== '@') continue;
    const next = texts[index + 1] ?? '';
    if (!/^[A-Za-z0-9_./\\-]/.test(next)) continue;
    levels[index] = directionForMention === 'rtl' ? 2 : 0;
  }
  const order = reorderIndices(levels, !softwareBidi);
  const mirrored = new Map<number, string>();
  if (softwareBidi) {
    for (let index = 0; index < count; index += 1) {
      if (levels[index]! % 2 !== 1) continue;
      const mirroredText = mirrorText(texts[index]!);
      if (mirroredText !== texts[index]) mirrored.set(index, mirroredText);
    }
  }
  let changed = mirrored.size > 0;
  for (let index = 0; index < order.length; index += 1) {
    if (order[index] !== index) changed = true;
  }
  const direction: 'ltr' | 'rtl' | 'neutral' =
    result.paragraphDirection === 'rtl' ? 'rtl' : 'ltr';
  return { order, levels, mirrored, direction, changed };
}

export function layoutText(
  text: string,
  width: number,
  options: ParagraphLayoutOptions & { style?: TextStyle } = {},
): ParagraphLayout {
  const style = options.style ?? {};
  const clusters: StyledGrapheme[] = splitGraphemes(stripBidiMarks(text)).map((grapheme) => ({
    text: grapheme,
    width: graphemeWidth(grapheme),
    style,
  }));
  return layoutParagraph(clusters, width, options);
}

export function layoutParagraphsText(
  text: string,
  width: number,
  options: ParagraphLayoutOptions & { style?: TextStyle } = {},
): StyledGrapheme[][] {
  const style = options.style ?? {};
  const normalized = text.replace(/\r\n?/g, '\n');
  const logicalLines = normalized.split('\n');
  const paragraphText = logicalLines.join('\n');
  const resolvedDirection = resolveParagraphDirection(paragraphText, options);
  const directionOption: 'ltr' | 'rtl' | 'auto' =
    options.forceLtr || options.direction === 'ltr'
      ? 'ltr'
      : options.direction === 'rtl' || resolvedDirection === 'rtl'
        ? 'rtl'
        : resolvedDirection === 'ltr'
          ? 'ltr'
          : 'auto';
  const lines: StyledGrapheme[][] = [];
  for (const logicalLine of logicalLines) {
    const clusters: StyledGrapheme[] = splitGraphemes(stripBidiMarks(logicalLine)).map((grapheme) => ({
      text: grapheme,
      width: graphemeWidth(grapheme),
      style,
    }));
    const layout = layoutParagraph(clusters, width, {
      ...options,
      direction: directionOption,
    });
    lines.push(...layout.lines);
  }
  return lines;
}

export function reorderText(
  text: string,
  options: {
    direction?: 'auto' | 'ltr' | 'rtl';
    forceLtr?: boolean;
    codeContext?: boolean;
    shaping?: boolean;
    softwareBidi?: boolean;
  } = {},
): string {
  const clean = stripBidiMarks(text);
  if (!clean) return '';
  const policy = resolveTextRenderPolicy();
  const softwareBidi = options.softwareBidi ?? true;
  const shaping = options.shaping ?? policy.shaping;
  const baseDirection = options.forceLtr
    ? 'ltr'
    : options.direction === 'ltr' || options.direction === 'rtl'
      ? options.direction
      : resolveParagraphDirection(clean) === 'rtl'
        ? 'rtl'
        : 'ltr';
  const lines = clean.split('\n');
  return lines
    .map((line) => {
      let clusters: StyledGrapheme[] = splitGraphemes(line).map((grapheme) => ({
        text: grapheme,
        width: graphemeWidth(grapheme),
        style: {},
      }));
      if (shaping) clusters = shapeClusters(clusters);
      if (clusters.length === 0) return '';
      const { levels } = resolveClusterLevels(clusters, baseDirection, options.codeContext ?? true);
      const leveled: LeveledCluster[] = clusters.map((cluster, index) => ({
        ...cluster,
        level: levels[index] ?? 0,
      }));
      return lineFromClusters(leveled, softwareBidi)
        .map((cluster) => cluster.text)
        .join('');
    })
    .join('\n');
}

export function paragraphTextFromGraphemes(line: readonly StyledGrapheme[]): string {
  return line.map((grapheme) => grapheme.text).join('');
}

export function graphemeDisplayWidth(line: readonly StyledGrapheme[]): number {
  return line.reduce((sum, grapheme) => sum + grapheme.width, 0);
}

export function segmentWidth(text: string): number {
  return displayWidth(text);
}

export interface StyledRun {
  text: string;
  style?: TextStyle;
}

const styledRunsCache = new Map<string, ParagraphLayout>();

function styleCacheKey(style: TextStyle | undefined): string {
  if (!style) return '';
  return [
    style.color ?? '',
    style.href ?? '',
    style.bg ?? '',
    style.dim ? 1 : 0,
    style.bold ? 1 : 0,
    style.italic ? 1 : 0,
    style.underline ? 1 : 0,
    style.strikethrough ? 1 : 0,
    style.inverse ? 1 : 0,
    style.strike ? 1 : 0,
  ].join(',');
}

function styledRunsKey(runs: readonly StyledRun[], width: number, options: ParagraphLayoutOptions): string {
  const policy = resolveTextRenderPolicy();
  const parts = [
    `${width}`,
    options.forceLtr ? '1' : '0',
    options.direction ?? '',
    options.align ?? '',
    options.codeContext === undefined ? '' : options.codeContext ? '1' : '0',
    options.softwareBidi === undefined ? '' : options.softwareBidi ? '1' : '0',
    options.shaping === undefined ? '' : options.shaping ? '1' : '0',
    `${options.continuationIndent ?? 0}`,
    `${policy.softwareBidi ? 1 : 0}${policy.shaping ? 1 : 0}`,
  ];
  for (const run of runs) {
    parts.push(run.text);
    parts.push(styleCacheKey(run.style));
  }
  return parts.join('\u0000');
}

export function layoutStyledRuns(
  runs: readonly StyledRun[],
  width: number,
  options: ParagraphLayoutOptions = {},
): ParagraphLayout {
  const cacheKey = styledRunsKey(runs, width, options);
  const cached = styledRunsCache.get(cacheKey);
  if (cached) return cached;
  const trace = traceStart();
  const logicalLines: StyledGrapheme[][] = [[]];
  for (const run of runs) {
    const clean = stripBidiMarks(run.text);
    const style = run.style ?? {};
    const parts = clean.split('\n');
    parts.forEach((part, index) => {
      if (index > 0) logicalLines.push([]);
      for (const grapheme of splitGraphemes(part)) {
        logicalLines[logicalLines.length - 1]!.push({
          text: grapheme,
          width: graphemeWidth(grapheme),
          style,
        });
      }
    });
  }
  const allText = logicalLines.map((line) => line.map((g) => g.text).join('')).join('\n');
  const base = baseDirectionOption(options);
  let resolvedDirection: 'auto' | 'ltr' | 'rtl' = base;
  if (base === 'auto') {
    const detected = resolveParagraphDirection(allText);
    resolvedDirection = detected === 'rtl' ? 'rtl' : detected === 'ltr' ? 'ltr' : 'auto';
  }
  const lines: StyledGrapheme[][] = [];
  let direction: TextDirection = resolvedDirection === 'rtl' ? 'rtl' : 'ltr';
  let align: 'left' | 'right' | 'center' = direction === 'rtl' ? 'right' : 'left';
  for (const logicalLine of logicalLines) {
    const layout = layoutParagraph(logicalLine, width, {
      ...options,
      direction: resolvedDirection,
    });
    lines.push(...layout.lines);
    direction = layout.direction;
    align = layout.align;
  }
  if (lines.length === 0) lines.push([]);
  traceEnd(trace, 'text.layoutStyledRuns', {
    width,
    runs: runs.length,
    chars: runs.reduce((sum, run) => sum + run.text.length, 0),
    lines: lines.length,
    direction,
  });
  const result = { lines, direction, align };
  if (styledRunsCache.size >= 64) styledRunsCache.clear();
  styledRunsCache.set(cacheKey, result);
  return result;
}
