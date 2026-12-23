/** Per-session input history persisted in ~/.ordodev/history.json (not secret). */

import type { FileSystem } from '../core/types.js';

export interface HistoryStore {
  load(sessionId: string): Promise<string[]>;
  append(sessionId: string, text: string): Promise<void>;
}

export interface HistoryFile {
  version: 1;
  sessions: Record<string, string[]>;
}

export const DEFAULT_HISTORY_LIMIT = 200;
export const DEFAULT_SESSION_LIMIT = 50;

export function emptyHistoryFile(): HistoryFile {
  return { version: 1, sessions: {} };
}

export function sanitizeHistoryFile(value: unknown): HistoryFile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return emptyHistoryFile();
  const raw = value as { sessions?: unknown };
  const sessions: Record<string, string[]> = {};
  if (raw.sessions && typeof raw.sessions === 'object' && !Array.isArray(raw.sessions)) {
    for (const [id, entries] of Object.entries(raw.sessions as Record<string, unknown>)) {
      if (!Array.isArray(entries)) continue;
      const clean = entries.filter((entry): entry is string => typeof entry === 'string' && entry !== '');
      if (clean.length > 0) sessions[id] = clean;
    }
  }
  return { version: 1, sessions };
}

export function pushHistoryEntry(
  entries: readonly string[],
  text: string,
  limit = DEFAULT_HISTORY_LIMIT,
): string[] {
  const clean = text.replace(/\r\n?/g, '\n');
  if (clean.trim() === '') return [...entries];
  const next = entries.filter((entry) => entry !== clean);
  next.push(clean);
  return next.length > limit ? next.slice(next.length - limit) : next;
}

export function createMemoryHistoryStore(initial: Record<string, string[]> = {}): HistoryStore {
  const sessions = new Map<string, string[]>(
    Object.entries(initial).map(([id, entries]) => [id, [...entries]]),
  );
  return {
    async load(sessionId) {
      return [...(sessions.get(sessionId) ?? [])];
    },
    async append(sessionId, text) {
      const current = sessions.get(sessionId) ?? [];
      sessions.set(sessionId, pushHistoryEntry(current, text));
    },
  };
}

export interface FileHistoryStoreOptions {
  file: string;
  fs: FileSystem;
  maxPerSession?: number;
  maxSessions?: number;
}

export function createFileHistoryStore(options: FileHistoryStoreOptions): HistoryStore {
  const maxPerSession = options.maxPerSession ?? DEFAULT_HISTORY_LIMIT;
  const maxSessions = options.maxSessions ?? DEFAULT_SESSION_LIMIT;
  let queue: Promise<void> = Promise.resolve();

  async function read(): Promise<HistoryFile> {
    try {
      const buffer = await options.fs.readFile(options.file);
      return sanitizeHistoryFile(JSON.parse(buffer.toString('utf8')));
    } catch {
      return emptyHistoryFile();
    }
  }

  async function write(data: HistoryFile): Promise<void> {
    await options.fs.writeFile(options.file, `${JSON.stringify(data, null, 2)}\n`);
  }

  return {
    async load(sessionId) {
      await queue;
      const data = await read();
      return [...(data.sessions[sessionId] ?? [])];
    },
    append(sessionId, text) {
      const task = queue.then(async () => {
        const data = await read();
        const updated = pushHistoryEntry(
          data.sessions[sessionId] ?? [],
          text,
          maxPerSession,
        );
        delete data.sessions[sessionId];
        data.sessions[sessionId] = updated;
        const ids = Object.keys(data.sessions);
        while (ids.length > maxSessions) {
          const oldest = ids.shift();
          if (oldest !== undefined) delete data.sessions[oldest];
        }
        await write(data);
      });
      queue = task.catch(() => undefined);
      return task;
    },
  };
}
