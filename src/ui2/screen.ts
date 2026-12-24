/**
 * Packed cell screen buffer with front/back planes and a minimal ANSI differ.
 *
 * Each cell is stored as five 32-bit fields: code point, display width,
 * interned style id, interned hyperlink id and interned string-cluster id.
 * Wide graphemes occupy their first cell and a zero-width continuation cell.
 */

import { encodeStyle, DEFAULT_STYLE, StylePool, type EngineStyle, type RendererColorDepth } from './style.js';

export const CELL_STRIDE = 5;
export const FIELD_CP = 0;
export const FIELD_WIDTH = 1;
export const FIELD_STYLE = 2;
export const FIELD_LINK = 3;
export const FIELD_CLUSTER = 4;
export const BLANK_CP = 32;

export class StringPool {
  private readonly values: string[] = [' '];
  private readonly ids = new Map<string, number>([[' ', 0]]);

  intern(value: string): number {
    const existing = this.ids.get(value);
    if (existing !== undefined) return existing;
    const id = this.values.length;
    this.values.push(value);
    this.ids.set(value, id);
    return id;
  }

  get(id: number): string {
    return this.values[id] ?? ' ';
  }

  size(): number {
    return this.values.length;
  }
}

export class HyperlinkPool {
  private readonly values: string[] = [''];
  private readonly ids = new Map<string, number>([['', 0]]);

  intern(href: string | undefined): number {
    if (!href) return 0;
    const existing = this.ids.get(href);
    if (existing !== undefined) return existing;
    const id = this.values.length;
    this.values.push(href);
    this.ids.set(href, id);
    return id;
  }

  get(id: number): string {
    return this.values[id] ?? '';
  }

  size(): number {
    return this.values.length;
  }
}

export interface ScreenPools {
  styles: StylePool;
  strings: StringPool;
  links: HyperlinkPool;
}

export function createScreenPools(): ScreenPools {
  return { styles: new StylePool(), strings: new StringPool(), links: new HyperlinkPool() };
}

export interface CellView {
  cp: number;
  width: number;
  styleId: number;
  linkId: number;
  clusterId: number;
  text: string;
  style: EngineStyle;
  href: string | undefined;
}

export class ScreenBuffer {
  columns: number;
  rows: number;
  back: Int32Array;
  front: Int32Array;
  readonly pools: ScreenPools;
  private readonly blankClusterId: number;

  constructor(columns: number, rows: number, pools: ScreenPools = createScreenPools()) {
    this.columns = Math.max(1, Math.floor(columns));
    this.rows = Math.max(1, Math.floor(rows));
    this.pools = pools;
    this.blankClusterId = pools.strings.intern(' ');
    const size = this.columns * this.rows * CELL_STRIDE;
    this.back = new Int32Array(size);
    this.front = new Int32Array(size);
    this.fillPlane(this.back);
    this.fillPlane(this.front);
  }

  private fillPlane(plane: Int32Array): void {
    const cluster = this.blankClusterId;
    for (let offset = 0; offset < plane.length; offset += CELL_STRIDE) {
      plane[offset + FIELD_CP] = BLANK_CP;
      plane[offset + FIELD_WIDTH] = 1;
      plane[offset + FIELD_STYLE] = 0;
      plane[offset + FIELD_LINK] = 0;
      plane[offset + FIELD_CLUSTER] = cluster;
    }
  }

  resize(columns: number, rows: number): void {
    const nextCols = Math.max(1, Math.floor(columns));
    const nextRows = Math.max(1, Math.floor(rows));
    if (nextCols === this.columns && nextRows === this.rows) return;
    this.columns = nextCols;
    this.rows = nextRows;
    const size = nextCols * nextRows * CELL_STRIDE;
    this.back = new Int32Array(size);
    this.front = new Int32Array(size);
    this.fillPlane(this.back);
    this.fillPlane(this.front);
  }

  clearBack(): void {
    this.fillPlane(this.back);
  }

  copyBackToFront(): void {
    this.front.set(this.back);
  }

  inBounds(col: number, row: number): boolean {
    return col >= 0 && row >= 0 && col < this.columns && row < this.rows;
  }

  private cellOffset(col: number, row: number): number {
    return (row * this.columns + col) * CELL_STRIDE;
  }

  setCell(
    col: number,
    row: number,
    grapheme: string,
    width: number,
    styleId: number,
    linkId: number,
  ): void {
    if (!this.inBounds(col, row)) return;
    const offset = this.cellOffset(col, row);
    const cp = grapheme.codePointAt(0) ?? BLANK_CP;
    const clusterId = grapheme === ' ' ? this.blankClusterId : this.pools.strings.intern(grapheme);
    this.back[offset + FIELD_CP] = cp;
    this.back[offset + FIELD_WIDTH] = Math.max(1, Math.min(2, width));
    this.back[offset + FIELD_STYLE] = styleId;
    this.back[offset + FIELD_LINK] = linkId;
    this.back[offset + FIELD_CLUSTER] = clusterId;
    if (width > 1 && col + 1 < this.columns) {
      const next = offset + CELL_STRIDE;
      this.back[next + FIELD_CP] = 0;
      this.back[next + FIELD_WIDTH] = 0;
      this.back[next + FIELD_STYLE] = styleId;
      this.back[next + FIELD_LINK] = linkId;
      this.back[next + FIELD_CLUSTER] = this.blankClusterId;
    }
  }

  setBlank(col: number, row: number, styleId?: number): void {
    if (!this.inBounds(col, row)) return;
    const offset = this.cellOffset(col, row);
    this.back[offset + FIELD_CP] = BLANK_CP;
    this.back[offset + FIELD_WIDTH] = 1;
    this.back[offset + FIELD_STYLE] = styleId ?? 0;
    this.back[offset + FIELD_LINK] = 0;
    this.back[offset + FIELD_CLUSTER] = this.blankClusterId;
  }

  getCell(col: number, row: number): CellView {
    const safeCol = Math.max(0, Math.min(this.columns - 1, col));
    const safeRow = Math.max(0, Math.min(this.rows - 1, row));
    const offset = this.cellOffset(safeCol, safeRow);
    const styleId = this.back[offset + FIELD_STYLE] ?? 0;
    const linkId = this.back[offset + FIELD_LINK] ?? 0;
    const clusterId = this.back[offset + FIELD_CLUSTER] ?? 0;
    return {
      cp: this.back[offset + FIELD_CP] ?? BLANK_CP,
      width: this.back[offset + FIELD_WIDTH] ?? 1,
      styleId,
      linkId,
      clusterId,
      text: this.pools.strings.get(clusterId),
      style: this.pools.styles.get(styleId),
      href: linkId === 0 ? undefined : this.pools.links.get(linkId),
    };
  }

  /** Read a row from the back buffer as plain text (used by tests and debugging). */
  rowText(row: number): string {
    let text = '';
    if (row < 0 || row >= this.rows) return text;
    for (let col = 0; col < this.columns; col += 1) {
      const offset = this.cellOffset(col, row);
      const width = this.back[offset + FIELD_WIDTH] ?? 1;
      if (width === 0) continue;
      text += this.pools.strings.get(this.back[offset + FIELD_CLUSTER] ?? 0);
    }
    return text.replace(/\s+$/u, '');
  }

  lines(): string[] {
    const out: string[] = [];
    for (let row = 0; row < this.rows; row += 1) out.push(this.rowText(row));
    return out;
  }

  /**
   * Diff `this.front` against `this.back` and emit only the changed cells.
   * Does not copy back to front; call `copyBackToFront()` afterwards.
   */
  diff(options: DiffOptions): DiffResult {
    return diffPlanes(this, options);
  }
}

export interface DiffState {
  row: number;
  col: number;
  styleId: number;
  linkId: number;
  sgrActive: boolean;
}

export function createDiffState(): DiffState {
  return { row: 0, col: 0, styleId: 0, linkId: 0, sgrActive: false };
}

export interface DiffOptions {
  state?: DiffState;
  forceFull?: boolean;
  fullClear?: boolean;
  rowOffset?: number;
  depth: RendererColorDepth;
  colorEnabled?: boolean;
  links?: boolean;
  sync?: boolean;
  syncBegin?: string;
  syncEnd?: string;
}

export interface DiffResult {
  output: string;
  changedCells: number;
  changedRows: number;
  bytes: number;
  full: boolean;
  rows: number;
}

function cellsEqual(a: Int32Array, b: Int32Array, offset: number): boolean {
  return (
    a[offset] === b[offset] &&
    a[offset + 1] === b[offset + 1] &&
    a[offset + 2] === b[offset + 2] &&
    a[offset + 3] === b[offset + 3] &&
    a[offset + 4] === b[offset + 4]
  );
}

function isDefaultBlank(plane: Int32Array, offset: number, blankCluster: number): boolean {
  return (
    plane[offset] === BLANK_CP &&
    plane[offset + 1] === 1 &&
    plane[offset + 2] === 0 &&
    plane[offset + 3] === 0 &&
    plane[offset + 4] === blankCluster
  );
}

export function diffPlanes(buffer: ScreenBuffer, options: DiffOptions): DiffResult {
  const cols = buffer.columns;
  const rows = buffer.rows;
  const rowOffset = Math.max(0, Math.floor(options.rowOffset ?? 0));
  const state = options.state ?? createDiffState();
  const pools = buffer.pools;
  const blankCluster = pools.strings.intern(' ');
  const full = options.forceFull === true;
  const sync = options.sync === true;
  const syncBegin = options.syncBegin ?? '\x1b[?2026h';
  const syncEnd = options.syncEnd ?? '\x1b[?2026l';
  let output = '';
  let changedCells = 0;
  const changedRowList: number[] = [];

  if (full) {
    output += '\x1b[0m';
    state.styleId = 0;
    state.sgrActive = false;
    if (state.linkId !== 0) {
      output += '\x1b]8;;\x07';
      state.linkId = 0;
    }
    if (options.fullClear !== false) {
      output += '\x1b[2J\x1b[H';
      state.row = 0;
      state.col = 0;
    }
  }

  const moveTo = (physicalRow: number, col: number): void => {
    const targetRow = physicalRow;
    const targetCol = col;
    if (targetRow === state.row) {
      if (targetCol === state.col) return;
      const delta = targetCol - state.col;
      if (delta > 0) output += delta === 1 ? '\x1b[C' : `\x1b[${delta}C`;
      else output += delta === -1 ? '\x1b[D' : `\x1b[${-delta}D`;
      state.col = targetCol;
      return;
    }
    output += `\x1b[${targetRow + 1};${targetCol + 1}H`;
    state.row = targetRow;
    state.col = targetCol;
  };

  const applyStyle = (styleId: number): void => {
    if (state.styleId === styleId) return;
    const style = pools.styles.get(styleId);
    if (styleId === 0) {
      if (state.sgrActive) output += '\x1b[0m';
      state.sgrActive = false;
    } else {
      const seq = encodeStyle(style, {
        depth: options.depth,
        colorEnabled: options.colorEnabled,
      });
      if (seq !== '') {
        output += seq;
        state.sgrActive = true;
      }
    }
    state.styleId = styleId;
  };

  const applyLink = (linkId: number): void => {
    if (state.linkId === linkId) return;
    if (!options.links && linkId !== 0) return;
    if (state.linkId !== 0) output += '\x1b]8;;\x07';
    if (linkId !== 0) {
      const href = pools.links.get(linkId);
      if (href !== '') output += `\x1b]8;;${href}\x07`;
    }
    state.linkId = linkId;
  };

  for (let row = 0; row < rows; row += 1) {
    const rowBase = row * cols * CELL_STRIDE;
    let rowChanged = false;
    let col = 0;
    while (col < cols) {
      let changed = false;
      if (full) {
        const offset = rowBase + col * CELL_STRIDE;
        changed = !isDefaultBlank(buffer.back, offset, blankCluster);
      } else {
        const offset = rowBase + col * CELL_STRIDE;
        changed = !cellsEqual(buffer.front, buffer.back, offset);
      }
      if (!changed) {
        col += 1;
        continue;
      }
      const start = col;
      let end = col;
      let gap = 0;
      col += 1;
      while (col < cols) {
        const offset = rowBase + col * CELL_STRIDE;
        const differs = full
          ? !isDefaultBlank(buffer.back, offset, blankCluster)
          : !cellsEqual(buffer.front, buffer.back, offset);
        if (differs) {
          end = col;
          gap = 0;
        } else {
          gap += 1;
          if (gap > 3) break;
        }
        col += 1;
      }
      const spanStart = start;
      const spanEnd = end;
      rowChanged = true;
      const physicalRow = row + rowOffset;

      let allBlank = true;
      let spanChangedCount = 0;
      for (let index = spanStart; index <= spanEnd; index += 1) {
        const offset = rowBase + index * CELL_STRIDE;
        if (!isDefaultBlank(buffer.back, offset, blankCluster)) {
          allBlank = false;
          break;
        }
        if (full || !cellsEqual(buffer.front, buffer.back, offset)) spanChangedCount += 1;
      }
      changedCells += Math.max(1, spanChangedCount || spanEnd - spanStart + 1);

      if (allBlank) {
        moveTo(physicalRow, spanStart);
        applyLink(0);
        applyStyle(0);
        if (spanEnd === cols - 1 && spanStart === 0) {
          output += '\x1b[2K';
        } else if (spanEnd === cols - 1) {
          output += '\x1b[K';
        } else if (spanEnd - spanStart + 1 >= 3) {
          output += `\x1b[${spanEnd - spanStart + 1}X`;
        } else {
          output += ' '.repeat(spanEnd - spanStart + 1);
          state.col = Math.min(cols, spanEnd + 1);
        }
        continue;
      }

      moveTo(physicalRow, spanStart);
      let cursorCol = spanStart;
      for (let index = spanStart; index <= spanEnd; index += 1) {
        const offset = rowBase + index * CELL_STRIDE;
        const width = buffer.back[offset + FIELD_WIDTH] ?? 1;
        if (width === 0) continue;
        const styleId = buffer.back[offset + FIELD_STYLE] ?? 0;
        const linkId = buffer.back[offset + FIELD_LINK] ?? 0;
        applyStyle(styleId);
        applyLink(linkId);
        const clusterId = buffer.back[offset + FIELD_CLUSTER] ?? 0;
        output += pools.strings.get(clusterId);
        cursorCol = index + width;
      }
      state.row = physicalRow;
      state.col = Math.min(cols, cursorCol);
    }
    if (rowChanged) changedRowList.push(row);
  }

  if (state.linkId !== 0) {
    output += '\x1b]8;;\x07';
    state.linkId = 0;
  }

  if (output === '') {
    return { output: '', changedCells: 0, changedRows: 0, bytes: 0, full, rows };
  }
  if (sync) output = `${syncBegin}${output}${syncEnd}`;
  return {
    output,
    changedCells,
    changedRows: changedRowList.length,
    bytes: output.length,
    full,
    rows,
  };
}

export interface RenderLinesOptions {
  depth: RendererColorDepth;
  colorEnabled?: boolean;
  links?: boolean;
}

/** Render each buffer row as a standalone ANSI line (used for committed scrollback). */
export function renderLinesAnsi(buffer: ScreenBuffer, options: RenderLinesOptions): string[] {
  const lines: string[] = [];
  let currentStyle = 0;
  let currentLink = 0;
  let sgrActive = false;
  const applyStyle = (styleId: number): string => {
    if (styleId === currentStyle) return '';
    currentStyle = styleId;
    if (styleId === 0) {
      if (sgrActive) {
        sgrActive = false;
        return '\x1b[0m';
      }
      return '';
    }
    const seq = encodeStyle(buffer.pools.styles.get(styleId), {
      depth: options.depth,
      colorEnabled: options.colorEnabled,
    });
    if (seq === '') return '';
    sgrActive = true;
    return seq;
  };
  const applyLink = (linkId: number): string => {
    if (!options.links && linkId !== 0) return '';
    if (linkId === currentLink) return '';
    let out = '';
    if (currentLink !== 0) out += '\x1b]8;;\x07';
    if (linkId !== 0) {
      const href = buffer.pools.links.get(linkId);
      if (href !== '') out += `\x1b]8;;${href}\x07`;
    }
    currentLink = linkId;
    return out;
  };
  for (let row = 0; row < buffer.rows; row += 1) {
    let line = '';
    let lastNonBlank = -1;
    for (let col = 0; col < buffer.columns; col += 1) {
      const offset = (row * buffer.columns + col) * CELL_STRIDE;
      const width = buffer.back[offset + FIELD_WIDTH] ?? 1;
      if (width === 0) continue;
      const cp = buffer.back[offset + FIELD_CP] ?? BLANK_CP;
      const styleId = buffer.back[offset + FIELD_STYLE] ?? 0;
      const linkId = buffer.back[offset + FIELD_LINK] ?? 0;
      const blank = cp === BLANK_CP && styleId === 0 && linkId === 0;
      if (!blank) lastNonBlank = col;
    }
    for (let col = 0; col <= lastNonBlank; col += 1) {
      const offset = (row * buffer.columns + col) * CELL_STRIDE;
      const width = buffer.back[offset + FIELD_WIDTH] ?? 1;
      if (width === 0) continue;
      const styleId = buffer.back[offset + FIELD_STYLE] ?? 0;
      const linkId = buffer.back[offset + FIELD_LINK] ?? 0;
      line += applyStyle(styleId);
      line += applyLink(linkId);
      line += buffer.pools.strings.get(buffer.back[offset + FIELD_CLUSTER] ?? 0);
    }
    line += applyLink(0);
    line += applyStyle(0);
    lines.push(line);
  }
  return lines;
}
