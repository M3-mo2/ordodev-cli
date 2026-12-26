/** Shared transcript identity, dedupe and notice normalization rules. */

import type { SessionRecord, TranscriptEntry } from './types.js';

export function normalizeNoticeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function sameNoticeText(a: string, b: string): boolean {
  return normalizeNoticeText(a) === normalizeNoticeText(b);
}

function isNoticeKind(kind: TranscriptEntry['kind']): boolean {
  return kind === 'system' || kind === 'error';
}

/** Legacy auto-approve trace entries are never part of the visible transcript. */
export function isAutoApproveTraceEntry(entry: TranscriptEntry): boolean {
  if (entry.kind !== 'system') return false;
  if (entry.id.startsWith('auto-approved-')) return true;
  return /^\s*Auto-approved\b/i.test(entry.text);
}

export function isSameNoticeEntry(a: TranscriptEntry, b: TranscriptEntry): boolean {
  if (a.kind !== b.kind || !isNoticeKind(a.kind)) return false;
  if (a.text === b.text) return true;
  if (a.noticeKey && b.noticeKey && a.noticeKey === b.noticeKey && sameNoticeText(a.text, b.text)) {
    return true;
  }
  return sameNoticeText(a.text, b.text);
}

/** Stable key for a system/error notice line, derived from its normalized text. */
export function noticeKeyForText(text: string): string {
  const normalized = normalizeNoticeText(text);
  let hash = 5381;
  for (let index = 0; index < normalized.length; index += 1) {
    hash = ((hash << 5) + hash + normalized.charCodeAt(index)) >>> 0;
  }
  return `text-${hash.toString(36)}-${normalized.length}`;
}

export function collapseAdjacentNoticeEntries(
  entries: readonly TranscriptEntry[],
): TranscriptEntry[] {
  const out: TranscriptEntry[] = [];
  for (const entry of entries) {
    if (isAutoApproveTraceEntry(entry)) continue;
    const previous = out[out.length - 1];
    if (previous && isSameNoticeEntry(previous, entry)) continue;
    out.push(entry);
  }
  return out;
}

export function nextNoticeKey(text: string, entries: readonly TranscriptEntry[]): string {
  const base = noticeKeyForText(text);
  let occurrence = 1;
  let candidate = base;
  const keys = new Set<string>();
  for (const entry of entries) {
    if (entry.noticeKey) keys.add(entry.noticeKey);
  }
  while (keys.has(candidate)) {
    occurrence += 1;
    candidate = `${base}#${occurrence}`;
  }
  return candidate;
}

export interface NormalizedSessionRecord {
  record: SessionRecord;
  changed: boolean;
}

function hasValidAnchors(record: SessionRecord): record is SessionRecord & { noticeAnchors: number[] } {
  return (
    Array.isArray(record.noticeAnchors) &&
    Array.isArray(record.notices) &&
    record.noticeAnchors.length === record.notices.length
  );
}

export function normalizeSessionRecord(record: SessionRecord): NormalizedSessionRecord {
  let changed = false;
  let messages = record.messages;
  const normalizedMessages: SessionRecord['messages'] = [];
  for (const message of messages) {
    const previous = normalizedMessages[normalizedMessages.length - 1];
    if (
      previous &&
      previous.role === 'system' &&
      message.role === 'system' &&
      sameNoticeText(previous.content, message.content)
    ) {
      changed = true;
      continue;
    }
    normalizedMessages.push(message);
  }
  if (normalizedMessages.length !== messages.length) {
    messages = normalizedMessages;
  }

  const notices = record.notices;
  let nextNotices = notices;
  let nextAnchors = record.noticeAnchors;
  if (notices && notices.length > 0) {
    const validAnchors = hasValidAnchors(record);
    const keptNotices: string[] = [];
    const keptAnchors: number[] = [];
    notices.forEach((notice, index) => {
      const previousNotice = keptNotices[keptNotices.length - 1];
      const previousAnchor = validAnchors ? keptAnchors[keptAnchors.length - 1] : undefined;
      const anchor = validAnchors ? record.noticeAnchors[index]! : undefined;
      if (
        previousNotice !== undefined &&
        sameNoticeText(previousNotice, notice) &&
        (!validAnchors || previousAnchor === anchor)
      ) {
        changed = true;
        return;
      }
      keptNotices.push(notice);
      if (validAnchors) keptAnchors.push(anchor!);
    });
    if (keptNotices.length !== notices.length) {
      nextNotices = keptNotices;
      if (validAnchors) nextAnchors = keptAnchors;
    }
  }

  if (!changed) return { record, changed: false };
  const nextRecord: SessionRecord = {
    ...record,
    messages,
  };
  if (nextNotices === undefined) {
    delete nextRecord.notices;
  } else {
    nextRecord.notices = nextNotices;
  }
  if (nextAnchors === undefined) {
    delete nextRecord.noticeAnchors;
  } else {
    nextRecord.noticeAnchors = nextAnchors;
  }
  return { record: nextRecord, changed: true };
}

export function appendNoticeToRecord(
  record: SessionRecord,
  notice: string,
  options: { lastTranscriptEntry?: TranscriptEntry } = {},
): boolean {
  const lastTranscript = options.lastTranscriptEntry;
  if (lastTranscript && isNoticeKind(lastTranscript.kind)) {
    if (
      sameNoticeText(lastTranscript.text, notice) ||
      (lastTranscript.noticeKey !== undefined &&
        lastTranscript.noticeKey === noticeKeyForText(notice))
    ) {
      return false;
    }
  }
  const notices = record.notices ?? [];
  const lastNotice = notices[notices.length - 1];
  const validAnchors = hasValidAnchors(record);
  if (lastNotice !== undefined && sameNoticeText(lastNotice, notice)) {
    if (!lastTranscript) {
      if (!validAnchors) return false;
      if (record.messages.length <= record.noticeAnchors[record.noticeAnchors.length - 1]!) {
        return false;
      }
    }
  }
  const lastMessage = record.messages[record.messages.length - 1];
  if (
    !lastTranscript &&
    notices.length === 0 &&
    lastMessage?.role === 'system' &&
    sameNoticeText(lastMessage.content, notice)
  ) {
    return false;
  }
  const anchors = validAnchors
    ? [...record.noticeAnchors, record.messages.length]
    : notices.length > 0
      ? [...notices.map(() => Math.max(0, record.messages.length - 1)), record.messages.length]
      : [record.messages.length];
  record.notices = [...notices, notice];
  record.noticeAnchors = anchors;
  return true;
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
 * wins; the latest content for the same identity is kept. Adjacent duplicate
 * system/error notices are also collapsed by normalized text, even when they
 * have no notice key.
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
  return collapseAdjacentNoticeEntries(out);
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


/**
 * Incremental transcript dedupe projection. Reuses a prefix snapshot for
 * streaming tail replacements/appends so per-delta bookkeeping is O(tail)
 * instead of rescanning the full transcript.
 */
export class TranscriptProjection {
  private source: readonly TranscriptEntry[] = [];
  private deduped: TranscriptEntry[] = [];
  private indexByKey = new Map<string, number>();
  private prefixSnapshot: {
    length: number;
    deduped: TranscriptEntry[];
    indexByKey: Map<string, number>;
  } | null = null;

  private static build(entries: readonly TranscriptEntry[]): {
    deduped: TranscriptEntry[];
    indexByKey: Map<string, number>;
  } {
    const out = dedupeTranscriptEntries(entries);
    const indexByKey = new Map<string, number>();
    out.forEach((entry, index) => {
      for (const key of entryIdentityKeys(entry)) indexByKey.set(key, index);
    });
    return { deduped: out, indexByKey };
  }

  private fullSync(entries: readonly TranscriptEntry[]): TranscriptEntry[] {
    const built = TranscriptProjection.build(entries);
    const previous = { length: this.source.length, deduped: this.deduped, indexByKey: this.indexByKey };
    this.source = entries;
    this.deduped = built.deduped;
    this.indexByKey = built.indexByKey;
    this.prefixSnapshot =
      entries.length > 0
        ? TranscriptProjection.snapshotWithPrefix(entries)
        : null;
    void previous;
    return this.deduped;
  }

  private static snapshotWithPrefix(entries: readonly TranscriptEntry[]): {
    length: number;
    deduped: TranscriptEntry[];
    indexByKey: Map<string, number>;
  } {
    const length = entries.length - 1;
    const built = TranscriptProjection.build(entries.slice(0, length));
    return { length, deduped: built.deduped, indexByKey: built.indexByKey };
  }

  private applyTail(
    base: { deduped: TranscriptEntry[]; indexByKey: Map<string, number> },
    entries: readonly TranscriptEntry[],
    start: number,
  ): { deduped: TranscriptEntry[]; indexByKey: Map<string, number> } {
    const out = base.deduped.slice();
    const indexByKey = new Map(base.indexByKey);
    for (let index = start; index < entries.length; index += 1) {
      const entry = entries[index]!;
      if (isAutoApproveTraceEntry(entry)) continue;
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
    // Collapse adjacent duplicate notices at the tail (prefix is already collapsed).
    if (out.length >= 2 && isSameNoticeEntry(out[out.length - 2]!, out[out.length - 1]!)) {
      out.pop();
      indexByKey.clear();
      out.forEach((entry, position) => {
        for (const key of entryIdentityKeys(entry)) indexByKey.set(key, position);
      });
    }
    return { deduped: out, indexByKey };
  }

  sync(entries: readonly TranscriptEntry[]): TranscriptEntry[] {
    if (entries === this.source) return this.deduped;
    if (this.source.length === 0) return this.fullSync(entries);
    const max = Math.min(this.source.length, entries.length);
    let lo = 0;
    let hi = max;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.source[mid - 1] === entries[mid - 1]) lo = mid;
      else hi = mid - 1;
    }
    const prefix = lo;
    let base: { length: number; deduped: TranscriptEntry[]; indexByKey: Map<string, number> } | null = null;
    if (prefix === this.source.length) {
      base = { length: prefix, deduped: this.deduped, indexByKey: this.indexByKey };
    } else if (this.prefixSnapshot && this.prefixSnapshot.length === prefix) {
      base = this.prefixSnapshot;
    } else if (prefix === entries.length) {
      // Truncation: fall back to full rebuild but reuse cached snapshot if possible.
      return this.fullSync(entries);
    }
    if (!base) {
      const built = TranscriptProjection.build(entries);
      const previous = { length: this.source.length, deduped: this.deduped, indexByKey: this.indexByKey };
      this.source = entries;
      this.deduped = built.deduped;
      this.indexByKey = built.indexByKey;
      this.prefixSnapshot = TranscriptProjection.snapshotWithPrefix(entries);
      void previous;
      return this.deduped;
    }
    if (base.length === this.source.length) {
      // Preserve current full state as the prefix snapshot for the next streaming tail update.
      this.prefixSnapshot = {
        length: this.source.length,
        deduped: this.deduped,
        indexByKey: this.indexByKey,
      };
    }
    const applied = this.applyTail(base, entries, prefix);
    this.source = entries;
    this.deduped = applied.deduped;
    this.indexByKey = applied.indexByKey;
    return this.deduped;
  }
}
