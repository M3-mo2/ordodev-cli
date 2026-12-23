/** Pure composer layout: logical text -> per-line wrap -> bidi visual rows with caret mapping. */

import { reorderAtomicTexts, resolveParagraphDirection, stripBidiMarks } from './textLayout.js';
import { findTokenSpans, type InputState } from './inputModel.js';
import { displayWidth, graphemeWidth, splitGraphemes } from './width.js';

export type ComposerDirection = 'ltr' | 'rtl' | 'neutral';
export type ComposerCellKind = 'text' | 'paste' | 'mention';

export interface ComposerCell {
  text: string;
  kind: ComposerCellKind;
  width: number;
  logicalStart: number;
  logicalEnd: number;
}

export interface ComposerRow {
  cells: ComposerCell[];
  direction: ComposerDirection;
  logicalStart: number;
  logicalEnd: number;
  width: number;
  caretCell?: number;
  caretColumn?: number;
}

export interface ComposerLayout {
  rows: ComposerRow[];
  allRows: number;
  cursorRow: number;
  cursorCell: number;
  cursorColumn: number;
  cursorDirection: ComposerDirection;
  visibleStart: number;
  visibleEnd: number;
  hiddenAbove: number;
  hiddenBelow: number;
}

interface LogicalItem extends ComposerCell {
  token?: boolean;
}

const MARKER = '\uFFFC';

function splitLogicalLines(text: string): Array<{ text: string; start: number; end: number }> {
  const lines: Array<{ text: string; start: number; end: number }> = [];
  let offset = 0;
  const parts = text.split('\n');
  parts.forEach((part, index) => {
    lines.push({ text: part, start: offset, end: offset + part.length });
    offset += part.length + (index < parts.length - 1 ? 1 : 0);
  });
  return lines;
}

function buildLineItems(state: InputState, lineStart: number, lineEnd: number): LogicalItem[] {
  const lineText = state.text.slice(lineStart, lineEnd);
  const tokens = findTokenSpans(state).filter(
    (span) => span.start >= lineStart && span.end <= lineEnd,
  );
  const items: LogicalItem[] = [];
  let cursor = 0;
  for (const span of tokens) {
    const localStart = span.start - lineStart;
    const localEnd = span.end - lineStart;
    if (localStart > cursor) {
      const before = lineText.slice(cursor, localStart);
      let offset = cursor;
      for (const grapheme of splitGraphemes(before)) {
        const clean = stripBidiMarks(grapheme);
        if (clean !== '') {
          items.push({
            text: clean,
            kind: 'text',
            width: graphemeWidth(clean),
            logicalStart: lineStart + offset,
            logicalEnd: lineStart + offset + grapheme.length,
          });
        }
        offset += grapheme.length;
      }
    }
    const tokenText = stripBidiMarks(span.token);
    items.push({
      text: tokenText,
      kind: span.kind,
      width: displayWidth(tokenText),
      logicalStart: lineStart + localStart,
      logicalEnd: lineStart + localEnd,
      token: true,
    });
    cursor = localEnd;
  }
  if (cursor < lineText.length) {
    const rest = lineText.slice(cursor);
    let offset = cursor;
    for (const grapheme of splitGraphemes(rest)) {
      const clean = stripBidiMarks(grapheme);
      if (clean !== '') {
        items.push({
          text: clean,
          kind: 'text',
          width: graphemeWidth(clean),
          logicalStart: lineStart + offset,
          logicalEnd: lineStart + offset + grapheme.length,
        });
      }
      offset += grapheme.length;
    }
  }
  return items;
}

function widthOf(items: readonly LogicalItem[]): number {
  let total = 0;
  for (const item of items) total += item.width;
  return total;
}

function wrapLogicalItems(items: readonly LogicalItem[], maxWidth: number): LogicalItem[][] {
  const limit = Math.max(1, Math.floor(maxWidth));
  const rows: LogicalItem[][] = [];
  let current: LogicalItem[] = [];
  let pending = 0;
  while (pending < items.length) {
    const item = items[pending]!;
    if (current.length === 0) {
      if (item.kind === 'text' && item.text === ' ' && rows.length > 0) {
        pending += 1;
        continue;
      }
      current.push(item);
      pending += 1;
      continue;
    }
    if (widthOf(current) + item.width <= limit) {
      current.push(item);
      pending += 1;
      continue;
    }
    if (item.kind === 'text' && item.text === ' ') {
      rows.push(current);
      current = [];
      pending += 1;
      continue;
    }
    let spaceIndex = -1;
    for (let index = current.length - 1; index >= 0; index -= 1) {
      if (current[index]!.kind === 'text' && current[index]!.text === ' ') {
        spaceIndex = index;
        break;
      }
    }
    if (spaceIndex > 0) {
      rows.push(current.slice(0, spaceIndex));
      current = current.slice(spaceIndex + 1);
      continue;
    }
    rows.push(current);
    current = [];
  }
  if (current.length > 0) rows.push(current);
  if (rows.length === 0) rows.push([]);
  return rows;
}

function directionForItems(items: readonly LogicalItem[], fallbackText: string): ComposerDirection {
  const textItems = items.filter((item) => item.kind === 'text');
  const text = textItems.length > 0 ? textItems.map((item) => item.text).join('') : fallbackText;
  const direction = resolveParagraphDirection(text);
  if (direction !== 'neutral') return direction;
  if (items.some((item) => item.kind !== 'text')) return 'ltr';
  return 'neutral';
}

function placeholderFor(item: LogicalItem): string {
  return item.kind === 'text' ? item.text : 'A';
}

function visualRow(
  items: readonly LogicalItem[],
  direction: ComposerDirection,
): { cells: ComposerCell[]; direction: ComposerDirection } {
  if (items.length === 0) return { cells: [], direction };
  const base: 'ltr' | 'rtl' | undefined =
    direction === 'rtl' ? 'rtl' : direction === 'ltr' ? 'ltr' : undefined;
  const placeholders = items.map(placeholderFor);
  const result = reorderAtomicTexts(placeholders, base ? { direction: base } : {});
  const cells: ComposerCell[] = [];
  for (const index of result.order) {
    const item = items[index]!;
    const text =
      item.kind === 'text' ? result.mirrored.get(index) ?? item.text : item.text;
    cells.push({
      text,
      kind: item.kind,
      width: item.width,
      logicalStart: item.logicalStart,
      logicalEnd: item.logicalEnd,
    });
  }
  return { cells, direction };
}

function caretInRow(
  items: readonly LogicalItem[],
  direction: ComposerDirection,
  cursor: number,
): { cell: number; column: number } {
  let insertion = items.length;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    if (cursor <= item.logicalStart) {
      insertion = index;
      break;
    }
    if (item.token && cursor > item.logicalStart && cursor < item.logicalEnd) {
      insertion = index;
      break;
    }
    if (cursor > item.logicalStart && cursor <= item.logicalEnd) {
      if (cursor < item.logicalEnd) {
        insertion = index;
        break;
      }
      insertion = index + 1;
    }
  }
  const base: 'ltr' | 'rtl' | undefined =
    direction === 'rtl' ? 'rtl' : direction === 'ltr' ? 'ltr' : undefined;
  const placeholders = items.map(placeholderFor);
  const withMarker = [...placeholders.slice(0, insertion), MARKER, ...placeholders.slice(insertion)];
  const result = reorderAtomicTexts(withMarker, base ? { direction: base } : {});
  const markerIndex = insertion;
  const markerPosition = result.order.indexOf(markerIndex);
  const cell = markerPosition === -1 ? insertion : markerPosition;
  const visualItems = result.order
    .filter((index) => index !== markerIndex)
    .map((index) => (index < insertion ? items[index]! : items[index - 1]!));
  let column = 0;
  for (let index = 0; index < cell && index < visualItems.length; index += 1) {
    column += visualItems[index]!.width;
  }
  return { cell: Math.min(cell, visualItems.length), column };
}

export interface ComposerLayoutOptions {
  maxRows?: number;
}

export function layoutComposer(
  state: InputState,
  maxWidth: number,
  options: ComposerLayoutOptions = {},
): ComposerLayout {
  const width = Math.max(1, Math.floor(maxWidth));
  const maxRows = Math.max(1, Math.floor(options.maxRows ?? 5));
  const lines = splitLogicalLines(state.text);
  const cursor = Math.max(0, Math.min(state.text.length, state.cursor));
  let cursorLineIndex = lines.length - 1;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (cursor <= line.end) {
      cursorLineIndex = index;
      break;
    }
  }
  const allRows: ComposerRow[] = [];
  let cursorRow = 0;
  let cursorCell = 0;
  let cursorColumn = 0;
  let cursorDirection: ComposerDirection = 'neutral';
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]!;
    const items = buildLineItems(state, line.start, line.end);
    const direction = directionForItems(items, line.text);
    const wrapped = wrapLogicalItems(items, width);
    const rowOffset = allRows.length;
    const tempRows: Array<{ row: ComposerRow; items: LogicalItem[] }> = [];
    for (const rowItems of wrapped) {
      const logicalStart = rowItems.length > 0 ? rowItems[0]!.logicalStart : line.start;
      const logicalEnd =
        rowItems.length > 0 ? rowItems[rowItems.length - 1]!.logicalEnd : line.end;
      const visual = visualRow(rowItems, direction);
      const row: ComposerRow = {
        cells: visual.cells,
        direction: visual.direction === 'neutral' ? direction : visual.direction,
        logicalStart,
        logicalEnd,
        width: rowItems.reduce((sum, item) => sum + item.width, 0),
      };
      tempRows.push({ row, items: rowItems });
    }
    if (lineIndex === cursorLineIndex && tempRows.length > 0) {
      let chosen = -1;
      for (let index = 0; index < tempRows.length; index += 1) {
        const row = tempRows[index]!.row;
        if (cursor >= row.logicalStart && cursor <= row.logicalEnd) {
          if (cursor < row.logicalEnd) {
            chosen = index;
            break;
          }
          chosen = index;
          const next = tempRows[index + 1]?.row;
          if (!next || next.logicalStart !== cursor) break;
        }
      }
      if (chosen === -1) {
        chosen = tempRows.findIndex((entry) => entry.row.logicalStart >= cursor);
        if (chosen === -1) chosen = tempRows.length - 1;
      }
      const target = tempRows[chosen]!;
      const caret = caretInRow(target.items, direction, cursor);
      target.row.caretCell = caret.cell;
      target.row.caretColumn = caret.column;
      cursorRow = rowOffset + chosen;
      cursorCell = caret.cell;
      cursorColumn = caret.column;
      cursorDirection = direction;
    }
    for (const entry of tempRows) allRows.push(entry.row);
  }
  if (allRows.length === 0) {
    allRows.push({
      cells: [],
      direction: 'ltr',
      logicalStart: 0,
      logicalEnd: 0,
      width: 0,
      caretCell: 0,
      caretColumn: 0,
    });
    cursorRow = 0;
    cursorCell = 0;
    cursorColumn = 0;
    cursorDirection = 'ltr';
  }
  let start = 0;
  let end = allRows.length;
  if (allRows.length > maxRows) {
    const budget = Math.max(1, maxRows - 1);
    start = Math.max(0, Math.min(cursorRow - Math.floor(budget / 2), allRows.length - budget));
    end = Math.min(allRows.length, start + budget);
    if (cursorRow < start) {
      start = cursorRow;
      end = Math.min(allRows.length, start + budget);
    } else if (cursorRow >= end) {
      end = cursorRow + 1;
      start = Math.max(0, end - budget);
    }
  }
  return {
    rows: allRows,
    allRows: allRows.length,
    cursorRow,
    cursorCell,
    cursorColumn,
    cursorDirection,
    visibleStart: start,
    visibleEnd: end,
    hiddenAbove: start,
    hiddenBelow: allRows.length - end,
  };
}

export function composerRowCount(state: InputState, maxWidth: number): number {
  return layoutComposer(state, maxWidth, { maxRows: 1000 }).allRows;
}

export function inputTokenLabel(kind: ComposerCellKind, text: string): string {
  return kind === 'text' ? text : text;
}
