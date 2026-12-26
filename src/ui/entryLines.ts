/** Pure entry -> styled display lines renderer shared by live Ink and static stdout output. */

import { sanitizeModelText } from '../core/modelLabel.js';
import { parseTodosLoose, todoMarker, todoProgressSummary, todosFromArguments } from '../core/todo.js';
import type { TodoItem, TranscriptEntry } from '../core/types.js';
import { isAutoApproveTraceEntry } from '../core/transcript.js';
import { layoutStyledRuns, stripBidiMarks, hasRtl, type TextStyle } from './textLayout.js';
import { buildDiff, diffLineBackground, diffLineColor, diffNumberWidth, formatDiffLine } from './diff.js';
import { normalizeCodeLanguage, parseInline, parseMarkdown, tokenizeCode, tokenizeCodeLine, type InlineToken, type MarkdownBlock } from './markdown.js';
import { renderContextLines } from './contextView.js';
import { formatElapsed, formatTokenCount, spinnerFrame } from './spinner.js';
import { ansiColorCode, shimmerSegments } from './gradient.js';
import { colorName, roleColor, roleHex, type Theme } from './theme.js';
import { formatToolSummary, humanizeToolNames, summarizeToolResult, toolDisplayLabel } from './toolFormat.js';
import { displayWidth, graphemeWidth, splitGraphemes, truncateDisplay } from './width.js';

import { traceEnd, traceStart } from '../system/perfTrace.js';
export interface StyledSegment extends TextStyle {
  text: string;
}

export interface StyledLine {
  segments: StyledSegment[];
  /** Interactive affordance rendered as clickable (e.g. expand/collapse a tool row). */
  interactive?: boolean;
}

export interface EntryRenderOptions {
  expanded?: boolean;
  live?: boolean;
  reasoningElapsedMs?: number;
  reasoningTokens?: number;
  reasoningRows?: number;
  terminalRows?: number;
  tick?: number;
}

export const MAX_REASONING_LINES = 8;
export const REASONING_WINDOW_ROWS = 5;
export const MIN_REASONING_WINDOW_ROWS = 2;
export const MAX_REASONING_WINDOW_ROWS = 8;
export const MAX_ENTRY_CHARS = 50_000;

export interface ReasoningWindowOptions {
  rows?: number;
  terminalRows?: number;
  env?: NodeJS.ProcessEnv;
}

/** Resolve the live reasoning ticker window height (body rows), clamped and tiny-safe. */
export function resolveReasoningWindowRows(options: ReasoningWindowOptions = {}): number {
  const env = options.env ?? process.env;
  const raw = env.ORDODEV_REASONING_ROWS;
  let rows = REASONING_WINDOW_ROWS;
  if (raw !== undefined && raw.trim() !== '') {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed)) rows = parsed;
  }
  if (options.rows !== undefined && Number.isFinite(options.rows)) rows = options.rows;
  rows = Math.max(MIN_REASONING_WINDOW_ROWS, Math.min(MAX_REASONING_WINDOW_ROWS, Math.floor(rows)));
  const terminalRows = options.terminalRows;
  if (terminalRows !== undefined && Number.isFinite(terminalRows)) {
    if (terminalRows <= 8) rows = Math.min(rows, 2);
    else if (terminalRows <= 12) rows = Math.min(rows, 2);
  }
  return Math.max(MIN_REASONING_WINDOW_ROWS, Math.min(MAX_REASONING_WINDOW_ROWS, rows));
}
export const MAX_TABLE_CELL_LINES = 8;

export interface RenderCacheStats {
  hits: number;
  misses: number;
}

const renderCacheStats: RenderCacheStats = { hits: 0, misses: 0 };

export function getRenderCacheStats(): RenderCacheStats {
  return { ...renderCacheStats };
}

export function resetRenderCacheStats(): void {
  renderCacheStats.hits = 0;
  renderCacheStats.misses = 0;
}

function segment(text: string, style: Omit<StyledSegment, 'text'> = {}): StyledSegment {
  return { text, ...style };
}

function lineFromText(text: string, style: Omit<StyledSegment, 'text'> = {}): StyledLine {
  return { segments: [segment(text, style)] };
}

function mergeSegments(segments: StyledSegment[]): StyledSegment[] {
  const result: StyledSegment[] = [];
  for (const seg of segments) {
    if (seg.text === '') continue;
    const previous = result[result.length - 1];
    if (
      previous &&
      previous.color === seg.color &&
      previous.bg === seg.bg &&
      previous.dim === seg.dim &&
      previous.bold === seg.bold &&
      previous.italic === seg.italic &&
      previous.inverse === seg.inverse &&
      previous.strike === seg.strike
    ) {
      previous.text += seg.text;
    } else {
      result.push({ ...seg });
    }
  }
  return result.length > 0 ? result : [segment('')];
}

function styleOf(seg: StyledSegment): TextStyle {
  return {
    color: seg.color,
    bg: seg.bg,
    dim: seg.dim,
    bold: seg.bold,
    italic: seg.italic,
    inverse: seg.inverse,
    strike: seg.strike,
  };
}

function graphemesToLine(graphemes: readonly { text: string; style: TextStyle }[]): StyledLine {
  const segments: StyledSegment[] = [];
  for (const grapheme of graphemes) {
    if (grapheme.text === '') continue;
    const previous = segments[segments.length - 1];
    const style = grapheme.style;
    if (
      previous &&
      previous.color === style.color &&
      previous.bg === style.bg &&
      previous.dim === style.dim &&
      previous.bold === style.bold &&
      previous.italic === style.italic &&
      previous.inverse === style.inverse &&
      previous.strike === style.strike
    ) {
      previous.text += grapheme.text;
    } else {
      segments.push({ text: grapheme.text, ...style });
    }
  }
  return { segments: segments.length > 0 ? segments : [segment('')] };
}

export interface WrapStyledOptions {
  forceLtr?: boolean;
  direction?: 'auto' | 'ltr' | 'rtl';
  alignRtl?: boolean;
  align?: 'auto' | 'left' | 'right' | 'center' | 'none';
  codeContext?: boolean;
  softwareBidi?: boolean;
  shaping?: boolean;
  continuationIndent?: number;
}

export function wrapStyledSegments(
  segments: StyledSegment[],
  width: number,
  options: WrapStyledOptions = {},
): StyledLine[] {
  const runs = segments.map((seg) => ({ text: seg.text, style: styleOf(seg) }));
  const layout = layoutStyledRuns(runs, width, {
    forceLtr: options.forceLtr,
    direction: options.direction,
    align: options.align ?? 'auto',
    codeContext: options.codeContext,
    softwareBidi: options.softwareBidi,
    shaping: options.shaping,
    continuationIndent: options.continuationIndent,
  });
  return layout.lines.map(graphemesToLine);
}

export function layoutStyledSegments(
  segments: StyledSegment[],
  width: number,
  options: WrapStyledOptions = {},
): { lines: StyledLine[]; direction: 'ltr' | 'rtl'; align: 'left' | 'right' | 'center' } {
  const runs = segments.map((seg) => ({ text: seg.text, style: styleOf(seg) }));
  const layout = layoutStyledRuns(runs, width, {
    forceLtr: options.forceLtr,
    direction: options.direction,
    align: options.align ?? 'auto',
    codeContext: options.codeContext,
    softwareBidi: options.softwareBidi,
    shaping: options.shaping,
    continuationIndent: options.continuationIndent,
  });
  return {
    lines: layout.lines.map(graphemesToLine),
    direction: layout.direction,
    align: layout.align,
  };
}

export function styledLineText(line: StyledLine): string {
  return line.segments.map((seg) => seg.text).join('');
}

export function styledLinesText(lines: StyledLine[]): string {
  return lines.map(styledLineText).join('\n');
}

export function clipStyledLines(lines: StyledLine[], maxLines: number, theme: Theme): StyledLine[] {
  const limit = Math.max(1, Math.floor(maxLines));
  if (lines.length <= limit) return lines;
  if (limit === 1) {
    return [{ segments: [segment(theme.glyphs.ellipsis + ` +${lines.length - 1} lines`, { dim: true })] }];
  }
  const visible = lines.slice(0, limit - 1);
  const hidden = lines.length - visible.length;
  return [
    ...visible,
    { segments: [segment(`${theme.glyphs.ellipsis} +${hidden} lines`, { dim: true })] },
  ];
}

function inlineSegments(tokens: InlineToken[], theme: Theme): StyledSegment[] {
  const segments: StyledSegment[] = [];
  const foreground = theme.roles.foreground;
  const base = foreground ? { color: foreground } : {};
  for (const token of tokens) {
    switch (token.type) {
      case 'bold':
        segments.push(segment(token.text, { ...base, bold: true }));
        break;
      case 'italic':
        segments.push(segment(token.text, { ...base, italic: true }));
        break;
      case 'code':
        segments.push(segment(token.text, { color: roleHex(theme, 'codeInline'), dim: true }));
        break;
      case 'link':
        segments.push(segment(token.text, { color: roleHex(theme, 'accentAlt') }));
        break;
      default:
        segments.push(segment(token.text, base));
    }
  }
  if (segments.length === 0) segments.push(segment(''));
  return segments;
}

const NUMERIC_CELL = /^[+-]?[$€£]?\s*[\d٠-٩]+(?:[.,٬\s][\d٠-٩]+)*(?:%|[$€£])?$/u;

function plainInlineText(cell: string): string {
  return stripBidiMarks(
    parseInline(cell)
      .map((token) => token.text)
      .join(''),
  );
}

function isNumericCell(cell: string): boolean {
  const trimmed = cell.trim();
  return trimmed !== '' && NUMERIC_CELL.test(trimmed);
}

export function computeTableColumnWidths(
  natural: readonly number[],
  available: number,
): number[] | null {
  const cols = natural.length;
  if (cols === 0) return [];
  const normalized = natural.map((value) => Math.max(1, Math.floor(value) || 1));
  const mins = normalized.map((value) => Math.min(value, 3));
  const sumMin = mins.reduce((sum, value) => sum + value, 0);
  if (sumMin > available) return null;
  const sumNatural = normalized.reduce((sum, value) => sum + value, 0);
  if (sumNatural <= available) return normalized;
  const scale = available / sumNatural;
  const widths = normalized.map((value, index) =>
    Math.max(mins[index]!, Math.min(value, Math.floor(value * scale))),
  );
  let total = widths.reduce((sum, value) => sum + value, 0);
  while (total > available) {
    let target = -1;
    let bestSlack = 0;
    for (let index = 0; index < cols; index += 1) {
      const slack = widths[index]! - mins[index]!;
      if (slack > bestSlack) {
        bestSlack = slack;
        target = index;
      }
    }
    if (target < 0) return null;
    widths[target]! -= 1;
    total -= 1;
  }
  while (total < available) {
    let target = 0;
    let bestNeed = -1;
    for (let index = 0; index < cols; index += 1) {
      const need = normalized[index]! - widths[index]!;
      if (need > bestNeed) {
        bestNeed = need;
        target = index;
      }
    }
    if (bestNeed <= 0) break;
    widths[target]! += 1;
    total += 1;
  }
  return widths;
}

function padCellLine(
  line: StyledLine,
  width: number,
  align: 'left' | 'center' | 'right',
): StyledLine {
  const used = displayWidth(styledLineText(line));
  const missing = Math.max(0, width - used);
  if (missing === 0) return line;
  if (align === 'right') {
    return { segments: mergeSegments([segment(' '.repeat(missing)), ...line.segments]) };
  }
  if (align === 'center') {
    const left = Math.floor(missing / 2);
    const right = missing - left;
    return {
      segments: mergeSegments([
        segment(' '.repeat(left)),
        ...line.segments,
        segment(' '.repeat(right)),
      ]),
    };
  }
  return { segments: mergeSegments([...line.segments, segment(' '.repeat(missing))]) };
}

const TABLE_CELL_PADDING = 1;

function tableBorder(
  theme: Theme,
  left: string,
  mid: string,
  right: string,
  widths: readonly number[],
): StyledLine {
  const table = theme.glyphs.table;
  const style = { color: roleHex(theme, 'tableBorder') };
  const segments: StyledSegment[] = [segment(left, style)];
  widths.forEach((width, index) => {
    if (index > 0) segments.push(segment(mid, style));
    segments.push(segment(table.horizontal.repeat(width + TABLE_CELL_PADDING * 2), style));
  });
  segments.push(segment(right, style));
  return { segments: mergeSegments(segments) };
}

function renderTableRow(
  cells: readonly string[],
  widths: readonly number[],
  aligns: readonly ('left' | 'center' | 'right')[],
  wrapped: readonly StyledLine[][],
  theme: Theme,
  header: boolean,
  rowIndex = 0,
): StyledLine[] {
  const table = theme.glyphs.table;
  const borderStyle = { color: roleHex(theme, 'tableBorder') };
  const pad = ' '.repeat(TABLE_CELL_PADDING);
  const height = Math.max(1, ...wrapped.map((lines) => lines.length));
  const output: StyledLine[] = [];
  for (let lineIndex = 0; lineIndex < height; lineIndex += 1) {
    const segments: StyledSegment[] = [segment(table.vertical, borderStyle)];
    cells.forEach((_, column) => {
      segments.push(segment(pad, borderStyle));
      const cellLine = wrapped[column]?.[lineIndex] ?? { segments: [segment('')] };
      const padded = padCellLine(cellLine, widths[column]!, aligns[column]!);
      const styled = header
        ? {
            segments: padded.segments.map((seg) => ({
              ...seg,
              bold: true,
            })),
          }
        : padded;
      segments.push(...styled.segments);
      segments.push(segment(pad, borderStyle));
      segments.push(segment(table.vertical, borderStyle));
    });
    void rowIndex;
    output.push({ segments: mergeSegments(segments) });
  }
  return output;
}

function renderCompactTable(
  block: Extract<MarkdownBlock, { type: 'table' }>,
  safeWidth: number,
  theme: Theme,
): StyledLine[] {
  const lines: StyledLine[] = [];
  const rows = block.rows;
  if (rows.length === 0) {
    block.header.forEach((cell) => {
      const label = plainInlineText(cell);
      if (label) {
        lines.push(
          ...wrapStyledSegments(
            [segment(`${theme.glyphs.bullet} `, { color: roleHex(theme, 'accentAlt') }), segment(label, { bold: true, color: roleHex(theme, 'accent') })],
            safeWidth,
          ),
        );
      }
    });
    return lines.length > 0 ? lines : [lineFromText('')];
  }
  rows.forEach((row, rowIndex) => {
    if (rowIndex > 0) lines.push(lineFromText(''));
    row.forEach((cell, column) => {
      const rawLabel = plainInlineText(block.header[column] ?? '');
      if (cell.trim() === '' && rawLabel === '') return;
      const marker = column === 0 ? `${theme.glyphs.bullet} ` : '  ';
      const maxLabelWidth = Math.max(4, safeWidth - displayWidth(marker) - 8);
      const label = rawLabel ? truncateDisplay(rawLabel, maxLabelWidth, theme.glyphs.ellipsis) : '';
      const labelText = label ? `${label}: ` : '';
      const prefixWidth = displayWidth(marker) + displayWidth(labelText);
      const combined: StyledSegment[] = [
        segment(marker, { color: roleHex(theme, 'accentAlt') }),
        segment(labelText, { bold: true, color: roleHex(theme, 'accent') }),
        ...inlineSegments(parseInline(cell), theme),
      ];
      const wrapped = wrapStyledSegments(combined, safeWidth, { continuationIndent: prefixWidth });
      lines.push(...wrapped);
    });
  });
  return lines.length > 0 ? lines : [lineFromText('')];
}

export function renderMarkdownTableLines(
  block: Extract<MarkdownBlock, { type: 'table' }>,
  width: number,
  theme: Theme,
): StyledLine[] {
  const safeWidth = Math.max(8, width);
  const columns = block.header.length;
  if (columns === 0) return [lineFromText('')];
  const plainRows = block.rows.map((row) =>
    Array.from({ length: columns }, (_, index) => plainInlineText(row[index] ?? '')),
  );
  const overhead = columns * (TABLE_CELL_PADDING * 2 + 1) + 1;
  const available = safeWidth - overhead;
  if (safeWidth < 32 || columns > 8 || available < columns * 2) {
    return renderCompactTable(block, safeWidth, theme);
  }
  const natural = Array.from({ length: columns }, (_, column) => {
    const widths = [plainInlineText(block.header[column] ?? ''), ...plainRows.map((row) => row[column] ?? '')];
    return Math.min(Math.max(...widths.map((value) => displayWidth(value)), 1), Math.max(8, safeWidth));
  });
  const widths = computeTableColumnWidths(natural, available);
  if (!widths) return renderCompactTable(block, safeWidth, theme);
  const numericColumns = Array.from({ length: columns }, (_, column) => {
    const cells = plainRows.map((row) => row[column] ?? '').filter((cell) => cell.trim() !== '');
    return cells.length > 0 && cells.every((cell) => isNumericCell(cell));
  });
  const columnHasRtl = Array.from({ length: columns }, (_, column) => {
    const headerText = plainInlineText(block.header[column] ?? '');
    if (hasRtl(headerText)) return true;
    return plainRows.some((row) => hasRtl(row[column] ?? ''));
  });
  const columnAlign = (column: number): 'left' | 'center' | 'right' => {
    const explicit = block.alignments[column] ?? null;
    if (explicit) return explicit;
    if (numericColumns[column]) return 'right';
    if (columnHasRtl[column]) return 'right';
    return 'left';
  };
  const cellAlign = (column: number, rawCell: string): 'left' | 'center' | 'right' => {
    const explicit = block.alignments[column] ?? null;
    if (explicit) return explicit;
    if (numericColumns[column]) return 'right';
    if (hasRtl(rawCell)) return 'right';
    return 'left';
  };
  const wrapCell = (rawCell: string, column: number, header: boolean): StyledLine[] => {
    let segments = inlineSegments(parseInline(rawCell), theme);
    if (header) {
      segments = segments.map((seg) => ({
        ...seg,
        bold: true,
      }));
    }
    const plainCell = plainInlineText(rawCell).trim();
    if (plainCell !== '' && !/\s/.test(plainCell) && displayWidth(plainCell) > widths[column]!) {
      return [truncateStyledLine({ segments }, widths[column]!, theme.glyphs.ellipsis)];
    }
    const wrapped = wrapStyledSegments(segments, widths[column]!, { align: 'none' }).map((lineValue) =>
      displayWidth(styledLineText(lineValue)) > widths[column]!
        ? truncateStyledLine(lineValue, widths[column]!, theme.glyphs.ellipsis)
        : lineValue,
    );
    if (wrapped.length > MAX_TABLE_CELL_LINES) {
      const visible = wrapped.slice(0, MAX_TABLE_CELL_LINES - 1);
      return [
        ...visible,
        lineFromText(`${theme.glyphs.ellipsis} +${wrapped.length - visible.length} lines`, { dim: true }),
      ];
    }
    return wrapped;
  };
  const lines: StyledLine[] = [];
  const table = theme.glyphs.table;
  lines.push(tableBorder(theme, table.topLeft, table.topTee, table.topRight, widths));
  const headerAligns = Array.from({ length: columns }, (_, column) => columnAlign(column));
  const headerWrapped = Array.from({ length: columns }, (_, column) =>
    wrapCell(block.header[column] ?? '', column, true),
  );
  lines.push(
    ...renderTableRow(
      block.header,
      widths,
      headerAligns,
      headerWrapped,
      theme,
      true,
    ),
  );
  if (block.rows.length > 0) {
    lines.push(tableBorder(theme, table.leftTee, table.cross, table.rightTee, widths));
  }
  block.rows.forEach((row) => {
    const cells = Array.from({ length: columns }, (_, column) => row[column] ?? '');
    const aligns = cells.map((cell, column) => cellAlign(column, plainInlineText(cell)));
    const wrapped = cells.map((cell, column) => wrapCell(cell, column, false));
    lines.push(...renderTableRow(cells, widths, aligns, wrapped, theme, false));
  });
  lines.push(tableBorder(theme, table.bottomLeft, table.bottomTee, table.bottomRight, widths));
  return lines;
}

interface MarkdownRowPrefix {
  marker: string;
  markerStyle: TextStyle;
  indentText: string;
  indent: number;
}

function renderMarkdownLines(
  text: string,
  width: number,
  theme: Theme,
  rowPrefix?: MarkdownRowPrefix,
): StyledLine[] {
  const blocks = parseMarkdown(text);
  const lines: StyledLine[] = [];
  const safeWidth = Math.max(8, width);
  let prefixPending = Boolean(rowPrefix);
  const takePrefix = (): { segments: StyledSegment[]; indent: number } => {
    if (!rowPrefix) return { segments: [], indent: 0 };
    if (prefixPending) {
      prefixPending = false;
      return {
        segments: [segment(rowPrefix.marker, rowPrefix.markerStyle)],
        indent: rowPrefix.indent,
      };
    }
    return {
      segments: [segment(rowPrefix.indentText)],
      indent: rowPrefix.indent,
    };
  };
  for (const block of blocks) {
    if (lines.length > 0) lines.push(lineFromText(''));
    switch (block.type) {
      case 'heading': {
        const base = { bold: true, color: block.level <= 2 ? roleHex(theme, 'accent') : theme.roles.foreground };
        const pre = takePrefix();
        const segments = [
          ...pre.segments,
          ...inlineSegments(parseInline(block.text), theme).map((seg) => ({ ...seg, ...base })),
        ];
        lines.push(
          ...wrapStyledSegments(segments, safeWidth, {
            alignRtl: true,
            continuationIndent: pre.indent,
          }),
        );
        break;
      }
      case 'paragraph': {
        const pre = takePrefix();
        const segments = [...pre.segments, ...inlineSegments(parseInline(block.text), theme)];
        lines.push(
          ...wrapStyledSegments(segments, safeWidth, {
            alignRtl: true,
            continuationIndent: pre.indent,
          }),
        );
        break;
      }
      case 'quote': {
        const prefix = theme.ascii ? '| ' : '│ ';
        const pre = takePrefix();
        const inner = inlineSegments(parseInline(block.text), theme).map((seg) => ({
          ...seg,
          dim: true,
          italic: true,
        }));
        const wrapped = wrapStyledSegments(
          [...pre.segments, segment(prefix, { dim: true, italic: true }), ...inner],
          safeWidth,
          { continuationIndent: pre.indent + displayWidth(prefix) },
        );
        lines.push(...wrapped);
        break;
      }
      case 'hr': {
        const pre = takePrefix();
        lines.push({ segments: mergeSegments([...pre.segments, segment(theme.ascii ? '---' : '────', { dim: true })]) });
        break;
      }
      case 'list': {
        block.items.forEach((item, index) => {
          const marker = block.ordered ? `${block.start + index}. ` : `${theme.glyphs.bullet} `;
          const itemLines = item.split('\n');
          const markerWidth = displayWidth(marker);
          const first = inlineSegments(parseInline(itemLines[0] ?? ''), theme);
          const pre = takePrefix();
          lines.push(
            ...wrapStyledSegments(
              [...pre.segments, segment(marker, { color: roleHex(theme, 'accent') }), ...first],
              safeWidth,
              { continuationIndent: pre.indent + markerWidth },
            ),
          );
          const restLines = itemLines.slice(1);
          if (restLines.length > 0) {
            const restText = restLines.join('\n');
            const restBlocks = parseMarkdown(restText);
            if (restBlocks.some((restBlock) => restBlock.type === 'table')) {
              const nestedLines = renderMarkdownLines(
                restText,
                Math.max(8, safeWidth - 2),
                theme,
                {
                  marker: '  ',
                  markerStyle: {},
                  indentText: '  ',
                  indent: 2,
                },
              );
              lines.push(...nestedLines);
              return;
            }
          }
          for (const rest of restLines) {
            const nested = /^\s{0,3}([-*+]|\d+[.)])\s+(.*)$/.exec(rest);
            const restPre = takePrefix();
            if (nested) {
              const nestedOrdered = /\d/.test(nested[1]!);
              const nestedMarker = nestedOrdered
                ? `${nested[1]!.replace(/[.)]/, '.')} `
                : `${theme.glyphs.user} `;
              const nestedWidth = displayWidth(nestedMarker);
              const nestedSegments = inlineSegments(parseInline(nested[2] ?? ''), theme);
              lines.push(
                ...wrapStyledSegments(
                  [
                    ...restPre.segments,
                    segment('  '),
                    segment(nestedMarker, { color: roleHex(theme, 'accentAlt') }),
                    ...nestedSegments,
                  ],
                  safeWidth,
                  { continuationIndent: restPre.indent + 2 + nestedWidth },
                ),
              );
              continue;
            }
            const restSegments = inlineSegments(parseInline(rest), theme);
            lines.push(
              ...wrapStyledSegments(
                [...restPre.segments, segment('  '), ...restSegments],
                safeWidth,
                { continuationIndent: restPre.indent + 2 },
              ),
            );
          }
        });
        break;
      }
      case 'table': {
        const reserved = rowPrefix ? rowPrefix.indent : 0;
        const tableLines = renderMarkdownTableLines(block, Math.max(8, safeWidth - reserved), theme);
        tableLines.forEach((tableLine, index) => {
          if (!rowPrefix) {
            lines.push(tableLine);
            return;
          }
          const pre = index === 0 ? takePrefix() : { segments: [segment(rowPrefix.indentText)], indent: rowPrefix.indent };
          lines.push({ segments: mergeSegments([...pre.segments, ...tableLine.segments]) });
        });
        break;
      }
      case 'code': {
        const codeLines = tokenizeCode(block.code, block.lang);
        const reserved = rowPrefix ? rowPrefix.indent : 0;
        const boxWidth = Math.max(8, safeWidth - reserved);
        const label = (block.lang || 'code').trim();
        const box = theme.glyphs.box;
        const borderColor = roleHex(theme, 'codeBorder');
        const accent = roleHex(theme, 'accent');
        const indentSeg = rowPrefix ? segment(rowPrefix.indentText) : undefined;
        if (boxWidth >= 16) {
          const pre = takePrefix();
          const labelText = ` ${label} `;
          const rem = Math.max(0, boxWidth - 3 - displayWidth(labelText));
          lines.push({
            segments: mergeSegments([
              ...pre.segments,
              segment(box.topLeft, { color: accent }),
              segment(box.horizontal, { color: accent }),
              segment(labelText, { color: accent, bold: true }),
              segment(box.horizontal.repeat(rem), { color: borderColor }),
              segment(box.topRight, { color: borderColor }),
            ]),
          });
          const inner = Math.max(2, boxWidth - 4);
          for (const codeLine of codeLines) {
            const segments: StyledSegment[] = [];
            for (const token of codeLine.tokens) {
              const text = token.text;
              switch (token.type) {
                case 'keyword':
                  segments.push(segment(text, { color: roleHex(theme, 'codeKeyword') }));
                  break;
                case 'string':
                  segments.push(segment(text, { color: roleHex(theme, 'codeString') }));
                  break;
                case 'number':
                  segments.push(segment(text, { color: roleHex(theme, 'codeNumber') }));
                  break;
                case 'comment':
                  segments.push(segment(text, { color: roleHex(theme, 'codeComment'), dim: true }));
                  break;
                case 'punct':
                  segments.push(segment(text, { color: roleHex(theme, 'codePunct') }));
                  break;
                case 'operator':
                  segments.push(segment(text, { color: roleHex(theme, 'codeOperator') }));
                  break;
                case 'function':
                  segments.push(segment(text, { color: roleHex(theme, 'codeFunction') }));
                  break;
                case 'type':
                  segments.push(segment(text, { color: roleHex(theme, 'codeType') }));
                  break;
                default:
                  segments.push(segment(text, theme.roles.foreground ? { color: theme.roles.foreground } : {}));
              }
            }
            const raw: StyledLine = { segments: mergeSegments(segments) };
            const truncated = truncateStyledLine(raw, inner, theme.glyphs.ellipsis);
            const used = displayWidth(styledLineText(truncated));
            const pad = Math.max(0, inner - used);
            lines.push({
              segments: mergeSegments([
                ...(indentSeg ? [indentSeg] : []),
                segment(box.vertical, { color: accent }),
                segment(' '),
                ...truncated.segments,
                segment(' '.repeat(pad + 1)),
                segment(box.vertical, { color: borderColor }),
              ]),
            });
          }
          lines.push({
            segments: mergeSegments([
              ...(indentSeg ? [indentSeg] : []),
              segment(box.bottomLeft, { color: borderColor }),
              segment(box.horizontal.repeat(Math.max(0, boxWidth - 2)), { color: borderColor }),
              segment(box.bottomRight, { color: borderColor }),
            ]),
          });
        } else {
          for (const codeLine of codeLines) {
            const segments: StyledSegment[] = [];
            for (const token of codeLine.tokens) {
              const text = token.text;
              switch (token.type) {
                case 'keyword':
                  segments.push(segment(text, { color: roleHex(theme, 'codeKeyword') }));
                  break;
                case 'string':
                  segments.push(segment(text, { color: roleHex(theme, 'codeString') }));
                  break;
                case 'number':
                  segments.push(segment(text, { color: roleHex(theme, 'codeNumber') }));
                  break;
                case 'comment':
                  segments.push(segment(text, { color: roleHex(theme, 'codeComment'), dim: true }));
                  break;
                case 'operator':
                  segments.push(segment(text, { color: roleHex(theme, 'codeOperator') }));
                  break;
                case 'function':
                  segments.push(segment(text, { color: roleHex(theme, 'codeFunction') }));
                  break;
                case 'type':
                  segments.push(segment(text, { color: roleHex(theme, 'codeType') }));
                  break;
                default:
                  segments.push(segment(text, { color: roleHex(theme, 'codePunct') }));
              }
            }
            const raw: StyledLine = { segments: mergeSegments(segments) };
            const available = Math.max(4, safeWidth - reserved - 2);
            const pre = takePrefix();
            lines.push({
              segments: [
                ...pre.segments,
                segment(theme.ascii ? '| ' : '│ ', { color: accent }),
                ...truncateStyledLine(raw, available).segments,
              ],
            });
          }
          void normalizeCodeLanguage;
        }
        break;
      }
      default:
        break;
    }
  }
  return lines.length > 0 ? lines : [lineFromText('')];
}

export function truncateStyledLine(line: StyledLine, width: number, ellipsis = '…'): StyledLine {
  const text = styledLineText(line);
  if (displayWidth(text) <= width) return line;
  const limit = Math.max(0, Math.floor(width));
  const ellipsisWidth = displayWidth(ellipsis);
  if (limit <= ellipsisWidth) {
    return { segments: [segment(truncateDisplay(text, limit, ellipsis), styleOf(line.segments[0] ?? segment('')))] };
  }
  const budget = limit - ellipsisWidth;
  const segments: StyledSegment[] = [];
  let used = 0;
  let truncated = false;
  let lastStyle: TextStyle | undefined;
  for (const seg of line.segments) {
    if (truncated) break;
    let kept = '';
    for (const grapheme of splitGraphemes(seg.text)) {
      const w = graphemeWidth(grapheme);
      if (used + w > budget) {
        truncated = true;
        break;
      }
      kept += grapheme;
      used += w;
    }
    if (kept !== '') {
      const next = { ...seg, text: kept };
      segments.push(next);
      lastStyle = styleOf(next);
    }
  }
  if (segments.length === 0) {
    return { segments: [segment(ellipsis, styleOf(line.segments[0] ?? segment('')))] };
  }
  segments.push(segment(ellipsis, lastStyle ?? {}));
  return { segments: mergeSegments(segments) };
}


function renderUser(entry: TranscriptEntry, width: number, theme: Theme): StyledLine[] {
  const prefix = `${theme.glyphs.user} `;
  const prefixWidth = displayWidth(prefix);
  const blockBg = theme.color ? roleHex(theme, 'userBlockBg') : undefined;
  const bgStyle = blockBg ? { bg: blockBg } : {};
  const fullWidth = Math.max(1, Math.floor(width));
  const contentWidth = Math.max(1, fullWidth - 1);
  const lines = entry.text.split('\n');
  const text = lines
    .map((line, index) => (index === 0 ? line : `${' '.repeat(prefixWidth)}${line}`))
    .join('\n');
  const wrapped = wrapStyledSegments(
    [
      segment(prefix, {
        color: roleHex(theme, 'accent'),
        bold: true,
        ...bgStyle,
      }),
      segment(text, { ...bgStyle, ...(theme.roles.foreground ? { color: theme.roles.foreground } : {}) }),
    ],
    contentWidth,
    { continuationIndent: prefixWidth },
  );
  return wrapped.map((line) => {
    const tinted = [
      segment(' ', bgStyle),
      ...line.segments.map((seg) => ({
        ...seg,
        ...bgStyle,
      })),
    ];
    const used = displayWidth(styledLineText({ segments: tinted }));
    const missing = Math.max(0, fullWidth - used);
    if (missing > 0) {
      tinted.push(segment(' '.repeat(missing), bgStyle));
    }
    return { segments: mergeSegments(tinted) };
  });
}

function renderReasoning(entry: TranscriptEntry, width: number, theme: Theme, options: EntryRenderOptions): StyledLine[] {
  const tokens = options.reasoningTokens ?? Math.max(1, Math.round(entry.text.length / 4));
  const elapsed = options.reasoningElapsedMs;
  const live = options.live === true;
  const expanded = options.expanded === true;
  const tokenCount = formatTokenCount(tokens);
  const collapsedMeta =
    elapsed === undefined ? `${tokenCount} tokens` : `${formatElapsed(elapsed)} · ${tokenCount} tokens`;
  const liveMeta =
    elapsed === undefined
      ? `${theme.glyphs.scrollUp}${tokenCount}`
      : `${formatElapsed(elapsed)}${theme.ascii ? ' | ' : ' · '}${theme.glyphs.scrollUp}${tokenCount}`;
  const label = live ? `Thinking${theme.ascii ? '...' : '…'}` : 'Thought';
  const liveGlyph = spinnerFrame(options.tick ?? 0, theme.ascii);
  const headerSegments: StyledSegment[] = [
    segment(`${live ? liveGlyph : theme.glyphs.assistant} `, {
      color: live ? roleHex(theme, 'accent') : roleHex(theme, 'muted'),
      dim: true,
    }),
    segment(`${label} (${live ? liveMeta : collapsedMeta})`, {
      dim: true,
      color: live ? roleHex(theme, 'assistant') : roleHex(theme, 'muted'),
    }),
  ];
  const headerLines = wrapStyledSegments(headerSegments, width);
  const header: StyledLine = headerLines[0] ?? { segments: [segment('')] };
  if (live) {
    return renderReasoningTicker(entry, width, theme, options, header);
  }
  const allLines = entry.text.split('\n');
  const short = allLines.length <= 2;
  const showBody = expanded || short;
  if (!showBody) return headerLines;
  const wrappedBody = wrapStyledSegments(
    [segment('  '), segment(humanizeToolNames(entry.text), { dim: true, italic: true })],
    width,
    { continuationIndent: 2 },
  );
  const limit = expanded ? Math.max(MAX_REASONING_LINES, wrappedBody.length) : 2;
  const visible = wrappedBody.slice(0, limit);
  const hidden = Math.max(0, wrappedBody.length - visible.length);
  const lines = [...headerLines];
  for (const bodyLine of visible) {
    lines.push(bodyLine);
  }
  if (hidden > 0) {
    lines.push(lineFromText(`  ${theme.glyphs.ellipsis} +${hidden} lines`, { dim: true }));
  }
  return lines;
}

/**
 * Live reasoning ticker: fixed-height window showing the last N wrapped visual
 * lines, newest at the bottom (oldest pushed out the top). Earlier lines are
 * never represented by a `+N lines` expander.
 */
export function renderReasoningTicker(
  entry: TranscriptEntry,
  width: number,
  theme: Theme,
  options: EntryRenderOptions,
  header?: StyledLine,
): StyledLine[] {
  let rows = resolveReasoningWindowRows({
    rows: options.reasoningRows,
    terminalRows: options.terminalRows,
  });
  if (options.terminalRows !== undefined && options.terminalRows <= 12) rows = Math.min(rows, 2);
  const showHeaderPlanned = rows > 2 && (options.terminalRows === undefined || options.terminalRows > 8);
  if (showHeaderPlanned && options.reasoningRows === undefined && rows >= MAX_REASONING_WINDOW_ROWS) {
    rows = MAX_REASONING_WINDOW_ROWS - 1;
  }
  const wrappedBody = wrapStyledSegments(
    [segment('  '), segment(humanizeToolNames(entry.text), { dim: true, italic: true })],
    width,
    { continuationIndent: 2 },
  );
  const visible = wrappedBody.length > rows ? wrappedBody.slice(wrappedBody.length - rows) : wrappedBody;
  const body: StyledLine[] = [];
  const blank: StyledLine = { segments: [segment('')] };
  for (let index = 0; index < rows - visible.length; index += 1) body.push(blank);
  body.push(...visible);
  const showHeader = rows > 2 && (options.terminalRows === undefined || options.terminalRows > 8);
  if (!showHeader) return body.slice(-rows);
  const resolvedHeader =
    header ??
    wrapStyledSegments(
      [
        segment(`${spinnerFrame(options.tick ?? 0, theme.ascii)} `, {
          color: roleHex(theme, 'accent'),
          dim: true,
        }),
        segment(`Thinking${theme.ascii ? '...' : '…'}`, {
          color: roleHex(theme, 'assistant'),
          dim: true,
        }),
      ],
      width,
    )[0] ??
    blank;
  return [resolvedHeader, ...body.slice(-rows)];
}

function toolStatusGlyph(
  status: NonNullable<TranscriptEntry['tool']>['status'],
  theme: Theme,
  live: boolean,
  tick: number | undefined,
): string {
  switch (status) {
    case 'running':
      return live ? spinnerFrame(tick ?? 0, theme.ascii) : theme.glyphs.toolRunning;
    case 'done':
      return theme.glyphs.toolDone;
    case 'error':
      return theme.glyphs.toolError;
    case 'denied':
      return theme.glyphs.toolDenied;
    case 'cancelled':
      return theme.glyphs.toolDenied;
    case 'awaiting_approval':
      return theme.glyphs.toolAwaiting;
    default:
      return theme.glyphs.toolRunning;
  }
}

function toolStatusColor(theme: Theme, status: NonNullable<TranscriptEntry['tool']>['status']): string {
  switch (status) {
    case 'done':
      return roleHex(theme, 'success');
    case 'error':
      return roleHex(theme, 'error');
    case 'denied':
    case 'cancelled':
      return roleHex(theme, 'accentAlt');
    case 'awaiting_approval':
      return roleHex(theme, 'warning');
    default:
      return roleHex(theme, 'accent');
  }
}

function todoTextStyle(todo: TodoItem, theme: Theme): Omit<StyledSegment, 'text'> {
  if (todo.status === 'in_progress') {
    return { color: roleHex(theme, 'warning') };
  }
  if (todo.status === 'cancelled') {
    return { color: roleHex(theme, 'muted'), dim: true, strike: true };
  }
  return { color: roleHex(theme, 'muted') };
}

function todoItemsForTool(tool: NonNullable<TranscriptEntry['tool']>): TodoItem[] | null {
  if (tool.name === 'todowrite') return todosFromArguments(tool.arguments);
  if (tool.name === 'todoread') {
    const fromArgs = todosFromArguments(tool.arguments);
    if (fromArgs.length > 0) return fromArgs;
    if (typeof tool.result === 'string') {
      const clean = tool.result.replace(/^ok:\s?/, '').trim();
      try {
        return parseTodosLoose(JSON.parse(clean));
      } catch {
        return [];
      }
    }
    return [];
  }
  return null;
}

export interface TodoPanelRenderOptions {
  open?: boolean;
  maxItems?: number;
  title?: string;
  showHeader?: boolean;
}

/** Compact pinned todo panel (OpenCode sidebar parity, RTL-safe via shared bidi layout). */
export function renderTodoPanelLines(
  todos: readonly TodoItem[],
  width: number,
  theme: Theme,
  options: TodoPanelRenderOptions = {},
): StyledLine[] {
  if (todos.length === 0) return [];
  const safeWidth = Math.max(8, width);
  const open = options.open !== false;
  const remaining = todos.filter(
    (todo) => todo.status === 'pending' || todo.status === 'in_progress',
  ).length;
  const maxItems = Math.max(1, options.maxItems ?? 5);
  const lines: StyledLine[] = [];
  if (options.showHeader !== false) {
    const header: StyledSegment[] = [];
    if (todos.length > 2) {
      header.push(
        segment(open ? (theme.ascii ? 'v ' : '▾ ') : (theme.ascii ? '> ' : '▸ '), {
          color: roleHex(theme, 'muted'),
          dim: true,
        }),
      );
    } else {
      header.push(segment(theme.ascii ? '* ' : '● ', { color: roleHex(theme, 'accentAlt') }));
    }
    header.push(segment(options.title ?? 'Tasks', { bold: true, color: roleHex(theme, 'accent') }));
    header.push(
      segment(
        todos.length > 2 && !open
          ? ` (${remaining} remaining)`
          : ` ${todoProgressSummary(todos)}`,
        { color: roleHex(theme, 'muted'), dim: true },
      ),
    );
    lines.push(...wrapStyledSegments(header, safeWidth, { align: 'auto' }));
  }
  if (!open) return lines;
  const visible = todos.slice(0, maxItems);
  for (const todo of visible) {
    const style = todoTextStyle(todo, theme);
    lines.push(
      ...wrapStyledSegments(
        [
          segment(todoMarker(todo.status, theme.ascii), style),
          segment(' '),
          segment(todo.content, style),
        ],
        safeWidth,
        { align: 'auto', continuationIndent: 1 },
      ),
    );
  }
  const hidden = todos.length - visible.length;
  if (hidden > 0) {
    lines.push(
      lineFromText(`  ${theme.glyphs.ellipsis} +${hidden} more`, {
        color: roleHex(theme, 'muted'),
        dim: true,
      }),
    );
  }
  return lines;
}

function renderTool(entry: TranscriptEntry, width: number, theme: Theme, options: EntryRenderOptions): StyledLine[] {
  if (!entry.tool) return wrapStyledSegments([segment(humanizeToolNames(entry.text), { dim: true })], Math.max(8, width));
  const tool = entry.tool;
  const label = toolDisplayLabel(tool.name);
  const safeWidth = Math.max(8, width);
  const statusColor = toolStatusColor(theme, tool.status);
  const glyph = toolStatusGlyph(tool.status, theme, options.live === true, options.tick);
  const failed = tool.status === 'error' || tool.status === 'denied' || tool.status === 'cancelled';
  const expanded = options.expanded === true;
  const COLLAPSED_DIFF_LINES = 8;
  const COLLAPSED_RESULT_LINES = tool.status === 'running' ? 20 : 3;
  const diff = buildDiff(tool.name, tool.arguments, {
    maxLines: expanded ? Number.MAX_SAFE_INTEGER : COLLAPSED_DIFF_LINES,
  });
  const diffHasHidden = diff ? diff.added + diff.removed > COLLAPSED_DIFF_LINES : false;
  const summary = formatToolSummary(tool.name, tool.arguments, Math.max(12, safeWidth - displayWidth(label) - 10));
  const todoItems = todoItemsForTool(tool);
  const cleanResult = tool.result ? tool.result.replace(/^ok:\s?/, '').replace(/\r\n?/g, '\n') : '';
  const resultLines = cleanResult ? cleanResult.split('\n').length : 0;
  const resultHasHidden = resultLines > COLLAPSED_RESULT_LINES;
  const meta = todoItems !== null
    ? ''
    : diff
      ? `+${diff.added} -${diff.removed} ${theme.ascii ? 'lines' : 'lines'}`
      : resultLines > 0
        ? `${resultLines} ${resultLines === 1 ? 'line' : 'lines'}`
        : '';
  const headerSegments: StyledSegment[] = [
    segment(`${glyph} `, { color: statusColor, bold: true }),
    segment(label, { bold: true, color: roleHex(theme, 'assistant') }),
    ...(summary ? [segment(` ${summary}`, { color: roleHex(theme, 'description') })] : []),
    ...(meta ? [segment(` ${theme.ascii ? '|' : '·'} ${meta}`, { color: roleHex(theme, 'muted'), dim: true })] : []),
  ];
  const lines: StyledLine[] = wrapStyledSegments(headerSegments, safeWidth, {
    continuationIndent: 2,
  });
  const addAffordance = (text: string) => {
    lines.push({
      segments: [segment(text, { color: roleHex(theme, 'muted'), dim: true })],
      interactive: true,
    });
  };

  if (todoItems !== null && todoItems.length > 0) {
    const collapsedLimit = 4;
    const maxItems = expanded ? todoItems.length : collapsedLimit;
    const visible = todoItems.slice(0, maxItems);
    for (const todo of visible) {
      const style = todoTextStyle(todo, theme);
      lines.push(
        ...wrapStyledSegments(
          [
            segment('  '),
            segment(todoMarker(todo.status, theme.ascii), style),
            segment(' '),
            segment(todo.content, style),
          ],
          safeWidth,
          { align: 'auto', continuationIndent: 5 },
        ),
      );
    }
    const hidden = todoItems.length - visible.length;
    if (hidden > 0) {
      addAffordance(`  ${theme.ascii ? '>' : '▸'} ${hidden} more task${hidden === 1 ? '' : 's'}`);
    } else if (expanded && todoItems.length > collapsedLimit) {
      addAffordance(`  ${theme.ascii ? 'v' : '▾'} hide`);
    }
    return lines;
  }

  if (diff) {
    const numberWidth = diffNumberWidth(diff.lines);
    for (const diffLine of diff.lines) {
      const text = formatDiffLine(diffLine, numberWidth);
      const color = diffLineColor(diffLine.kind, theme);
      const bg = diffLineBackground(diffLine.kind, theme);
      lines.push(
        lineFromText(`  ${theme.ascii ? '|' : '│'} ${truncateDisplay(text, safeWidth - 4, theme.glyphs.ellipsis)}`, {
          color,
          bg,
          dim: diffLine.kind === 'context' || diffLine.kind === 'header',
        }),
      );
    }
    if (!expanded && diff.hidden > 0) {
      addAffordance(`  ${theme.ascii ? '>' : '▸'} ${diff.hidden} lines hidden`);
    } else if (expanded && diffHasHidden) {
      addAffordance(`  ${theme.ascii ? 'v' : '▾'} hide`);
    }
  }

  const result = tool.result;
  if (result && result.length > 0 && (!diff || failed)) {
    const resultHidden = Math.max(0, result.length - MAX_ENTRY_CHARS);
    const cappedResult = resultHidden > 0 ? result.slice(0, MAX_ENTRY_CHARS) : result;
    const summarized = summarizeToolResult(cappedResult, {
      expanded,
      maxLines: expanded ? Number.MAX_SAFE_INTEGER : COLLAPSED_RESULT_LINES,
      width: Math.max(10, safeWidth - 6),
      ellipsis: theme.glyphs.ellipsis,
      fromEnd: tool.name === 'run_command',
    });
    const connector = theme.glyphs.connector;
    summarized.lines.forEach((rawLineText, index) => {
      const lineText = humanizeToolNames(rawLineText);
      const prefix = index === 0 ? `  ${connector} ` : '    ';
      const prefixWidth = displayWidth(prefix);
      const shown = truncateDisplay(lineText, Math.max(4, safeWidth - prefixWidth), theme.glyphs.ellipsis);
      const resultSegments: StyledSegment[] =
        index === 0
          ? [
              segment(prefix, { color: roleHex(theme, 'accentAlt'), dim: true }),
              segment(shown, {
                color: failed ? roleHex(theme, 'error') : undefined,
                dim: !failed,
              }),
            ]
          : [
              segment(prefix),
              segment(shown, {
                color: failed ? roleHex(theme, 'error') : undefined,
                dim: !failed,
              }),
            ];
      lines.push(...wrapStyledSegments(resultSegments, safeWidth, { continuationIndent: prefixWidth }));
    });
    if (!expanded && summarized.hidden > 0) {
      addAffordance(`    ${theme.ascii ? '>' : '▸'} ${summarized.hidden} lines hidden`);
    } else if (expanded && resultHasHidden) {
      addAffordance(`    ${theme.ascii ? 'v' : '▾'} hide`);
    }
    if (resultHidden > 0) {
      lines.push(lineFromText(`    ${theme.glyphs.ellipsis} +${resultHidden} chars`, { dim: true }));
    }
    const savedMatch = /full output saved to (.+?); read it in chunks with read_file\]/.exec(cappedResult);
    if (savedMatch) {
      lines.push(lineFromText(`    full output: ${savedMatch[1]}`, { dim: true }));
    }
  }
  return lines;
}

function renderHelp(text: string, width: number, theme: Theme): StyledLine[] {
  const box = theme.glyphs.box;
  const borderColor = roleColor(theme, 'border');
  const safeWidth = Math.max(16, width);
  const frameWidth = Math.min(safeWidth, 78);
  const innerWidth = Math.max(8, frameWidth - 4);
  const rawLines = text.split('\n');
  const rows: StyledLine[] = [];
  const topTitle = ' Help ';
  rows.push({
    segments: [
      segment(box.topLeft, { color: borderColor }),
      segment(box.horizontal, { color: borderColor }),
      segment(topTitle, { bold: true, color: roleColor(theme, 'accent') }),
      segment(box.horizontal.repeat(Math.max(0, frameWidth - 3 - displayWidth(topTitle))), { color: borderColor }),
      segment(box.topRight, { color: borderColor }),
    ],
  });
  const pushStyledRow = (line: StyledLine) => {
    const used = displayWidth(styledLineText(line));
    const content =
      used < innerWidth
        ? [...line.segments, segment(' '.repeat(innerWidth - used))]
        : line.segments;
    rows.push({
      segments: [
        segment(box.vertical, { color: borderColor }),
        segment(' '),
        ...content,
        segment(' '),
        segment(box.vertical, { color: borderColor }),
      ],
    });
  };
  const pushRow = (segments: StyledSegment[], continuationIndent?: number) => {
    const plain = segments.map((seg) => seg.text).join('');
    if (displayWidth(plain) <= innerWidth) {
      const laid = wrapStyledSegments(segments, innerWidth, {
        continuationIndent,
        align: 'auto',
      });
      for (const line of laid) pushStyledRow(line);
      return;
    }
    const laid = wrapStyledSegments(segments, innerWidth, {
      continuationIndent,
      align: 'auto',
    });
    if (laid.length > 1) {
      for (const line of laid) pushStyledRow(line);
      return;
    }
    rows.push({
      segments: [
        segment(box.vertical, { color: borderColor }),
        segment(' '),
        segment(truncateDisplay(plain, innerWidth, theme.glyphs.ellipsis), { dim: true }),
        segment(' '),
        segment(box.vertical, { color: borderColor }),
      ],
    });
  };
  let section = '';
  for (const raw of rawLines) {
    const line = raw.replace(/\s+$/u, '');
    if (line === '') continue;
    if (/^[A-Za-z ]+:$/.test(line.trim())) {
      section = line.trim().slice(0, -1);
      if (section === 'Keys' && rows.length > 2) pushRow([segment(' ')]);
      pushRow([segment(section, { bold: true, color: roleColor(theme, 'accentAlt') })]);
      continue;
    }
    const commandMatch = /^\s{2}(\/\S+(?: \[[^\]]*\])?)\s+(.*)$/.exec(line);
    if (commandMatch) {
      const usage = commandMatch[1]!;
      const description = commandMatch[2]!;
      const usageWidth = Math.min(22, Math.max(...rawLines
        .map((entry) => /^\s{2}(\/\S+(?: \[[^\]]*\])?)\s+/.exec(entry)?.[1])
        .filter((value): value is string => Boolean(value))
        .map((value) => displayWidth(value)), 8));
      const gap = ' '.repeat(Math.max(2, usageWidth - displayWidth(usage) + 2));
      pushRow([
        segment(usage, { color: roleColor(theme, 'accent'), bold: true }),
        segment(gap),
        segment(truncateDisplay(description, Math.max(8, innerWidth - displayWidth(usage) - displayWidth(gap)), theme.glyphs.ellipsis), { dim: true }),
      ]);
      continue;
    }
    if (section === 'Keys') {
      const textPart = line.trim();
      pushRow(
        [segment(`${theme.glyphs.bullet} `, { color: roleColor(theme, 'accentAlt') }), segment(textPart)],
        2,
      );
      continue;
    }
    pushRow([segment(line.trim(), { dim: true })]);
  }
  rows.push({
    segments: [
      segment(box.bottomLeft, { color: borderColor }),
      segment(box.horizontal.repeat(Math.max(0, frameWidth - 2)), { color: borderColor }),
      segment(box.bottomRight, { color: borderColor }),
    ],
  });
  return rows;
}

function renderEntryLinesUncached(
  entry: TranscriptEntry,
  width: number,
  theme: Theme,
  options: EntryRenderOptions = {},
): StyledLine[] {
  const trace = traceStart();
  const normalizedEntry = entry.text.includes('\r')
    ? { ...entry, text: entry.text.replace(/\r\n?/g, '\n') }
    : entry;
  const lines = renderEntryLinesByKind(normalizedEntry, Math.max(8, width), theme, options);
  traceEnd(trace, 'entry.render', {
    kind: entry.kind,
    width,
    chars: entry.text.length,
    lines: lines.length,
    live: options.live === true,
  });
  return lines;
}

function renderErrorEntry(text: string, width: number, theme: Theme): StyledLine[] {
  const errorColor = roleHex(theme, 'error');
  const message = humanizeToolNames(sanitizeModelText(text));
  const safeWidth = Math.max(8, width);
  const cardWidth = Math.min(safeWidth, 78);
  const box = theme.glyphs.box;
  const inner = Math.max(4, cardWidth - 4);
  const wrapped = wrapStyledSegments(
    [segment(`${theme.glyphs.cross} `, { color: errorColor, bold: true }), segment(message, { color: errorColor })],
    inner,
    { continuationIndent: displayWidth(theme.glyphs.cross) + 1 },
  );
  const lines: StyledLine[] = [];
  const title = ' Error ';
  const rem = Math.max(0, cardWidth - 3 - displayWidth(title));
  lines.push({
    segments: mergeSegments([
      segment(box.topLeft, { color: errorColor }),
      segment(box.horizontal, { color: errorColor }),
      segment(title, { color: errorColor, bold: true }),
      segment(box.horizontal.repeat(rem), { color: errorColor }),
      segment(box.topRight, { color: errorColor }),
    ]),
  });
  for (const line of wrapped) {
    const textValue = styledLineText(line);
    const pad = Math.max(0, inner - displayWidth(textValue));
    lines.push({
      segments: mergeSegments([
        segment(box.vertical, { color: errorColor }),
        segment(' '),
        ...line.segments,
        segment(' '.repeat(pad + 1)),
        segment(box.vertical, { color: errorColor }),
      ]),
    });
  }
  lines.push({
    segments: mergeSegments([
      segment(box.bottomLeft, { color: errorColor }),
      segment(box.horizontal.repeat(Math.max(0, cardWidth - 2)), { color: errorColor }),
      segment(box.bottomRight, { color: errorColor }),
    ]),
  });
  return lines;
}

function renderCardEntry(
  titleText: string,
  contentLines: string[],
  width: number,
  theme: Theme,
  borderRole: 'accent' | 'border' | 'warning' | 'tableBorder',
): StyledLine[] {
  const borderColor = roleHex(theme, borderRole);
  const safeWidth = Math.max(8, width);
  const cardWidth = Math.min(safeWidth, 78);
  const box = theme.glyphs.box;
  const inner = Math.max(4, cardWidth - 4);
  const lines: StyledLine[] = [];
  const title = ` ${titleText} `;
  const rem = Math.max(0, cardWidth - 3 - displayWidth(title));
  lines.push({
    segments: mergeSegments([
      segment(box.topLeft, { color: borderColor }),
      segment(box.horizontal, { color: borderColor }),
      segment(title, { color: borderColor, bold: true }),
      segment(box.horizontal.repeat(rem), { color: borderColor }),
      segment(box.topRight, { color: borderColor }),
    ]),
  });
  const wrapped = contentLines.flatMap((lineText) =>
    wrapStyledSegments([segment(sanitizeModelText(lineText))], inner, { align: 'auto' }),
  );
  for (const line of wrapped) {
    const used = displayWidth(styledLineText(line));
    const pad = Math.max(0, inner - used);
    lines.push({
      segments: mergeSegments([
        segment(box.vertical, { color: borderColor }),
        segment(' '),
        ...line.segments,
        segment(' '.repeat(pad + 1)),
        segment(box.vertical, { color: borderColor }),
      ]),
    });
  }
  lines.push({
    segments: mergeSegments([
      segment(box.bottomLeft, { color: borderColor }),
      segment(box.horizontal.repeat(Math.max(0, cardWidth - 2)), { color: borderColor }),
      segment(box.bottomRight, { color: borderColor }),
    ]),
  });
  return lines;
}

function renderSystemEntry(entry: TranscriptEntry, width: number, theme: Theme): StyledLine[] {
  const sanitized = humanizeToolNames(sanitizeModelText(entry.text));
  const rawLines = sanitized.split('\n');
  const isUsageCard = rawLines.some((line) => /^(?:Balance|Session)\s{2,}/.test(line));
  if (isUsageCard) {
    return renderCardEntry('Usage', rawLines, width, theme, 'accent');
  }
  if (rawLines.length === 1 && /compact(?:ed|ion|ing)?/i.test(sanitized)) {
    const safeWidth = Math.max(8, width);
    const label = ` ${sanitized.trim()} `;
    const labelWidth = displayWidth(label);
    const remaining = Math.max(0, safeWidth - labelWidth);
    const left = Math.floor(remaining / 2);
    const right = remaining - left;
    const bar = theme.ascii ? '-' : '─';
    return [
      {
        segments: mergeSegments([
          segment(bar.repeat(left), { color: roleHex(theme, 'muted'), dim: true }),
          segment(label, { color: roleHex(theme, 'description') }),
          segment(bar.repeat(right), { color: roleHex(theme, 'muted'), dim: true }),
        ]),
      },
    ];
  }
  return wrapStyledSegments([segment(sanitized, { dim: true })], Math.max(8, width));
}


function streamingInlineSegments(text: string, theme: Theme): StyledSegment[] {
  const base = theme.roles.foreground ? { color: theme.roles.foreground } : {};
  const segments: StyledSegment[] = [];
  let plain = '';
  const flush = () => {
    if (plain.length > 0) {
      segments.push(segment(plain, base));
      plain = '';
    }
  };
  let index = 0;
  while (index < text.length) {
    const ch = text[index]!;
    if (ch === '`') {
      const end = text.indexOf('`', index + 1);
      flush();
      if (end !== -1) {
        const value = text.slice(index + 1, end);
        if (value.length > 0) {
          segments.push(segment(value, { color: roleHex(theme, 'codeInline'), dim: true }));
        }
        index = end + 1;
      } else {
        const value = text.slice(index + 1);
        if (value.length > 0) {
          segments.push(segment(value, { color: roleHex(theme, 'codeInline'), dim: true }));
        }
        index = text.length;
      }
      continue;
    }
    if (text.startsWith('**', index) || text.startsWith('__', index)) {
      const marker = text.slice(index, index + 2);
      const end = text.indexOf(marker, index + 2);
      flush();
      if (end !== -1) {
        const value = text.slice(index + 2, end);
        if (value.length > 0) segments.push(segment(value, { ...base, bold: true }));
        index = end + 2;
      } else {
        const value = text.slice(index + 2);
        if (value.length > 0) segments.push(segment(value, { ...base, bold: true }));
        index = text.length;
      }
      continue;
    }
    if (ch === '*' || ch === '_') {
      const end = text.indexOf(ch, index + 1);
      const before = index === 0 ? ' ' : text[index - 1]!;
      const after = end === -1 ? ' ' : end + 1 >= text.length ? ' ' : text[end + 1]!;
      const validBoundary =
        end !== -1 && (ch === '*' || (!/\w/.test(before) && !/\w/.test(after)));
      if (!validBoundary) {
        plain += ch;
        index += 1;
        continue;
      }
      flush();
      const value = text.slice(index + 1, end);
      if (value.length > 0) segments.push(segment(value, { ...base, italic: true }));
      index = end + 1;
      continue;
    }
    if (ch === '[') {
      const close = text.indexOf(']', index + 1);
      if (close !== -1) {
        const label = text.slice(index + 1, close);
        if (text[close + 1] === '(') {
          const end = text.indexOf(')', close + 2);
          flush();
          if (label.length > 0) segments.push(segment(label, { color: roleHex(theme, 'accentAlt') }));
          index = end !== -1 ? end + 1 : text.length;
          continue;
        }
        if (close === text.length - 1) {
          flush();
          if (label.length > 0) segments.push(segment(label, base));
          index = close + 1;
          continue;
        }
        plain += text.slice(index, close + 1);
        index = close + 1;
        continue;
      }
    }
    plain += ch;
    index += 1;
  }
  flush();
  if (segments.length === 0) segments.push(segment('', base));
  return mergeSegments(segments);
}

function hasUnclosedInlineMarker(text: string): boolean {
  if ((text.match(/`/g)?.length ?? 0) % 2 === 1) return true;
  if ((text.match(/\*\*/g)?.length ?? 0) % 2 === 1) return true;
  if ((text.match(/__/g)?.length ?? 0) % 2 === 1) return true;
  const opens = text.match(/\[/g)?.length ?? 0;
  const closes = text.match(/\]/g)?.length ?? 0;
  if (opens > closes) return true;
  return false;
}

function assistantGutter(
  gutter: string,
  markerGlyph: string,
  theme: Theme,
  firstLine: boolean,
): StyledSegment {
  if (firstLine && gutter === 'marker') {
    return segment(`${markerGlyph} `, { color: roleHex(theme, 'accent') });
  }
  return segment('  ');
}

function renderAssistantActiveLine(
  line: string,
  width: number,
  theme: Theme,
  gutter: string,
  markerGlyph: string,
): StyledLine[] {
  const safeWidth = Math.max(8, width);
  const firstLine = gutter === 'marker';
  const gutterSeg = assistantGutter(gutter, markerGlyph, theme, firstLine);
  if (line.trim() === '') return [lineFromText('')];
  const heading = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
  if (heading) {
    const base = {
      bold: true,
      color: heading[1]!.length <= 2 ? roleHex(theme, 'accent') : theme.roles.foreground,
    };
    const inner = streamingInlineSegments(heading[2] ?? '', theme).map((seg) => ({
      ...seg,
      ...base,
    }));
    return wrapStyledSegments([gutterSeg, ...inner], safeWidth, {
      alignRtl: true,
      continuationIndent: 2,
    });
  }
  if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
    return [{ segments: mergeSegments([gutterSeg, segment(theme.ascii ? '---' : '────', { dim: true })]) }];
  }
  const listMatch = /^(\s{0,3})([-*+]|\d+[.)])\s+(.*)$/.exec(line);
  if (listMatch) {
    const rawMarker = listMatch[2]!;
    const ordered = /\d/.test(rawMarker);
    const marker = ordered ? `${rawMarker.replace(/[.)]/, '.')} ` : `${theme.glyphs.bullet} `;
    const markerWidth = displayWidth(marker);
    const inner = streamingInlineSegments(listMatch[3] ?? '', theme);
    return wrapStyledSegments(
      [gutterSeg, segment(marker, { color: roleHex(theme, 'accent') }), ...inner],
      safeWidth,
      { continuationIndent: 2 + markerWidth },
    );
  }
  const quoteMatch = /^\s{0,3}>\s?(.*)$/.exec(line);
  if (quoteMatch) {
    const prefix = theme.ascii ? '| ' : '│ ';
    const inner = streamingInlineSegments(quoteMatch[1] ?? '', theme).map((seg) => ({
      ...seg,
      dim: true,
      italic: true,
    }));
    return wrapStyledSegments(
      [gutterSeg, segment(prefix, { dim: true, italic: true }), ...inner],
      safeWidth,
      { continuationIndent: 2 + displayWidth(prefix) },
    );
  }
  const inner = streamingInlineSegments(line, theme);
  return wrapStyledSegments([gutterSeg, ...inner], safeWidth, {
    alignRtl: true,
    continuationIndent: 2,
  });
}

function renderAssistantCodeTop(
  lang: string,
  width: number,
  theme: Theme,
  gutter: string,
  markerGlyph: string,
): StyledLine[] {
  const safeWidth = Math.max(8, width);
  const boxWidth = Math.max(8, safeWidth - 2);
  const box = theme.glyphs.box;
  const borderColor = roleHex(theme, 'codeBorder');
  const accent = roleHex(theme, 'accent');
  const label = (lang || 'code').trim();
  const labelText = ` ${label} `;
  const rem = Math.max(0, boxWidth - 3 - displayWidth(labelText));
  return [
    {
      segments: mergeSegments([
        assistantGutter(gutter, markerGlyph, theme, gutter === 'marker'),
        segment(box.topLeft, { color: accent }),
        segment(box.horizontal, { color: accent }),
        segment(labelText, { color: accent, bold: true }),
        segment(box.horizontal.repeat(rem), { color: borderColor }),
        segment(box.topRight, { color: borderColor }),
      ]),
    },
  ];
}

function renderAssistantCodeRow(
  text: string,
  width: number,
  theme: Theme,
  lang: string,
  gutter: 'marker' | 'indent',
): StyledLine {
  const safeWidth = Math.max(8, width);
  const boxWidth = Math.max(8, safeWidth - 2);
  const box = theme.glyphs.box;
  const accent = roleHex(theme, 'accent');
  const borderColor = roleHex(theme, 'codeBorder');
  const inner = Math.max(2, boxWidth - 4);
  const tokens = tokenizeCodeLine(text, lang);
  const segments: StyledSegment[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'keyword':
        segments.push(segment(token.text, { color: roleHex(theme, 'codeKeyword') }));
        break;
      case 'string':
        segments.push(segment(token.text, { color: roleHex(theme, 'codeString') }));
        break;
      case 'number':
        segments.push(segment(token.text, { color: roleHex(theme, 'codeNumber') }));
        break;
      case 'comment':
        segments.push(segment(token.text, { color: roleHex(theme, 'codeComment'), dim: true }));
        break;
      case 'punct':
        segments.push(segment(token.text, { color: roleHex(theme, 'codePunct') }));
        break;
      case 'operator':
        segments.push(segment(token.text, { color: roleHex(theme, 'codeOperator') }));
        break;
      case 'function':
        segments.push(segment(token.text, { color: roleHex(theme, 'codeFunction') }));
        break;
      case 'type':
        segments.push(segment(token.text, { color: roleHex(theme, 'codeType') }));
        break;
      default:
        segments.push(segment(token.text, theme.roles.foreground ? { color: theme.roles.foreground } : {}));
    }
  }
  const raw: StyledLine = { segments: mergeSegments(segments) };
  const truncated = truncateStyledLine(raw, inner, theme.glyphs.ellipsis);
  const used = displayWidth(styledLineText(truncated));
  const pad = Math.max(0, inner - used);
  return {
    segments: mergeSegments([
      segment('  '),
      segment(box.vertical, { color: accent }),
      segment(' '),
      ...truncated.segments,
      segment(' '.repeat(pad + 1)),
      segment(box.vertical, { color: borderColor }),
    ]),
  };
}

function renderAssistantCodeBottom(width: number, theme: Theme): StyledLine {
  const safeWidth = Math.max(8, width);
  const boxWidth = Math.max(8, safeWidth - 2);
  const box = theme.glyphs.box;
  const borderColor = roleHex(theme, 'codeBorder');
  return {
    segments: mergeSegments([
      segment('  '),
      segment(box.bottomLeft, { color: borderColor }),
      segment(box.horizontal.repeat(Math.max(0, boxWidth - 2)), { color: borderColor }),
      segment(box.bottomRight, { color: borderColor }),
    ]),
  };
}

function renderAssistantFragment(
  text: string,
  width: number,
  theme: Theme,
  firstBlock: boolean,
  markerGlyph: string,
  addSeparator: boolean,
): StyledLine[] {
  const lines: StyledLine[] = [];
  if (addSeparator && !firstBlock) lines.push(lineFromText(''));
  const prefix = firstBlock
    ? {
        marker: `${markerGlyph} `,
        markerStyle: { color: roleHex(theme, 'accent') },
        indentText: '  ',
        indent: 2,
      }
    : {
        marker: '  ',
        markerStyle: {},
        indentText: '  ',
        indent: 2,
      };
  lines.push(...renderMarkdownLines(text, width, theme, prefix));
  return lines;
}

const assistantFragmentLineCache = new Map<string, StyledLine[]>();

export interface AssistantStreamFrame {
  frozenLines: StyledLine[];
  activeLines: StyledLine[];
}

export class AssistantStream {
  readonly id: string;
  private readonly width: number;
  private readonly theme: Theme;
  private lastText = '';
  private lineBuffer = '';
  private pendingLines: string[] = [];
  private chunkKind: 'none' | 'paragraph' | 'other' = 'none';
  private paragraphOpen = false;
  private inCode = false;
  private codeLang = '';
  private frozen: StyledLine[] = [];

  constructor(id: string, width: number, theme: Theme) {
    this.id = id;
    this.width = Math.max(8, width);
    this.theme = theme;
  }

  private reset(): void {
    this.lastText = '';
    this.lineBuffer = '';
    this.pendingLines = [];
    this.chunkKind = 'none';
    this.paragraphOpen = false;
    this.inCode = false;
    this.codeLang = '';
    this.frozen = [];
  }

  private emitBlock(text: string, markerGlyph: string): void {
    const first = this.frozen.length === 0;
    const lines = renderAssistantFragment(text, this.width, this.theme, first, markerGlyph, true);
    this.frozen.push(...lines);
    this.paragraphOpen = false;
  }

  private emitParagraphLine(text: string, markerGlyph: string): void {
    const first = this.frozen.length === 0;
    if (!this.paragraphOpen && !first) {
      this.frozen.push(lineFromText(''));
    }
    this.paragraphOpen = true;
    const prefix = first
      ? {
          marker: `${markerGlyph} `,
          markerStyle: { color: roleHex(this.theme, 'accent') },
          indentText: '  ',
          indent: 2,
        }
      : { marker: '  ', markerStyle: {}, indentText: '  ', indent: 2 };
    const cacheKey = `${this.width}|${themeSignature(this.theme)}|${first ? markerGlyph : '  '}|${text}`;
    const cached = assistantFragmentLineCache.get(cacheKey);
    if (cached) {
      this.frozen.push(...cached);
      return;
    }
    const rendered = renderMarkdownLines(text, this.width, this.theme, prefix);
    if (assistantFragmentLineCache.size >= 512) assistantFragmentLineCache.clear();
    assistantFragmentLineCache.set(cacheKey, rendered);
    this.frozen.push(...rendered);
  }

  private flushParagraph(markerGlyph: string): void {
    if (this.pendingLines.length === 0) return;
    if (this.pendingLines.length === 1 && !hasUnclosedInlineMarker(this.pendingLines[0]!)) {
      this.emitParagraphLine(this.pendingLines[0]!, markerGlyph);
      this.pendingLines = [];
      this.chunkKind = 'none';
      return;
    }
    const text = this.pendingLines.join('\n');
    if (this.paragraphOpen) {
      const prefix = { marker: '  ', markerStyle: {}, indentText: '  ', indent: 2 };
      this.frozen.push(...renderMarkdownLines(text, this.width, this.theme, prefix));
    } else {
      this.emitBlock(text, markerGlyph);
    }
    this.pendingLines = [];
    this.chunkKind = 'none';
  }

  private flushOther(markerGlyph: string): void {
    if (this.pendingLines.length === 0) return;
    this.emitBlock(this.pendingLines.join('\n'), markerGlyph);
    this.pendingLines = [];
    this.chunkKind = 'none';
  }

  private processLine(line: string, markerGlyph: string): void {
    if (this.inCode) {
      if (/^\s*```\s*$/.test(line)) {
        this.frozen.push(renderAssistantCodeBottom(this.width, this.theme));
        this.inCode = false;
        this.paragraphOpen = false;
        return;
      }
      this.frozen.push(renderAssistantCodeRow(line, this.width, this.theme, this.codeLang, 'indent'));
      return;
    }
    if (line.trim() === '') {
      if (this.chunkKind === 'other') this.flushOther(markerGlyph);
      else if (this.chunkKind === 'paragraph') this.flushParagraph(markerGlyph);
      this.chunkKind = 'none';
      this.paragraphOpen = false;
      return;
    }
    const fence = /^\s*```\s*([\w.+#-]*)\s*$/.exec(line);
    if (fence) {
      if (this.chunkKind === 'other') this.flushOther(markerGlyph);
      else if (this.chunkKind === 'paragraph') this.flushParagraph(markerGlyph);
      this.chunkKind = 'none';
      this.paragraphOpen = false;
      const first = this.frozen.length === 0;
      const top = renderAssistantCodeTop(
        fence[1] ?? '',
        this.width,
        this.theme,
        first ? 'marker' : 'indent',
        markerGlyph,
      );
      if (!first) this.frozen.push(lineFromText(''));
      this.frozen.push(...top);
      this.inCode = true;
      this.codeLang = fence[1] ?? '';
      return;
    }
    if (/^\s{0,3}#{1,6}\s+/.test(line) || /^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      if (this.chunkKind === 'other') this.flushOther(markerGlyph);
      else if (this.chunkKind === 'paragraph') this.flushParagraph(markerGlyph);
      this.chunkKind = 'none';
      this.paragraphOpen = false;
      this.emitBlock(line, markerGlyph);
      return;
    }
    const startsBlock =
      /^\s{0,3}([-*+]|\d+[.)])\s+/.test(line) ||
      /^\s{0,3}>\s?/.test(line) ||
      line.includes('|');
    if (this.chunkKind === 'none') {
      this.chunkKind = startsBlock ? 'other' : 'paragraph';
      this.pendingLines = [line];
      return;
    }
    if (this.chunkKind === 'paragraph') {
      if (startsBlock) {
        this.flushParagraph(markerGlyph);
        this.paragraphOpen = false;
        this.chunkKind = 'other';
        this.pendingLines = [line];
        return;
      }
      const pendingText = this.pendingLines.join('\n');
      if (hasUnclosedInlineMarker(pendingText) || hasUnclosedInlineMarker(line)) {
        this.pendingLines.push(line);
        return;
      }
      for (const pending of this.pendingLines) this.emitParagraphLine(pending, markerGlyph);
      this.pendingLines = [line];
      return;
    }
    this.pendingLines.push(line);
  }

  private markerGlyph(options: EntryRenderOptions): string {
    return options.live === true
      ? spinnerFrame(options.tick ?? 0, this.theme.ascii)
      : this.theme.glyphs.assistant;
  }

  private activeLines(markerGlyph: string): StyledLine[] {
    if (this.inCode) {
      if (this.lineBuffer === '') return [];
      return [renderAssistantCodeRow(this.lineBuffer, this.width, this.theme, this.codeLang, 'indent')];
    }
    const source: string[] = [...this.pendingLines];
    if (this.lineBuffer !== '') source.push(this.lineBuffer);
    if (source.length === 0) return [];
    const lines: StyledLine[] = [];
    source.forEach((line, index) => {
      const gutter = this.frozen.length === 0 && index === 0 ? 'marker' : 'indent';
      lines.push(...renderAssistantActiveLine(line, this.width, this.theme, gutter, markerGlyph));
    });
    return lines;
  }

  update(text: string, options: EntryRenderOptions = {}): AssistantStreamFrame {
    const normalized = text.replace(/\r\n?/g, '\n');
    if (normalized.startsWith(this.lastText)) {
      const appended = normalized.slice(this.lastText.length);
      const markerGlyph = this.markerGlyph(options);
      for (const ch of appended) {
        if (ch === '\n') {
          this.processLine(this.lineBuffer, markerGlyph);
          this.lineBuffer = '';
        } else {
          this.lineBuffer += ch;
        }
      }
      this.lastText = normalized;
      return { frozenLines: this.frozen, activeLines: this.activeLines(markerGlyph) };
    }
    this.reset();
    return this.update(text, options);
  }

  finalize(text: string, options: EntryRenderOptions = {}): AssistantStreamFrame {
    const markerGlyph = this.markerGlyph(options);
    this.update(text, options);
    if (this.lineBuffer !== '') {
      this.processLine(this.lineBuffer, markerGlyph);
      this.lineBuffer = '';
    }
    if (this.inCode) {
      this.frozen.push(renderAssistantCodeBottom(this.width, this.theme));
      this.inCode = false;
    }
    if (this.chunkKind === 'other') this.flushOther(markerGlyph);
    else if (this.chunkKind === 'paragraph') this.flushParagraph(markerGlyph);
    this.chunkKind = 'none';
    this.pendingLines = [];
    this.lastText = this.lastText;
    return { frozenLines: this.frozen, activeLines: [] };
  }
}

const liveStreamCache = new Map<string, AssistantStream>();

function renderAssistantLivePreview(
  entry: TranscriptEntry,
  width: number,
  theme: Theme,
  options: EntryRenderOptions,
): StyledLine[] {
  const key = `${entry.id}|${Math.max(8, width)}|${themeSignature(theme)}`;
  let stream = liveStreamCache.get(key);
  if (!stream) {
    stream = new AssistantStream(entry.id, width, theme);
    if (liveStreamCache.size >= 64) liveStreamCache.clear();
    liveStreamCache.set(key, stream);
  }
  const frame = stream.update(entry.text, options);
  return [...frame.frozenLines, ...frame.activeLines];
}

function renderEntryLinesByKind(
  entry: TranscriptEntry,
  safeWidth: number,
  theme: Theme,
  options: EntryRenderOptions,
): StyledLine[] {
  switch (entry.kind) {
    case 'user':
      return renderUser(entry, safeWidth, theme);
    case 'assistant': {
      if (options.live === true) {
        return renderAssistantLivePreview(entry, safeWidth, theme, options);
      }
      const markerGlyph = theme.glyphs.assistant;
      return renderMarkdownLines(entry.text, safeWidth, theme, {
        marker: `${markerGlyph} `,
        markerStyle: { color: roleHex(theme, 'accent') },
        indentText: '  ',
        indent: 2,
      });
    }
    case 'reasoning':
      return renderReasoning(entry, safeWidth, theme, options);
    case 'tool':
      return renderTool(entry, safeWidth, theme, options);
    case 'help':
      return renderHelp(entry.text, safeWidth, theme);
    case 'context': {
      if (entry.contextReport) {
        return renderContextLines(entry.contextReport, safeWidth, theme, {
          all: entry.contextAll === true,
        });
      }
      return wrapStyledSegments([segment(sanitizeModelText(entry.text), { dim: true })], safeWidth, {
        forceLtr: true,
        align: 'none',
      });
    }
    case 'error':
      return renderErrorEntry(entry.text, safeWidth, theme);
    case 'system':
      if (isAutoApproveTraceEntry(entry)) return [];
      return renderSystemEntry(entry, safeWidth, theme);
    default: {
      const segments = [segment(entry.text)];
      return wrapStyledSegments(segments, safeWidth).map((line) => ({
        segments: line.segments.map((seg) => ({ ...seg, dim: true })),
      }));
    }
  }
}

const entryRenderCache = new WeakMap<TranscriptEntry, Map<string, StyledLine[]>>();

function themeSignature(theme: Theme): string {
  return `${theme.color ? 1 : 0}:${theme.colorDepth}:${theme.mode}:${theme.scheme}:${theme.ascii ? 1 : 0}`;
}

function entryCacheKey(
  entry: TranscriptEntry,
  width: number,
  theme: Theme,
  options: EntryRenderOptions,
): string {
  const base = `${Math.max(8, width)}|${themeSignature(theme)}|${options.expanded ? 1 : 0}`;
  if (entry.kind === 'reasoning') {
    const windowRows = resolveReasoningWindowRows({
      rows: options.reasoningRows,
      terminalRows: options.terminalRows,
    });
    return `${base}|r|${options.live ? 1 : 0}|${options.reasoningElapsedMs ?? ''}|${options.reasoningTokens ?? ''}|${windowRows}|${options.terminalRows ?? ''}|${options.live ? options.tick ?? 0 : ''}`;
  }
  if (entry.kind === 'tool') {
    const running = options.live && entry.tool?.status === 'running';
    return `${base}|t|${running ? options.tick ?? 0 : ''}`;
  }
  return base;
}

function capEntryText(entry: TranscriptEntry): { entry: TranscriptEntry; hiddenChars: number } {
  if (entry.text.length <= MAX_ENTRY_CHARS) return { entry, hiddenChars: 0 };
  return {
    entry: { ...entry, text: entry.text.slice(0, MAX_ENTRY_CHARS) },
    hiddenChars: entry.text.length - MAX_ENTRY_CHARS,
  };
}

export function renderEntryLines(
  entry: TranscriptEntry,
  width: number,
  theme: Theme,
  options: EntryRenderOptions = {},
): StyledLine[] {
  const key = entryCacheKey(entry, width, theme, options);
  let variants = entryRenderCache.get(entry);
  if (variants) {
    const cached = variants.get(key);
    if (cached) {
      renderCacheStats.hits += 1;
      return cached;
    }
  }
  renderCacheStats.misses += 1;
  const capped = capEntryText(entry);
  let lines = renderEntryLinesUncached(capped.entry, width, theme, options);
  if (capped.hiddenChars > 0) {
    lines = [
      ...lines,
      lineFromText(`${theme.glyphs.ellipsis} +${capped.hiddenChars} chars`, { dim: true }),
    ];
  }
  if (!variants) {
    variants = new Map();
    entryRenderCache.set(entry, variants);
  }
  if (variants.size >= 8) variants.clear();
  variants.set(key, lines);
  return lines;
}

const ANSI_COLORS: Record<string, string> = {
  black: '30',
  red: '31',
  green: '32',
  yellow: '33',
  blue: '34',
  magenta: '35',
  cyan: '36',
  white: '37',
  gray: '90',
  grey: '90',
};

function segmentToAnsi(seg: StyledSegment, theme: Theme): string {
  if (!theme.color) return seg.text;
  const codes: string[] = [];
  if (seg.bold) codes.push('1');
  if (seg.dim) codes.push('2');
  if (seg.italic) codes.push('3');
  if (seg.inverse) codes.push('7');
  if (seg.strike) codes.push('9');
  const depth = theme.colorDepth;
  if (seg.color) {
    if (seg.color.startsWith('#')) {
      const code = ansiColorCode(seg.color, depth, false);
      if (code) codes.push(code);
    } else {
      const color = ANSI_COLORS[seg.color];
      if (color) codes.push(color);
    }
  }
  if (seg.bg && seg.bg.startsWith('#')) {
    const code = ansiColorCode(seg.bg, depth, true);
    if (code) codes.push(code);
  }
  if (codes.length === 0) return seg.text;
  return `\x1b[${codes.join(';')}m${seg.text}\x1b[0m`;
}

export function styledLineToAnsi(line: StyledLine, theme: Theme): string {
  return line.segments.map((seg) => segmentToAnsi(seg, theme)).join('');
}

export function styledLinesToAnsi(lines: StyledLine[], theme: Theme): string {
  return lines.map((line) => styledLineToAnsi(line, theme)).join('\n');
}

export function renderEntryAnsi(
  entry: TranscriptEntry,
  width: number,
  theme: Theme,
  options: EntryRenderOptions = {},
): string {
  return styledLinesToAnsi(renderEntryLines(entry, width, theme, options), theme);
}

export function segmentInkColor(theme: Theme, color: string | undefined): string | undefined {
  return colorName(theme, color);
}

export { formatElapsed };
