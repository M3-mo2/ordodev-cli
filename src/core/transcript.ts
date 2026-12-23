/** Shared transcript identity and dedupe rules (ids, optimistic echoes, notice keys). */

import type { TranscriptEntry } from './types.js';

/** Stable key for a system/error notice line, derived from its text. */
export function noticeKeyForText(text: string): string {
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(index)) >>> 0;
  }
  return `text-${hash.toString(36)}-${text.length}`;
}

export function entryIdentityKeys(entry: TranscriptEntry): string[] {
  const keys = [`id:${entry.id}`];
  if (entry.kind === 'user' && entry.clientMessageId) {
    keys.push(`client:user:${entry.clientMessageId}`);
  }
  if (entry.noticeKey) {
    keys.push(`notice:${entry.noticeKey}`);
  }
  return keys;
}

/**
 * Dedupe transcript entries by stable id, by (role, clientMessageId) for
 * optimistic echoes, and by notice key for system notices. First-seen order
 * wins; the latest content for the same identity is kept.
 */
export function dedupeTranscriptEntries(entries: readonly TranscriptEntry[]): TranscriptEntry[] {
  const out: TranscriptEntry[] = [];
  const indexByKey = new Map<string, number>();
  for (const entry of entries) {
    const keys = entryIdentityKeys(entry);
    let target: number | undefined;
    for (const key of keys) {
      const found = indexByKey.get(key);
      if (found !== undefined) {
        target = found;
        break;
      }
    }
    if (target === undefined) {
      target = out.length;
      out.push(entry);
    } else {
      out[target] = entry;
    }
    for (const key of keys) indexByKey.set(key, target);
  }
  return out;
}

export function isDuplicateEntry(
  committedKeys: ReadonlySet<string>,
  entry: TranscriptEntry,
  prefix = '',
): boolean {
  return entryIdentityKeys(entry).some((key) => committedKeys.has(`${prefix}${key}`));
}

export function entrySessionKeys(sessionId: string, entry: TranscriptEntry): string[] {
  return entryIdentityKeys(entry).map((key) => `${sessionId}:${key}`);
}

/** Stable display/scrollback key shared by optimistic and canonical entries. */
export function entryStableKey(entry: TranscriptEntry): string {
  if (entry.kind === 'user' && entry.clientMessageId) {
    return `c:${entry.clientMessageId}`;
  }
  if (entry.noticeKey) return `n:${entry.noticeKey}`;
  return `i:${entry.id}`;
}
