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

export interface StickySupportInput {
  env?: NodeJS.ProcessEnv;
  isTTY?: boolean;
  platform?: NodeJS.Platform;
  term?: string;
}

/** Decide whether the scroll-region sticky footer is safe to use on this terminal. */
export function resolveStickyFooter(input: StickySupportInput = {}): boolean {
  const env = input.env ?? process.env;
  const isTTY = input.isTTY ?? Boolean(process.stdout.isTTY);
  const platform = input.platform ?? process.platform;
  const term = (input.term ?? env.TERM ?? '').toLowerCase();
  const toggle = (env.ORDODEV_STICKY ?? '').trim().toLowerCase();
  if (toggle === '0' || toggle === 'false' || toggle === 'off') return false;
  if (toggle === '1' || toggle === 'true' || toggle === 'on') return isTTY;
  if (!isTTY) return false;
  if (env.CI === '1' || env.CI === 'true') return false;
  if (term === 'dumb' || term === 'unknown' || term === '') return false;
  if (platform === 'win32' && !env.WT_SESSION) return false;
  return true;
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
  private columns: number;
  private rows: number;
  private reservedHeight = 0;
  private regionTop: number;
  private renderedFrame: string[] = [];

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

  private write(data: string): void {
    if (data !== '') this.options.write(data);
  }

  enter(): void {
    if (this.active) return;
    this.active = true;
    this.write(`${DISABLE_AUTOWRAP}${HIDE_CURSOR}`);
  }

  resize(columns: number, rows: number): void {
    const nextColumns = Math.max(1, Math.floor(columns));
    const nextRows = Math.max(1, Math.floor(rows));
    if (nextColumns === this.columns && nextRows === this.rows) return;
    this.columns = nextColumns;
    this.rows = nextRows;
    this.reservedHeight = 0;
    this.regionTop = this.rows;
    this.renderedFrame = [];
    if (!this.active) return;
    // Clear only old footer rows, never scrollback; geometry is rebuilt on the next paint.
    this.write(`${RESET_SCROLL_REGION}${enterScrollRegion(this.rows)}\x1b[${this.rows};1H`);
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

  /**
   * Atomically paint one frame: diff the reserved live/footer rows in place and
   * append newly finalized scrollback lines in a single terminal write.
   */
  paintFrame(input: StickyFrameInput): void {
    if (!this.active) this.enter();
    const reservedLines = input.reserved;
    const height = Math.min(Math.max(0, reservedLines.length), this.maxReserved());
    const nextTop = Math.max(1, this.rows - height);
    const prevTop = this.regionTop;
    const prevHeight = this.reservedHeight;
    let output = '';

    if (height !== prevHeight || nextTop !== prevTop) {
      output += this.buildGeometryChange(prevTop, prevHeight, nextTop, height);
    }

    if (height > 0) {
      const rows = renderFrameRows(reservedLines.slice(0, height), this.columns, height, this.options.theme);
      output += this.buildReservedDiff(rows, height);
      this.renderedFrame = rows;
    } else {
      this.renderedFrame = [];
    }

    if (input.scrollback && input.scrollback.length > 0) {
      output += this.buildScrollback(input.scrollback);
    }
    this.write(output);
  }

  /** Paint the reserved live/footer rows at the bottom and recompute the scroll region. */
  paintReserved(lines: readonly StyledLine[]): void {
    this.paintFrame({ reserved: lines });
  }

  /** Emit lines into the normal scrollback (top scroll region) without touching the footer. */
  writeScrollback(lines: readonly StyledLine[]): void {
    if (!this.active) this.enter();
    if (lines.length === 0) return;
    this.write(this.buildScrollback(lines));
  }

  /** Clear screen and scrollback (used by /new and session attach), then redraw footer. */
  clearAll(): void {
    if (!this.active) this.enter();
    this.write(`${RESET_SCROLL_REGION}${CLEAR_SCREEN_AND_SCROLLBACK}`);
    this.reservedHeight = 0;
    this.regionTop = this.rows;
    this.renderedFrame = [];
  }

  /** Reset the scroll region, clear footer rows and show the cursor for a clean exit/suspend. */
  restore(): void {
    if (!this.active) return;
    this.active = false;
    let output = RESET_SCROLL_REGION;
    if (this.reservedHeight > 0) {
      const footerTop = Math.min(this.rows, this.regionTop + 1);
      for (let row = footerTop; row <= this.rows; row += 1) {
        output += `\x1b[${row};1H\x1b[2K`;
      }
      output += `\x1b[${footerTop};1H`;
    }
    output += `${ENABLE_AUTOWRAP}${SHOW_CURSOR}`;
    this.write(output);
    this.reservedHeight = 0;
    this.renderedFrame = [];
  }

  /** Reset region/state without clearing content (used before suspend). */
  suspend(): void {
    if (!this.active) return;
    this.active = false;
    this.write(`${RESET_SCROLL_REGION}${ENABLE_AUTOWRAP}${SHOW_CURSOR}`);
    this.reservedHeight = 0;
    this.renderedFrame = [];
  }

  screenRows(): string[] {
    return [...this.renderedFrame];
  }
}
