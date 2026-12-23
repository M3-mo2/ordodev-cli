/** Node filesystem source for @-mention completion and safe attachment expansion. */

import { promises as fs } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import {
  filterMentionCandidates,
  formatFileAttachment,
  formatFolderAttachment,
  MENTION_IGNORED_DIRS,
  MAX_MENTION_FOLDER_ENTRIES,
  type MentionCandidate,
  type MentionResolveResult,
} from './mentions.js';

function toPosix(path: string): string {
  return sep === '/' ? path : path.split(sep).join('/');
}

function isContained(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export async function safeMentionPath(cwd: string, inputPath: string): Promise<string | null> {
  const root = resolve(cwd);
  const candidate = isAbsolute(inputPath) ? resolve(inputPath) : resolve(root, inputPath);
  if (!isContained(root, candidate)) return null;
  try {
    const realRoot = await fs.realpath(root);
    const realCandidate = await fs.realpath(candidate);
    if (!isContained(realRoot, realCandidate)) return null;
    return realCandidate;
  } catch {
    return null;
  }
}

export async function listMentionCandidates(cwd: string, query: string): Promise<MentionCandidate[]> {
  const root = resolve(cwd);
  const candidates: MentionCandidate[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  let visited = 0;
  while (queue.length > 0 && visited < 1500) {
    const { dir, depth } = queue.shift()!;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      visited += 1;
      if (visited > 1500) break;
      const full = resolve(dir, entry.name);
      if (!isContained(root, full)) continue;
      const rel = toPosix(relative(root, full));
      if (entry.isDirectory()) {
        if (MENTION_IGNORED_DIRS.has(entry.name)) continue;
        candidates.push({ path: rel, isDirectory: true });
        if (depth < 5) queue.push({ dir: full, depth: depth + 1 });
      } else if (entry.isFile()) {
        candidates.push({ path: rel, isDirectory: false });
      }
    }
  }
  return filterMentionCandidates(candidates, query);
}

async function listFolderEntries(root: string, dir: string): Promise<{ entries: string[]; truncated: boolean }> {
  const entries: string[] = [];
  let truncated = false;
  const queue: Array<{ dir: string; depth: number }> = [{ dir, depth: 0 }];
  while (queue.length > 0) {
    const current = queue.shift()!;
    let children;
    try {
      children = await fs.readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    children.sort((a, b) => a.name.localeCompare(b.name));
    for (const child of children) {
      if (entries.length >= MAX_MENTION_FOLDER_ENTRIES) {
        truncated = true;
        break;
      }
      const full = resolve(current.dir, child.name);
      if (!isContained(root, full)) continue;
      const rel = toPosix(relative(root, full));
      if (child.isDirectory()) {
        if (MENTION_IGNORED_DIRS.has(child.name)) continue;
        entries.push(`${rel}/`);
        if (current.depth < 4) queue.push({ dir: full, depth: current.depth + 1 });
      } else if (child.isFile()) {
        entries.push(rel);
      }
    }
    if (truncated) break;
  }
  return { entries, truncated };
}

export function createMentionResolver(cwd: string): (path: string) => Promise<MentionResolveResult> {
  const root = resolve(cwd);
  return async (rawPath: string): Promise<MentionResolveResult> => {
    const cleaned = rawPath.replace(/^@+/, '');
    const safe = await safeMentionPath(root, cleaned);
    if (!safe) {
      try {
        await fs.lstat(resolve(root, cleaned));
        return { kind: 'error', message: 'path escapes the session directory' };
      } catch {
        return { kind: 'missing' };
      }
    }
    let stat;
    try {
      stat = await fs.stat(safe);
    } catch {
      return { kind: 'missing' };
    }
    const rel = toPosix(relative(root, safe)) || '.';
    if (stat.isDirectory()) {
      const listing = await listFolderEntries(root, safe);
      return {
        kind: 'directory',
        attachment: formatFolderAttachment(rel, listing.entries),
      };
    }
    if (stat.isFile()) {
      try {
        const content = await fs.readFile(safe, 'utf8');
        return { kind: 'file', attachment: formatFileAttachment(rel, content) };
      } catch (error) {
        return {
          kind: 'error',
          message: error instanceof Error ? error.message : String(error),
        };
      }
    }
    return { kind: 'missing' };
  };
}

export function mentionDirectoryOf(path: string): string {
  return dirname(path);
}
