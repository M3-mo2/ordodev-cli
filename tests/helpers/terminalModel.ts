/** Small ANSI terminal emulator for frame-level sticky-footer/scroll-region assertions. */

import { displayWidth } from '../../src/ui/width.js';

export interface TerminalModelOptions {
  columns?: number;
  rows?: number;
}

export class TerminalModel {
  columns: number;
  rows: number;
  screen: string[][];
  scrollback: string[] = [];
  cursorRow = 0;
  cursorCol = 0;
  regionTop = 1;
  regionBottom: number;
  altScreen = false;
  cursorVisible = true;
  autowrap = true;
  writes: string[] = [];
  totalBytes = 0;
  scrollbackAppendCount = 0;
  scrollRegionHistory: Array<{ top: number; bottom: number }> = [];
  sawClearScreen = false;
  sawClearScrollback = false;
  boundsViolations: string[] = [];
  writesWhileAltScreen = 0;
  resizeHistory: Array<{ columns: number; rows: number }> = [];
  private pendingWrap = false;
  private savedRows: number;
  private savedColumns: number;

  constructor(options: TerminalModelOptions = {}) {
    this.columns = options.columns ?? 80;
    this.rows = options.rows ?? 24;
    this.savedRows = this.rows;
    this.savedColumns = this.columns;
    this.regionBottom = this.rows;
    this.screen = this.blankScreen();
  }

  private blankRow(): string[] {
    return Array.from({ length: this.columns }, () => ' ');
  }

  private blankScreen(): string[][] {
    return Array.from({ length: this.rows }, () => this.blankRow());
  }

  get cursorInBounds(): boolean {
    return (
      this.cursorRow >= 0 &&
      this.cursorRow < this.rows &&
      this.cursorCol >= 0 &&
      this.cursorCol < this.columns
    );
  }

  get regionValid(): boolean {
    return (
      this.regionTop >= 1 &&
      this.regionBottom >= this.regionTop &&
      this.regionBottom <= this.rows
    );
  }

  /** Emulate an Android soft keyboard opening (rows shrink, columns unchanged). */
  openKeyboard(rows = Math.max(1, Math.min(this.rows - 1, 11))): void {
    this.savedRows = this.rows;
    this.savedColumns = this.columns;
    this.resize(this.columns, rows);
  }

  /** Emulate the Android soft keyboard closing (restore the pre-keyboard rows). */
  closeKeyboard(): void {
    this.resize(this.savedColumns, this.savedRows);
  }

  /** Emulate device rotation keeping the physical row count. */
  rotate(columns: number): void {
    this.resize(columns, this.rows);
  }

  resize(columns: number, rows: number): void {
    const nextColumns = Math.max(1, Math.floor(columns));
    const nextRows = Math.max(1, Math.floor(rows));
    this.resizeHistory.push({ columns: nextColumns, rows: nextRows });
    // A terminal shrinking to fewer rows keeps the top rows. Scrollback content
    // that falls off the bottom of the scroll region moves to scrollback; footer
    // rows below regionTop are discarded (never echoed) to avoid stale duplicates.
    if (nextRows < this.rows) {
      const previousRegionBottom = this.regionBottom;
      const previousRegionTop = this.regionTop;
      const scrollRegionEnd = previousRegionTop === 1 && previousRegionBottom === this.rows
        ? this.rows
        : previousRegionBottom;
      for (let row = nextRows; row < this.rows; row += 1) {
        if (row + 1 > scrollRegionEnd) continue;
        const text = (this.screen[row] ?? []).join('').replace(/\s+$/u, '');
        if (text !== '') this.scrollback.push(text);
      }
    }
    const next = Array.from({ length: nextRows }, (_, row) =>
      Array.from({ length: nextColumns }, (_, col) => this.screen[row]?.[col] ?? ' '),
    );
    this.columns = nextColumns;
    this.rows = nextRows;
    this.screen = next;
    this.regionTop = 1;
    this.regionBottom = rows;
    this.cursorRow = Math.min(Math.max(0, this.cursorRow), nextRows - 1);
    this.cursorCol = Math.min(Math.max(0, this.cursorCol), nextColumns - 1);
    this.pendingWrap = false;
  }

  write(data: string): void {
    this.writes.push(data);
    this.totalBytes += data.length;
    if (this.altScreen && data !== '') this.writesWhileAltScreen += 1;
    let index = 0;
    while (index < data.length) {
      const ch = data[index]!;
      if (ch === '\x1b') {
        const consumed = this.consumeEscape(data, index);
        if (consumed > 0) {
          index += consumed;
          continue;
        }
        index += 1;
        continue;
      }
      if (ch === '\r') {
        this.cursorCol = 0;
        this.pendingWrap = false;
        index += 1;
        continue;
      }
      if (ch === '\n') {
        this.lineFeed();
        index += 1;
        continue;
      }
      if (ch === '\b') {
        this.cursorCol = Math.max(0, this.cursorCol - 1);
        index += 1;
        continue;
      }
      if (ch === '\t') {
        this.cursorCol = Math.min(this.columns - 1, (Math.floor(this.cursorCol / 8) + 1) * 8);
        index += 1;
        continue;
      }
      if (ch < ' ') {
        index += 1;
        continue;
      }
      // Found a printable grapheme (tests use ASCII/simple glyphs; width-1 cells).
      const width = Math.max(1, Math.min(2, displayWidth(ch)));
      if (this.pendingWrap && this.autowrap) {
        this.cursorCol = 0;
        this.lineFeed();
        this.pendingWrap = false;
      }
      if (this.cursorCol >= this.columns) {
        this.cursorCol = this.columns - 1;
      }
      this.screen[this.cursorRow]![this.cursorCol] = ch;
      for (let offset = 1; offset < width && this.cursorCol + offset < this.columns; offset += 1) {
        this.screen[this.cursorRow]![this.cursorCol + offset] = '';
      }
      if (this.cursorCol + width >= this.columns) {
        if (this.autowrap) {
          this.pendingWrap = true;
        }
        this.cursorCol = this.columns - 1;
      } else {
        this.cursorCol += width;
      }
      index += 1;
    }
  }

  private consumeEscape(data: string, start: number): number {
    if (data[start + 1] === ']') {
      // OSC (e.g. OSC-8 hyperlinks terminated by BEL or ST): no printable cells.
      let end = start + 2;
      while (end < data.length) {
        if (data[end] === '\x07') return end - start + 1;
        if (data[end] === '\x1b' && data[end + 1] === '\\') return end - start + 2;
        end += 1;
      }
      return data.length - start;
    }
    if (data[start + 1] === '[') {
      let end = start + 2;
      while (end < data.length && !/[a-zA-Z~]/.test(data[end]!)) end += 1;
      if (end >= data.length) return data.length - start;
      const final = data[end]!;
      const params = data.slice(start + 2, end);
      this.handleCsi(params, final);
      return end - start + 1;
    }
    return 0;
  }

  private handleCsi(params: string, final: string): void {
    if (params.startsWith('?')) {
      const code = params.slice(1);
      if (final === 'h') {
        if (code === '1049') this.altScreen = true;
        else if (code === '25') this.cursorVisible = true;
        else if (code === '7') this.autowrap = true;
      } else if (final === 'l') {
        if (code === '1049') this.altScreen = false;
        else if (code === '25') this.cursorVisible = false;
        else if (code === '7') this.autowrap = false;
      }
      return;
    }
    if (final === 'r') {
      const parts = params.split(';').map((value) => Number.parseInt(value, 10));
      const top = Number.isFinite(parts[0]) && parts[0]! > 0 ? parts[0]! : 1;
      const requestedBottom = Number.isFinite(parts[1]) && parts[1]! > 0 ? parts[1]! : this.rows;
      if (top < 1 || top > this.rows || requestedBottom < top || requestedBottom > this.rows) {
        this.boundsViolations.push(`scroll region ${top};${requestedBottom} outside 1..${this.rows}`);
      }
      this.regionTop = top;
      this.regionBottom = Math.min(this.rows, requestedBottom);
      if (this.regionBottom < this.regionTop) this.regionBottom = this.rows;
      // DECSTBM homes the cursor.
      this.cursorRow = 0;
      this.cursorCol = 0;
      this.pendingWrap = false;
      this.scrollRegionHistory.push({ top: this.regionTop, bottom: this.regionBottom });
      return;
    }
    if (final === 'H' || final === 'f') {
      const parts = params.split(';').map((value) => Number.parseInt(value, 10));
      const rawRow = Number.isFinite(parts[0]) && parts[0]! > 0 ? parts[0]! : 1;
      const rawCol = Number.isFinite(parts[1]) && parts[1]! > 0 ? parts[1]! : 1;
      if (rawRow < 1 || rawRow > this.rows || rawCol < 1 || rawCol > this.columns) {
        this.boundsViolations.push(`cursor ${rawRow};${rawCol} outside ${this.columns}x${this.rows}`);
      }
      this.cursorRow = Math.max(0, Math.min(this.rows - 1, rawRow - 1));
      this.cursorCol = Math.max(0, Math.min(this.columns - 1, rawCol - 1));
      this.pendingWrap = false;
      return;
    }
    if (final === 'A' || final === 'B' || final === 'C' || final === 'D') {
      const count = Number.parseInt(params, 10) || 1;
      const nextRow =
        final === 'A'
          ? this.cursorRow - count
          : final === 'B'
            ? this.cursorRow + count
            : this.cursorRow;
      const nextCol =
        final === 'C'
          ? this.cursorCol + count
          : final === 'D'
            ? this.cursorCol - count
            : this.cursorCol;
      if (nextRow < 0 || nextRow >= this.rows || nextCol < 0 || nextCol >= this.columns) {
        this.boundsViolations.push(
          `relative ${final}${count} -> ${nextRow + 1};${nextCol + 1} outside ${this.columns}x${this.rows}`,
        );
      }
      this.cursorRow = Math.max(0, Math.min(this.rows - 1, nextRow));
      this.cursorCol = Math.max(0, Math.min(this.columns - 1, nextCol));
      this.pendingWrap = false;
      return;
    }
    if (final === 'G') {
      const col = Number.parseInt(params, 10) || 1;
      this.cursorCol = Math.max(0, Math.min(this.columns - 1, col - 1));
      this.pendingWrap = false;
      return;
    }
    if (final === 'J') {
      const mode = Number.parseInt(params, 10) || 0;
      if (mode === 2) {
        this.screen = this.blankScreen();
        this.sawClearScreen = true;
      } else if (mode === 3) {
        this.scrollback = [];
        this.sawClearScrollback = true;
      } else if (mode === 0) {
        for (let col = this.cursorCol; col < this.columns; col += 1) {
          this.screen[this.cursorRow]![col] = ' ';
        }
        for (let row = this.cursorRow + 1; row < this.rows; row += 1) {
          this.screen[row] = this.blankRow();
        }
      }
      return;
    }
    if (final === 'K') {
      const mode = Number.parseInt(params, 10) || 0;
      if (mode === 2) this.screen[this.cursorRow] = this.blankRow();
      else if (mode === 0) {
        for (let col = this.cursorCol; col < this.columns; col += 1) {
          this.screen[this.cursorRow]![col] = ' ';
        }
      }
      return;
    }
    // SGR and other sequences are ignored.
  }

  private lineFeed(): void {
    this.pendingWrap = false;
    if (this.cursorRow === this.regionBottom - 1) {
      this.scrollRegionUp();
      return;
    }
    if (this.cursorRow < this.rows - 1) {
      this.cursorRow += 1;
    }
  }

  private scrollRegionUp(): void {
    const top = this.regionTop - 1;
    const bottom = this.regionBottom - 1;
    const removed = this.screen[top];
    if (top === 0 && removed) {
      this.scrollback.push(removed.join('').replace(/\s+$/u, ''));
      this.scrollbackAppendCount += 1;
    }
    for (let row = top; row < bottom; row += 1) {
      this.screen[row] = this.screen[row + 1]!;
    }
    this.screen[bottom] = this.blankRow();
  }

  text(): string {
    return this.screen.map((row) => row.join('').replace(/\s+$/u, '')).join('\n');
  }

  row(index: number): string {
    return (this.screen[index] ?? []).join('').replace(/\s+$/u, '');
  }

  allText(): string {
    return `${this.scrollback.join('\n')}\n${this.text()}`;
  }

  consecutiveDuplicateRows(): string[] {
    const duplicates: string[] = [];
    let previous = '';
    for (let row = 0; row < this.rows; row += 1) {
      const text = this.row(row).trim();
      if (text !== '' && text === previous) duplicates.push(text);
      previous = text;
    }
    return duplicates;
  }

  boundsIssues(): string[] {
    const issues = [...this.boundsViolations];
    if (!this.regionValid) issues.push(`region ${this.regionTop};${this.regionBottom} invalid for ${this.rows} rows`);
    if (!this.cursorInBounds) issues.push(`cursor ${this.cursorRow + 1};${this.cursorCol + 1} out of bounds`);
    return issues;
  }

  raw(): string {
    return this.writes.join('');
  }
}
