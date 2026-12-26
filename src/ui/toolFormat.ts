/** Compact formatting helpers for tool calls and results. */

import { todoProgressSummary, todosFromArguments } from '../core/todo.js';
import type { JsonValue, TranscriptEntry, ToolResult } from '../core/types.js';
import type { Glyphs } from './theme.js';
import { truncateEnd } from './layout.js';

/** Single source of truth for user-facing tool labels (never show internal ids). */
export const TOOL_DISPLAY_LABELS: Readonly<Record<string, string>> = {
  run_command: 'Run',
  read_file: 'Read',
  write_file: 'Write',
  edit_file: 'Edit',
  list_files: 'List',
  grep: 'Search',
  todowrite: 'Tasks',
  todoread: 'Tasks',
};

export const INTERNAL_TOOL_IDS: readonly string[] = Object.keys(TOOL_DISPLAY_LABELS);

export function toolDisplayLabel(toolName: string): string {
  const trimmed = (toolName ?? '').trim();
  if (!trimmed) return 'Tool';
  const known = TOOL_DISPLAY_LABELS[trimmed.toLowerCase()];
  if (known) return known;
  const words = trimmed
    .split(/[_\-\s]+/)
    .filter((word) => word.length > 0)
    .map((word) => `${word[0]!.toUpperCase()}${word.slice(1)}`);
  return words.length > 0 ? words.join(' ') : 'Tool';
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Replace known internal tool ids in prose/notices with their friendly labels. */
export function humanizeToolNames(text: string): string {
  let result = text;
  for (const id of INTERNAL_TOOL_IDS) {
    const label = TOOL_DISPLAY_LABELS[id]!;
    const pattern = new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(id)}(?![A-Za-z0-9_])`, 'g');
    result = result.replace(pattern, label);
  }
  return result;
}

export function asArgsRecord(args: JsonValue): Record<string, JsonValue> | null {
  let value: unknown = args;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, JsonValue>;
}

export function formatToolSummary(toolName: string, args: JsonValue, width = 60): string {
  const record = asArgsRecord(args);
  let summary = '';
  if (record) {
    const path = typeof record.path === 'string' ? record.path : '';
    const command = typeof record.command === 'string' ? record.command : '';
    const pattern = typeof record.pattern === 'string' ? record.pattern : '';
    switch (toolName) {
      case 'read_file':
      case 'list_files':
      case 'write_file':
      case 'edit_file':
        summary = path || '.';
        break;
      case 'run_command':
        summary = command ? `"${command}"` : '';
        break;
      case 'grep':
        summary = pattern ? `"${pattern}"` : '';
        if (typeof record.path === 'string' && record.path) summary += ` ${record.path}`;
        if (typeof record.glob === 'string' && record.glob) summary += ` ${record.glob}`;
        break;
      case 'todowrite':
        summary = todoProgressSummary(todosFromArguments(record));
        break;
      case 'todoread':
        summary = 'current list';
        break;
      default: {
        const firstString = Object.values(record).find((value) => typeof value === 'string');
        summary = typeof firstString === 'string' ? firstString : '';
      }
    }
  }
  if (!summary && typeof args === 'string') summary = args;
  if (!summary) {
    try {
      summary = JSON.stringify(args);
    } catch {
      summary = String(args);
    }
  }
  return truncateEnd(summary.replace(/\s+/g, ' '), Math.max(8, width));
}

export function toolStatusGlyph(
  status: NonNullable<TranscriptEntry['tool']>['status'],
  glyphs: Glyphs,
): string {
  switch (status) {
    case 'running':
      return glyphs.toolRunning;
    case 'done':
      return glyphs.toolDone;
    case 'error':
      return glyphs.toolError;
    case 'denied':
      return glyphs.toolDenied;
    case 'awaiting_approval':
      return glyphs.toolAwaiting;
    case 'cancelled':
      return glyphs.toolDenied;
    default:
      return glyphs.toolRunning;
  }
}

export function toolStatusColor(
  status: NonNullable<TranscriptEntry['tool']>['status'],
): string | undefined {
  switch (status) {
    case 'done':
      return 'green';
    case 'error':
      return 'red';
    case 'denied':
      return 'magenta';
    case 'awaiting_approval':
      return 'yellow';
    case 'cancelled':
      return 'magenta';
    default:
      return 'yellow';
  }
}

export interface ResultSummary {
  lines: string[];
  hidden: number;
}

export function summarizeToolResult(
  result: string,
  options: {
    maxLines?: number;
    width?: number;
    expanded?: boolean;
    ellipsis?: string;
    fromEnd?: boolean;
  } = {},
): ResultSummary {
  const maxLines = options.expanded ? options.maxLines ?? 20 : options.maxLines ?? 3;
  const width = options.width ?? 80;
  const clean = result.replace(/^ok:\s?/, '').replace(/\r\n?/g, '\n');
  const all = clean.split('\n');
  const limit = Math.max(1, maxLines);
  const selected = options.fromEnd && all.length > limit ? all.slice(-limit) : all.slice(0, limit);
  const shown = selected.map((line) => truncateEnd(line, width, options.ellipsis ?? '…'));
  return { lines: shown, hidden: Math.max(0, all.length - shown.length) };
}

export function resultFailed(result: ToolResult): boolean {
  return !result.ok;
}
