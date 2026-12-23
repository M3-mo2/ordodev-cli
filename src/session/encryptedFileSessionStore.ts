/**
 * AES-256-GCM encrypted session store.
 * File format: magic "ODVS" (4) | version 1 (1) | reserved 0 (1) | nonce (12) | ciphertext | tag (16).
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { resolveCredits, roundCredits } from '../core/credits.js';
import { SessionStoreError } from '../core/errors.js';
import type { SessionKeyProvider, SessionStore } from '../core/interfaces.js';
import type { FileSystem, SessionRecord, SessionSummary } from '../core/types.js';
import { normalizeSessionRecord as normalizeTranscriptRecord } from '../core/transcript.js';
import type { NormalizedSessionRecord } from '../core/transcript.js';
import { traceEnd, traceStart } from '../system/perfTrace.js';

const MAGIC = Buffer.from('ODVS', 'ascii');
const VERSION = 1;
const HEADER_LENGTH = 6;
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const AAD = Buffer.concat([MAGIC, Buffer.from([VERSION, 0])]);
const FILE_SUFFIX = '.enc';

export class EncryptedFileSessionStore implements SessionStore {
  constructor(
    private readonly options: {
      sessionsDir: string;
      fs: FileSystem;
      keyProvider: SessionKeyProvider;
    },
  ) {}

  async list(): Promise<SessionSummary[]> {
    const trace = traceStart();
    const records = await this.listRecords();
    const summaries: SessionSummary[] = records.map((record) => ({
      id: record.id,
      title: record.title,
      updatedAt: record.updatedAt,
      messageCount: record.messages.length,
      balanceCredits: record.balanceCredits ?? null,
      costCredits: record.usage.costCredits,
    }));
    summaries.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
    traceEnd(trace, 'session.list', { sessions: summaries.length });
    return summaries;
  }

  async listRecords(): Promise<SessionRecord[]> {
    if (!(await this.options.fs.access(this.options.sessionsDir))) return [];
    const entries = await this.options.fs.readDir(this.options.sessionsDir);
    const records: SessionRecord[] = [];
    for (const entry of entries) {
      if (!entry.isFile || !entry.name.endsWith(FILE_SUFFIX)) continue;
      const id = entry.name.slice(0, -FILE_SUFFIX.length);
      const record = await this.load(id);
      if (!record) continue;
      records.push(record);
    }
    return records;
  }

  async load(id: string): Promise<SessionRecord | null> {
    if (!isSafeId(id)) throw new SessionStoreError(`Invalid session id: ${JSON.stringify(id)}`);
    const path = this.filePath(id);
    if (!(await this.options.fs.access(path))) return null;
    const key = await this.options.keyProvider.getOrCreateDataKey();
    const raw = await this.options.fs.readFile(path);
    const trace = traceStart();
    const plaintext = decrypt(raw, key, path);
    let parsed: unknown;
    try {
      parsed = JSON.parse(plaintext.toString('utf8'));
    } catch (error) {
      throw new SessionStoreError(`Session file ${path} contains invalid JSON.`, { cause: error });
    }
    if (!isSessionRecord(parsed)) {
      throw new SessionStoreError(`Session file ${path} has an unexpected structure.`);
    }
    const normalized = normalizeSessionRecord(parsed);
    const record = normalized.record;
    if (normalized.changed) {
      try {
        await this.save(record);
      } catch {}
    }
    traceEnd(trace, 'session.load.decryptParse', {
      ids: id.length,
      bytes: raw.length,
      messages: record.messages.length,
    });
    return record;
  }

  async save(record: SessionRecord): Promise<void> {
    if (!isSafeId(record.id)) throw new SessionStoreError(`Invalid session id: ${JSON.stringify(record.id)}`);
    // Save only migrates the credits shape; notice dedupe is a load-time heal
    // (a raw record written as-is keeps its payload until it is read back).
    const normalized = normalizeSessionCredits(record).record;
    const key = await this.options.keyProvider.getOrCreateDataKey();
    const dir = this.options.sessionsDir;
    await this.options.fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const trace = traceStart();
    const encrypted = encrypt(Buffer.from(JSON.stringify(normalized), 'utf8'), key);
    traceEnd(trace, 'session.save.serializeEncrypt', {
      messages: normalized.messages.length,
      bytes: encrypted.length,
    });
    const target = this.filePath(normalized.id);
    const temp = `${target}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await this.options.fs.writeFile(temp, encrypted, { mode: 0o600 });
    await this.options.fs.rename(temp, target);
  }

  async delete(id: string): Promise<void> {
    if (!isSafeId(id)) throw new SessionStoreError(`Invalid session id: ${JSON.stringify(id)}`);
    const path = this.filePath(id);
    if (!(await this.options.fs.access(path))) return;
    await this.options.fs.unlink(path);
  }

  private filePath(id: string): string {
    return joinPath(this.options.sessionsDir, `${id}${FILE_SUFFIX}`);
  }
}

function encrypt(plaintext: Buffer, key: Buffer): Buffer {
  const nonce = randomBytes(NONCE_LENGTH);
  const header = Buffer.concat([MAGIC, Buffer.from([VERSION, 0])]);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([header, nonce, ciphertext, tag]);
}

function decrypt(raw: Buffer, key: Buffer, path: string): Buffer {
  const minimum = HEADER_LENGTH + NONCE_LENGTH + TAG_LENGTH;
  if (raw.length < minimum) {
    throw new SessionStoreError(`Session file ${path} is corrupt (too short).`);
  }
  if (!raw.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new SessionStoreError(`Session file ${path} is not an OrdoDev session file.`);
  }
  const version = raw[4];
  if (version !== VERSION) {
    throw new SessionStoreError(`Session file ${path} uses unsupported version ${version ?? 'unknown'}.`);
  }
  const nonce = raw.subarray(HEADER_LENGTH, HEADER_LENGTH + NONCE_LENGTH);
  const ciphertext = raw.subarray(HEADER_LENGTH + NONCE_LENGTH, raw.length - TAG_LENGTH);
  const tag = raw.subarray(raw.length - TAG_LENGTH);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch (error) {
    throw new SessionStoreError(
      `Session file ${path} is corrupt or was encrypted with a different key (decryption failed).`,
      { cause: error },
    );
  }
}

function isSafeId(id: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}$/.test(id);
}

function joinPath(dir: string, name: string): string {
  if (dir.endsWith('/')) return `${dir}${name}`;
  return `${dir}/${name}`;
}

function isSessionRecord(value: unknown): value is SessionRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'string' &&
    typeof record.cwd === 'string' &&
    typeof record.title === 'string' &&
    typeof record.createdAt === 'string' &&
    typeof record.updatedAt === 'string' &&
    Array.isArray(record.messages) &&
    record.usage !== null &&
    typeof record.usage === 'object'
  );
}

interface LegacySessionRecordShape {
  id: string;
  cwd: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: SessionRecord['messages'];
  usage: SessionRecord['usage'] & { costCents?: number; cost_credits?: number };
  lastPromptTokens?: number;
  lastCompletionTokens?: number;
  contextWindow?: number | null;
  balanceCredits?: number | null;
  balanceCents?: number | null;
  notices?: string[];
}

/** Normalize a stored record to decimal credits (6dp), reading legacy cents records by
 * converting cents / 3 and dropping the old cents fields from the canonical shape. */
function normalizeSessionCredits(input: SessionRecord | LegacySessionRecordShape): { record: SessionRecord; changed: boolean } {
  const raw = input as LegacySessionRecordShape;
  const rawUsage = (raw.usage ?? {}) as LegacySessionRecordShape['usage'] & Record<string, unknown>;
  // Only mark a record changed when a legacy field is actually present (or a
  // value had to be rounded) — an unconditional `changed` makes every load
  // rewrite the file, and a stale snapshot can then clobber a newer save.
  const hasOwn = (obj: object, key: string): boolean =>
    Object.prototype.hasOwnProperty.call(obj, key);
  const legacyPresent =
    hasOwn(rawUsage, 'costCents') || hasOwn(rawUsage, 'cost_cents') || hasOwn(raw, 'balanceCents');
  const costCredits =
    resolveCredits(rawUsage.costCredits ?? rawUsage.cost_credits, rawUsage.costCents ?? rawUsage.cost_cents) ?? 0;
  const roundingChanged =
    (typeof rawUsage.costCredits === 'number' && rawUsage.costCredits !== roundCredits(costCredits)) ||
    (typeof raw.balanceCredits === 'number' && raw.balanceCredits !== roundCredits(raw.balanceCredits));
  const changed = legacyPresent || roundingChanged;
  const rawBalanceCredits =
    raw.balanceCredits !== undefined
      ? raw.balanceCredits
      : (rawUsage as Record<string, unknown>).balanceCredits;
  let balanceCredits: number | null | undefined;
  if (rawBalanceCredits === null) {
    balanceCredits = null;
  } else {
    const resolved = resolveCredits(rawBalanceCredits, raw.balanceCents);
    balanceCredits = resolved === undefined ? undefined : roundCredits(resolved);
  }
  const {
    balanceCents: _balanceCents,
    usage: _usage,
    ...rest
  } = raw as LegacySessionRecordShape & { balanceCents?: unknown };
  return {
    changed,
    record: {
      ...rest,
      usage: {
        promptTokens: typeof rawUsage.promptTokens === 'number' ? rawUsage.promptTokens : 0,
        completionTokens: typeof rawUsage.completionTokens === 'number' ? rawUsage.completionTokens : 0,
        costCredits: roundCredits(costCredits),
      },
      ...(balanceCredits === undefined ? {} : { balanceCredits }),
    } as SessionRecord,
  };
}

/** Session-record normalization used on load/save: credits migration + notice dedupe. */
export function normalizeSessionRecord(input: SessionRecord | LegacySessionRecordShape): NormalizedSessionRecord {
  const credits = normalizeSessionCredits(input);
  const notices = normalizeTranscriptRecord(credits.record);
  return { record: notices.record, changed: credits.changed || notices.changed };
}
