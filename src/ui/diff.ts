/** Mini-diff builder for write_file/edit_file tool calls. */

import type { JsonValue } from '../core/types.js';

export interface DiffLine {
  kind: 'add' | 'del' | 'context' | 'header';
  text: string;
}

export interface DiffResult {
  path: string;
  lines: DiffLine[];
  hidden: number;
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

  if (toolName === 'write_file') {
    if (typeof record.content !== 'string') return null;
    const all: DiffLine[] = splitLines(record.content).map((text) => ({ kind: 'add', text }));
    return capDiff(path, all, maxLines);
  }

  if (toolName === 'edit_file') {
    if (typeof record.old_string !== 'string' || typeof record.new_string !== 'string') return null;
    const all: DiffLine[] = [
      ...splitLines(record.old_string).map((text): DiffLine => ({ kind: 'del', text })),
      ...splitLines(record.new_string).map((text): DiffLine => ({ kind: 'add', text })),
    ];
    return capDiff(path, all, maxLines);
  }

  return null;
}

function capDiff(path: string, lines: DiffLine[], maxLines: number): DiffResult {
  const limit = Math.max(1, maxLines);
  if (lines.length <= limit) return { path, lines, hidden: 0 };
  return { path, lines: lines.slice(0, limit), hidden: lines.length - limit };
}

export function formatDiffLine(line: DiffLine): string {
  switch (line.kind) {
    case 'add':
      return `+ ${line.text}`;
    case 'del':
      return `- ${line.text}`;
    case 'context':
      return `  ${line.text}`;
    default:
      return line.text;
  }
}
