/** Resolves tool paths inside the session cwd, blocking `..` and symlink escapes. */

import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { ToolError } from '../core/errors.js';
import type { FileSystem } from '../core/types.js';

export async function resolveSafePath(fs: FileSystem, cwd: string, inputPath: string): Promise<string> {
  if (typeof inputPath !== 'string' || inputPath.trim() === '') {
    throw new ToolError('path must be a non-empty string');
  }
  const realCwd = await fs.realpath(cwd);
  const lexicalCwd = resolve(cwd);
  const candidate = isAbsolute(inputPath) ? resolve(inputPath) : resolve(cwd, inputPath);
  if (!isContained(lexicalCwd, candidate)) {
    throw new ToolError(`path escapes the session directory: ${inputPath}`);
  }

  let probe = candidate;
  for (;;) {
    try {
      const realProbe = await fs.realpath(probe);
      const suffix = relative(probe, candidate);
      const finalPath = suffix ? resolve(realProbe, suffix) : realProbe;
      if (!isContained(realCwd, finalPath)) {
        throw new ToolError(`path escapes the session directory via symlink: ${inputPath}`);
      }
      return finalPath;
    } catch (error) {
      if (error instanceof ToolError) throw error;
      if (!isMissing(error)) {
        throw new ToolError(`cannot resolve path ${inputPath}: ${errorMessage(error)}`, { cause: error });
      }
      // A broken symlink at this path could still point outside the cwd.
      try {
        const stat = await fs.lstat(probe);
        if (stat.isSymbolicLink) {
          throw new ToolError(`path traverses a symlink whose target does not exist: ${inputPath}`);
        }
      } catch (lstatError) {
        if (lstatError instanceof ToolError) throw lstatError;
      }
      const parent = dirname(probe);
      if (parent === probe) throw new ToolError(`path escapes the session directory: ${inputPath}`);
      probe = parent;
    }
  }
}

export function isContained(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function isMissing(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false;
  const code = (error as { code?: string }).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function capOutput(text: string, maxChars: number, label = 'output'): { text: string; clipped: boolean } {
  if (text.length <= maxChars) return { text, clipped: false };
  return {
    text: `${text.slice(0, maxChars)}\n[... ${label} clipped at ${maxChars} characters]`,
    clipped: true,
  };
}
