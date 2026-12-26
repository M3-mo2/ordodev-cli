/** /context report model and Claude-Code-style grid/category renderer. */

import type {
  AgentState,
  ContextBreakdown,
  ContextCategory,
  ContextReport,
  TranscriptEntry,
} from '../core/types.js';
import type { StyledLine, StyledSegment } from './entryLines.js';
import { layoutStyledRuns } from './textLayout.js';
import { roleColor, roleHex, type Theme } from './theme.js';
import { formatTokenCount } from './spinner.js';
import { displayWidth, takeWidth } from './width.js';

export interface ContextSource {
  context?: ContextBreakdown | null;
  lastPromptTokens?: number;
  contextWindow?: number | null;
  transcript?: readonly TranscriptEntry[];
}

export interface ContextViewOptions {
  width?: number;
  all?: boolean;
  ascii?: boolean;
}

export const CONTEXT_GRID_COLUMNS = 10;
export const CONTEXT_GRID_ROWS = 10;
export const CONTEXT_COMPACT_GRID_ROWS = 4;
export const CONTEXT_COMPACT_WIDTH = 50;
export const CONTEXT_MAX_PANEL_WIDTH = 58;

function nonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function distributePercents(values: readonly number[]): number[] {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return values.map(() => 0);
  const raw = values.map((value) => (value / total) * 100);
  const floors = raw.map((value) => Math.floor(value));
  let remainder = 100 - floors.reduce((sum, value) => sum + value, 0);
  const order = raw
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  const result = [...floors];
  let cursor = 0;
  while (remainder > 0 && order.length > 0) {
    result[order[cursor % order.length]!.index]! += 1;
    remainder -= 1;
    cursor += 1;
  }
  return result;
}

function buildReport(input: {
  window: number;
  systemPrompt: number;
  tools: number;
  messages: number;
  total: number;
  estimated: boolean;
}): ContextReport {
  const window = Math.max(1, Math.floor(input.window));
  let systemPrompt = nonNegative(input.systemPrompt);
  let tools = nonNegative(input.tools);
  let messages = nonNegative(input.messages);
  let total = nonNegative(input.total);
  const rawSum = systemPrompt + tools + messages;
  if (total === 0) total = rawSum;
  if (systemPrompt + tools + messages === 0 && total > 0) messages = total;
  let categorySum = systemPrompt + tools + messages;
  if (categorySum > window && categorySum > 0) {
    const scale = window / categorySum;
    systemPrompt = Math.floor(systemPrompt * scale);
    tools = Math.floor(tools * scale);
    messages = Math.max(0, window - systemPrompt - tools);
    categorySum = systemPrompt + tools + messages;
  }
  const free = Math.max(0, window - categorySum);
  const percents = distributePercents([systemPrompt, tools, messages, free]);
  const categories: ContextCategory[] = [
    { key: 'system', label: 'System prompt', tokens: systemPrompt, percent: percents[0] ?? 0 },
    { key: 'tools', label: 'Tools', tokens: tools, percent: percents[1] ?? 0 },
    { key: 'messages', label: 'Messages', tokens: messages, percent: percents[2] ?? 0 },
    { key: 'free', label: 'Free space', tokens: free, percent: percents[3] ?? 0 },
  ];
  const used = Math.min(window, Math.max(total, categorySum));
  return {
    window,
    total: used,
    usedPercent: Math.max(0, Math.min(100, Math.round((used / window) * 100))),
    categories,
    estimated: input.estimated,
  };
}

export function resolveContextReport(source?: ContextSource | null): ContextReport | null {
  if (!source) return null;
  const context = source.context;
  if (context && nonNegative(context.window) > 0) {
    const systemPrompt = nonNegative(context.systemPrompt);
    const tools = nonNegative(context.tools);
    const messages = nonNegative(context.messages);
    const total = nonNegative(context.total) || systemPrompt + tools + messages;
    return buildReport({
      window: context.window,
      systemPrompt,
      tools,
      messages,
      total,
      estimated: false,
    });
  }
  const window = nonNegative(source.contextWindow);
  const used = typeof source.lastPromptTokens === 'number' && Number.isFinite(source.lastPromptTokens)
    ? Math.max(0, Math.floor(source.lastPromptTokens))
    : 0;
  if (window <= 0 || used <= 0) return null;
  const transcript = source.transcript ?? [];
  const toolEntries = transcript.filter((entry) => entry.kind === 'tool').length;
  const messageEntries = transcript.filter(
    (entry) => entry.kind === 'user' || entry.kind === 'assistant',
  ).length;
  const toolTokens = Math.min(used, Math.round(toolEntries * 48));
  const remainingAfterTools = Math.max(0, used - toolTokens);
  const systemTokens =
    messageEntries > 0 || toolEntries > 0
      ? Math.min(remainingAfterTools, Math.max(120, Math.round(used * 0.08)))
      : 0;
  const messageTokens = Math.max(0, remainingAfterTools - systemTokens);
  return buildReport({
    window,
    systemPrompt: systemTokens,
    tools: toolTokens,
    messages: messageTokens,
    total: used,
    estimated: true,
  });
}

type ContextRole = 'full' | 'partial' | 'empty' | 'accent' | 'accentAlt' | 'muted' | 'bold' | 'text';

interface ContextAtom {
  text: string;
  role?: ContextRole;
}

type ContextRow = ContextAtom[];

export interface ContextLayoutMetrics {
  compact: boolean;
  panelWidth: number;
  innerWidth: number;
}

export function contextLayoutMetrics(width: number): ContextLayoutMetrics {
  const safeWidth = Math.max(16, Math.floor(width || 80));
  const compact = safeWidth < CONTEXT_COMPACT_WIDTH;
  const panelWidth = Math.min(safeWidth, compact ? safeWidth : CONTEXT_MAX_PANEL_WIDTH);
  const innerWidth = Math.max(12, panelWidth - 4);
  return { compact, panelWidth, innerWidth };
}

function gridGlyphs(ascii: boolean): { full: string; partial: string; empty: string } {
  return ascii
    ? { full: '#', partial: '+', empty: '.' }
    : { full: '⛁', partial: '⛀', empty: '⛶' };
}

function gridRows(report: ContextReport, rowsCount: number, ascii: boolean): ContextRow[] {
  const glyphs = gridGlyphs(ascii);
  const columns = CONTEXT_GRID_COLUMNS;
  const count = rowsCount * columns;
  const ratio = report.window > 0 ? Math.min(1, Math.max(0, report.total / report.window)) : 0;
  const exact = ratio * count;
  const full = Math.min(count, Math.floor(exact));
  const partial = full < count && exact - full >= 0.05 ? 1 : 0;
  const rows: ContextRow[] = [];
  for (let row = 0; row < rowsCount; row += 1) {
    const cells: ContextAtom[] = [];
    for (let column = 0; column < columns; column += 1) {
      const index = row * columns + column;
      if (index < full) cells.push({ text: glyphs.full, role: 'full' });
      else if (index === full && partial === 1) cells.push({ text: glyphs.partial, role: 'partial' });
      else cells.push({ text: glyphs.empty, role: 'empty' });
    }
    rows.push(cells);
  }
  return rows;
}

function padLabel(label: string, width: number): string {
  return displayWidth(label) >= width ? label : `${label}${' '.repeat(width - displayWidth(label))}`;
}

function rightPad(text: string, width: number): string {
  return displayWidth(text) >= width ? text : `${' '.repeat(width - displayWidth(text))}${text}`;
}

function categoryRow(category: ContextCategory, all: boolean): ContextRow {
  const tokens = all ? String(Math.round(category.tokens)) : formatTokenCount(category.tokens);
  const tokenWidth = all ? 8 : 7;
  const text = `${padLabel(category.label, 15)}${rightPad(tokens, tokenWidth)} ${rightPad(
    `${category.percent}%`,
    4,
  )}`;
  return [{ text, role: 'text' }];
}

function detailRow(label: string, tokens: number, all: boolean): ContextRow {
  const value = all ? String(Math.round(tokens)) : formatTokenCount(tokens);
  return [{ text: `${padLabel(label, 15)}${rightPad(value, 8)}`, role: 'muted' }];
}

function buildContextRows(
  report: ContextReport,
  metrics: ContextLayoutMetrics,
  options: { all: boolean; ascii: boolean },
): ContextRow[] {
  const { compact, innerWidth } = metrics;
  const rowsCount = compact ? CONTEXT_COMPACT_GRID_ROWS : CONTEXT_GRID_ROWS;
  const grid = gridRows(report, rowsCount, options.ascii);
  const usageRow: ContextRow = [
    {
      text: `${formatTokenCount(report.total)} / ${formatTokenCount(report.window)} tokens (${report.usedPercent}%)`,
      role: 'accent',
    },
  ];
  const headingRow: ContextRow = [{ text: 'Estimated tokens by category', role: 'muted' }];
  const categories = report.categories.map((category) => categoryRow(category, options.all));
  const details = options.all
    ? [detailRow('Window', report.window, true), detailRow('Total', report.total, true)]
    : [];

  if (compact) {
    const rows: ContextRow[] = [
      ...grid,
      [],
      usageRow,
      headingRow,
      ...categories,
      ...(details.length > 0 ? [[], ...details] : []),
    ];
    return rows.map((row) => clipRow(row, innerWidth));
  }

  const info: ContextRow[] = [
    usageRow,
    [],
    headingRow,
    ...categories,
    ...(details.length > 0 ? [[], ...details] : []),
  ];
  const gapWidth = CONTEXT_GRID_COLUMNS;
  const rightWidth = Math.max(8, innerWidth - gapWidth - 2);
  const rowCount = Math.max(grid.length, info.length);
  const rows: ContextRow[] = [];
  for (let index = 0; index < rowCount; index += 1) {
    const left = grid[index] ?? [];
    const right = info[index] ?? [];
    const leftText = left.map((atom) => atom.text).join('');
    const leftPad = Math.max(0, gapWidth - displayWidth(leftText));
    const row: ContextRow = [
      ...left,
      ...(leftPad > 0 ? [{ text: ' '.repeat(leftPad) }] : []),
      { text: '  ' },
      ...right,
    ];
    rows.push(clipRow(row, innerWidth, rightWidth));
  }
  return rows;
}

function clipRow(row: ContextRow, maxWidth: number, rightWidth?: number): ContextRow {
  let remaining = maxWidth;
  const result: ContextAtom[] = [];
  for (const atom of row) {
    if (remaining <= 0) break;
    const width = displayWidth(atom.text);
    if (width <= remaining) {
      result.push(atom);
      remaining -= width;
      continue;
    }
    const clipped = takeWidth(atom.text, remaining);
    if (clipped !== '') result.push({ ...atom, text: clipped });
    remaining = 0;
  }
  void rightWidth;
  return result;
}

function rowText(row: ContextRow): string {
  return row.map((atom) => atom.text).join('');
}

export function formatContextLines(
  report: ContextReport,
  options: ContextViewOptions = {},
): string[] {
  const width = Math.max(16, Math.floor(options.width ?? 80));
  const metrics = contextLayoutMetrics(width);
  const rows = buildContextRows(report, metrics, {
    all: options.all === true,
    ascii: options.ascii === true,
  });
  return rows.map((row) => rowText(row).replace(/\s+$/u, ''));
}

function atomStyle(theme: Theme, role: ContextRole | undefined): Omit<StyledSegment, 'text'> {
  const accent = roleHex(theme, 'accent');
  const accentAlt = roleHex(theme, 'accentAlt');
  const warning = roleHex(theme, 'warning');
  const muted = roleHex(theme, 'muted');
  switch (role) {
    case 'full':
      return { color: accent, bold: true };
    case 'partial':
      return { color: warning ?? accentAlt, bold: true };
    case 'empty':
      return { color: muted ?? roleColor(theme, 'muted'), dim: true };
    case 'accent':
      return { color: accent, bold: true };
    case 'accentAlt':
      return { color: accentAlt, bold: true };
    case 'muted':
      return { color: muted ?? roleColor(theme, 'description'), dim: true };
    case 'bold':
      return { bold: true };
    default:
      return {};
  }
}

function rowToSegments(row: ContextRow, theme: Theme): StyledSegment[] {
  const segments: StyledSegment[] = [];
  for (const atom of row) {
    if (atom.text === '') continue;
    const style = atomStyle(theme, atom.role);
    const previous = segments[segments.length - 1];
    if (
      previous &&
      previous.color === style.color &&
      previous.bold === style.bold &&
      previous.dim === style.dim
    ) {
      previous.text += atom.text;
    } else {
      segments.push({ text: atom.text, ...style });
    }
  }
  return segments.length > 0 ? segments : [{ text: '' }];
}

function shapeLtrRow(segments: StyledSegment[], width: number): StyledSegment[] {
  if (segments.every((segment) => segment.text === '')) return [{ text: '' }];
  const runs = segments.map((segment) => ({
    text: segment.text,
    style: {
      ...(segment.color !== undefined ? { color: segment.color } : {}),
      ...(segment.bg !== undefined ? { bg: segment.bg } : {}),
      ...(segment.dim !== undefined ? { dim: segment.dim } : {}),
      ...(segment.bold !== undefined ? { bold: segment.bold } : {}),
      ...(segment.italic !== undefined ? { italic: segment.italic } : {}),
      ...(segment.underline !== undefined ? { underline: segment.underline } : {}),
      ...(segment.strikethrough !== undefined ? { strikethrough: segment.strikethrough } : {}),
      ...(segment.inverse !== undefined ? { inverse: segment.inverse } : {}),
    },
  }));
  const layout = layoutStyledRuns(runs, Math.max(1, width), {
    forceLtr: true,
    align: 'none',
    codeContext: false,
  });
  const output: StyledSegment[] = [];
  for (const grapheme of layout.lines[0] ?? []) {
    const style = grapheme.style;
    output.push({ ...style, text: grapheme.text });
  }
  return output.length > 0 ? output : [{ text: '' }];
}

function centerLine(lineValue: StyledLine, width: number): StyledLine {
  const used = lineValue.segments.reduce((sum, segment) => sum + displayWidth(segment.text), 0);
  if (used >= width) return lineValue;
  const pad = Math.floor((width - used) / 2);
  if (pad <= 0) return lineValue;
  return { segments: [{ text: ' '.repeat(pad) }, ...lineValue.segments] };
}

export function renderContextLines(
  report: ContextReport,
  width: number,
  theme: Theme,
  options: ContextViewOptions = {},
): StyledLine[] {
  const safeWidth = Math.max(16, Math.floor(width || 80));
  const metrics = contextLayoutMetrics(safeWidth);
  const rows = buildContextRows(report, metrics, {
    all: options.all === true,
    ascii: options.ascii ?? theme.ascii,
  });
  const box = theme.glyphs.box;
  const borderColor = roleColor(theme, 'tableBorder') ?? roleColor(theme, 'border');
  const borderStyle = borderColor ? { color: borderColor } : {};
  const title = ' Context ';
  const remaining = Math.max(0, metrics.panelWidth - 2 - displayWidth(title) - 1);
  const lines: StyledLine[] = [];
  lines.push({
    segments: [
      { text: box.topLeft, ...borderStyle },
      { text: box.horizontal, ...borderStyle },
      { text: title, ...borderStyle, bold: true, color: roleHex(theme, 'accent') },
      { text: box.horizontal.repeat(remaining), ...borderStyle },
      { text: box.topRight, ...borderStyle },
    ],
  });
  for (const row of rows) {
    const shaped = shapeLtrRow(rowToSegments(row, theme), metrics.innerWidth);
    const used = shaped.reduce((sum, segment) => sum + displayWidth(segment.text), 0);
    const pad = Math.max(0, metrics.innerWidth - used);
    lines.push({
      segments: [
        { text: box.vertical, ...borderStyle },
        { text: ' ' },
        ...shaped,
        { text: ' '.repeat(pad) },
        { text: ' ' },
        { text: box.vertical, ...borderStyle },
      ],
    });
  }
  lines.push({
    segments: [
      { text: box.bottomLeft, ...borderStyle },
      { text: box.horizontal.repeat(Math.max(0, metrics.panelWidth - 2)), ...borderStyle },
      { text: box.bottomRight, ...borderStyle },
    ],
  });
  return lines.map((lineValue) => centerLine(lineValue, safeWidth));
}

export function contextSummaryTerse(report: ContextReport): string {
  return `${formatTokenCount(report.total)} / ${formatTokenCount(report.window)} tokens (${report.usedPercent}%)`;
}
