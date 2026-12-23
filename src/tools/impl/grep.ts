/** grep tool: ripgrep when available, Node fallback otherwise. */

import { basename, relative } from 'node:path';
import { ToolError } from '../../core/errors.js';
import type { Tool, ToolContext } from '../../core/types.js';
import { capOutput, resolveSafePath } from '../pathSafety.js';

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', '.next', '__pycache__', '.venv']);
const MAX_MATCHES = 200;
const MAX_CHARS = 40_000;
const MAX_FILE_BYTES = 2_000_000;

export const grepTool: Tool = {
  name: 'grep',
  description: 'Search file contents with a regular expression. Uses ripgrep if available on PATH, otherwise a built-in Node search.',
  permission: 'read',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Regular expression to search for.' },
      path: { type: 'string', description: 'File or directory to search, relative to cwd (default ".").' },
      glob: { type: 'string', description: 'Optional glob filter, e.g. "*.ts" or "src/**/*.ts".' },
    },
    required: ['pattern'],
    additionalProperties: false,
  },
  async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    if (typeof args.pattern !== 'string' || args.pattern === '') {
      throw new ToolError('pattern must be a non-empty string');
    }
    const pattern = args.pattern;
    const rawPath = typeof args.path === 'string' && args.path.trim() !== '' ? args.path : '.';
    const glob = typeof args.glob === 'string' && args.glob.trim() !== '' ? args.glob : undefined;
    const safePath = await resolveSafePath(ctx.runtime.fs, ctx.cwd, rawPath);
    const realCwd = await ctx.runtime.fs.realpath(ctx.cwd);
    const relPath = relative(realCwd, safePath) || '.';

    const rg = await runRipgrep(ctx, realCwd, pattern, relPath, glob);
    if (rg !== null) return rg;
    return nodeGrep(ctx, realCwd, safePath, pattern, glob);
  },
};

async function runRipgrep(
  ctx: ToolContext,
  cwd: string,
  pattern: string,
  relPath: string,
  glob: string | undefined,
): Promise<string | null> {
  const parts = [
    'rg',
    '--line-number',
    '--no-heading',
    '--color',
    'never',
    '--max-count',
    '50',
    '--max-filesize',
    '2M',
  ];
  if (glob) parts.push('--glob', quoteShell(glob));
  parts.push('--', quoteShell(pattern), quoteShell(relPath));
  let result;
  try {
    result = await ctx.runtime.processes.run(parts.join(' '), {
      cwd,
      timeoutMs: 30_000,
      signal: ctx.signal,
      maxOutputBytes: MAX_CHARS * 2,
    });
  } catch {
    return null;
  }
  if (result.timedOut) throw new ToolError('grep timed out');
  if (result.exitCode === 127 || /not found|No such file/i.test(result.stderr) && result.exitCode !== 0) {
    if (/rg: (not found|command not found)/i.test(result.stderr) || result.exitCode === 127) return null;
  }
  if (result.exitCode === 1) return '(no matches)';
  if (result.exitCode !== 0) {
    if (/regex|parse|error/i.test(result.stderr)) {
      throw new ToolError(`grep failed: ${result.stderr.trim() || `exit code ${String(result.exitCode)}`}`);
    }
    return null;
  }
  const lines = result.stdout.split('\n').filter((line) => line.length > 0);
  if (lines.length === 0) return '(no matches)';
  const capped = capLines(lines, MAX_MATCHES);
  if (result.truncated) capped.push('[... output clipped]');
  return capOutput(capped.join('\n'), MAX_CHARS, 'grep output').text;
}

interface WalkState {
  count: number;
  lines: string[];
  clipped: boolean;
}

async function nodeGrep(
  ctx: ToolContext,
  cwd: string,
  safePath: string,
  pattern: string,
  glob: string | undefined,
): Promise<string> {
  let regex: RegExp;
  try {
    regex = new RegExp(pattern);
  } catch (error) {
    throw new ToolError(`invalid regular expression: ${error instanceof Error ? error.message : String(error)}`);
  }
  const globMatcher = glob ? compileGlob(glob) : null;
  const state: WalkState = { count: 0, lines: [], clipped: false };

  const stat = await ctx.runtime.fs.stat(safePath);
  if (stat.isFile) {
    const rel = relative(cwd, safePath) || basename(safePath);
    if (!globMatcher || globMatcher(rel)) await searchFile(ctx, safePath, rel, regex, state);
  } else {
    await walk(ctx, cwd, safePath, regex, globMatcher, state);
  }

  if (state.lines.length === 0) return '(no matches)';
  if (state.clipped) state.lines.push(`[... clipped at ${MAX_MATCHES} matches]`);
  return capOutput(state.lines.join('\n'), MAX_CHARS, 'grep output').text;
}

async function walk(
  ctx: ToolContext,
  cwd: string,
  dir: string,
  regex: RegExp,
  globMatcher: ((relPath: string) => boolean) | null,
  state: WalkState,
): Promise<void> {
  if (state.clipped) return;
  let entries;
  try {
    entries = await ctx.runtime.fs.readDir(dir);
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (state.clipped) return;
    if (entry.isSymbolicLink) continue;
    const full = `${dir}/${entry.name}`;
    if (entry.isDirectory) {
      if (SKIP_DIRS.has(entry.name)) continue;
      await walk(ctx, cwd, full, regex, globMatcher, state);
    } else if (entry.isFile) {
      const rel = relative(cwd, full) || entry.name;
      if (globMatcher && !globMatcher(rel)) continue;
      await searchFile(ctx, full, rel, regex, state);
    }
  }
}

async function searchFile(
  ctx: ToolContext,
  filePath: string,
  rel: string,
  regex: RegExp,
  state: WalkState,
): Promise<void> {
  let raw: Buffer;
  try {
    const stat = await ctx.runtime.fs.stat(filePath);
    if (stat.size > MAX_FILE_BYTES) return;
    raw = await ctx.runtime.fs.readFile(filePath);
  } catch {
    return;
  }
  if (raw.subarray(0, 8000).includes(0)) return;
  const lines = raw.toString('utf8').split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (!regex.test(line)) continue;
    if (state.count >= MAX_MATCHES) {
      state.clipped = true;
      return;
    }
    state.lines.push(`${rel}:${index + 1}: ${line}`);
    state.count += 1;
    if (state.lines.join('\n').length >= MAX_CHARS) {
      state.clipped = true;
      return;
    }
  }
}

function capLines(lines: string[], max: number): string[] {
  if (lines.length <= max) return lines;
  return [...lines.slice(0, max), `[... clipped at ${max} matches]`];
}

function compileGlob(glob: string): (relPath: string) => boolean {
  const normalized = glob.replace(/^\.\//, '');
  const regexSource = normalized
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\u0000/g, '.*');
  const regex = new RegExp(`^${regexSource}$`);
  const hasSlash = normalized.includes('/');
  return (relPath: string) => regex.test(hasSlash ? relPath : basename(relPath));
}

function quoteShell(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}
