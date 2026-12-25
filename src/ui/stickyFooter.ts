/** Inline sticky-footer terminal controller using DECSTBM scroll regions (composer pinned at bottom). */

import {
  DISABLE_AUTOWRAP,
  ENABLE_AUTOWRAP,
  HIDE_CURSOR,
  RESET_SCROLL_REGION,
  SHOW_CURSOR,
  CLEAR_SCREEN_AND_SCROLLBACK,
  enterScrollRegion,
} from './terminal.js';
import { renderFrameRows } from './fullscreen.js';
import type { StyledLine } from './entryLines.js';
import type { Theme } from './theme.js';

export { resolveStickyFooter, type StickySupportInput } from './terminalSupport.js';

/** Below these dimensions the scroll-region footer is skipped in favour of a compact plain repaint. */
export const STICKY_MIN_ROWS = 8;
export const STICKY_MIN_COLUMNS = 24;

export function isCompactStickySize(columns: number, rows: number): boolean {
  return rows < STICKY_MIN_ROWS || columns < STICKY_MIN_COLUMNS;
}

export interface StickyTerminalOptions {
  write: (data: string) => void;
  theme: Theme;
  columns?: number;
  rows?: number;
}

export interface StickyFrameInput {
  /** Footer lines (compat alias for `footer`). */
  reserved?: readonly StyledLine[];
  /** Actual footer lines: bottom `baseHeight` form the stable base band, earlier rows are overlays. */
  footer?: readonly StyledLine[];
  /** Stable scroll-region footer band height; stays constant during a session. */
  baseHeight?: number;
  /** Fixed-origin live block painted above the base band. */
  live?: readonly StyledLine[];
  /** High-water anchor height for the live block origin (never shrinks while active). */
  liveAnchorHeight?: number;
  /** Compact-screen transcript tail painted above the footer. */
  transcript?: readonly StyledLine[];
  /** Finalized transcript/local lines committed to scrollback in this frame (once each). */
  scrollback?: readonly StyledLine[];
}

function emptyLine(): StyledLine {
  return { segments: [{ text: '' }] };
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

/**
 * Owns the bottom scroll region and cursor invariant.
 *
 * The scroll region is established once per geometry at `1;<rows - baseHeight>`
 * and never changes while streaming or while footer/overlay heights fluctuate.
 * Footer lines above the stable base band and the fixed-origin live block are
 * painted as temporary overlays inside the scroll region using relative moves
 * only; when an overlay closes the underlying transcript row is restored from
 * the tracked tail. Scrollback commits append through the scroll region without
 * changing geometry or emitting `\n`-scroll during submit.
 */
export class StickyTerminal {
  private active = false;
  private suspended = false;
  private columns: number;
  private rows: number;
  private baseHeight = 0;
  private geometryReady = false;
  private regionTop: number;
  private baseRows: string[] = [];
  private overlayRows = new Map<number, string>();
  private tail: string[] = [];
  private compactFrame: string[] = [];
  private paintedRows = new Set<number>();
  private pendingResizeShrink = false;

  constructor(private readonly options: StickyTerminalOptions) {
    this.columns = Math.max(1, Math.floor(options.columns ?? 80));
    this.rows = Math.max(1, Math.floor(options.rows ?? 24));
    this.regionTop = this.rows;
    this.tail = Array.from({ length: this.rows }, () => '');
  }

  get isActive(): boolean {
    return this.active;
  }

  get reserved(): number {
    return this.baseHeight;
  }

  get top(): number {
    return this.regionTop;
  }

  get compact(): boolean {
    return isCompactStickySize(this.columns, this.rows);
  }

  private write(data: string): void {
    if (data !== '') this.options.write(data);
  }

  enter(): void {
    if (this.active || this.suspended) return;
    this.active = true;
    this.write(`${DISABLE_AUTOWRAP}${HIDE_CURSOR}`);
  }

  /** Allow repainting again after SIGCONT following suspend(). */
  resume(): void {
    this.suspended = false;
  }

  private resetStateForGeometry(nextRows: number): void {
    this.baseHeight = 0;
    this.geometryReady = false;
    this.regionTop = nextRows;
    this.baseRows = [];
    this.overlayRows.clear();
    this.compactFrame = [];
    this.paintedRows.clear();
    this.tail = Array.from({ length: nextRows }, () => '');
  }

  resize(columns: number, rows: number): void {
    const nextColumns = Math.max(1, Math.floor(columns) || 1);
    const nextRows = Math.max(1, Math.floor(rows) || 1);
    if (nextColumns === this.columns && nextRows === this.rows) return;
    const previousRows = this.rows;
    let output = '';
    if (this.active) {
      output += RESET_SCROLL_REGION;
      for (const row of [...this.paintedRows].sort((a, b) => a - b)) {
        if (row >= 1 && row <= nextRows) output += `\x1b[${row};1H\x1b[2K`;
      }
      output += `\x1b[${nextRows};1H`;
    }
    this.columns = nextColumns;
    this.rows = nextRows;
    this.resetStateForGeometry(nextRows);
    this.pendingResizeShrink = this.active && nextRows < previousRows;
    if (this.active) this.write(output);
  }

  private updateTailForScrollUp(count: number): void {
    const top = this.regionTop;
    if (top <= 0 || count <= 0) return;
    const delta = Math.min(count, top);
    const next = this.tail.slice(delta);
    while (next.length < top) next.push('');
    for (let index = 0; index < top; index += 1) this.tail[index] = next[index] ?? '';
  }

  private updateTailForScrollRow(row: string): void {
    const top = this.regionTop;
    if (top <= 0) return;
    if (top === 1) {
      this.tail[0] = '';
      return;
    }
    const next = this.tail.slice(1, top - 1);
    next.push(row, '');
    for (let index = 0; index < top; index += 1) {
      this.tail[index] = next[index] ?? '';
    }
  }

  private paintRelativeRows(
    changes: Array<{ row: number; content: string }>,
  ): string {
    if (changes.length === 0) return '';
    let output = '';
    let cursorOffset = 0;
    for (const change of [...changes].sort((a, b) => a.row - b.row)) {
      const targetOffset = change.row - this.regionTop;
      const delta = targetOffset - cursorOffset;
      if (delta > 0) output += `\x1b[${delta}B`;
      else if (delta < 0) output += `\x1b[${-delta}A`;
      output += `\r\x1b[2K${change.content}`;
      cursorOffset = targetOffset;
    }
    if (cursorOffset > 0) output += `\x1b[${cursorOffset}A`;
    else if (cursorOffset < 0) output += `\x1b[${-cursorOffset}B`;
    output += '\r';
    return output;
  }

  private ensureGeometry(requestedBase: number): string {
    const maxBase = this.rows >= 2 ? this.rows - 1 : this.rows;
    const nextBase = clampInt(requestedBase, 0, maxBase);
    const nextTop = Math.max(1, this.rows - nextBase);
    if (this.geometryReady && nextBase === this.baseHeight && nextTop === this.regionTop) return '';
    let output = '';
    if (this.active) {
      output += RESET_SCROLL_REGION;
      for (const row of [...this.paintedRows].sort((a, b) => a - b)) {
        if (row >= 1 && row <= this.rows) output += `\x1b[${row};1H\x1b[2K`;
      }
    }
    this.baseHeight = nextBase;
    this.regionTop = nextTop;
    this.geometryReady = true;
    this.baseRows = [];
    this.overlayRows.clear();
    this.compactFrame = [];
    this.paintedRows.clear();
    this.tail = Array.from({ length: this.rows }, () => '');
    if (this.active) {
      output += `${enterScrollRegion(nextTop)}\x1b[${nextTop};1H`;
    }
    return output;
  }

  private renderScrollbackRows(lines: readonly StyledLine[]): string[] {
    if (lines.length === 0) return [];
    return renderFrameRows(lines, this.columns, lines.length, this.options.theme);
  }

  private paintCompact(input: StickyFrameInput): void {
    const footerLines = input.footer ?? input.reserved ?? [];
    const maxTotal = this.rows >= 2 ? this.rows - 1 : 1;
    const footerHeight = Math.min(footerLines.length, maxTotal);
    const footerRendered =
      footerHeight > 0
        ? renderFrameRows(
            footerLines.slice(footerLines.length - footerHeight),
            this.columns,
            footerHeight,
            this.options.theme,
          )
        : [];
    const transcriptLines = input.transcript ?? [];
    const available = Math.max(0, this.rows - footerHeight);
    const transcriptRendered =
      available > 0 && transcriptLines.length > 0
        ? renderFrameRows(
            transcriptLines.slice(Math.max(0, transcriptLines.length - available)),
            this.columns,
            available,
            this.options.theme,
          )
        : Array.from({ length: available }, () => renderFrameRows([emptyLine()], this.columns, 1, this.options.theme)[0] ?? '');
    const full = [...transcriptRendered, ...footerRendered].slice(-this.rows);
    while (full.length < this.rows) full.unshift(renderFrameRows([emptyLine()], this.columns, 1, this.options.theme)[0] ?? '');
    const changed: number[] = [];
    for (let row = 0; row < this.rows; row += 1) {
      if (this.compactFrame[row] !== full[row]) changed.push(row);
    }
    if (changed.length === 0) return;
    let output = '';
    for (const row of changed) {
      output += `\x1b[${row + 1};1H\x1b[2K${full[row] ?? ''}`;
    }
    output += `\x1b[${this.rows};1H`;
    this.write(output);
    this.compactFrame = full;
    this.paintedRows = new Set(Array.from({ length: this.rows }, (_, index) => index + 1));
  }

  /**
   * Atomically paint one frame: commit scrollback rows through the scroll
   * region, diff the stable base footer and paint/restore fixed-origin live and
   * footer-extra overlays using relative moves only.
   */
  paintFrame(input: StickyFrameInput): void {
    if (this.suspended) return;
    if (!this.active) this.enter();
    if (this.compact) {
      this.paintCompact(input);
      return;
    }
    const footerLines = input.footer ?? input.reserved ?? [];
    const requestedBase = input.baseHeight ?? footerLines.length;
    let output = this.ensureGeometry(requestedBase);
    const baseHeight = this.baseHeight;
    const maxTotal = this.rows >= 2 ? this.rows - 1 : 1;
    const clippedFooter = footerLines.length > maxTotal ? footerLines.slice(footerLines.length - maxTotal) : footerLines;
    const baseLinesRaw = clippedFooter.slice(Math.max(0, clippedFooter.length - baseHeight));
    const baseLines: StyledLine[] = [];
    while (baseLines.length < baseHeight - baseLinesRaw.length) baseLines.push(emptyLine());
    baseLines.push(...baseLinesRaw);
    const extraFooterLines = clippedFooter.slice(0, Math.max(0, clippedFooter.length - baseHeight));
    const baseRendered =
      baseHeight > 0
        ? renderFrameRows(baseLines, this.columns, baseHeight, this.options.theme)
        : [];
    const liveRaw = input.live ?? [];
    const maxLiveRows = Math.max(0, this.regionTop - extraFooterLines.length - 1);
    const liveLines = liveRaw.slice(0, maxLiveRows);
    const liveRendered =
      liveLines.length > 0
        ? renderFrameRows(liveLines, this.columns, liveLines.length, this.options.theme)
        : [];
    const extraRendered =
      extraFooterLines.length > 0
        ? renderFrameRows(extraFooterLines, this.columns, extraFooterLines.length, this.options.theme)
        : [];

    const desiredOverlay = new Map<number, string>();
    let liveStartRow = 0;
    if (liveRendered.length > 0) {
      const anchor = Math.max(liveRendered.length, input.liveAnchorHeight ?? liveRendered.length);
      liveStartRow = Math.max(1, this.regionTop - extraRendered.length - anchor + 1);
      liveRendered.slice(Math.max(0, 1 - liveStartRow)).forEach((row, index) => {
        const target = liveStartRow + index;
        if (target >= 1 && target <= this.regionTop) desiredOverlay.set(target, row);
      });
    }
    if (extraRendered.length > 0) {
      const start = Math.max(1, this.regionTop - extraRendered.length + 1);
      extraRendered.slice(Math.max(0, 1 - start)).forEach((row, index) => {
        const target = start + index;
        if (target >= 1 && target <= this.regionTop) desiredOverlay.set(target, row);
      });
    }

    let scrolled = false;
    const hasCommitted = Boolean(input.scrollback && input.scrollback.length > 0);
    if (this.overlayRows.size > 0 && (hasCommitted || liveStartRow > 0)) {
      const restore = [...this.overlayRows.keys()].map((row) => ({
        row,
        content: row <= this.regionTop ? this.tail[row - 1] ?? '' : '',
      }));
      output += this.paintRelativeRows(restore);
      this.overlayRows = new Map();
    }
    if (hasCommitted) {
      if (this.pendingResizeShrink) {
        const push = Math.min(this.rows, Math.max(1, this.regionTop));
        output += '\n'.repeat(push);
        this.updateTailForScrollUp(push);
        this.pendingResizeShrink = false;
      }
      const rows = this.renderScrollbackRows(input.scrollback!);
      for (const row of rows) {
        output += `${row}\r\n`;
        this.updateTailForScrollRow(row);
        scrolled = true;
      }
    } else if (this.pendingResizeShrink) {
      this.pendingResizeShrink = false;
    }
    if (liveRendered.length > 0 && extraRendered.length === 0) {
      // Keep committed transcript above the live overlay without overwriting it.
      let lowestContent = 0;
      for (let row = liveStartRow; row <= this.regionTop - 1; row += 1) {
        if ((this.tail[row - 1] ?? '').trim() !== '') lowestContent = row;
      }
      if (lowestContent > 0) {
        const delta = Math.min(this.regionTop, lowestContent - liveStartRow + 1);
        if (delta > 0) {
          output += '\n'.repeat(delta);
          this.updateTailForScrollUp(delta);
          scrolled = true;
        }
      }
    }

    const changes = new Map<number, string>();
    for (let index = 0; index < baseHeight; index += 1) {
      const row = this.regionTop + 1 + index;
      const content = baseRendered[index] ?? '';
      if (this.baseRows[index] !== content) changes.set(row, content);
    }
    for (const row of this.overlayRows.keys()) {
      if (!desiredOverlay.has(row)) {
        const restored = row <= this.regionTop ? this.tail[row - 1] ?? '' : '';
        changes.set(row, restored);
      }
    }
    for (const [row, content] of desiredOverlay.entries()) {
      if (scrolled || this.overlayRows.get(row) !== content) changes.set(row, content);
    }

    if (changes.size > 0) {
      output += this.paintRelativeRows([...changes.entries()].map(([row, content]) => ({ row, content })));
    }

    this.baseRows = baseRendered;
    this.overlayRows = desiredOverlay;
    this.paintedRows = new Set<number>();
    for (let index = 0; index < baseHeight; index += 1) {
      this.paintedRows.add(this.regionTop + 1 + index);
    }
    for (const row of desiredOverlay.keys()) this.paintedRows.add(row);
    if (output !== '') this.write(output);
  }

  /** Paint the reserved live/footer rows at the bottom and recompute the scroll region. */
  paintReserved(lines: readonly StyledLine[]): void {
    this.suspended = false;
    this.paintFrame({ footer: lines });
  }

  /** Emit lines into the normal scrollback (top scroll region) without touching the footer. */
  writeScrollback(lines: readonly StyledLine[]): void {
    if (!this.active) this.enter();
    if (lines.length === 0 || this.compact) return;
    if (!this.geometryReady) {
      this.paintFrame({ footer: [] });
    }
    let output = '';
    if (this.overlayRows.size > 0) {
      const restore = [...this.overlayRows.keys()].map((row) => ({
        row,
        content: row <= this.regionTop ? this.tail[row - 1] ?? '' : '',
      }));
      output += this.paintRelativeRows(restore);
      this.overlayRows = new Map();
    }
    const rows = this.renderScrollbackRows(lines);
    for (const row of rows) {
      output += `${row}\r\n`;
      this.updateTailForScrollRow(row);
    }
    this.write(output);
  }

  /** Clear screen and scrollback (used by /new and session attach), then redraw footer. */
  clearAll(): void {
    if (!this.active) this.enter();
    this.write(`${RESET_SCROLL_REGION}${CLEAR_SCREEN_AND_SCROLLBACK}`);
    this.resetStateForGeometry(this.rows);
    this.pendingResizeShrink = false;
  }

  /** Reset the scroll region, clear footer rows and show the cursor for a clean exit/suspend. */
  restore(): void {
    this.suspended = false;
    if (!this.active) return;
    this.active = false;
    let output = RESET_SCROLL_REGION;
    const clearRows = [...this.paintedRows].sort((a, b) => a - b);
    for (const row of clearRows) {
      if (row >= 1 && row <= this.rows) output += `\x1b[${row};1H\x1b[2K`;
    }
    const start = clearRows[0] ?? 1;
    output += `\x1b[${start};1H`;
    output += `${ENABLE_AUTOWRAP}${SHOW_CURSOR}`;
    this.write(output);
    this.resetStateForGeometry(this.rows);
    this.pendingResizeShrink = false;
  }

  /** Reset region/state without clearing content (used before suspend). */
  suspend(): void {
    if (!this.active) return;
    this.active = false;
    this.suspended = true;
    this.write(`${RESET_SCROLL_REGION}${ENABLE_AUTOWRAP}${SHOW_CURSOR}`);
    this.resetStateForGeometry(this.rows);
  }

  screenRows(): string[] {
    if (this.compact) return [...this.compactFrame];
    const rows: string[] = [];
    for (let row = 1; row <= this.rows; row += 1) {
      const overlay = this.overlayRows.get(row);
      if (overlay !== undefined) rows.push(overlay);
      else if (row <= this.regionTop) rows.push(this.tail[row - 1] ?? '');
      else rows.push(this.baseRows[row - (this.regionTop + 1)] ?? '');
    }
    return rows;
  }
}
