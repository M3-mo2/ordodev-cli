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
  private pendingWrap = false;

  constructor(options: TerminalModelOptions = {}) {
    this.columns = options.columns ?? 80;
    this.rows = options.rows ?? 24;
    this.regionBottom = this.rows;
    this.screen = this.blankScreen();
  }

  private blankRow(): string[] {
    return Array.from({ length: this.columns }, () => ' ');
  }

  private blankScreen(): string[][] {
    return Array.from({ length: this.rows }, () => this.blankRow());
  }

  resize(columns: number, rows: number): void {
    if (rows < this.rows) {
      for (let row = rows; row < this.screen.length; row += 1) {
        const text = (this.screen[row] ?? []).join('').replace(/\s+$/u, '');
        if (text !== '') this.scrollback.push(text);
      }
    }
    const next = Array.from({ length: rows }, (_, row) =>
      Array.from({ length: columns }, (_, col) => this.screen[row]?.[col] ?? ' '),
    );
    this.columns = columns;
    this.rows = rows;
    this.screen = next;
    this.regionTop = 1;
    this.regionBottom = rows;
    this.cursorRow = Math.min(this.cursorRow, rows - 1);
    this.cursorCol = Math.min(this.cursorCol, columns - 1);
  }

  write(data: string): void {
    this.writes.push(data);
    this.totalBytes += data.length;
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
      this.regionTop = Number.isFinite(parts[0]) && parts[0]! > 0 ? parts[0]! : 1;
      this.regionBottom =
        Number.isFinite(parts[1]) && parts[1]! > 0 ? Math.min(this.rows, parts[1]!) : this.rows;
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
      const row = Number.isFinite(parts[0]) && parts[0]! > 0 ? parts[0]! - 1 : 0;
      const col = Number.isFinite(parts[1]) && parts[1]! > 0 ? parts[1]! - 1 : 0;
      this.cursorRow = Math.max(0, Math.min(this.rows - 1, row));
      this.cursorCol = Math.max(0, Math.min(this.columns - 1, col));
      this.pendingWrap = false;
      return;
    }
    if (final === 'A' || final === 'B' || final === 'C' || final === 'D') {
      const count = Number.parseInt(params, 10) || 1;
      if (final === 'A') this.cursorRow = Math.max(0, this.cursorRow - count);
      if (final === 'B') this.cursorRow = Math.min(this.rows - 1, this.cursorRow + count);
      if (final === 'C') this.cursorCol = Math.min(this.columns - 1, this.cursorCol + count);
      if (final === 'D') this.cursorCol = Math.max(0, this.cursorCol - count);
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

  raw(): string {
    return this.writes.join('');
  }
}
