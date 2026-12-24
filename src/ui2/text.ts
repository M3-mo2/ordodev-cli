/** Text shaping for engine2: reuses the v1 bidi/shaping/width rules, adds wrap modes. */

import { layoutStyledRuns, type TextStyle } from '../ui/textLayout.js';
import { displayWidth, graphemeWidth, splitGraphemes } from '../ui/width.js';
import { mergeStyles, normalizeStyle, type EngineStyle } from './style.js';

export type TextWrapMode =
  | 'wrap'
  | 'truncate'
  | 'truncate-start'
  | 'truncate-middle'
  | 'truncate-end';

export interface TextRun {
  text: string;
  style: EngineStyle;
  href?: string;
}

export interface ShapedCell {
  text: string;
  width: number;
  style: EngineStyle;
  href?: string;
}

export interface ShapedLine {
  cells: ShapedCell[];
  width: number;
}

export interface ShapeResult {
  lines: ShapedLine[];
  direction: 'ltr' | 'rtl';
  height: number;
  width: number;
}

export interface ShapeOptions {
  width: number;
  wrap?: TextWrapMode;
  ellipsis?: string;
  direction?: 'auto' | 'ltr' | 'rtl';
  forceLtr?: boolean;
  align?: 'auto' | 'left' | 'right' | 'center' | 'none';
  codeContext?: boolean;
  shaping?: boolean;
  softwareBidi?: boolean;
  continuationIndent?: number;
}

function runStyle(style: EngineStyle): TextStyle {
  return style as TextStyle & EngineStyle;
}

function cellFromGrapheme(
  text: string,
  width: number,
  style: EngineStyle,
  href: string | undefined,
): ShapedCell {
  return { text, width, style, href };
}

function alignCells(cells: ShapedCell[], width: number, direction: 'ltr' | 'rtl', align: ShapeOptions['align']): ShapedCell[] {
  const requested = align ?? 'auto';
  if (requested === 'none' || width <= 0) return cells;
  const effective =
    requested === 'auto' ? (direction === 'rtl' ? 'right' : 'left') : requested;
  if (effective === 'left') return cells;
  const used = cells.reduce((sum, cell) => sum + cell.width, 0);
  const missing = Math.max(0, width - used);
  if (missing === 0) return cells;
  const blank = (count: number): ShapedCell => ({ text: ' '.repeat(count), width: count, style: {} });
  if (effective === 'right') return [blank(missing), ...cells];
  const left = Math.floor(missing / 2);
  const right = missing - left;
  return [...(left > 0 ? [blank(left)] : []), ...cells, ...(right > 0 ? [blank(right)] : [])];
}

function truncateVisual(
  cells: ShapedCell[],
  width: number,
  mode: TextWrapMode,
  ellipsis: string,
): ShapedCell[] {
  const total = cells.reduce((sum, cell) => sum + cell.width, 0);
  if (total <= width) return cells;
  const ellipsisCells = splitGraphemes(ellipsis).map((grapheme) =>
    cellFromGrapheme(grapheme, graphemeWidth(grapheme), {}, undefined),
  );
  const ellipsisWidth = ellipsisCells.reduce((sum, cell) => sum + cell.width, 0);
  if (width <= ellipsisWidth) {
    const out: ShapedCell[] = [];
    let used = 0;
    for (const cell of ellipsisCells) {
      if (used + cell.width > width) break;
      out.push(cell);
      used += cell.width;
    }
    return out;
  }
  const budget = width - ellipsisWidth;
  if (mode === 'truncate-start') {
    const out: ShapedCell[] = [];
    let used = 0;
    for (let index = cells.length - 1; index >= 0; index -= 1) {
      const cell = cells[index]!;
      if (used + cell.width > budget) break;
      out.unshift(cell);
      used += cell.width;
    }
    return [...ellipsisCells, ...out];
  }
  if (mode === 'truncate-middle') {
    const leftBudget = Math.ceil(budget / 2);
    const rightBudget = budget - leftBudget;
    const left: ShapedCell[] = [];
    let used = 0;
    for (const cell of cells) {
      if (used + cell.width > leftBudget) break;
      left.push(cell);
      used += cell.width;
    }
    const right: ShapedCell[] = [];
    used = 0;
    for (let index = cells.length - 1; index >= 0; index -= 1) {
      const cell = cells[index]!;
      if (used + cell.width > rightBudget) break;
      right.unshift(cell);
      used += cell.width;
    }
    return [...left, ...ellipsisCells, ...right];
  }
  const out: ShapedCell[] = [];
  let used = 0;
  for (const cell of cells) {
    if (used + cell.width > budget) break;
    out.push(cell);
    used += cell.width;
  }
  return [...out, ...ellipsisCells];
}

function shapeLogicalLine(
  runs: TextRun[],
  width: number,
  options: ShapeOptions,
  wrap: TextWrapMode,
): { lines: ShapedLine[]; direction: 'ltr' | 'rtl' } {
  const naturalWidth = Math.max(
    1,
    runs.reduce((sum, run) => sum + displayWidth(run.text), 0),
  );
  const layoutWidth = wrap === 'wrap' ? Math.max(1, width) : Math.max(1, width) + naturalWidth + 8;
  const layout = layoutStyledRuns(
    runs.map((run) => ({
      text: run.text,
      style: { ...runStyle(run.style), ...(run.href ? { href: run.href } : {}) },
    })),
    layoutWidth,
    {
      direction: options.direction ?? 'auto',
      forceLtr: options.forceLtr,
      align: 'none',
      codeContext: options.codeContext,
      shaping: options.shaping,
      softwareBidi: options.softwareBidi,
      continuationIndent: options.continuationIndent,
    },
  );
  const direction: 'ltr' | 'rtl' = layout.direction === 'rtl' ? 'rtl' : 'ltr';
  let lines = layout.lines;
  if (wrap !== 'wrap' && lines.length > 1) {
    lines = [lines[0] ?? []];
  }
  return {
    lines: lines.map((graphemes) => {
      let cells: ShapedCell[] = [];
      for (const grapheme of graphemes) {
        const style = normalizeStyle(grapheme.style as EngineStyle);
        const href = (grapheme.style as { href?: string }).href;
        const existing = cells[cells.length - 1];
        if (existing && existing.style === style && existing.href === href && style === undefined) {
          existing.text += grapheme.text;
          existing.width += grapheme.width;
        } else {
          cells.push(cellFromGrapheme(grapheme.text, grapheme.width, style, href));
        }
      }
      if (wrap !== 'wrap') {
        cells = truncateVisual(cells, Math.max(1, width), wrap, options.ellipsis ?? '…');
      }
      cells = alignCells(cells, width, direction, options.align);
      return {
        cells,
        width: cells.reduce((sum, cell) => sum + cell.width, 0),
      };
    }),
    direction,
  };
}

/** Shape runs into styled visual lines. Newlines split logical paragraphs. */
export function shapeRuns(runs: readonly TextRun[], options: ShapeOptions): ShapeResult {
  const width = Math.max(1, Math.floor(options.width || 1));
  const wrap = options.wrap ?? 'wrap';
  const logicalLines: TextRun[][] = [[]];
  for (const run of runs) {
    const parts = run.text.split('\n');
    parts.forEach((part, index) => {
      if (index > 0) logicalLines.push([]);
      if (part !== '') {
        logicalLines[logicalLines.length - 1]!.push({
          text: part,
          style: run.style,
          href: run.href,
        });
      }
    });
  }
  const outLines: ShapedLine[] = [];
  let direction: 'ltr' | 'rtl' = 'ltr';
  for (const logical of logicalLines) {
    const shaped = shapeLogicalLine(logical, width, options, wrap);
    direction = shaped.direction === 'rtl' ? 'rtl' : direction;
    outLines.push(...shaped.lines);
  }
  if (outLines.length === 0) {
    outLines.push({ cells: [], width: 0 });
  }
  const measuredWidth = outLines.reduce((max, line) => Math.max(max, line.width), 0);
  return { lines: outLines, direction, height: outLines.length, width: measuredWidth };
}

export function runsFromSegments(
  segments: readonly { text: string; style?: EngineStyle; href?: string }[],
  inherited: EngineStyle = {},
): TextRun[] {
  return segments.map((segment) => ({
    text: segment.text,
    style: mergeStyles(inherited, segment.style),
    href: segment.href,
  }));
}

export function measureText(text: string, width: number, wrap: TextWrapMode = 'wrap'): { width: number; height: number } {
  if (wrap !== 'wrap') {
    const firstLine = text.split('\n')[0] ?? '';
    const measured = displayWidth(firstLine);
    return { width: Math.min(Math.max(1, width), measured), height: 1 };
  }
  const shaped = shapeRuns([{ text, style: {} }], { width: Math.max(1, width), wrap: 'wrap', align: 'none' });
  return { width: Math.min(Math.max(1, width), shaped.width), height: shaped.height };
}

export function flattenText(node: { text?: string; children?: readonly unknown[] }): string {
  let out = node.text ?? '';
  for (const child of node.children ?? []) {
    if (typeof child === 'string') out += child;
    else if (child && typeof child === 'object') out += flattenText(child as { text?: string; children?: readonly unknown[] });
  }
  return out;
}
