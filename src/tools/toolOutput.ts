/** Inline budget for tool results: oversized output is saved to a temp file and previewed. */

import { existsSync as nodeExistsSync } from 'node:fs';
import { tmpdir as osTmpdir } from 'node:os';
import { join as posixJoin, win32 as win32Path } from 'node:path';

export const MAX_INLINE_OUTPUT_LINES = 200;
export const MAX_INLINE_OUTPUT_BYTES = 30_000;

export interface OutputBudget {
  maxLines?: number;
  maxBytes?: number;
}

export interface OutputFileOptions {
  tmpdir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
}

export interface TruncatedOutput {
  content: string;
  truncated: boolean;
  savedPath?: string;
  totalLines: number;
  shownLines: number;
}

export function sanitizeOutputCallId(callId: string): string {
  const cleaned = callId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
  return cleaned === '' ? 'call' : cleaned;
}

export function resolveTempDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = nodeExistsSync,
): string {
  if (platform === 'win32') return osTmpdir();
  const configured = env.TMPDIR?.trim() || env.TMP?.trim() || env.TEMP?.trim();
  if (configured) return configured;
  const base = env === process.env ? osTmpdir() : '/tmp';
  if (base === '/tmp' && !exists('/tmp')) {
    const prefix = env.PREFIX?.trim()?.replace(/\/+$/, '');
    if (prefix) return `${prefix}/tmp`;
  }
  return base;
}

export function outputFilePath(callId: string, options: OutputFileOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const dir = options.tmpdir ?? resolveTempDir(options.env ?? process.env, platform, options.exists);
  const name = `ordodev-output-${sanitizeOutputCallId(callId)}.txt`;
  return platform === 'win32' ? win32Path.join(dir, name) : posixJoin(dir, name);
}

function splitOutputLines(content: string): string[] {
  const lines = content.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.length > 0 ? lines : [''];
}

export function outputNeedsTruncation(content: string, budget: OutputBudget = {}): boolean {
  const maxLines = budget.maxLines ?? MAX_INLINE_OUTPUT_LINES;
  const maxBytes = budget.maxBytes ?? MAX_INLINE_OUTPUT_BYTES;
  const lines = splitOutputLines(content);
  return lines.length > maxLines || Buffer.byteLength(content, 'utf8') > maxBytes;
}

export function truncationMarker(moreLines: number, savedPath: string): string {
  return `… [output truncated: ${moreLines} more lines — full output saved to ${savedPath}; read it in chunks with read_file]`;
}

export async function truncateToolOutput(
  content: string,
  options: OutputBudget &
    OutputFileOptions & {
      callId: string;
      writeFile(path: string, data: string): Promise<void>;
    },
): Promise<TruncatedOutput> {
  const maxLines = options.maxLines ?? MAX_INLINE_OUTPUT_LINES;
  const maxBytes = options.maxBytes ?? MAX_INLINE_OUTPUT_BYTES;
  const allLines = splitOutputLines(content);
  const totalLines = allLines.length;
  if (!outputNeedsTruncation(content, { maxLines, maxBytes })) {
    return { content, truncated: false, totalLines, shownLines: totalLines };
  }

  const savedPath = outputFilePath(options.callId, options);
  await options.writeFile(savedPath, content);

  let shownCount = Math.min(maxLines, totalLines);
  const render = (count: number): string =>
    allLines
      .slice(0, count)
      .map((line, index) => `${index + 1}: ${line}`)
      .join('\n');

  let preview = render(shownCount);
  while (shownCount > 1 && Buffer.byteLength(preview, 'utf8') > maxBytes) {
    shownCount -= 1;
    preview = render(shownCount);
  }
  if (Buffer.byteLength(preview, 'utf8') > maxBytes) {
    const single = allLines[0] ?? '';
    const allowance = Math.max(0, maxBytes - 64);
    preview = `1: ${single.slice(0, allowance)}`;
  }
  const moreLines = Math.max(0, totalLines - shownCount);
  return {
    content: `${preview}\n${truncationMarker(moreLines, savedPath)}`,
    truncated: true,
    savedPath,
    totalLines,
    shownLines: shownCount,
  };
}

export function extractSavedOutputPath(content: string): string | null {
  const match = /full output saved to (.+?); read it in chunks with read_file\]/.exec(content);
  return match ? match[1]! : null;
}
