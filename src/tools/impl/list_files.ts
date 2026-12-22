/** list_files tool: recursive directory listing with common build dirs skipped. */

import { relative } from 'node:path';
import { ToolError } from '../../core/errors.js';
import type { Tool, ToolContext } from '../../core/types.js';
import { capOutput, resolveSafePath } from '../pathSafety.js';

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', '.next', '__pycache__', '.venv']);
const MAX_ENTRIES = 2000;

export const listFilesTool: Tool = {
  name: 'list_files',
  description: 'Recursively list files and directories under a path (default cwd). Skips .git, node_modules, dist, .next, __pycache__, .venv.',
  permission: 'read',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Directory to list, relative to the session cwd (default ".").' },
      depth: { type: 'integer', description: 'Maximum recursion depth (default 4, max 8).' },
    },
    additionalProperties: false,
  },
  async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const rawPath = typeof args.path === 'string' && args.path.trim() !== '' ? args.path : '.';
    const depth = parseDepth(args.depth);
    const safeRoot = await resolveSafePath(ctx.runtime.fs, ctx.cwd, rawPath);
    let rootStat;
    try {
      rootStat = await ctx.runtime.fs.stat(safeRoot);
    } catch (error) {
      throw new ToolError(`cannot list ${rawPath}: ${errorText(error)}`, { cause: error });
    }
    if (rootStat.isFile) return relative(ctx.cwd, safeRoot) || '.';

    const lines: string[] = [];
    let clipped = false;

    const walk = async (dir: string, currentDepth: number): Promise<void> => {
      if (clipped) return;
      let entries;
      try {
        entries = await ctx.runtime.fs.readDir(dir);
      } catch (error) {
        if (dir === safeRoot) throw new ToolError(`cannot list ${rawPath}: ${errorText(error)}`, { cause: error });
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (lines.length >= MAX_ENTRIES) {
          clipped = true;
          return;
        }
        const fullPath = `${dir}/${entry.name}`;
        const rel = relative(ctx.cwd, fullPath) || entry.name;
        if (entry.isDirectory) {
          if (SKIP_DIRS.has(entry.name)) continue;
          lines.push(`${rel}/`);
          if (currentDepth < depth) await walk(fullPath, currentDepth + 1);
        } else {
          lines.push(rel);
        }
      }
    };

    await walk(safeRoot, 1);
    if (lines.length === 0) return '(empty directory)';
    if (clipped) lines.push(`[... clipped at ${MAX_ENTRIES} entries]`);
    return capOutput(lines.join('\n'), 60_000, 'listing').text;
  },
};

function parseDepth(value: unknown): number {
  if (value === undefined || value === null) return 4;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new ToolError('depth must be a positive integer');
  }
  return Math.min(value, 8);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
