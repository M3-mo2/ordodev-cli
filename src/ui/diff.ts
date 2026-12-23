/** Mini-diff builder for write_file/edit_file tool calls (Codex-style line numbers/signs). */

import type { JsonValue } from '../core/types.js';
import { roleHex, type Theme } from './theme.js';

export interface DiffLine {
  kind: 'add' | 'del' | 'context' | 'header';
  text: string;
  lineNumber?: number;
}

export interface DiffResult {
  path: string;
  lines: DiffLine[];
  hidden: number;
  added: number;
  removed: number;
}

function asRecord(args: JsonValue): Record<string, JsonValue> | null {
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

function splitLines(text: string): string[] {
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function buildDiff(
  toolName: string,
  args: JsonValue,
  options: { maxLines?: number } = {},
): DiffResult | null {
  const maxLines = options.maxLines ?? 10;
  const record = asRecord(args);
  if (!record) return null;
  const path = typeof record.path === 'string' ? record.path : '';

  const limit = Math.max(1, maxLines);

  if (toolName === 'write_file') {
    if (typeof record.content !== 'string') return null;
    const allLines = splitLines(record.content);
    const visible = allLines.length <= limit ? allLines : allLines.slice(0, limit);
    const lines: DiffLine[] = visible.map((text, index) => ({
      kind: 'add',
      text,
      lineNumber: index + 1,
    }));
    return { path, lines, hidden: Math.max(0, allLines.length - limit), added: allLines.length, removed: 0 };
  }

  if (toolName === 'edit_file') {
    if (typeof record.old_string !== 'string' || typeof record.new_string !== 'string') return null;
    const oldLines = splitLines(record.old_string);
    const newLines = splitLines(record.new_string);
    const lines: DiffLine[] = [];
    const oldVisible = Math.min(limit, oldLines.length);
    for (let index = 0; index < oldVisible; index += 1) {
      lines.push({ kind: 'del', text: oldLines[index]!, lineNumber: index + 1 });
    }
    const remaining = limit - lines.length;
    const newVisible = Math.min(Math.max(0, remaining), newLines.length);
    for (let index = 0; index < newVisible; index += 1) {
      lines.push({ kind: 'add', text: newLines[index]!, lineNumber: index + 1 });
    }
    const total = oldLines.length + newLines.length;
    return {
      path,
      lines,
      hidden: Math.max(0, total - limit),
      added: newLines.length,
      removed: oldLines.length,
    };
  }

  return null;
}

export function diffNumberWidth(lines: readonly DiffLine[]): number {
  let max = 1;
  for (const line of lines) {
    if (line.lineNumber !== undefined) max = Math.max(max, String(line.lineNumber).length);
  }
  return max;
}

export function formatDiffLine(line: DiffLine, numberWidth = 1): string {
  if (line.kind === 'header') return line.text;
  const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
  if (line.lineNumber !== undefined) {
    return `${String(line.lineNumber).padStart(numberWidth)} ${sign}${line.text}`;
  }
  return `${sign}${line.text}`;
}

export function diffLineColor(kind: DiffLine['kind'], theme: Theme): string | undefined {
  if (kind === 'add') return roleHex(theme, 'diffAdd');
  if (kind === 'del') return roleHex(theme, 'diffDel');
  return undefined;
}

export function diffLineBackground(kind: DiffLine['kind'], theme: Theme): string | undefined {
  if (kind === 'add') return roleHex(theme, 'diffAddBg');
  if (kind === 'del') return roleHex(theme, 'diffDelBg');
  return undefined;
}
