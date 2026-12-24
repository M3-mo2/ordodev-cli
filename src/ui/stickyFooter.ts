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
  /** Reserved live/footer rows, bottom-aligned; length must stay stable during a turn. */
  reserved: readonly StyledLine[];
  /** Finalized transcript/local lines committed to scrollback in this frame (once each). */
  scrollback?: readonly StyledLine[];
}

/**
 * Owns the bottom scroll region and cursor invariant.
 *
 * Invariant after every operation: the scroll region is `CSI 1;<top>r`, the
 * cursor sits at `(top, 1)` (the last row of scrollback), and the bottom
 * `reservedHeight` rows are free for the live/footer region. Streaming/footer
 * redraws use relative cursor moves + erase-line only and never clear or
 * rewrite scrollback; geometry changes are limited to first paint, resize,
 * session reset or committing a new reserved budget.
 */
export class StickyTerminal {
  private active = false;
  private suspended = false;
  private columns: number;
  private rows: number;
  private reservedHeight = 0;
  private regionTop: number;
  private renderedFrame: string[] = [];
  private renderedStartRow = 0;
  private pendingResizeShrink = false;

  constructor(private readonly options: StickyTerminalOptions) {
    this.columns = Math.max(1, Math.floor(options.columns ?? 80));
    this.rows = Math.max(1, Math.floor(options.rows ?? 24));
    this.regionTop = this.rows;
  }

  get isActive(): boolean {
    return this.active;
  }

  get reserved(): number {
    return this.reservedHeight;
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

  resize(columns: number, rows: number): void {
    const nextColumns = Math.max(1, Math.floor(columns) || 1);
    const nextRows = Math.max(1, Math.floor(rows) || 1);
    if (nextColumns === this.columns && nextRows === this.rows) return;
    const previousRows = this.rows;
    const previousStart = this.renderedStartRow;
    const previousHeight = this.renderedFrame.length;
    const nextCompact = isCompactStickySize(nextColumns, nextRows);
    let output = '';
    if (this.active) {
      // 1. Reset the old scroll region first so no stale DECSTBM bounds survive the resize.
      output += RESET_SCROLL_REGION;
      // 2. Erase previously drawn footer/live rows that still exist in the new geometry.
      if (previousHeight > 0 && previousStart > 0) {
        const clearStart = Math.max(1, previousStart);
        const clearEnd = Math.min(nextRows, previousStart + previousHeight - 1);
        for (let row = clearStart; row <= clearEnd; row += 1) {
          output += `\x1b[${row};1H\x1b[2K`;
        }
      }
      // 3. Clamp the cursor into the new (possibly much shorter) screen before any region setup.
      output += `\x1b[${nextRows};1H`;
    }
    this.columns = nextColumns;
    this.rows = nextRows;
    this.reservedHeight = 0;
    this.regionTop = this.rows;
    this.renderedFrame = [];
    this.renderedStartRow = 0;
    this.pendingResizeShrink = this.active && nextRows < previousRows;
    if (!this.active) {
      if (output !== '') this.write(output);
      return;
    }
    // Leave the reset full-screen region in place; paintFrame preserves visible
    // scroll content by scrolling it into scrollback before painting the footer.
    void nextCompact;
    this.write(output);
  }

  private maxReserved(): number {
    return this.rows >= 2 ? this.rows - 1 : this.rows;
  }

  private buildGeometryChange(prevTop: number, prevHeight: number, nextTop: number, nextHeight: number): string {
    let out = '';
    if (prevHeight === 0) {
      out += `${RESET_SCROLL_REGION}${enterScrollRegion(nextTop)}\x1b[${nextTop};1H`;
    } else if (nextHeight > prevHeight) {
      const delta = nextHeight - prevHeight;
      // Grow upward: scroll the old scroll region up to free rows without losing transcript content.
      out += '\n'.repeat(delta);
      out += `${RESET_SCROLL_REGION}${enterScrollRegion(nextTop)}\x1b[${nextTop};1H`;
    } else {
      // Shrink: erase only the old reserved rows (they were footer/live), never scrollback above them.
      out += RESET_SCROLL_REGION;
      for (let row = Math.min(prevTop + 1, this.rows); row <= this.rows; row += 1) {
        out += `\x1b[${row};1H\x1b[2K`;
      }
      out += `${enterScrollRegion(nextTop)}\x1b[${nextTop};1H`;
    }
    this.regionTop = nextTop;
    this.reservedHeight = nextHeight;
    this.renderedFrame = [];
    return out;
  }

  private buildReservedDiff(rows: readonly string[], height: number): string {
    let output = '';
    let cursorOffset = 0;
    let changed = false;
    for (let index = 0; index < height; index += 1) {
      const row = rows[index] ?? '';
      if (this.renderedFrame[index] === row) continue;
      changed = true;
      const targetOffset = index + 1;
      const delta = targetOffset - cursorOffset;
      if (delta > 0) output += `\x1b[${delta}B`;
      else if (delta < 0) output += `\x1b[${-delta}A`;
      output += `\r\x1b[2K${row}`;
      cursorOffset = targetOffset;
    }
    if (!changed) return '';
    if (cursorOffset !== 0) output += `\x1b[${cursorOffset}A`;
    output += '\r';
    return output;
  }

  private buildScrollback(lines: readonly StyledLine[]): string {
    if (lines.length === 0) return '';
    const rows = renderFrameRows(lines, this.columns, lines.length, this.options.theme);
    let output = '';
    for (const row of rows) output += `${row}\r\n`;
    return output;
  }

  private paintCompact(input: StickyFrameInput): void {
    const reservedLines = input.reserved;
    const height = Math.min(Math.max(0, reservedLines.length), this.maxReserved());
    const rows =
      height > 0
        ? renderFrameRows(reservedLines.slice(0, height), this.columns, height, this.options.theme)
        : [];
    const startRow = height > 0 ? this.rows - height + 1 : 0;
    const unchanged =
      !this.pendingResizeShrink &&
      startRow === this.renderedStartRow &&
      rows.length === this.renderedFrame.length &&
      rows.every((row, index) => row === this.renderedFrame[index]);
    if (unchanged) return;
    let output = '';
    if (this.pendingResizeShrink) {
      // Push lines that would be overwritten by the footer into native scrollback.
      output += '\n'.repeat(Math.min(this.rows, height));
      this.pendingResizeShrink = false;
    }
    if (this.renderedFrame.length > 0 && this.renderedStartRow > 0) {
      for (let index = 0; index < this.renderedFrame.length; index += 1) {
        const row = this.renderedStartRow + index;
        if (row >= 1 && row <= this.rows) output += `\x1b[${row};1H\x1b[2K`;
      }
    }
    if (height > 0) {
      for (let index = 0; index < rows.length; index += 1) {
        output += `\x1b[${startRow + index};1H\x1b[2K${rows[index]}`;
      }
      output += `\x1b[${this.rows};1H`;
    } else {
      output += `\x1b[${this.rows};1H`;
    }
    this.write(output);
    this.renderedFrame = rows;
    this.renderedStartRow = startRow;
    this.reservedHeight = height;
    this.regionTop = this.rows;
  }

  /**
   * Atomically paint one frame: diff the reserved live/footer rows in place and
   * append newly finalized scrollback lines in a single terminal write.
   */
  paintFrame(input: StickyFrameInput): void {
    if (this.suspended) return;
    if (!this.active) this.enter();
    if (this.compact) {
      this.paintCompact(input);
      return;
    }
    const reservedLines = input.reserved;
    const height = Math.min(Math.max(0, reservedLines.length), this.maxReserved());
    const nextTop = Math.max(1, this.rows - height);
    const prevTop = this.regionTop;
    const prevHeight = this.reservedHeight;
    let output = '';
    if (this.pendingResizeShrink) {
      if (height > 0) output += '\n'.repeat(Math.min(this.rows, height));
      this.pendingResizeShrink = false;
      // Force geometry re-establishment after the scrollback-preserving scroll.
      this.regionTop = this.rows;
      this.reservedHeight = 0;
    }
    const effectivePrevTop = this.regionTop;
    const effectivePrevHeight = this.reservedHeight;
    if (height !== effectivePrevHeight || nextTop !== effectivePrevTop) {
      output += this.buildGeometryChange(effectivePrevTop, effectivePrevHeight, nextTop, height);
    }

    if (height > 0) {
      const rows = renderFrameRows(reservedLines.slice(0, height), this.columns, height, this.options.theme);
      output += this.buildReservedDiff(rows, height);
      this.renderedFrame = rows;
      this.renderedStartRow = nextTop + 1;
    } else {
      this.renderedFrame = [];
      this.renderedStartRow = 0;
    }

    if (input.scrollback && input.scrollback.length > 0) {
      output += this.buildScrollback(input.scrollback);
    }
    this.write(output);
  }

  /** Paint the reserved live/footer rows at the bottom and recompute the scroll region. */
  paintReserved(lines: readonly StyledLine[]): void {
    this.suspended = false;
    this.paintFrame({ reserved: lines });
  }

  /** Emit lines into the normal scrollback (top scroll region) without touching the footer. */
  writeScrollback(lines: readonly StyledLine[]): void {
    if (!this.active) this.enter();
    if (lines.length === 0) return;
    if (this.compact) return;
    this.write(this.buildScrollback(lines));
  }

  /** Clear screen and scrollback (used by /new and session attach), then redraw footer. */
  clearAll(): void {
    if (!this.active) this.enter();
    this.write(`${RESET_SCROLL_REGION}${CLEAR_SCREEN_AND_SCROLLBACK}`);
    this.reservedHeight = 0;
    this.regionTop = this.rows;
    this.renderedFrame = [];
    this.renderedStartRow = 0;
    this.pendingResizeShrink = false;
  }

  /** Reset the scroll region, clear footer rows and show the cursor for a clean exit/suspend. */
  restore(): void {
    this.suspended = false;
    if (!this.active) return;
    this.active = false;
    let output = RESET_SCROLL_REGION;
    if (this.renderedFrame.length > 0 && this.renderedStartRow > 0) {
      const start = Math.max(1, this.renderedStartRow);
      const end = Math.min(this.rows, this.renderedStartRow + this.renderedFrame.length - 1);
      for (let row = start; row <= end; row += 1) {
        output += `\x1b[${row};1H\x1b[2K`;
      }
      output += `\x1b[${start};1H`;
    }
    output += `${ENABLE_AUTOWRAP}${SHOW_CURSOR}`;
    this.write(output);
    this.reservedHeight = 0;
    this.renderedFrame = [];
    this.renderedStartRow = 0;
    this.pendingResizeShrink = false;
  }

  /** Reset region/state without clearing content (used before suspend). */
  suspend(): void {
    if (!this.active) return;
    this.active = false;
    this.suspended = true;
    this.write(`${RESET_SCROLL_REGION}${ENABLE_AUTOWRAP}${SHOW_CURSOR}`);
    this.reservedHeight = 0;
    this.renderedFrame = [];
    this.renderedStartRow = 0;
  }

  screenRows(): string[] {
    return [...this.renderedFrame];
  }
}
