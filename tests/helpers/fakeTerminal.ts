/** Fake TTY + ANSI screen replay helpers for engine2 renderer tests. */

import { EventEmitter } from 'node:events';

export interface FakeTerminalOptions {
  columns?: number;
  rows?: number;
  isTTY?: boolean;
  syncOutput?: boolean;
}

export interface FakeTerminalChunk {
  data: string;
  bytes: number;
}

/** Minimal ANSI/VT screen emulator used by parseScreen and FakeTerminal. */
export class ScreenEmulator {
  columns: number;
  rows: number;
  grid: string[][];
  cursorRow = 0;
  cursorCol = 0;
  regionTop = 1;
  regionBottom: number;
  altScreen = false;
  cursorVisible = true;
  autowrap = true;
  syncFrames = 0;
  private inSync = false;
  private pendingWrap = false;
  private savedMain: { grid: string[][]; row: number; col: number } | null = null;
  scrollback: string[] = [];
  styles: string[][] = [];

  constructor(columns = 80, rows = 24) {
    this.columns = Math.max(1, columns);
    this.rows = Math.max(1, rows);
    this.regionBottom = this.rows;
    this.grid = this.blankGrid();
    this.styles = Array.from({ length: this.rows }, () => Array.from({ length: this.columns }, () => ''));
  }

  private blankRow(): string[] {
    return Array.from({ length: this.columns }, () => ' ');
  }

  private blankGrid(): string[][] {
    return Array.from({ length: this.rows }, () => this.blankRow());
  }

  resize(columns: number, rows: number): void {
    const nextColumns = Math.max(1, columns);
    const nextRows = Math.max(1, rows);
    const next = Array.from({ length: nextRows }, (_, row) =>
      Array.from({ length: nextColumns }, (_, col) => this.grid[row]?.[col] ?? ' '),
    );
    const nextStyles = Array.from({ length: nextRows }, (_, row) =>
      Array.from({ length: nextColumns }, (_, col) => this.styles[row]?.[col] ?? ''),
    );
    this.columns = nextColumns;
    this.rows = nextRows;
    this.grid = next;
    this.styles = nextStyles;
    this.regionTop = 1;
    this.regionBottom = nextRows;
    this.cursorRow = Math.min(this.cursorRow, nextRows - 1);
    this.cursorCol = Math.min(this.cursorCol, nextColumns - 1);
  }

  private lineFeed(): void {
    this.pendingWrap = false;
    if (this.cursorRow === this.regionBottom - 1) {
      this.scrollUp();
    } else if (this.cursorRow < this.rows - 1) {
      this.cursorRow += 1;
    }
  }

  private scrollUp(): void {
    const top = this.regionTop - 1;
    const bottom = this.regionBottom - 1;
    if (top === 0) {
      this.scrollback.push((this.grid[0] ?? []).join('').replace(/\s+$/u, ''));
    }
    for (let row = top; row < bottom; row += 1) {
      this.grid[row] = this.grid[row + 1] ?? this.blankRow();
      this.styles[row] = this.styles[row + 1] ?? [];
    }
    this.grid[bottom] = this.blankRow();
    this.styles[bottom] = Array.from({ length: this.columns }, () => '');
  }

  write(data: string, currentSgr: { value: string } = { value: '' }): void {
    let index = 0;
    while (index < data.length) {
      const ch = data[index]!;
      if (ch === '\x1b') {
        const consumed = this.consumeEscape(data, index, currentSgr);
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
      // Group grapheme-ish codepoint; treat surrogate pairs as one cell.
      let text = ch;
      let advance = 1;
      const cp = data.codePointAt(index) ?? 0;
      if (cp > 0xffff) {
        text = String.fromCodePoint(cp);
        advance = 2;
      }
      // Combining marks attach to previous cell.
      if (/\p{Mn}|\p{Me}/u.test(text) && this.cursorCol > 0) {
        this.grid[this.cursorRow]![this.cursorCol - 1] += text;
        index += advance;
        continue;
      }
      const width = isWide(cp) ? 2 : 1;
      if (this.pendingWrap && this.autowrap) {
        this.cursorCol = 0;
        this.lineFeed();
        this.pendingWrap = false;
      }
      if (this.cursorCol >= this.columns) this.cursorCol = this.columns - 1;
      this.grid[this.cursorRow]![this.cursorCol] = text;
      this.styles[this.cursorRow]![this.cursorCol] = currentSgr.value;
      for (let offset = 1; offset < width && this.cursorCol + offset < this.columns; offset += 1) {
        this.grid[this.cursorRow]![this.cursorCol + offset] = '';
        this.styles[this.cursorRow]![this.cursorCol + offset] = currentSgr.value;
      }
      if (this.cursorCol + width >= this.columns) {
        if (this.autowrap) this.pendingWrap = true;
        this.cursorCol = this.columns - 1;
      } else {
        this.cursorCol += width;
      }
      index += advance;
    }
  }

  private consumeEscape(data: string, start: number, currentSgr: { value: string }): number {
    const next = data[start + 1];
    if (next === ']') {
      let end = start + 2;
      while (end < data.length) {
        if (data[end] === '\x07') return end - start + 1;
        if (data[end] === '\x1b' && data[end + 1] === '\\') return end - start + 2;
        end += 1;
      }
      return data.length - start;
    }
    if (next === '[') {
      let end = start + 2;
      while (end < data.length && !/[~A-Za-z@`]/.test(data[end]!)) end += 1;
      if (end >= data.length) return data.length - start;
      const final = data[end]!;
      const params = data.slice(start + 2, end);
      this.handleCsi(params, final, currentSgr);
      return end - start + 1;
    }
    return 0;
  }

  private handleCsi(params: string, final: string, currentSgr: { value: string }): void {
    if (params.startsWith('?')) {
      const values = params.slice(1).split(';');
      for (const code of values) {
        if (final === 'h') {
          if (code === '1049') {
            if (!this.altScreen) {
              this.savedMain = {
                grid: this.grid.map((row) => [...row]),
                row: this.cursorRow,
                col: this.cursorCol,
              };
            }
            this.altScreen = true;
          } else if (code === '25') this.cursorVisible = true;
          else if (code === '7') this.autowrap = true;
          else if (code === '2026') this.inSync = true;
        } else if (final === 'l') {
          if (code === '1049') {
            this.altScreen = false;
            if (this.savedMain) {
              this.grid = this.savedMain.grid;
              this.cursorRow = this.savedMain.row;
              this.cursorCol = this.savedMain.col;
              this.savedMain = null;
            }
          } else if (code === '25') this.cursorVisible = false;
          else if (code === '7') this.autowrap = false;
          else if (code === '2026') {
            this.inSync = false;
            this.syncFrames += 1;
          }
        }
      }
      return;
    }
    if (final === 'm') {
      const codes = params === '' ? ['0'] : params.split(';');
      for (const code of codes) {
        if (code === '0') currentSgr.value = '';
      }
      if (codes.some((code) => code !== '0')) {
        currentSgr.value = params;
      }
      return;
    }
    if (final === 'r') {
      const parts = params.split(';').map((value) => Number.parseInt(value, 10));
      const top = Number.isFinite(parts[0]) && parts[0]! > 0 ? parts[0]! : 1;
      const bottom = Number.isFinite(parts[1]) && parts[1]! > 0 ? parts[1]! : this.rows;
      this.regionTop = Math.max(1, Math.min(this.rows, top));
      this.regionBottom = Math.max(this.regionTop, Math.min(this.rows, bottom));
      this.cursorRow = 0;
      this.cursorCol = 0;
      this.pendingWrap = false;
      return;
    }
    if (final === 'H' || final === 'f') {
      const parts = params.split(';').map((value) => Number.parseInt(value, 10));
      const row = Number.isFinite(parts[0]) && parts[0]! > 0 ? parts[0]! : 1;
      const col = Number.isFinite(parts[1]) && parts[1]! > 0 ? parts[1]! : 1;
      this.cursorRow = Math.max(0, Math.min(this.rows - 1, row - 1));
      this.cursorCol = Math.max(0, Math.min(this.columns - 1, col - 1));
      this.pendingWrap = false;
      return;
    }
    if (final === 'A' || final === 'B' || final === 'C' || final === 'D') {
      const count = Number.parseInt(params, 10) || 1;
      if (final === 'A') this.cursorRow = Math.max(0, this.cursorRow - count);
      else if (final === 'B') this.cursorRow = Math.min(this.rows - 1, this.cursorRow + count);
      else if (final === 'C') this.cursorCol = Math.min(this.columns - 1, this.cursorCol + count);
      else this.cursorCol = Math.max(0, this.cursorCol - count);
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
        this.grid = this.blankGrid();
        this.styles = Array.from({ length: this.rows }, () => Array.from({ length: this.columns }, () => ''));
      } else if (mode === 3) {
        this.scrollback = [];
      } else if (mode === 0) {
        for (let col = this.cursorCol; col < this.columns; col += 1) this.grid[this.cursorRow]![col] = ' ';
        for (let row = this.cursorRow + 1; row < this.rows; row += 1) this.grid[row] = this.blankRow();
      }
      return;
    }
    if (final === 'K') {
      const mode = Number.parseInt(params, 10) || 0;
      if (mode === 2) {
        this.grid[this.cursorRow] = this.blankRow();
        this.styles[this.cursorRow] = Array.from({ length: this.columns }, () => '');
      } else if (mode === 0) {
        for (let col = this.cursorCol; col < this.columns; col += 1) this.grid[this.cursorRow]![col] = ' ';
      }
      return;
    }
    if (final === 'X') {
      const count = Number.parseInt(params, 10) || 1;
      for (let col = this.cursorCol; col < Math.min(this.columns, this.cursorCol + count); col += 1) {
        this.grid[this.cursorRow]![col] = ' ';
      }
      return;
    }
    if (final === 'S' || final === 'T') {
      const count = Number.parseInt(params, 10) || 1;
      for (let i = 0; i < count; i += 1) this.scrollUp();
      return;
    }
  }

  rowText(row: number): string {
    return (this.grid[row] ?? []).join('').replace(/\s+$/u, '');
  }

  text(): string {
    return Array.from({ length: this.rows }, (_, row) => this.rowText(row)).join('\n');
  }

  allText(): string {
    return [...this.scrollback, ...Array.from({ length: this.rows }, (_, row) => this.rowText(row))].join('\n');
  }
}

function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

export function lastFrame(writes: readonly string[]): string {
  return writes[writes.length - 1] ?? '';
}

export class FakeTerminal extends EventEmitter {
  columns: number;
  rows: number;
  isTTY: boolean;
  chunks: FakeTerminalChunk[] = [];
  rawModes: boolean[] = [];
  private emulator: ScreenEmulator;
  private currentSgr = { value: '' };
  inputHandler?: (data: string) => void;

  constructor(options: FakeTerminalOptions = {}) {
    super();
    this.columns = options.columns ?? 80;
    this.rows = options.rows ?? 24;
    this.isTTY = options.isTTY ?? true;
    this.emulator = new ScreenEmulator(this.columns, this.rows);
  }

  write = (data: string | Uint8Array): boolean => {
    const text = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
    this.chunks.push({ data: text, bytes: text.length });
    this.emulator.write(text, this.currentSgr);
    return true;
  };

  writeRaw(text: string): void {
    this.write(text);
  }

  setRawMode = (mode: boolean): void => {
    this.rawModes.push(mode);
  };

  setEncoding(): void {}
  read = (): string | null => null;

  resume = (): this => this;
  pause = (): this => this;
  ref = (): this => this;
  unref = (): this => this;

  resize(columns: number, rows: number): void {
    this.columns = columns;
    this.rows = rows;
    this.emulator.resize(columns, rows);
    this.emit('resize');
  }

  send(data: string): void {
    this.emit('data', data);
    this.inputHandler?.(data);
  }

  get rawWrites(): string[] {
    return this.chunks.map((chunk) => chunk.data);
  }

  get raw(): string {
    return this.chunks.map((chunk) => chunk.data).join('');
  }

  get totalBytes(): number {
    return this.chunks.reduce((sum, chunk) => sum + chunk.bytes, 0);
  }

  get emu(): ScreenEmulator {
    return this.emulator;
  }

  /** Emulate the terminal receiving a resize without notifying listeners. */
  emulateResize(columns: number, rows: number): void {
    this.columns = columns;
    this.rows = rows;
    this.emulator.resize(columns, rows);
  }

  screen(): string[] {
    return Array.from({ length: this.rows }, (_, row) => this.emulator.rowText(row));
  }

  text(): string {
    return this.screen().join('\n');
  }

  allText(): string {
    return this.emulator.allText();
  }

  cursor(): { row: number; col: number } {
    return { row: this.emulator.cursorRow, col: this.emulator.cursorCol };
  }

  rowsSince(index: number): string[] {
    return this.chunks.slice(index).map((chunk) => chunk.data);
  }

  bytesSince(index: number): number {
    return this.chunks.slice(index).reduce((sum, chunk) => sum + chunk.bytes, 0);
  }

  resetScreen(): void {
    this.emulator = new ScreenEmulator(this.columns, this.rows);
    this.currentSgr = { value: '' };
  }
}

/** Replay ANSI writes into a final text grid (rows, right-trimmed). */
export function parseScreen(
  writes: string | readonly string[],
  cols = 80,
  rows = 24,
): string[] {
  const emulator = new ScreenEmulator(cols, rows);
  const sgr = { value: '' };
  const list = typeof writes === 'string' ? [writes] : writes;
  for (const chunk of list) emulator.write(chunk, sgr);
  return Array.from({ length: rows }, (_, row) => emulator.rowText(row));
}

export function parseScreenText(
  writes: string | readonly string[],
  cols = 80,
  rows = 24,
): string {
  return parseScreen(writes, cols, rows).join('\n');
}
