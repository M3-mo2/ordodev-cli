/** Line-based viewport math for inline transcript mode (wrap, slice, resize). */

import type { TranscriptEntry } from '../core/types.js';
import {
  renderEntryLines,
  type EntryRenderOptions,
  type StyledLine,
} from './entryLines.js';
import type { Theme } from './theme.js';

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

export function resetViewportOnResize(
  scrollTop: number,
  totalLines: number,
  height: number,
): number {
  return clampLinesScrollTop(scrollTop, totalLines, height);
}
