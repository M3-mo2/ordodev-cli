/** Pure layout/viewport helpers: truncation, header fit, viewport slicing, resize math. */

import { displayModel } from '../core/modelLabel.js';
import type { TranscriptEntry } from '../core/types.js';
import { displayWidth, truncateDisplay, truncateMiddleDisplay, wrapText } from './width.js';

export function truncateEnd(text: string, width: number, ellipsis = '…'): string {
  return truncateDisplay(text, width, ellipsis);
}

export function truncateMiddle(text: string, width: number, ellipsis = '…'): string {
  return truncateMiddleDisplay(text, width, ellipsis);
}

export interface HeaderPartsInput {
  version: string;
  model: string;
  cwd: string;
  sessionId: string;
  balance: string;
  width: number;
  ascii?: boolean;
}

export interface HeaderParts {
  left: string;
  right: string;
}

export function buildHeaderParts(input: HeaderPartsInput): HeaderParts {
  const ellipsis = input.ascii ? '...' : '…';
  const shortSession = input.sessionId.slice(0, 8) || (input.ascii ? '-' : '—');
  const model = displayModel(input.model);
  const right = truncateEnd(input.balance, Math.max(1, Math.min(18, Math.floor(input.width * 0.35))), ellipsis);
  const narrow = input.width < 60;
  const pieces = [`OrdoDev ${input.version}`, model, shortSession];
  if (!narrow) pieces.splice(1, 0, truncateMiddle(input.cwd, Math.max(8, Math.floor(input.width * 0.28)), ellipsis));
  const maxLeft = Math.max(0, input.width - displayWidth(right) - 1);
  const sep = input.ascii ? ' | ' : ' · ';
  let left = pieces.join(sep);
  if (narrow) left = `OrdoDev ${input.version}${sep}${model}${sep}${shortSession}`;
  return { left: truncateEnd(left, maxLeft, ellipsis), right };
}

export function formatHeaderLine(input: HeaderPartsInput): string {
  const { left, right } = buildHeaderParts(input);
  const gap = Math.max(1, input.width - displayWidth(left) - displayWidth(right));
  return `${left}${' '.repeat(gap)}${right}`;
}

export interface ViewportEntry {
  id: string;
  height: number;
}

export interface ViewportSlice {
  start: number;
  end: number;
  /** Effective line offset from the top of the transcript. */
  scrollTop: number;
  maxScrollTop: number;
  follow: boolean;
  hiddenAbove: number;
  hiddenBelow: number;
  totalLines: number;
}

export interface ViewportOptions {
  height: number;
  scrollTop?: number;
  follow?: boolean;
}

/**
 * Slice transcript entries to a row budget. `follow` sticks to the bottom;
 * manual scrolling is clamped and snapped to entry boundaries.
 */
export function sliceViewport(
  entries: readonly ViewportEntry[],
  options: ViewportOptions,
): ViewportSlice {
  const height = Math.max(1, Math.floor(options.height));
  const heights = entries.map((entry) => Math.max(1, Math.ceil(entry.height)));
  const totalLines = heights.reduce((sum, value) => sum + value, 0);
  const maxScrollTop = Math.max(0, totalLines - height);
  const follow = options.follow !== false;
  const requested = follow ? maxScrollTop : clamp(options.scrollTop ?? 0, 0, maxScrollTop);
  if (entries.length === 0) {
    return {
      start: 0,
      end: 0,
      scrollTop: 0,
      maxScrollTop: 0,
      follow,
      hiddenAbove: 0,
      hiddenBelow: 0,
      totalLines: 0,
    };
  }

  let start = 0;
  let startLine = 0;
  let end = 0;

  if (follow) {
    end = entries.length;
    let used = 0;
    start = entries.length - 1;
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entryHeight = heights[index]!;
      if (used > 0 && used + entryHeight > height) break;
      used += entryHeight;
      start = index;
      if (used >= height) break;
    }
    startLine = heights.slice(0, start).reduce((sum, value) => sum + value, 0);
    return {
      start,
      end,
      scrollTop: maxScrollTop,
      maxScrollTop,
      follow,
      hiddenAbove: start,
      hiddenBelow: 0,
      totalLines,
    };
  }

  let cursor = 0;
  for (let index = 0; index < heights.length; index += 1) {
    const next = cursor + heights[index]!;
    if (next > requested) {
      start = index;
      startLine = cursor;
      break;
    }
    cursor = next;
    if (index === heights.length - 1) {
      start = index;
      startLine = cursor - heights[index]!;
    }
  }

  end = start;
  let used = 0;
  for (let index = start; index < heights.length; index += 1) {
    const entryHeight = heights[index]!;
    if (used > 0 && used + entryHeight > height) break;
    used += entryHeight;
    end = index + 1;
    if (used >= height) break;
  }
  if (end === start) end = Math.min(entries.length, start + 1);

  return {
    start,
    end,
    scrollTop: Math.min(startLine, maxScrollTop),
    maxScrollTop,
    follow,
    hiddenAbove: start,
    hiddenBelow: Math.max(0, entries.length - end),
    totalLines,
  };
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export interface LayoutInput {
  columns: number;
  rows: number;
  inputLines: number;
  overlayRows: number;
}

export interface LayoutResult {
  width: number;
  contentWidth: number;
  height: number;
  headerRows: number;
  viewportHeight: number;
  inputRows: number;
  statusRows: number;
  overlayRows: number;
}

export const MAX_INPUT_ROWS = 5;
export const HOME_VIEW_MAX_WIDTH = 68;
export const HEADER_ROWS = 1;
export const STATUS_ROWS = 2;
export const MAX_LIVE_ENTRY_LINES = 8;
export const MAX_LIVE_REGION_LINES = 10;
export const MAX_QUEUE_LINES = 3;

export function computeLayout(input: LayoutInput): LayoutResult {
  const width = Math.max(20, Math.floor(input.columns) || 80);
  const height = Math.max(6, Math.floor(input.rows) || 24);
  const inputRows = clamp(Math.ceil(input.inputLines) || 1, 1, MAX_INPUT_ROWS);
  const overlayRows = Math.max(0, Math.floor(input.overlayRows));
  const fixed = HEADER_ROWS + inputRows + STATUS_ROWS + overlayRows;
  const viewportHeight = Math.max(1, height - fixed);
  return {
    width,
    contentWidth: Math.max(16, width - 2),
    height,
    headerRows: HEADER_ROWS,
    viewportHeight,
    inputRows,
    statusRows: STATUS_ROWS,
    overlayRows,
  };
}

export interface FooterHintOptions {
  active?: boolean;
  awaitingApproval?: boolean;
  hasDraft?: boolean;
  ctrlCArmed?: boolean;
  transcript?: boolean;
  ascii?: boolean;
  detach?: boolean;
}

export function formatFooterHint(width: number, options: FooterHintOptions = {}): string {
  const sep = options.ascii ? ' | ' : ' · ';
  const detach = options.detach
    ? options.ascii
      ? ' | Ctrl+Q quit'
      : ' · Ctrl+Q quit'
    : '';
  if (options.ctrlCArmed) return options.detach ? 'Ctrl+C cancels · Ctrl+Q quits' : 'Ctrl+C cancels turn';
  if (options.transcript) {
    return options.ascii
      ? 'Up/Down scroll | PgUp/PgDn page | Home top | End latest | q close'
      : '↑/↓ scroll · PgUp/PgDn page · Home top · End latest · q close';
  }
  if (options.active) {
    if (options.hasDraft) {
      const base = options.ascii
        ? 'enter steer | tab hold in queue | esc to interrupt'
        : 'enter steer · tab hold in queue · esc to interrupt';
      return `${base}${detach}`;
    }
    const base = options.ascii ? 'esc to interrupt' : 'esc to interrupt';
    return `${base}${detach}`;
  }
  if (width < 60) return `? shortcuts${sep}/ cmds${detach || `${sep}^C cancel`}`;
  return `? for shortcuts${sep}/ commands${sep}Ctrl+T transcript${detach}`;
}

export function formatTranscriptHeader(): string {
  return '/ T R A N S C R I P T';
}

export function estimateEntryHeight(
  entry: TranscriptEntry,
  width: number,
  options: { expanded?: boolean; showReasoningSummary?: boolean } = {},
): number {
  const effectiveWidth = Math.max(10, width - 2);
  const lineCount = (text: string): number => {
    const lines = text.split('\n');
    let total = 0;
    for (const line of lines) {
      total += Math.max(1, wrapText(line, effectiveWidth).length);
    }
    return total;
  };
  switch (entry.kind) {
    case 'reasoning': {
      if (options.showReasoningSummary === false) return 1;
      if (!options.expanded) return 1;
      return 1 + Math.min(8, lineCount(entry.text));
    }
    case 'tool': {
      let height = 1;
      const result = entry.tool?.result;
      if (result) {
        const lines = result.split('\n');
        height += Math.min(options.expanded ? 20 : 4, lines.length);
      }
      if (entry.tool?.name === 'write_file' || entry.tool?.name === 'edit_file') {
        const args = entry.tool.arguments;
        if (args && typeof args === 'object' && !Array.isArray(args)) {
          const record = args as Record<string, unknown>;
          const content = typeof record.content === 'string' ? record.content : '';
          const oldString = typeof record.old_string === 'string' ? record.old_string : '';
          const newString = typeof record.new_string === 'string' ? record.new_string : '';
          const diffLines = content
            ? content.split('\n').length
            : oldString.split('\n').length + newString.split('\n').length;
          height += Math.min(options.expanded ? 30 : 8, Math.max(1, diffLines));
        }
      }
      return height;
    }
    case 'assistant':
      return lineCount(entry.text) + 1;
    default:
      return lineCount(entry.text) + 1;
  }
}
