/** read_file tool: line-numbered file contents with clipping. */

import { ToolError } from '../../core/errors.js';
import type { Tool, ToolContext } from '../../core/types.js';
import { capOutput, resolveSafePath } from '../pathSafety.js';

const MAX_LINES = 400;
const MAX_CHARS = 40_000;

export const readFileTool: Tool = {
  name: 'read_file',
  description: 'Read a UTF-8 text file, returning line-numbered content. Supports offset (1-based line) and limit.',
  permission: 'read',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path relative to the session working directory.' },
      offset: { type: 'integer', description: 'First line to return (1-based, default 1).' },
      limit: { type: 'integer', description: `Maximum lines to return (default ${MAX_LINES}).` },
    },
    required: ['path'],
    additionalProperties: false,
  },
  async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const rawPath = requireString(args.path, 'path');
    const offset = optionalPositiveInt(args.offset, 'offset', 1);
    const limitProvided = args.limit !== undefined && args.limit !== null;
    const requestedLimit = optionalPositiveInt(args.limit, 'limit', MAX_LINES);
    const safePath = await resolveSafePath(ctx.runtime.fs, ctx.cwd, rawPath);

    let stat;
    try {
      stat = await ctx.runtime.fs.stat(safePath);
    } catch (error) {
      throw new ToolError(`cannot read file ${rawPath}: ${errorText(error)}`, { cause: error });
    }
    if (stat.isDirectory) throw new ToolError(`cannot read directory as a file: ${rawPath}`);

    const raw = await ctx.runtime.fs.readFile(safePath);
    const text = raw.toString('utf8');
    const lines = text.split(/\r?\n/);
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    if (lines.length === 0) return '(empty file)';
    if (offset > lines.length) {
      return `(offset ${offset} is beyond end of file: ${lines.length} lines)`;
    }

    const start = offset;
    const effectiveLimit = Math.min(requestedLimit, MAX_LINES);
    const requestedEnd = Math.min(start + effectiveLimit - 1, lines.length);
    const out: string[] = [];
    let chars = 0;
    let lastLine = start - 1;
    for (let lineNo = start; lineNo <= requestedEnd; lineNo += 1) {
      const line = lines[lineNo - 1] ?? '';
      const rendered = `${lineNo}: ${line}`;
      if (chars + rendered.length + 1 > MAX_CHARS) break;
      out.push(rendered);
      chars += rendered.length + 1;
      lastLine = lineNo;
    }

    const clippedByChars = lastLine < requestedEnd;
    const clippedByLines = requestedEnd < lines.length && (!limitProvided || requestedLimit > MAX_LINES);
    let body = out.join('\n');
    if (clippedByChars || clippedByLines) {
      const shownEnd = lastLine;
      body += `\n[... clipped: showing lines ${start}-${shownEnd} of ${lines.length}]`;
      body = capOutput(body, MAX_CHARS + 200, 'file output').text;
    }
    return body;
  },
};

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new ToolError(`${name} must be a non-empty string`);
  return value;
}

function optionalPositiveInt(value: unknown, name: string, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new ToolError(`${name} must be a positive integer`);
  }
  return value;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
