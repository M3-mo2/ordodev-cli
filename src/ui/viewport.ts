/** Line-based viewport math for inline transcript mode (wrap, slice, resize). */

import type { TranscriptEntry } from '../core/types.js';
import {
  renderEntryLines,
  styledLineText,
  truncateStyledLine,
  type EntryRenderOptions,
  type StyledLine,
} from './entryLines.js';
import { roleColor, type Theme } from './theme.js';
import { displayWidth } from './width.js';

export interface LinesViewportOptions {
  height: number;
  scrollTop?: number;
  follow?: boolean;
}

export interface LinesViewportSlice {
  lines: StyledLine[];
  startLine: number;
  endLine: number;
  scrollTop: number;
  maxScrollTop: number;
  follow: boolean;
  hiddenAbove: number;
  hiddenBelow: number;
  totalLines: number;
}

export function clampLinesScrollTop(scrollTop: number, totalLines: number, height: number): number {
  const maxScrollTop = Math.max(0, totalLines - Math.max(1, Math.floor(height)));
  if (!Number.isFinite(scrollTop)) return 0;
  return Math.max(0, Math.min(maxScrollTop, Math.floor(scrollTop)));
}

export function sliceLines(lines: readonly StyledLine[], options: LinesViewportOptions): LinesViewportSlice {
  const height = Math.max(1, Math.floor(options.height));
  const totalLines = lines.length;
  const maxScrollTop = Math.max(0, totalLines - height);
  const follow = options.follow !== false;
  const scrollTop = follow
    ? maxScrollTop
    : clampLinesScrollTop(options.scrollTop ?? 0, totalLines, height);
  const endLine = Math.min(totalLines, scrollTop + height);
  return {
    lines: lines.slice(scrollTop, endLine),
    startLine: scrollTop,
    endLine,
    scrollTop,
    maxScrollTop,
    follow,
    hiddenAbove: scrollTop,
    hiddenBelow: Math.max(0, totalLines - endLine),
    totalLines,
  };
}

function flattenEntryLines(
  entries: readonly TranscriptEntry[],
  width: number,
  theme: Theme,
  options: EntryRenderOptions & { expandedIds?: ReadonlySet<string> } = {},
): StyledLine[] {
  const lines: StyledLine[] = [];
  entries.forEach((entry, index) => {
    if (index > 0) lines.push({ segments: [{ text: '' }] });
    const expanded = options.expanded === true || options.expandedIds?.has(entry.id) === true;
    lines.push(...renderEntryLines(entry, width, theme, { ...options, expanded }));
  });
  return lines;
}

export function buildTranscriptLines(
  entries: readonly TranscriptEntry[],
  width: number,
  theme: Theme,
  options: EntryRenderOptions & { expandedIds?: ReadonlySet<string> } = {},
): StyledLine[] {
  return flattenEntryLines(entries, width, theme, options);
}

export function buildTranscriptViewport(
  entries: readonly TranscriptEntry[],
  width: number,
  options: LinesViewportOptions & {
    theme: Theme;
    render?: EntryRenderOptions & { expandedIds?: ReadonlySet<string> };
  },
): LinesViewportSlice {
  const lines = buildTranscriptLines(entries, width, options.theme, options.render ?? {});
  return sliceLines(lines, options);
}

export function transcriptHeight(
  entries: readonly TranscriptEntry[],
  width: number,
  theme: Theme,
  options: EntryRenderOptions & { expandedIds?: ReadonlySet<string> } = {},
): number {
  return buildTranscriptLines(entries, width, theme, options).length;
}


/** Id-based transcript dedupe: keep first-seen order, latest content for repeated ids. */
export function dedupeTranscriptEntries(entries: readonly TranscriptEntry[]): TranscriptEntry[] {
  const indexById = new Map<string, number>();
  const out: TranscriptEntry[] = [];
  for (const entry of entries) {
    const existing = indexById.get(entry.id);
    if (existing === undefined) {
      indexById.set(entry.id, out.length);
      out.push(entry);
    } else {
      out[existing] = entry;
    }
  }
  return out;
}

export interface EntrySplit {
  finalized: TranscriptEntry[];
  live: TranscriptEntry | undefined;
}

export function splitFinalizedEntries(
  entries: readonly TranscriptEntry[],
  active: boolean,
): EntrySplit {
  if (!active || entries.length === 0) {
    return { finalized: [...entries], live: undefined };
  }
  return {
    finalized: entries.slice(0, -1),
    live: entries[entries.length - 1],
  };
}

function isInFlightTool(entry: TranscriptEntry): boolean {
  return (
    entry.kind === 'tool' &&
    (entry.tool?.status === 'running' || entry.tool?.status === 'awaiting_approval')
  );
}

/** Keep the active tail plus every trailing in-flight tool entry live simultaneously. */
export function splitLiveTail(
  entries: readonly TranscriptEntry[],
  active: boolean,
): { finalized: TranscriptEntry[]; live: TranscriptEntry[] } {
  if (!active || entries.length === 0) {
    return { finalized: [...entries], live: [] };
  }
  const live: TranscriptEntry[] = [];
  let index = entries.length - 1;
  live.unshift(entries[index]!);
  index -= 1;
  while (index >= 0 && isInFlightTool(entries[index]!)) {
    live.unshift(entries[index]!);
    index -= 1;
  }
  return { finalized: entries.slice(0, index + 1), live };
}

export function resetViewportOnResize(
  scrollTop: number,
  totalLines: number,
  height: number,
): number {
  return clampLinesScrollTop(scrollTop, totalLines, height);
}

export function scrollbarChars(
  totalLines: number,
  height: number,
  scrollTop: number,
  ascii = false,
): string[] {
  const rows = Math.max(1, Math.floor(height));
  if (totalLines <= rows) return Array.from({ length: rows }, () => ' ');
  const thumbSize = Math.max(1, Math.round((rows / totalLines) * rows));
  const maxScroll = Math.max(1, totalLines - rows);
  const position = Math.round((Math.max(0, Math.min(maxScroll, scrollTop)) / maxScroll) * (rows - thumbSize));
  const thumb = ascii ? '#' : '█';
  const track = ascii ? '|' : '│';
  return Array.from({ length: rows }, (_, index) =>
    index >= position && index < position + thumbSize ? thumb : track,
  );
}

export function appendScrollbar(
  lines: readonly StyledLine[],
  info: { totalLines: number; scrollTop: number },
  height: number,
  width: number,
  theme: Theme,
): StyledLine[] {
  const rows = Math.max(1, Math.floor(height));
  const chars = scrollbarChars(info.totalLines, rows, info.scrollTop, theme.ascii);
  const available = Math.max(1, width - 2);
  return lines.slice(0, rows).map((line, index) => {
    const truncated = truncateStyledLine(line, available, theme.glyphs.ellipsis);
    const used = displayWidth(styledLineText(truncated));
    const pad = ' '.repeat(Math.max(0, available - used));
    const bar = chars[index] ?? ' ';
    const barColor = bar === ' ' ? undefined : roleColor(theme, 'muted');
    return {
      segments: [
        ...truncated.segments,
        { text: `${pad} `, dim: true },
        { text: bar, color: barColor, dim: true },
      ],
    };
  });
}
