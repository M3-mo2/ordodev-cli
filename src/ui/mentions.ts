/** Pure @-mention query parsing, completion matching and attachment expansion helpers. */

export const MENTION_IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  '.next',
  '__pycache__',
  '.venv',
]);

export const MAX_MENTION_FILE_BYTES = 20 * 1024;
export const MAX_MENTION_FILE_LINES = 400;
export const MAX_MENTION_FOLDER_ENTRIES = 200;
export const MAX_MENTION_CANDIDATES = 50;

export interface MentionCandidate {
  path: string;
  isDirectory: boolean;
}

export interface MentionQuery {
  start: number;
  end: number;
  query: string;
}

export function findMentionQuery(text: string, cursor: number): MentionQuery | null {
  const clamped = Math.max(0, Math.min(text.length, cursor));
  const at = text.lastIndexOf('@', clamped - 1);
  if (at === -1) return null;
  if (at > 0) {
    const before = text[at - 1]!;
    if (/[A-Za-z0-9_]/.test(before)) return null;
  }
  const between = text.slice(at + 1, clamped);
  if (/[\s@]/.test(between)) return null;
  let end = clamped;
  while (end < text.length && !/[\s@]/.test(text[end]!)) end += 1;
  return { start: at, end, query: between };
}

function subsequenceScore(path: string, query: string): number | null {
  if (query === '') return 0;
  let qi = 0;
  let first = -1;
  let last = -1;
  for (let pi = 0; pi < path.length && qi < query.length; pi += 1) {
    if (path[pi]!.toLowerCase() === query[qi]!.toLowerCase()) {
      if (first === -1) first = pi;
      last = pi;
      qi += 1;
    }
  }
  if (qi < query.length) return null;
  return 100 + (last - first) + (first === -1 ? 100 : 0);
}

export function mentionMatchScore(candidate: string, query: string): number | null {
  const path = candidate.toLowerCase();
  const needle = query.toLowerCase().replace(/^@+/, '');
  if (needle === '') return 0;
  if (path.startsWith(needle)) return 10 + (path.length - needle.length) / 1000;
  const base = path.endsWith('/') ? path.slice(0, -1).split('/').pop() ?? '' : path.split('/').pop() ?? '';
  if (base.startsWith(needle)) return 20 + (path.length - needle.length) / 1000;
  if (path.includes(`/${needle}`)) return 30 + path.indexOf(needle) / 1000;
  const fuzzy = subsequenceScore(path, needle);
  return fuzzy === null ? null : fuzzy;
}

export function filterMentionCandidates(
  candidates: readonly MentionCandidate[],
  query: string,
  limit = MAX_MENTION_CANDIDATES,
): MentionCandidate[] {
  const scored: Array<{ candidate: MentionCandidate; score: number }> = [];
  for (const candidate of candidates) {
    const display = `${candidate.path}${candidate.isDirectory && !candidate.path.endsWith('/') ? '/' : ''}`;
    const score = mentionMatchScore(display, query);
    if (score === null) continue;
    scored.push({ candidate, score });
  }
  scored.sort((a, b) => a.score - b.score || a.candidate.path.localeCompare(b.candidate.path));
  return scored.slice(0, Math.max(1, limit)).map((entry) => entry.candidate);
}

export function extractMentionPaths(text: string): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  const pattern = /@([^\s@]+)/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const raw = match[1] ?? '';
    const cleaned = raw.replace(/[.,;:!?،؛؟)\]}]+$/u, '');
    if (cleaned === '' || seen.has(cleaned)) continue;
    seen.add(cleaned);
    paths.push(cleaned);
  }
  return paths;
}

export function capFileContent(content: string): { text: string; truncated: boolean } {
  const normalized = content.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  let truncated = false;
  let selected = lines;
  if (lines.length > MAX_MENTION_FILE_LINES) {
    selected = lines.slice(0, MAX_MENTION_FILE_LINES);
    truncated = true;
  }
  let text = selected.join('\n');
  if (text.length > MAX_MENTION_FILE_BYTES) {
    text = text.slice(0, MAX_MENTION_FILE_BYTES);
    truncated = true;
  }
  if (truncated) {
    text += `\n... [truncated at ${MAX_MENTION_FILE_LINES} lines / ${MAX_MENTION_FILE_BYTES / 1024} KB]`;
  }
  return { text, truncated };
}

export function formatFileAttachment(path: string, content: string): string {
  const capped = capFileContent(content);
  return `<file path="${path}">\n${capped.text}\n</file>`;
}

export function formatFolderAttachment(path: string, entries: readonly string[]): string {
  const clipped = entries.slice(0, MAX_MENTION_FOLDER_ENTRIES);
  const lines = [...clipped];
  if (entries.length > MAX_MENTION_FOLDER_ENTRIES) {
    lines.push(`... [truncated at ${MAX_MENTION_FOLDER_ENTRIES} entries]`);
  }
  return `<folder path="${path}">\n${lines.join('\n')}\n</folder>`;
}

export interface MentionAttachment {
  path: string;
  kind: 'file' | 'directory';
  attachment: string;
}

export type MentionResolveResult =
  | { kind: 'file'; attachment: string }
  | { kind: 'directory'; attachment: string }
  | { kind: 'missing' }
  | { kind: 'error'; message: string };

export interface ExpandMentionsResult {
  text: string;
  missing: string[];
  errors: string[];
}

export async function expandMentions(
  text: string,
  resolver: (path: string) => Promise<MentionResolveResult>,
): Promise<ExpandMentionsResult> {
  const paths = extractMentionPaths(text);
  if (paths.length === 0) return { text, missing: [], errors: [] };
  const attachments: string[] = [];
  const missing: string[] = [];
  const errors: string[] = [];
  for (const path of paths) {
    const result = await resolver(path);
    if (result.kind === 'missing') {
      missing.push(path);
      continue;
    }
    if (result.kind === 'error') {
      errors.push(`${path}: ${result.message}`);
      continue;
    }
    attachments.push(result.attachment);
  }
  const suffix = attachments.length > 0 ? `\n\n${attachments.join('\n\n')}` : '';
  return { text: `${text}${suffix}`, missing, errors };
}
