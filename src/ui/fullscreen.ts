/** Full-screen alternate-buffer renderer: frame scheduler, diff painter, reflow cache and pure screen builder. */

import { displayModel } from '../core/modelLabel.js';
import type { AgentState, ApprovalDecision, ApprovalRequest, SessionSummary, TranscriptEntry } from '../core/types.js';
import { formatBannerLines } from './banner.js';
import { layoutComposer, type ComposerCell, type ComposerRow } from './composer.js';
import {
  renderEntryLines,
  renderTodoPanelLines,
  styledLineText,
  type EntryRenderOptions,
  type StyledLine,
  type StyledSegment,
} from './entryLines.js';
import {
  APPROVAL_OPTIONS,
  APPROVAL_OPTION_SHORTCUTS,
  approvalOptionLabel,
  approvalOptionStyle,
} from './components/ApprovalPanel.js';
import { formatSessionAge, MAX_PICKER_ROWS, sessionPickerOverlayRows } from './components/SessionPicker.js';
import { MAX_MENTION_ROWS, mentionCandidateLabel, mentionOverlayRows } from './components/MentionPopup.js';
import { CONFIRM_LOGOUT_ROWS, type BackgroundStatus } from './components/StatusBar.js';
import { COMPOSER_PLACEHOLDER } from './components/InputBox.js';
import { HOME_VIEW_MAX_WIDTH, formatFooterHint, formatHeaderLine, truncateEnd, clamp } from './layout.js';
import type { MentionCandidate } from './mentions.js';
import { commandUsage, matchCommands } from '../cli/slashCommands.js';
import { paletteOverlayRows, paletteRowStyle, MAX_PALETTE_ROWS } from './commandPalette.js';
import { MAX_INPUT_ROWS } from './layout.js';
import type { InputState } from './inputModel.js';
import type { QueueState } from './queue.js';
import { queuePreviewLines, steeringPreviewLines } from './queue.js';
import type { TranscriptState } from './transcript.js';
import { layoutStyledRuns } from './textLayout.js';
import { toolDisplayLabel } from './toolFormat.js';
import {
  activityFrame,
  formatActivityLine,
  formatBalance,
  formatContextBar,
  formatUsageSummary,
  shortenCwd,
  contextPercentUsed,
} from './spinner.js';
import {
  colorName,
  roleColor,
  roleHex,
  selectionColors,
  type Theme,
  type ThemeRoles,
} from './theme.js';
import { ansiColorCode } from './gradient.js';
import { displayWidth, graphemeWidth, splitGraphemes, truncateDisplay } from './width.js';

export const ENTER_ALT_SCREEN = '\x1b[?1049h';
export const EXIT_ALT_SCREEN = '\x1b[?1049l';
export const HIDE_CURSOR = '\x1b[?25l';
export const SHOW_CURSOR = '\x1b[?25h';
export const SYNC_UPDATE_BEGIN = '\x1b[?2026h';
export const SYNC_UPDATE_END = '\x1b[?2026l';
export const CLEAR_SCREEN = '\x1b[2J\x1b[H';
export const CLEAR_SCREEN_AND_SCROLLBACK = '\x1b[2J\x1b[3J\x1b[H';
export const DISABLE_AUTOWRAP = '\x1b[?7l';
export const ENABLE_AUTOWRAP = '\x1b[?7h';

export const DEFAULT_FPS = 60;

export function resolveFrameIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.ORDODEV_FPS;
  const fps = raw === undefined ? DEFAULT_FPS : Number.parseFloat(raw);
  if (!Number.isFinite(fps) || fps <= 0) return 1000 / DEFAULT_FPS;
  return 1000 / Math.max(1, Math.min(144, fps));
}

export interface FrameClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(handle: ReturnType<typeof setTimeout>): void;
}

const systemFrameClock: FrameClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    (handle as unknown as { unref?: () => void }).unref?.();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle),
};

/**
 * Leading-edge frame coalescer: the first request paints in the same tick, later
 * requests within the frame window are collapsed into a single trailing paint.
 */
export class FrameScheduler {
  private lastPaint = Number.NEGATIVE_INFINITY;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending = false;
  paints = 0;

  constructor(
    private readonly paint: () => void,
    private readonly minFrameMs: number = resolveFrameIntervalMs(),
    private readonly clock: FrameClock = systemFrameClock,
  ) {}

  request(): boolean {
    const now = this.clock.now();
    const elapsed = now - this.lastPaint;
    if (elapsed >= this.minFrameMs) {
      this.clearTimer();
      this.pending = false;
      this.doPaint(now);
      return true;
    }
    this.pending = true;
    if (this.timer === null) {
      const delay = Math.max(0, this.minFrameMs - elapsed);
      this.timer = this.clock.setTimeout(() => {
        this.timer = null;
        if (!this.pending) return;
        this.pending = false;
        this.doPaint(this.clock.now());
      }, delay);
    }
    return false;
  }

  private doPaint(now: number): void {
    this.lastPaint = now;
    this.paints += 1;
    this.paint();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      this.clock.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  flush(): void {
    this.clearTimer();
    if (this.pending) {
      this.pending = false;
      this.doPaint(this.clock.now());
    }
  }

  cancel(): void {
    this.clearTimer();
    this.pending = false;
  }

  get hasPending(): boolean {
    return this.pending;
  }
}

function segment(text: string, style: Omit<StyledSegment, 'text'> = {}): StyledSegment {
  return { text, ...style };
}

function emptyLine(): StyledLine {
  return { segments: [segment('')] };
}

function lineFromSegments(segments: StyledSegment[]): StyledLine {
  const merged: StyledSegment[] = [];
  for (const item of segments) {
    if (item.text === '') continue;
    const previous = merged[merged.length - 1];
    if (
      previous &&
      previous.color === item.color &&
      previous.bg === item.bg &&
      previous.dim === item.dim &&
      previous.bold === item.bold &&
      previous.italic === item.italic &&
      previous.underline === item.underline &&
      previous.strikethrough === item.strikethrough &&
      previous.href === item.href &&
      previous.inverse === item.inverse
    ) {
      previous.text += item.text;
    } else {
      merged.push({ ...item });
    }
  }
  return { segments: merged.length > 0 ? merged : [segment('')] };
}

function lineWidth(line: StyledLine): number {
  let total = 0;
  for (const seg of line.segments) total += displayWidth(seg.text);
  return total;
}

function plainSegments(line: StyledLine): string {
  return line.segments.map((seg) => seg.text).join('');
}

/** Truncate a styled line to exactly `width` display cells (padding with plain spaces). */
export function fitStyledLine(line: StyledLine, width: number): StyledLine {
  const limit = Math.max(0, Math.floor(width));
  if (limit === 0) return emptyLine();
  const segments: StyledSegment[] = [];
  let used = 0;
  let truncated = false;
  for (const seg of line.segments) {
    if (truncated) break;
    let text = '';
    for (const grapheme of splitGraphemes(seg.text)) {
      const w = graphemeWidth(grapheme);
      if (used + w > limit) {
        truncated = true;
        break;
      }
      text += grapheme;
      used += w;
    }
    if (text !== '') segments.push({ ...seg, text });
  }
  if (used < limit) segments.push(segment(' '.repeat(limit - used)));
  return { segments: segments.length > 0 ? segments : [segment(' '.repeat(limit))] };
}

export function renderFrameRows(
  lines: readonly StyledLine[],
  width: number,
  height: number,
  theme: Theme,
): string[] {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const rows: string[] = [];
  for (let index = 0; index < h; index += 1) {
    const line = fitStyledLine(lines[index] ?? emptyLine(), w);
    rows.push(renderLineAnsi(line, theme));
  }
  return rows;
}

function namedColorToAnsi(color: string, background = false): string | undefined {
  const table: Record<string, number> = {
    black: 30,
    red: 31,
    green: 32,
    yellow: 33,
    blue: 34,
    magenta: 35,
    cyan: 36,
    white: 37,
    gray: 90,
    grey: 90,
  };
  const base = table[color];
  if (base === undefined) return undefined;
  return String(background ? base + 10 : base);
}

function colorToAnsi(color: string, theme: Theme, background = false): string | undefined {
  if (color.startsWith('#')) return ansiColorCode(color, theme.colorDepth, background);
  return namedColorToAnsi(color, background);
}

function renderLineAnsi(line: StyledLine, theme: Theme): string {
  let output = '';
  for (const seg of line.segments) {
    if (!theme.color) {
      output += seg.text;
      continue;
    }
    const codes: string[] = [];
    if (seg.bold) codes.push('1');
    if (seg.dim) codes.push('2');
    if (seg.italic) codes.push('3');
    if (seg.underline) codes.push('4');
    if (seg.strikethrough) codes.push('9');
    if (seg.inverse) codes.push('7');
    const named = seg.color ? colorName(theme, seg.color) : undefined;
    if (named) {
      const code = colorToAnsi(named, theme, false);
      if (code) codes.push(code);
    }
    const bg = seg.bg ? colorName(theme, seg.bg) : undefined;
    if (bg) {
      const code = colorToAnsi(bg, theme, true);
      if (code) codes.push(code);
    }
    if (codes.length === 0) {
      output += seg.text;
    } else {
      output += `\x1b[${codes.join(';')}m${seg.text}\x1b[0m`;
    }
  }
  return output;
}

function colorNameToAnsi(color: string, theme?: Theme, background = false): string | null {
  if (color.startsWith('#')) {
    if (!theme) return null;
    return ansiColorCode(color, theme.colorDepth, background) ?? null;
  }
  return namedColorToAnsi(color, background) ?? null;
}

export interface PaintResult {
  painted: boolean;
  changedRows: number;
  rows: number;
  bytes: number;
}

/** Diff/minimal repaint engine: only changed rows are written, wrapped in synchronized update markers. */
export class FramePainter {
  private previous: string[] = [];
  private previousWidth = 0;
  private previousHeight = 0;
  frames = 0;
  rowsPainted = 0;
  bytesWritten = 0;
  cleared = 0;

  constructor(
    private readonly write: (data: string) => void,
    private readonly theme: Theme,
    private readonly options: { syncUpdates?: boolean } = {},
  ) {}

  paint(
    lines: readonly StyledLine[],
    width: number,
    height: number,
    options: { forceFull?: boolean } = {},
  ): PaintResult {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    const forceFull =
      options.forceFull === true ||
      w !== this.previousWidth ||
      h !== this.previousHeight ||
      this.previous.length === 0;
    const next = renderFrameRows(lines, w, h, this.theme);
    const changed: number[] = [];
    for (let row = 0; row < h; row += 1) {
      if (forceFull || next[row] !== this.previous[row]) changed.push(row);
    }
    if (changed.length === 0 && this.previousHeight === h && this.previousWidth === w) {
      return { painted: false, changedRows: 0, rows: h, bytes: 0 };
    }
    const sync = this.options.syncUpdates !== false;
    let output = '';
    if (sync) output += SYNC_UPDATE_BEGIN;
    let cursorRow = 0;
    let cursorCol = 1;
    for (const row of changed) {
      output += `\x1b[${row + 1};1H${next[row]}`;
      // Never use a full-screen clear; absolute addressing keeps writes minimal.
      cursorRow = row + 1;
      cursorCol = Math.min(w + 1, w);
    }
    if (changed.length > 0) {
      output += `\x1b[${cursorRow};${cursorCol}H`;
    }
    if (sync) output += SYNC_UPDATE_END;
    this.write(output);
    this.previous = next;
    this.previousWidth = w;
    this.previousHeight = h;
    this.previousHeight = h;
    this.frames += 1;
    this.rowsPainted += changed.length;
    this.bytesWritten += output.length;
    return { painted: true, changedRows: changed.length, rows: h, bytes: output.length };
  }

  reset(): void {
    this.previous = [];
    this.previousWidth = 0;
    this.previousHeight = 0;
  }

  screen(): string[] {
    return [...this.previous];
  }
}

export interface ReflowAnchor {
  entryId: string;
  lineOffset: number;
}

export interface ReflowStats {
  hits: number;
  misses: number;
  entriesLaidOut: number;
  visibleEntries: number;
}

export interface EntryLayoutOptions {
  expanded?: boolean;
  entryOptions: (entry: TranscriptEntry, live: boolean) => EntryRenderOptions;
  liveFromIndex?: number;
}

function optionsCacheKey(options: EntryRenderOptions): string {
  return `${options.expanded ? 1 : 0}|${options.live ? 1 : 0}|${options.reasoningElapsedMs ?? ''}|${options.reasoningTokens ?? ''}|${options.reasoningRows ?? ''}|${options.terminalRows ?? ''}|${options.live ? options.tick ?? 0 : ''}`;
}

interface EntryRecord {
  entry: TranscriptEntry;
  version: string;
  lines: Map<string, StyledLine[]>;
  heights: Map<string, number>;
}

function entryVersion(entry: TranscriptEntry): string {
  if (!entry.tool) return `${entry.kind}\u0000${entry.text}`;
  const tool = entry.tool;
  return `${entry.kind}\u0000${entry.text}\u0000${tool.name}\u0000${tool.status}\u0000${tool.result ?? ''}\u0000${JSON.stringify(tool.arguments ?? null)}`;
}

function fastLineCount(text: string, width: number): number {
  const safe = Math.max(1, width);
  let total = 0;
  for (const line of text.split('\n')) {
    // Cheap width proxy for offscreen estimates (exact rendering only happens for visible entries).
    total += Math.max(1, Math.ceil(line.length / safe));
  }
  return total;
}

/** Per-entry laid-out line cache keyed by content version + width; offscreen entries use cheap estimates. */
export class ReflowCache {
  private records = new Map<string, EntryRecord>();
  private estimates = new WeakMap<TranscriptEntry, Map<string, number>>();
  stats: ReflowStats = { hits: 0, misses: 0, entriesLaidOut: 0, visibleEntries: 0 };

  constructor(private readonly theme: Theme) {}

  resetStats(): void {
    this.stats = { hits: 0, misses: 0, entriesLaidOut: 0, visibleEntries: 0 };
  }

  clear(): void {
    this.records.clear();
    this.estimates = new WeakMap();
  }

  private recordFor(entry: TranscriptEntry): EntryRecord {
    const version = entryVersion(entry);
    let record = this.records.get(entry.id);
    if (!record || record.entry !== entry || record.version !== version) {
      record = { entry, version, lines: new Map(), heights: new Map() };
      this.records.set(entry.id, record);
    }
    return record;
  }

  private pruneRecord(entryId: string): void {
    const record = this.records.get(entryId);
    if (!record) return;
    while (record.lines.size > 8) {
      const first = record.lines.keys().next().value as string | undefined;
      if (first === undefined) break;
      record.lines.delete(first);
    }
    while (record.heights.size > 8) {
      const first = record.heights.keys().next().value as string | undefined;
      if (first === undefined) break;
      record.heights.delete(first);
    }
  }

  getLines(entry: TranscriptEntry, width: number, options: EntryRenderOptions): StyledLine[] {
    const record = this.recordFor(entry);
    const safeWidth = Math.max(1, Math.floor(width));
    const key = `${safeWidth}|${optionsCacheKey(options)}`;
    const cached = record.lines.get(key);
    if (cached) {
      this.stats.hits += 1;
      return cached;
    }
    this.stats.misses += 1;
    this.stats.entriesLaidOut += 1;
    const rendered = renderEntryLines(entry, safeWidth, this.theme, options);
    record.lines.set(key, rendered);
    if (!options.live) {
      record.heights.set(`${safeWidth}|${options.expanded ? 1 : 0}`, rendered.length);
    }
    this.pruneRecord(entry.id);
    return rendered;
  }

  stableHeight(entry: TranscriptEntry, width: number, expanded: boolean): number | null {
    const record = this.records.get(entry.id);
    if (!record || record.entry !== entry) return null;
    return record.heights.get(`${Math.max(1, Math.floor(width))}|${expanded ? 1 : 0}`) ?? null;
  }

  estimateLines(entry: TranscriptEntry, width: number, expanded: boolean): number {
    const safeWidth = Math.max(1, Math.floor(width));
    const estimateKey = `${safeWidth}|${expanded ? 1 : 0}`;
    const byWidth = this.estimates.get(entry);
    const cached = byWidth?.get(estimateKey);
    if (cached !== undefined) return cached;
    const stable = this.stableHeight(entry, safeWidth, expanded);
    let height: number;
    if (stable !== null) {
      height = Math.max(1, stable);
    } else if (entry.kind === 'reasoning') {
      height = expanded ? 1 + Math.min(8, fastLineCount(entry.text, safeWidth - 2)) : 1;
    } else if (entry.kind === 'tool') {
      const resultLines = entry.tool?.result ? entry.tool.result.split('\n').length : 0;
      height = 1 + Math.min(expanded ? 20 : 4, resultLines);
      if (entry.tool?.name === 'write_file' || entry.tool?.name === 'edit_file') {
        height += Math.min(expanded ? 30 : 8, 2);
      }
    } else if (entry.kind === 'help') {
      height = Math.min(24, 4 + fastLineCount(entry.text, Math.max(8, safeWidth - 4)));
    } else {
      height = fastLineCount(entry.text, Math.max(4, safeWidth - 2));
    }
    const safe = Math.max(1, height);
    let map = this.estimates.get(entry);
    if (!map) {
      map = new Map();
      this.estimates.set(entry, map);
    }
    if (map.size > 8) map.clear();
    map.set(estimateKey, safe);
    return safe;
  }
}

export interface TranscriptViewport {
  lines: StyledLine[];
  totalLines: number;
  maxScrollTop: number;
  scrollTop: number;
  follow: boolean;
  hiddenAbove: number;
  hiddenBelow: number;
  anchor: ReflowAnchor | null;
  visibleEntryCount: number;
}

function blankLine(): StyledLine {
  return emptyLine();
}

function entryBlock(options: EntryRenderOptions): (lines: StyledLine[]) => StyledLine[] {
  void options;
  return (lines) => lines;
}

/** Lay out only the visible transcript entries; offscreen entries contribute cheap heights. */
export function layoutTranscriptViewport(
  cache: ReflowCache,
  entries: readonly TranscriptEntry[],
  width: number,
  height: number,
  options: EntryLayoutOptions & {
    follow: boolean;
    scrollTop: number;
    anchor?: ReflowAnchor | null;
  },
): TranscriptViewport {
  const safeHeight = Math.max(1, Math.floor(height));
  const safeWidth = Math.max(1, Math.floor(width));
  const expanded = options.expanded === true;
  const liveFrom = options.liveFromIndex ?? entries.length;
  const count = entries.length;
  cache.stats.visibleEntries = 0;
  if (count === 0) {
    return {
      lines: [],
      totalLines: 0,
      maxScrollTop: 0,
      scrollTop: 0,
      follow: options.follow,
      hiddenAbove: 0,
      hiddenBelow: 0,
      anchor: null,
      visibleEntryCount: 0,
    };
  }

  const optionsFor = (index: number): EntryRenderOptions => options.entryOptions(entries[index]!, index >= liveFrom);
  const estimateBlock = (index: number): number => {
    const entry = entries[index]!;
    const lines = cache.estimateLines(entry, safeWidth, expanded);
    return Math.max(1, lines) + (index > 0 ? 1 : 0);
  };
  const exactBlockLines = (index: number): StyledLine[] => {
    const entry = entries[index]!;
    const rendered = cache.getLines(entry, safeWidth, optionsFor(index));
    cache.stats.visibleEntries += 1;
    if (index === 0) return rendered;
    return [blankLine(), ...rendered];
  };

  const totalEstimateAdjusted = (exactBlocks: Map<number, number>): number => {
    let total = 0;
    for (let index = 0; index < count; index += 1) {
      const actual = exactBlocks.get(index);
      total += actual ?? estimateBlock(index);
    }
    return total;
  };

  if (options.follow) {
    const blocks: Array<{ index: number; lines: StyledLine[] }> = [];
    const exactBlocks = new Map<number, number>();
    let used = 0;
    let index = count - 1;
    while (index >= 0 && used < safeHeight) {
      const block = exactBlockLines(index);
      exactBlocks.set(index, block.length);
      blocks.unshift({ index, lines: block });
      used += block.length;
      index -= 1;
    }
    const flat = blocks.flatMap((block) => block.lines);
    const slice = flat.length > safeHeight ? flat.slice(flat.length - safeHeight) : flat;
    const totalLines = totalEstimateAdjusted(exactBlocks);
    const maxScrollTop = Math.max(0, totalLines - safeHeight);
    return {
      lines: slice,
      totalLines,
      maxScrollTop,
      scrollTop: maxScrollTop,
      follow: true,
      hiddenAbove: Math.max(0, maxScrollTop),
      hiddenBelow: 0,
      anchor: null,
      visibleEntryCount: blocks.length,
    };
  }

  // Scrolled: anchor by entry id + line offset when resizing, otherwise use scrollTop.
  let startIndex = 0;
  let startOffset = 0;
  let useAnchor: ReflowAnchor | null = options.anchor ?? null;
  if (useAnchor) {
    const found = entries.findIndex((entry) => entry.id === useAnchor!.entryId);
    if (found < 0) useAnchor = null;
    else {
      startIndex = found;
      const block = exactBlockLines(found);
      const leading = found > 0 ? 1 : 0;
      const maxOffset = Math.max(0, block.length - 1);
      startOffset = clamp(leading + Math.max(0, useAnchor.lineOffset), 0, maxOffset);
    }
  }
  if (!useAnchor) {
    const requested = clamp(options.scrollTop, 0, Number.MAX_SAFE_INTEGER);
    let cursor = 0;
    let located = false;
    for (let index = 0; index < count; index += 1) {
      const blockHeight = estimateBlock(index);
      if (cursor + blockHeight > requested) {
        startIndex = index;
        startOffset = requested - cursor;
        located = true;
        break;
      }
      cursor += blockHeight;
    }
    if (!located) {
      startIndex = count - 1;
      const lastEstimate = estimateBlock(startIndex);
      startOffset = Math.max(0, lastEstimate - 1);
    }
  }

  const blocks: Array<{ index: number; lines: StyledLine[] }> = [];
  const exactBlocks = new Map<number, number>();
  let remaining = safeHeight;
  let cursorOffset = startOffset;
  let index = startIndex;
  let linesUsed = 0;
  while (index < count && remaining > 0) {
    const block = exactBlockLines(index);
    exactBlocks.set(index, block.length);
    const from = index === startIndex ? Math.min(cursorOffset, Math.max(0, block.length - 1)) : 0;
    const piece = block.slice(from, from + remaining);
    if (piece.length > 0) {
      blocks.push({ index, lines: piece });
      linesUsed += piece.length;
      remaining -= piece.length;
    }
    index += 1;
  }
  const flat = blocks.flatMap((block) => block.lines);
  const slice = flat.slice(0, safeHeight);

  // Compute numeric scrollTop from the located start row using estimates/exact heights.
  let prefix = 0;
  for (let before = 0; before < startIndex; before += 1) prefix += estimateBlock(before);
  const startBlockLength = exactBlocks.get(startIndex) ?? estimateBlock(startIndex);
  const absoluteStart = prefix + clamp(startOffset, 0, Math.max(0, startBlockLength - 1));
  const totalLines = Math.max(
    totalEstimateAdjusted(exactBlocks),
    absoluteStart + slice.length,
  );
  const maxScrollTop = Math.max(0, totalLines - safeHeight);
  const scrollTop = clamp(absoluteStart, 0, maxScrollTop);
  const firstBlock = blocks[0];
  const firstEntryIndex = firstBlock ? firstBlock.index : startIndex;
  const firstEntry = entries[firstEntryIndex]!;
  const firstExact = exactBlocks.get(firstEntryIndex) ?? estimateBlock(firstEntryIndex);
  const firstBlockStart = blocks[0] ? prefix : absoluteStart;
  const offsetInBlock = Math.max(0, absoluteStart - firstBlockStart);
  const leading = firstEntryIndex > 0 ? 1 : 0;
  const anchor: ReflowAnchor = {
    entryId: firstEntry.id,
    lineOffset: clamp(offsetInBlock - leading, 0, Math.max(0, firstExact - leading - 1)),
  };
  return {
    lines: slice,
    totalLines,
    maxScrollTop,
    scrollTop,
    follow: false,
    hiddenAbove: scrollTop,
    hiddenBelow: Math.max(0, totalLines - scrollTop - slice.length),
    anchor,
    visibleEntryCount: blocks.length,
  };
}

function boxLine(content: StyledLine, innerWidth: number, theme: Theme, borderColor: string): StyledLine {
  const box = theme.glyphs.box;
  const fitted = fitStyledLine(content, innerWidth);
  return lineFromSegments([
    segment(box.vertical, { color: borderColor }),
    segment(' '),
    ...fitted.segments,
    segment(' '),
    segment(box.vertical, { color: borderColor }),
  ]);
}

function boxBorder(width: number, theme: Theme, color: string, top: boolean): StyledLine {
  const box = theme.glyphs.box;
  const inner = Math.max(0, width - 2);
  return lineFromSegments([
    segment(top ? box.topLeft : box.bottomLeft, { color }),
    segment(box.horizontal.repeat(inner), { color }),
    segment(top ? box.topRight : box.bottomRight, { color }),
  ]);
}

function boxedLines(content: StyledLine[], width: number, theme: Theme, borderRole: keyof ThemeRoles): StyledLine[] {
  const safeWidth = Math.max(4, Math.floor(width));
  const borderColor = roleHex(theme, borderRole);
  const innerWidth = Math.max(1, safeWidth - 4);
  const lines: StyledLine[] = [boxBorder(safeWidth, theme, borderColor, true)];
  for (const line of content) lines.push(boxLine(line, innerWidth, theme, borderColor));
  lines.push(boxBorder(safeWidth, theme, borderColor, false));
  return lines;
}

function layoutRunsToLines(runs: Array<{ text: string; style: { color?: string; bg?: string; dim?: boolean; bold?: boolean; italic?: boolean; inverse?: boolean } }>, width: number): StyledLine[] {
  return layoutStyledRuns(runs, Math.max(1, width), { align: 'auto' }).lines.map((graphemes) =>
    lineFromSegments(
      graphemes.map((g) =>
        segment(g.text, {
          color: g.style.color,
          bg: g.style.bg,
          dim: g.style.dim,
          bold: g.style.bold,
          italic: g.style.italic,
          inverse: g.style.inverse,
        }),
      ),
    ),
  );
}

function renderApprovalOverlay(
  request: ApprovalRequest,
  selectedIndex: number,
  width: number,
  theme: Theme,
  options: { maxRows?: number; compact?: boolean } = {},
): StyledLine[] {
  const selection = clamp(selectedIndex, 0, APPROVAL_OPTIONS.length - 1);
  const isEdit = request.tool === 'write_file' || request.tool === 'edit_file';
  const question =
    request.tool === 'run_command'
      ? 'Would you like to run the following command?'
      : isEdit
        ? 'Would you like to make the following edits?'
        : `Would you like to use ${toolDisplayLabel(request.tool)} on ${request.target}?`;
  const subject = request.tool === 'run_command' ? `$ ${request.target}` : `Target: ${request.target}`;
  const inner = Math.max(1, width - 4);
  const full: StyledLine[] = [];
  full.push(
    ...layoutRunsToLines(
      [{ text: question, style: { bold: true, color: roleHex(theme, 'warning') } }],
      inner,
    ),
  );
  full.push(emptyLine());
  full.push(
    ...layoutRunsToLines(
      [{ text: subject, style: { dim: !isEdit, color: isEdit ? undefined : roleHex(theme, 'muted') } }],
      inner,
    ),
  );
  full.push(emptyLine());
  APPROVAL_OPTIONS.forEach((decision, index) => {
    const selected = index === selection;
    const label = `${index + 1}. ${approvalOptionLabel(decision, request)} (${APPROVAL_OPTION_SHORTCUTS[decision]})`;
    const styles = approvalOptionStyle(theme, selected, decision);
    full.push(
      ...layoutRunsToLines(
        [
          {
            text: styles.marker,
            style: {
              color: styles.markerColor,
              bold: styles.bold,
            },
          },
          {
            text: label,
            style: {
              color: styles.labelColor,
              bg: styles.backgroundColor,
              bold: styles.bold,
            },
          },
        ],
        inner,
      ),
    );
  });
  full.push(emptyLine());
  full.push(
    lineFromSegments([
      segment('Press ', { dim: true }),
      segment('enter', { bold: true, color: roleColor(theme, 'accent') }),
      segment(' to confirm or ', { dim: true }),
      segment('esc', { bold: true, color: roleColor(theme, 'accent') }),
      segment(' to cancel', { dim: true }),
    ]),
  );
  const fullBoxed = boxedLines(full, width, theme, 'warning');
  const maxRows = options.maxRows === undefined ? Number.POSITIVE_INFINITY : Math.max(0, Math.floor(options.maxRows));
  const useCompact = options.compact === true || fullBoxed.length > maxRows;
  if (!useCompact) return fullBoxed;
  if (maxRows === 0) return [];

  const compactOptions: StyledLine[] = [];
  const compactLabel = (decision: ApprovalDecision, index: number): string => {
    const shortcut = APPROVAL_OPTION_SHORTCUTS[decision];
    if (decision === 'once') return `${index + 1}. Yes, proceed (${shortcut})`;
    if (decision === 'always') return `${index + 1}. Always (${shortcut})`;
    return `${index + 1}. No, tell OrdoDev (${shortcut})`;
  };
  const compactInner = Math.max(8, width - 4);
  const optionText = APPROVAL_OPTIONS.map((decision, index) =>
    `[${APPROVAL_OPTION_SHORTCUTS[decision]}] ${decision === 'once' ? 'Yes' : decision === 'always' ? 'Always' : 'Deny'}`,
  ).join('  ');
  const subjectText = request.tool === 'run_command' ? `Run: ${request.target}` : `Edit: ${request.target}`;
  const hintText = theme.ascii ? 'Press enter to confirm | esc to cancel' : 'Press enter to confirm · esc to cancel';

  const buildContent = (slim: boolean): StyledLine[] => {
    const lines: StyledLine[] = [];
    const contentInner = slim ? Math.max(8, width) : compactInner;
    const pushText = (text: string, style: Omit<StyledSegment, 'text'> = {}, prefix = '') => {
      const laid = layoutRunsToLines(
        [{ text: prefix + text, style: { ...style } }],
        contentInner,
      );
      lines.push(...laid);
    };
    if (slim) {
      lines.push(
        lineFromSegments([
          segment(truncateDisplay(subjectText, contentInner, theme.glyphs.ellipsis), {
            bold: true,
            color: roleHex(theme, 'warning'),
          }),
        ]),
      );
      pushText(optionText, { color: roleHex(theme, 'accent') });
      lines.push(
        lineFromSegments([
          segment(truncateDisplay(theme.ascii ? 'Enter confirm | Esc' : 'Enter confirm · Esc', contentInner, theme.glyphs.ellipsis), {
            dim: true,
          }),
        ]),
      );
      return lines;
    }
    pushText(subjectText, { bold: true, color: roleHex(theme, 'warning') });
    APPROVAL_OPTIONS.forEach((decision, index) => {
      const selected = index === selection;
      const styles = approvalOptionStyle(theme, selected, decision);
      compactOptions.push(
        lineFromSegments([
          segment(styles.marker, { color: styles.markerColor, bold: styles.bold }),
          segment(compactLabel(decision, index), {
            color: styles.labelColor,
            bg: styles.backgroundColor,
            bold: styles.bold,
          }),
        ]),
      );
    });
    lines.push(...compactOptions.map((line) => fitStyledLine(line, compactInner)));
    pushText(hintText, { dim: true });
    return lines;
  };

  const boxedBudget = Math.max(0, maxRows - 2);
  if (maxRows <= 4 || width < 24) {
    const content = buildContent(true);
    const limit = Math.max(0, maxRows);
    if (content.length <= limit) return content.slice(0, limit);
    // Keep options and hint visible even on ultra-tiny terminals.
    const minimal = buildContent(true);
    const kept = minimal.slice(0, Math.max(1, limit));
    if (!kept.some((line) => line.segments.some((seg) => seg.text.includes('Yes')))) {
      kept[Math.min(kept.length - 1, limit - 1)] = minimal[1] ?? minimal[0]!;
    }
    return kept;
  }

  const content = buildContent(false);
  if (content.length > boxedBudget) {
    // Prioritise options + prompt; drop the blank/subject extras first.
    const tight: StyledLine[] = [];
    const subjectLine = layoutRunsToLines(
      [{ text: subjectText, style: { bold: true, color: roleHex(theme, 'warning') } }],
      compactInner,
    )[0];
    if (subjectLine) tight.push(subjectLine);
    tight.push(...compactOptions);
    if (boxedBudget >= tight.length + 1) {
      tight.push(lineFromSegments([segment(hintText, { dim: true })]));
    }
    const trimmed = tight.slice(0, boxedBudget);
    return boxedLines(trimmed, width, theme, 'warning');
  }
  return boxedLines(content, width, theme, 'warning');
}

function renderPickerOverlay(
  picker: { sessions: SessionSummary[]; selected: number },
  width: number,
  theme: Theme,
  now = new Date(),
): StyledLine[] {
  const count = picker.sessions.length;
  const selected = clamp(picker.selected, 0, Math.max(0, count - 1));
  const windowStart = Math.max(0, Math.min(selected - Math.floor(MAX_PICKER_ROWS / 2), count - MAX_PICKER_ROWS));
  const visible = picker.sessions.slice(windowStart, windowStart + MAX_PICKER_ROWS);
  const inner = Math.max(8, width - 4);
  const content: StyledLine[] = [];
  content.push(lineFromSegments([segment('Sessions', { bold: true, color: roleColor(theme, 'accent') })]));
  visible.forEach((session, offset) => {
    const isSelected = windowStart + offset === selected;
    const age = formatSessionAge(session.updatedAt, now);
    const meta = `${age}${theme.ascii ? ' | ' : ' · '}${session.messageCount} msg`;
    const titleWidth = Math.max(8, inner - displayWidth(session.id) - displayWidth(meta) - 6);
    const title = truncateEnd(session.title || '(untitled)', titleWidth, theme.glyphs.ellipsis);
    const selection = selectionColors(theme, isSelected);
    content.push(
      ...layoutRunsToLines(
        [
          {
            text: isSelected ? `${theme.glyphs.user} ` : '  ',
            style: {
              color: roleHex(theme, 'accent'),
              bold: isSelected,
            },
          },
          {
            text: session.id,
            style: { color: selection.foreground, bg: selection.background, bold: isSelected },
          },
          { text: ` ${title}`, style: { color: selection.foreground, bg: selection.background } },
          {
            text: ` ${meta}`,
            style: { color: selection.foreground, bg: selection.background, dim: !isSelected },
          },
        ],
        inner,
      ),
    );
  });
  content.push(
    lineFromSegments([
      segment(
        theme.ascii ? '^v move | Enter resume | Esc cancel' : '↑↓ move · Enter resume · Esc cancel',
        { dim: true },
      ),
    ]),
  );
  return boxedLines(content, width, theme, 'accent');
}

function renderConfirmLogoutOverlay(width: number, theme: Theme): StyledLine[] {
  const inner = Math.max(4, width - 4);
  const content = [
    ...layoutRunsToLines(
      [
        {
          text: 'Log out of Ordo? This revokes and deletes the saved token.',
          style: { bold: true, color: roleHex(theme, 'warning') },
        },
      ],
      inner,
    ),
    ...layoutRunsToLines(
      [
        {
          text: theme.ascii ? '[y] yes | [n] cancel | Esc cancel' : '[y] yes · [n] cancel · Esc cancel',
          style: { dim: true },
        },
      ],
      inner,
    ),
  ];
  return boxedLines(content, width, theme, 'warning');
}

function renderPaletteOverlay(
  query: string,
  selectedIndex: number,
  width: number,
  theme: Theme,
): StyledLine[] {
  const matches = matchCommands(query);
  const inner = Math.max(8, width - 4);
  if (matches.length === 0) {
    return boxedLines([lineFromSegments([segment('no matches', { dim: true, italic: true })])], width, theme, 'border');
  }
  const count = matches.length;
  const selected = clamp(selectedIndex, 0, count - 1);
  const windowStart = Math.max(0, Math.min(selected - Math.floor(MAX_PALETTE_ROWS / 2), count - MAX_PALETTE_ROWS));
  const visible = matches.slice(windowStart, windowStart + MAX_PALETTE_ROWS);
  const nameColumn = Math.max(
    ...matches.map((spec) => displayWidth(commandUsage(spec))),
    Math.min(24, Math.floor(inner * 0.4)),
  );
  const content: StyledLine[] = [];
  visible.forEach((spec, offset) => {
    const isSelected = windowStart + offset === selected;
    const styles = paletteRowStyle(theme, isSelected);
    const usage = commandUsage(spec);
    const pad = ' '.repeat(Math.max(2, nameColumn - displayWidth(usage) + 2));
    const available = Math.max(8, inner - displayWidth(styles.marker) - nameColumn - 2);
    const description = truncateDisplay(spec.description, available, theme.glyphs.ellipsis);
    content.push(
      ...layoutRunsToLines(
        [
          { text: styles.marker, style: { color: styles.markerColor, bold: styles.bold } },
          { text: usage, style: { color: styles.nameColor, bg: styles.backgroundColor, bold: styles.bold } },
          { text: pad, style: { bg: styles.backgroundColor } },
          {
            text: description,
            style: { color: styles.descriptionColor, bg: styles.backgroundColor, dim: styles.dimDescription },
          },
        ],
        inner,
      ),
    );
  });
  return boxedLines(content, width, theme, 'accent');
}

function renderMentionOverlay(
  candidates: readonly MentionCandidate[],
  selectedIndex: number,
  width: number,
  theme: Theme,
  query?: string,
): StyledLine[] {
  const inner = Math.max(12, width - 4);
  const count = candidates.length;
  if (count === 0) {
    return boxedLines(
      [
        lineFromSegments([
          segment(query ? `no matching paths for @${query}` : 'no paths', { dim: true, italic: true }),
        ]),
      ],
      width,
      theme,
      'tableBorder',
    );
  }
  const selected = clamp(selectedIndex, 0, count - 1);
  const windowStart = Math.max(0, Math.min(selected - Math.floor(MAX_MENTION_ROWS / 2), count - MAX_MENTION_ROWS));
  const visible = candidates.slice(windowStart, windowStart + MAX_MENTION_ROWS);
  const content: StyledLine[] = [];
  visible.forEach((candidate, offset) => {
    const isSelected = windowStart + offset === selected;
    const selection = selectionColors(theme, isSelected);
    const label = mentionCandidateLabel(candidate);
    const available = Math.max(8, inner - 2);
    const shown =
      displayWidth(label) <= available
        ? label
        : truncateEnd(label, available, theme.glyphs.ellipsis);
    content.push(
      ...layoutRunsToLines(
        [
          {
            text: isSelected ? `${theme.glyphs.user} ` : '  ',
            style: {
              color: roleHex(theme, 'accent'),
              bold: isSelected,
            },
          },
          {
            text: shown,
            style: {
              color: selection.foreground ?? roleHex(theme, 'accent'),
              bg: selection.background,
              bold: isSelected,
            },
          },
        ],
        inner,
      ),
    );
  });
  return boxedLines(content, width, theme, 'tableBorder');
}

function composerContent(
  input: InputState,
  width: number,
  theme: Theme,
  expandedPastes: boolean,
  maxRows: number,
  options: { bordered?: boolean; active?: boolean; home?: boolean } = {},
): StyledLine[] {
  const safeWidth = Math.max(1, Math.floor(width));
  const bordered = (options.bordered ?? safeWidth >= 40) && safeWidth >= 40;
  const horizontalChrome = bordered ? 2 : 0;
  const prompt = `${theme.glyphs.prompt} `;
  const promptWidth = displayWidth(prompt);
  const continuation = ' '.repeat(promptWidth);
  const innerWidth = Math.max(1, safeWidth - horizontalChrome - promptWidth);
  const accent = roleColor(theme, 'accent');
  const accentAlt = roleColor(theme, 'accentAlt');
  const inputText = roleColor(theme, 'inputText');
  const placeholderColor = roleColor(theme, 'placeholder');
  const layout = layoutComposer(input, innerWidth, { maxRows: Math.min(maxRows, MAX_INPUT_ROWS) });
  const visibleRows = layout.rows.slice(layout.visibleStart, layout.visibleEnd);
  const hiddenTotal = layout.hiddenAbove + layout.hiddenBelow;
  const overflowText = `${theme.glyphs.ellipsis} +${hiddenTotal} lines`;
  const content: StyledLine[] = [];

  const renderRow = (row: ComposerRow, globalRow: number): StyledLine => {
    const prefix = globalRow === 0 ? prompt : continuation;
    const padLeft = row.direction === 'rtl' ? Math.max(0, innerWidth - row.width) : 0;
    const segments: StyledSegment[] = [segment(prefix, { bold: true, color: accent })];
    if (padLeft > 0) segments.push(segment(' '.repeat(padLeft)));
    if (globalRow === layout.cursorRow) {
      const caretCell = row.caretCell ?? row.cells.length;
      row.cells.forEach((cell, index) => {
        const color =
          cell.kind === 'mention' ? accent : cell.kind === 'paste' ? accentAlt : inputText;
        segments.push(
          segment(cell.text, {
            color,
            bold: cell.kind !== 'text',
            inverse: index === caretCell,
          }),
        );
      });
      if (caretCell >= row.cells.length) segments.push(segment(' ', { inverse: true }));
    } else {
      for (const cell of row.cells) {
        const color =
          cell.kind === 'mention' ? accent : cell.kind === 'paste' ? accentAlt : inputText;
        segments.push(segment(cell.text, { color, bold: cell.kind !== 'text' }));
      }
    }
    return lineFromSegments(segments);
  };

  if (input.text === '') {
    content.push(
      lineFromSegments([
        segment(prompt, { bold: true, color: accent }),
        segment(' ', { inverse: true }),
        segment(
          truncateDisplay(COMPOSER_PLACEHOLDER, Math.max(1, innerWidth - 1), theme.glyphs.ellipsis),
          { color: placeholderColor },
        ),
      ]),
    );
  } else {
    if (input.notice) {
      content.push(
        lineFromSegments([
          segment(continuation, { color: roleColor(theme, 'warning') }),
          segment(truncateDisplay(input.notice, innerWidth, theme.glyphs.ellipsis), {
            color: roleColor(theme, 'warning'),
          }),
        ]),
      );
    }
    if (maxRows > 1 && layout.hiddenAbove > 0 && layout.hiddenBelow === 0) {
      content.push(
        lineFromSegments([segment(continuation, { color: accent }), segment(overflowText, { dim: true })]),
      );
    }
    visibleRows.forEach((row, offset) => {
      content.push(renderRow(row, layout.visibleStart + offset));
    });
    if (maxRows > 1 && layout.hiddenBelow > 0) {
      content.push(
        lineFromSegments([segment(continuation, { color: accent }), segment(overflowText, { dim: true })]),
      );
    }
    if (expandedPastes && (input.pastes?.length ?? 0) > 0) {
      content.push(
        lineFromSegments([
          segment(continuation, { color: accentAlt }),
          segment(
            truncateDisplay(
              `${input.pastes![0]!.text
                .split('\n')
                .slice(0, 3)
                .join(theme.ascii ? ' | ' : ' ⏎ ')}${input.pastes![0]!.lines > 3 ? ` ${theme.glyphs.ellipsis}` : ''}`,
              innerWidth,
              theme.glyphs.ellipsis,
            ),
            { dim: true, italic: true },
          ),
        ]),
      );
    }
  }

  if (maxRows <= 1 && hiddenTotal > 0) {
    const overflowLine = lineFromSegments([
      segment(continuation, { color: accent }),
      segment(overflowText, { dim: true }),
    ]);
    const last = content[content.length - 1];
    if (last) {
      const combinedText = `${styledLineText(last)} ${overflowText}`;
      if (displayWidth(combinedText) <= innerWidth + promptWidth) {
        content[content.length - 1] = lineFromSegments([
          ...last.segments,
          segment(` ${overflowText}`, { dim: true }),
        ]);
      } else {
        content[content.length - 1] = overflowLine;
      }
    } else {
      content.push(overflowLine);
    }
    content.forEach((line, index) => {
      if (displayWidth(styledLineText(line)) <= safeWidth) return;
      content[index] = fitStyledLine(line, safeWidth);
    });
  }

  if (!bordered) return content;
  const borderColor = roleColor(theme, 'composerBorder');
  const box = theme.glyphs.box;
  const innerTotal = Math.max(1, safeWidth - 2);
  const rule = [segment(box.horizontal.repeat(Math.max(1, safeWidth)), { color: borderColor })];
  const lines: StyledLine[] = [];
  lines.push(lineFromSegments(rule));
  for (const line of content) {
    const fitted = fitStyledLine(line, innerTotal);
    lines.push(
      lineFromSegments([
        segment(' '),
        ...fitted.segments,
        segment(' '),
      ]),
    );
  }
  lines.push(lineFromSegments(rule));
  return lines;
}

function placeInColumns(
  line: StyledLine,
  offset: number,
  columns: number,
  width?: number,
): StyledLine {
  const base = width !== undefined && lineWidth(line) > width ? fitStyledLine(line, width) : line;
  const placed =
    offset > 0
      ? lineFromSegments([segment(' '.repeat(Math.max(0, Math.floor(offset)))), ...base.segments])
      : base;
  return fitStyledLine(placed, columns);
}

function buildMetaParts(state: AgentState, width: number, theme: Theme, background?: BackgroundStatus) {
  const ascii = theme.ascii;
  const sep = ascii ? ' | ' : ' · ';
  const model = displayModel();
  const session = state.sessionId.slice(0, 8) || (ascii ? '-' : '—');
  const cwd = shortenCwd(state.cwd, Math.max(10, Math.min(28, Math.floor((width || 80) * 0.3)))).replace(
    /…/g,
    ascii ? '...' : '…',
  );
  const usage = formatUsageSummary(state, undefined, ascii);
  const bar = formatContextBar(state, undefined, { ascii });
  const balance = formatBalance(state.balanceCredits, ascii);
  const percent = contextPercentUsed(state) ?? 0;
  const active = state.status === 'streaming' || state.status === 'awaiting_approval';
  const barRole: keyof ThemeRoles = percent >= 50 ? 'warning' : 'success';
  const bullet = ascii ? '*' : '●';
  const sepPart = { text: sep, dim: true };
  if ((width || 80) < 46) {
    const compact: Array<{ text: string; color?: string; dim?: boolean; bold?: boolean }> = [
      { text: model, color: roleHex(theme, active ? 'accent' : 'muted'), bold: active },
      sepPart,
      { text: `ctx ${percent}%`, color: roleHex(theme, 'muted') },
      sepPart,
      { text: balance, color: roleHex(theme, 'muted'), bold: false },
    ];
    if (bar) compact.splice(2, 0, { text: bar, color: roleHex(theme, barRole) }, { text: ' ' });
    return compact;
  }
  const parts: Array<{ text: string; color?: string; dim?: boolean; bold?: boolean }> = [
    { text: model, color: roleHex(theme, active ? 'accent' : 'muted'), bold: active },
    sepPart,
    { text: cwd, color: roleHex(theme, 'muted') },
    sepPart,
    { text: usage, color: roleHex(theme, 'muted') },
  ];
  if (bar) {
    parts.push({ text: ' ' }, { text: bar, color: roleHex(theme, barRole) });
  }
  parts.push(sepPart, { text: balance, color: roleHex(theme, 'muted'), bold: false });
  if (background && background.running > 0) {
    parts.push(sepPart, {
      text: `${bullet} ${background.running} running`,
      color: roleHex(theme, 'accent'),
      bold: true,
    });
  }
  if (background?.otherApproval) {
    parts.push(sepPart, {
      text: `${bullet} needs approval`,
      color: roleHex(theme, 'warning'),
      bold: true,
    });
  }
  if ((width || 80) >= 64) {
    parts.push(sepPart, { text: `sess ${session}`, color: roleHex(theme, 'muted') });
  }
  return parts;
}

function statusLines(
  state: AgentState,
  width: number,
  theme: Theme,
  options: {
    hasDraft: boolean;
    ctrlCArmed: boolean;
    scrolled: boolean;
    scrollTop: number;
    totalLines: number;
    viewportHeight: number;
    newLines: number;
    showMeta: boolean;
    showHint?: boolean;
    background?: BackgroundStatus;
    detach?: boolean;
    resendHint?: boolean;
  },
): StyledLine[] {
  const safeWidth = Math.max(1, Math.floor(width));
  const lines: StyledLine[] = [];
  if (options.showMeta) {
    const parts = buildMetaParts(state, safeWidth, theme, options.background);
    const fitted: StyledSegment[] = [];
    let used = 0;
    for (const part of parts) {
      const remaining = safeWidth - used;
      if (remaining <= 0) break;
      const w = displayWidth(part.text);
      if (w <= remaining) {
        fitted.push(segment(part.text, { color: part.color, dim: part.dim, bold: part.bold }));
        used += w;
      } else {
        if (remaining > 1) {
          fitted.push(
            segment(truncateEnd(part.text, remaining, theme.glyphs.ellipsis), {
              color: part.color,
              dim: part.dim,
              bold: part.bold,
            }),
          );
        }
        break;
      }
    }
    lines.push(lineFromSegments(fitted));
  }
  const active = state.status === 'streaming' || state.status === 'awaiting_approval';
  let hint = formatFooterHint(safeWidth, {
    active,
    awaitingApproval: state.status === 'awaiting_approval',
    hasDraft: options.hasDraft,
    ctrlCArmed: options.ctrlCArmed,
    transcript: options.scrolled,
    ascii: theme.ascii,
    detach: options.detach,
  });
  if (options.scrolled) {
    const top = options.scrollTop + 1;
    const bottom = Math.min(options.totalLines, options.scrollTop + Math.max(1, options.viewportHeight));
    const position = `L${top}-${bottom}/${Math.max(1, options.totalLines)}`;
    const newHint = options.newLines > 0 ? ` · ${options.newLines} new lines` : '';
    hint = `${position} · ${hint}${newHint}`;
  } else if (options.resendHint) {
    hint = `${theme.ascii ? 'Enter resend last prompt' : 'Enter resend last prompt'} · ${hint}`;
  }
  if (options.showHint !== false) {
    lines.push(
      lineFromSegments([segment(truncateEnd(hint, safeWidth, theme.glyphs.ellipsis), { dim: true })]),
    );
  }
  return lines;
}

export interface FullscreenOverlayState {
  pendingApproval: ApprovalRequest | null;
  approvalSelection: number;
  picker: { sessions: SessionSummary[]; selected: number } | null;
  confirmLogout: boolean;
  paletteOpen: boolean;
  paletteSelection: number;
  mentionCandidates: readonly MentionCandidate[];
  mentionSelection: number;
  mentionQuery?: { query: string } | null;
}

export interface FullscreenFrameInput {
  state: AgentState;
  size: { columns: number; rows: number };
  version: string;
  theme: Theme;
  input: InputState;
  queue: QueueState;
  steering?: readonly string[];
  transcriptState: TranscriptState;
  entries: readonly TranscriptEntry[];
  liveFromIndex: number;
  expanded: boolean;
  expandedPastes: boolean;
  overlay: FullscreenOverlayState;
  startedAt: number | null;
  clockTick: number;
  ctrlCArmed: boolean;
  activityLabel?: string;
  anchor?: ReflowAnchor | null;
  scrollTop?: number;
  cache: ReflowCache;
  newLines?: number;
  now?: number;
  loadingSession?: boolean;
  showBanner?: boolean;
  reasoningTimes?: ReadonlyMap<string, { start: number; last: number }>;
}

export interface FullscreenFrame {
  lines: StyledLine[];
  width: number;
  height: number;
  viewport: TranscriptViewport;
  cursor: { row: number; column: number } | null;
  scrolled: boolean;
}

export function buildFullscreenFrame(input: FullscreenFrameInput): FullscreenFrame {
  const columns = Math.max(1, Math.floor(input.size.columns) || 80);
  const rows = Math.max(1, Math.floor(input.size.rows) || 24);
  const theme = input.theme;
  const margin = columns >= 14 ? 1 : 0;
  const contentWidth = Math.max(1, columns - margin * 2);
  const scrolled = input.transcriptState.mode === 'scroll';
  const follow = !scrolled;
  const active = input.state.status === 'streaming' || input.state.status === 'awaiting_approval';
  const loadingSession = input.loadingSession === true || input.state.loading === true;
  const now = input.now ?? Date.now();
  const entries = input.entries;
  const home = entries.length === 0 && !loadingSession;
  const homeWidth = Math.min(columns, HOME_VIEW_MAX_WIDTH);
  const composerColumnWidth = home ? homeWidth : columns;
  const composerOffset = home ? Math.max(0, Math.floor((columns - homeWidth) / 2)) : 0;
  const statusWidth = contentWidth;
  const statusOffset = margin;

  const statusRowCount = rows >= 5 ? 2 : rows >= 2 ? 1 : 0;
  const composerBudget = Math.max(0, rows - statusRowCount);

  let composerLines: StyledLine[] = [];
  if (composerBudget >= 1) {
    if (composerBudget >= 3) {
      const full = composerContent(
        input.input,
        composerColumnWidth,
        theme,
        input.expandedPastes,
        MAX_INPUT_ROWS,
        { active },
      );
      if (full.length <= composerBudget) {
        composerLines = full;
      } else {
        const shrunk = composerContent(
          input.input,
          composerColumnWidth,
          theme,
          input.expandedPastes,
          Math.max(1, composerBudget - 2),
          { active },
        );
        if (shrunk.length <= composerBudget) {
          composerLines = shrunk;
        } else {
          composerLines = composerContent(
            input.input,
            composerColumnWidth,
            theme,
            input.expandedPastes,
            1,
            { bordered: false, active },
          ).slice(0, composerBudget);
        }
      }
    } else {
      composerLines = composerContent(
        input.input,
        composerColumnWidth,
        theme,
        input.expandedPastes,
        1,
        { bordered: false },
      ).slice(0, composerBudget);
    }
  }
  if (composerLines.length === 0 && composerBudget > 0) composerLines = [emptyLine()];

  const overlayLines: StyledLine[] = [];
  if (input.overlay.pendingApproval) {
    overlayLines.push(
      ...renderApprovalOverlay(
        input.overlay.pendingApproval,
        input.overlay.approvalSelection,
        contentWidth,
        theme,
      ),
    );
  } else if (input.overlay.picker) {
    overlayLines.push(...renderPickerOverlay(input.overlay.picker, contentWidth, theme));
  } else if (input.overlay.confirmLogout) {
    overlayLines.push(...renderConfirmLogoutOverlay(contentWidth, theme));
  } else if (input.overlay.paletteOpen) {
    overlayLines.push(
      ...renderPaletteOverlay(input.input.text, input.overlay.paletteSelection, contentWidth, theme),
    );
  } else if (input.overlay.mentionCandidates.length > 0 || input.overlay.mentionQuery) {
    overlayLines.push(
      ...renderMentionOverlay(
        input.overlay.mentionCandidates,
        input.overlay.mentionSelection,
        contentWidth,
        theme,
        input.overlay.mentionQuery?.query,
      ),
    );
  }

  const queuePreview = queuePreviewLines(input.queue.items, contentWidth, theme);
  const queueLines = queuePreview.map((line) =>
    lineFromSegments([
      segment(line.text, {
        color:
          line.kind === 'header'
            ? roleColor(theme, 'accent')
            : line.kind === 'item'
              ? roleColor(theme, 'assistant')
              : undefined,
        dim: line.kind !== 'header',
        italic: line.kind === 'item',
      }),
    ]),
  );
  const steeringLines = steeringPreviewLines(input.steering ?? [], theme).map((line) =>
    lineFromSegments([
      segment(truncateEnd(line.text, contentWidth, theme.glyphs.ellipsis), {
        color: roleColor(theme, 'accent'),
        italic: true,
      }),
    ]),
  );
  const todoLines = renderTodoPanelLines(input.state.todos ?? [], contentWidth, theme, {
    maxItems: 4,
  });

  const activityText = input.state.activity
    ? input.state.activity
    : active
      ? formatActivityLine(input.state, {
          startedAt: input.startedAt,
          now,
          tick: input.clockTick,
          ascii: theme.ascii,
          label: input.activityLabel,
          model: displayModel(),
        })
      : '';
  const activityLines: StyledLine[] =
    activityText !== ''
      ? [
          lineFromSegments([
            segment(truncateEnd(activityText, contentWidth, theme.glyphs.ellipsis), {
              color: roleColor(theme, active ? 'assistant' : 'warning'),
              bold: Boolean(input.state.activity),
            }),
          ]),
        ]
      : [];

  const compactHeader = (): StyledLine[] => [
    lineFromSegments([
      segment(
        formatHeaderLine({
          version: input.version,
          model: displayModel(),
          cwd: input.state.cwd,
          sessionId: input.state.sessionId,
          balance: formatBalance(input.state.balanceCredits, theme.ascii),
          width: contentWidth,
          ascii: theme.ascii,
        }),
        { bold: true, color: roleColor(theme, 'accent') },
      ),
    ]),
  ];

  const baseFooterRows = composerLines.length + statusRowCount;
  const remainingForTop = Math.max(0, rows - baseFooterRows);
  const minMiddle = remainingForTop > 0 ? 1 : 0;
  let headerLines: StyledLine[] = [];
  let welcomeShown = false;
  const newEmptySession = entries.length === 0 && !loadingSession;
  const canShowHeader = remainingForTop >= 1 + minMiddle;
  if (newEmptySession && columns >= 24 && canShowHeader && input.showBanner !== false) {
    const welcome = formatBannerLines({
      version: input.version,
      model: displayModel(),
      cwd: input.state.cwd,
      sessionId: input.state.sessionId,
      balanceCredits: input.state.balanceCredits,
      width: contentWidth + 2,
      theme,
      logo: false,
    });
    if (welcome.length + minMiddle <= remainingForTop && welcome.length >= 2) {
      headerLines = welcome.map((line) => fitStyledLine(line, contentWidth));
      welcomeShown = true;
    } else {
      headerLines = compactHeader();
    }
  } else if (canShowHeader) {
    headerLines = compactHeader();
  }

  const remainingAfterHeader = Math.max(0, rows - baseFooterRows - headerLines.length);
  const middleReserve = remainingAfterHeader > 0 ? 1 : 0;
  let extraBudget = Math.max(0, remainingAfterHeader - middleReserve);
  const activityAllowed = activityLines.slice(0, Math.min(activityLines.length, 1, extraBudget));
  extraBudget -= activityAllowed.length;
  const steeringAllowed = steeringLines.slice(0, Math.min(steeringLines.length, 1, extraBudget));
  extraBudget -= steeringAllowed.length;
  const queueAllowed = queueLines.slice(0, Math.min(queueLines.length, 3, extraBudget));
  extraBudget -= queueAllowed.length;
  const todoAllowed = todoLines.slice(0, Math.min(todoLines.length, extraBudget));
  extraBudget -= todoAllowed.length;
  const overlayAllowed = overlayLines.slice(0, Math.min(overlayLines.length, extraBudget));
  const viewportHeight = Math.max(
    0,
    rows -
      headerLines.length -
      activityAllowed.length -
      steeringAllowed.length -
      queueAllowed.length -
      todoAllowed.length -
      overlayAllowed.length -
      composerLines.length -
      statusRowCount,
  );

  const frameEntryOptions = (entry: TranscriptEntry, live: boolean): EntryRenderOptions => {
    const timing = input.reasoningTimes?.get(entry.id);
    const elapsed = timing ? Math.max(0, (live ? now : timing.last) - timing.start) : undefined;
    return {
      expanded: input.expanded,
      live,
      reasoningElapsedMs: elapsed,
      terminalRows: rows,
      tick: live ? input.clockTick : undefined,
    };
  };
  const viewport =
    viewportHeight > 0 && entries.length > 0
      ? layoutTranscriptViewport(input.cache, entries, contentWidth, viewportHeight, {
          expanded: input.expanded,
          entryOptions: frameEntryOptions,
          liveFromIndex: input.liveFromIndex,
          follow,
          scrollTop: input.scrollTop ?? input.transcriptState.scrollTop,
          anchor: follow ? null : input.anchor ?? null,
        })
      : {
          lines: [],
          totalLines: 0,
          maxScrollTop: 0,
          scrollTop: input.scrollTop ?? input.transcriptState.scrollTop,
          follow,
          hiddenAbove: 0,
          hiddenBelow: 0,
          anchor: null,
          visibleEntryCount: 0,
        };

  let middleLines: StyledLine[] = [];
  if (viewportHeight > 0) {
    if (entries.length > 0 && viewport.lines.length > 0) {
      middleLines = viewport.lines.map((line) => fitStyledLine(line, contentWidth));
    } else if (loadingSession) {
      middleLines = [
        lineFromSegments([
          segment(
            truncateEnd(theme.ascii ? 'Loading session...' : 'Loading session…', contentWidth, theme.glyphs.ellipsis),
            { dim: true, italic: true, color: roleColor(theme, 'muted') },
          ),
        ]),
      ];
    } else if (!welcomeShown) {
      middleLines = [
        lineFromSegments([
          segment(
            truncateEnd(
              theme.ascii ? 'No messages yet - type a prompt below.' : 'No messages yet — type a prompt below.',
              contentWidth,
              theme.glyphs.ellipsis,
            ),
            { dim: true, color: roleColor(theme, 'muted') },
          ),
        ]),
      ];
    }
    while (middleLines.length < viewportHeight) middleLines.push(emptyLine());
    middleLines = middleLines.slice(0, viewportHeight);
  }

  let status = statusLines(input.state, statusWidth, theme, {
    hasDraft: input.input.text.trim() !== '',
    ctrlCArmed: input.ctrlCArmed,
    scrolled,
    scrollTop: viewport.scrollTop,
    totalLines: viewport.totalLines,
    viewportHeight,
    newLines: input.newLines ?? 0,
    showMeta: statusRowCount >= 2,
    resendHint: input.state.status === 'error' && input.input.text.trim() === '',
  });
  status = status.slice(0, statusRowCount);

  const prefixLines = [
    ...headerLines,
    ...middleLines,
    ...activityAllowed,
    ...steeringAllowed,
    ...todoAllowed,
    ...overlayAllowed,
    ...queueAllowed,
  ].map((line) => placeInColumns(line, margin, columns, contentWidth));
  const composerPlaced = composerLines.map((line) =>
    placeInColumns(line, composerOffset, columns, composerColumnWidth),
  );
  const statusPlaced = status.map((line) =>
    placeInColumns(line, statusOffset, columns, statusWidth),
  );
  const bodyLines = [...prefixLines, ...composerPlaced, ...statusPlaced].slice(0, rows);
  if (bodyLines.length === 0) {
    bodyLines.push(
      placeInColumns(
        lineFromSegments([
          segment(
            truncateEnd(theme.ascii ? 'No messages yet - type a prompt below.' : 'No messages yet — type a prompt below.', contentWidth, theme.glyphs.ellipsis),
            { dim: true },
          ),
        ]),
        margin,
        columns,
        contentWidth,
      ),
    );
  }
  const lines = bodyLines;

  return {
    lines,
    width: columns,
    height: rows,
    viewport,
    cursor: null,
    scrolled,
  };
}

export interface StickyFooterInput {
  state: AgentState;
  columns: number;
  rows: number;
  theme: Theme;
  input: InputState;
  queue: QueueState;
  steering?: readonly string[];
  overlay: FullscreenOverlayState;
  expandedPastes: boolean;
  startedAt: number | null;
  clockTick: number;
  ctrlCArmed: boolean;
  activityLabel?: string;
  now?: number;
  background?: BackgroundStatus;
  detach?: boolean;
  home?: boolean;
}

export interface StickyFooterResult {
  lines: StyledLine[];
  width: number;
  height: number;
  contentWidth: number;
  margin: number;
  composerRows: number;
  statusRows: number;
}


/** Stable scroll-region footer band height for the current size (independent of state/overlays). */
export function stickyBaseHeight(
  columns: number,
  rows: number,
  options: { home?: boolean } = {},
): number {
  const width = Math.max(1, Math.floor(columns) || 80);
  const height = Math.max(1, Math.floor(rows) || 24);
  const home = options.home === true;
  const homeWidth = Math.min(width, HOME_VIEW_MAX_WIDTH);
  const composerWidth = home ? homeWidth : width;
  let showShortcut = height >= 12;
  let showMeta = height >= 4 && height > 6;
  if (height <= 1) {
    showShortcut = false;
    showMeta = false;
  }
  let statusRows = (showMeta ? 1 : 0) + (showShortcut ? 1 : 0);
  const maxTotal = height >= 2 ? height - 1 : 1;
  if (statusRows > maxTotal - 1) {
    showShortcut = false;
    statusRows = showMeta ? 1 : 0;
    if (statusRows > maxTotal - 1) {
      showMeta = false;
      statusRows = 0;
    }
  }
  const composerBudget = Math.max(1, maxTotal - statusRows);
  const narrowOneLine = width < 30;
  const bordered = !narrowOneLine && composerWidth >= 40 && composerBudget >= 3 && height >= 8;
  const composerRows = bordered ? 3 : 1;
  return Math.min(maxTotal, statusRows + composerRows);
}

export const MAX_STICKY_COMPOSER_ROWS = 5;

function fitStickyComposer(
  input: InputState,
  contentWidth: number,
  theme: Theme,
  expandedPastes: boolean,
  budget: number,
  bordered: boolean,
  active = false,
): StyledLine[] {
  const safeBudget = Math.max(1, budget);
  if (!bordered) {
    const maxRows = Math.min(safeBudget, MAX_STICKY_COMPOSER_ROWS);
    const lines = composerContent(input, contentWidth, theme, expandedPastes, maxRows, {
      bordered: false,
      active,
    });
    return lines.length <= safeBudget ? lines : lines.slice(0, safeBudget);
  }
  for (
    let maxRows = Math.min(MAX_INPUT_ROWS, MAX_STICKY_COMPOSER_ROWS - 2, Math.max(1, safeBudget - 2));
    maxRows >= 1;
    maxRows -= 1
  ) {
    const lines = composerContent(input, contentWidth, theme, expandedPastes, maxRows, {
      bordered: true,
      active,
    });
    if (lines.length <= safeBudget) return lines;
  }
  return composerContent(input, contentWidth, theme, expandedPastes, 1, {
    bordered: false,
    active,
  }).slice(0, safeBudget);
}

/** Pure sticky-footer builder: activity/overlay/queue + composer + status, clamped to the terminal. */
export function buildStickyFooter(input: StickyFooterInput): StickyFooterResult {
  const columns = Math.max(1, Math.floor(input.columns) || 80);
  const rows = Math.max(1, Math.floor(input.rows) || 24);
  const theme = input.theme;
  const margin = columns >= 14 ? 1 : 0;
  const contentWidth = Math.max(1, columns - margin * 2);
  const home = input.home === true;
  const homeWidth = Math.min(columns, HOME_VIEW_MAX_WIDTH);
  const composerWidth = home ? homeWidth : columns;
  const composerOffset = home ? Math.max(0, Math.floor((columns - homeWidth) / 2)) : 0;
  const statusWidth = contentWidth;
  const statusOffset = margin;
  const now = input.now ?? Date.now();
  const active = input.state.status === 'streaming' || input.state.status === 'awaiting_approval';

  let showShortcut = rows >= 12;
  let showMeta = rows >= 4 && rows > 6;
  if (rows <= 1) {
    showShortcut = false;
    showMeta = false;
  }
  let statusRows = (showMeta ? 1 : 0) + (showShortcut ? 1 : 0);
  const maxTotal = rows >= 2 ? rows - 1 : 1;
  if (statusRows > maxTotal - 1) {
    showShortcut = false;
    statusRows = showMeta ? 1 : 0;
    if (statusRows > maxTotal - 1) {
      showMeta = false;
      statusRows = 0;
    }
  }

  const composerBudget = Math.max(1, maxTotal - statusRows);
  const narrowOneLine = columns < 30;
  const bordered = !narrowOneLine && composerWidth >= 40 && composerBudget >= 3 && rows >= 8;
  const composerLines = fitStickyComposer(
    input.input,
    composerWidth,
    theme,
    input.expandedPastes,
    narrowOneLine ? 1 : composerBudget,
    bordered,
    active,
  );

  const overlayLines: StyledLine[] = [];
  if (input.overlay.pendingApproval) {
    const approvalBudget = Math.max(1, maxTotal - composerLines.length - statusRows);
    overlayLines.push(
      ...renderApprovalOverlay(
        input.overlay.pendingApproval,
        input.overlay.approvalSelection,
        contentWidth,
        theme,
        { maxRows: approvalBudget },
      ),
    );
  } else if (input.overlay.picker) {
    overlayLines.push(...renderPickerOverlay(input.overlay.picker, contentWidth, theme));
  } else if (input.overlay.confirmLogout) {
    overlayLines.push(...renderConfirmLogoutOverlay(contentWidth, theme));
  } else if (input.overlay.paletteOpen) {
    overlayLines.push(
      ...renderPaletteOverlay(input.input.text, input.overlay.paletteSelection, contentWidth, theme),
    );
  } else if (input.overlay.mentionCandidates.length > 0 || input.overlay.mentionQuery) {
    overlayLines.push(
      ...renderMentionOverlay(
        input.overlay.mentionCandidates,
        input.overlay.mentionSelection,
        contentWidth,
        theme,
        input.overlay.mentionQuery?.query,
      ),
    );
  }

  const queuePreview = queuePreviewLines(input.queue.items, contentWidth, theme);
  const queueLines = queuePreview.map((line) =>
    lineFromSegments([
      segment(line.text, {
        color:
          line.kind === 'header'
            ? roleColor(theme, 'accent')
            : line.kind === 'item'
              ? roleColor(theme, 'assistant')
              : undefined,
        dim: line.kind !== 'header',
        italic: line.kind === 'item',
      }),
    ]),
  );
  const steeringLines = steeringPreviewLines(input.steering ?? [], theme).map((line) =>
    lineFromSegments([
      segment(truncateEnd(line.text, contentWidth, theme.glyphs.ellipsis), {
        color: roleColor(theme, 'accent'),
        italic: true,
      }),
    ]),
  );
  const todoLines = renderTodoPanelLines(input.state.todos ?? [], contentWidth, theme, {
    maxItems: 4,
  });

  const activityText = input.state.activity
    ? input.state.activity
    : active
      ? formatActivityLine(input.state, {
          startedAt: input.startedAt,
          now,
          tick: input.clockTick,
          ascii: theme.ascii,
          label: input.activityLabel,
          model: displayModel(),
        })
      : '';
  const activityLines: StyledLine[] =
    activityText !== ''
      ? [
          lineFromSegments([
            segment(truncateEnd(activityText, contentWidth, theme.glyphs.ellipsis), {
              color: roleColor(theme, active ? 'assistant' : 'warning'),
              bold: Boolean(input.state.activity),
            }),
          ]),
        ]
      : [];

  let extraBudget = Math.max(
    0,
    maxTotal - composerLines.length - statusRows,
  );
  const overlayAllowed = overlayLines.slice(0, extraBudget);
  extraBudget -= overlayAllowed.length;
  const activityReplacesMeta = active && showMeta && activityLines.length > 0;
  const activityAllowed = activityReplacesMeta
    ? []
    : activityLines.slice(0, Math.min(1, extraBudget));
  extraBudget -= activityAllowed.length;
  const todoAllowed = todoLines.slice(0, Math.min(todoLines.length, extraBudget));
  extraBudget -= todoAllowed.length;
  const steeringAllowed = steeringLines.slice(0, Math.min(1, extraBudget));
  extraBudget -= steeringAllowed.length;
  const queueAllowed = queueLines.slice(0, Math.min(3, extraBudget));
  extraBudget -= queueAllowed.length;

  const status = statusLines(input.state, statusWidth, theme, {
    hasDraft: input.input.text.trim() !== '',
    ctrlCArmed: input.ctrlCArmed,
    scrolled: false,
    scrollTop: 0,
    totalLines: 0,
    viewportHeight: 1,
    newLines: 0,
    showMeta,
    showHint: showShortcut,
    background: input.background,
    detach: input.detach,
    resendHint: input.state.status === 'error' && input.input.text.trim() === '',
  }).slice(0, statusRows);
  if (activityReplacesMeta && status.length > 0 && activityLines[0]) {
    status[0] = activityLines[0];
  }

  const regularPlaced = [
    ...activityAllowed,
    ...steeringAllowed,
    ...todoAllowed,
    ...overlayAllowed,
    ...queueAllowed,
  ].map((line) => placeInColumns(line, margin, columns, contentWidth));
  const composerPlaced = composerLines.map((line) =>
    placeInColumns(line, composerOffset, columns, composerWidth),
  );
  const statusPlaced = status.map((line) =>
    placeInColumns(line, statusOffset, columns, statusWidth),
  );
  const body: StyledLine[] = [...regularPlaced, ...composerPlaced, ...statusPlaced];
  const clipped = body.slice(0, maxTotal);
  return {
    lines: clipped,
    width: columns,
    height: clipped.length,
    contentWidth,
    margin,
    composerRows: composerLines.length,
    statusRows,
  };
}

export function overlayRowsFor(overlay: FullscreenOverlayState): number {
  if (overlay.pendingApproval) return 11;
  if (overlay.picker) return sessionPickerOverlayRows(overlay.picker.sessions.length);
  if (overlay.confirmLogout) return CONFIRM_LOGOUT_ROWS;
  if (overlay.paletteOpen) return paletteOverlayRows('');
  if (overlay.mentionCandidates.length > 0 || overlay.mentionQuery) {
    return mentionOverlayRows(overlay.mentionCandidates.length);
  }
  return 0;
}

export function parseFpsEnv(env: NodeJS.ProcessEnv = process.env): number {
  const interval = resolveFrameIntervalMs(env);
  return interval > 0 ? Math.round(1000 / interval) : DEFAULT_FPS;
}

export function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

export { styledLineText };
