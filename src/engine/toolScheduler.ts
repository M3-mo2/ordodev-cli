/** Deterministic grouping and per-path locking for parallel tool execution. */

import { normalize, win32 as win32Path } from 'node:path';
import type { Permission, ToolCall } from '../core/types.js';

export interface ScheduledToolCall {
  index: number;
  call: ToolCall;
  permission: Permission | undefined;
  pathKey?: string | null;
}

export interface ToolCallGroup {
  exclusive: boolean;
  calls: ScheduledToolCall[];
}

export const PATH_LOCK_TOOLS = new Set(['read_file', 'write_file', 'edit_file']);

export function isExclusiveToolCall(call: ToolCall, permission: Permission | undefined): boolean {
  return permission === 'exec' || call.name === 'run_command';
}

/**
 * Deterministic grouping rules:
 * - Each `run_command` (exec) is its own exclusive singleton group and acts as a barrier.
 * - Consecutive non-exec calls form one concurrent group (ordered by original call index).
 * - Groups run in call order; within a concurrent group, per-path locks serialise overlapping
 *   paths in original call order while distinct paths overlap.
 */
export function partitionToolGroups(scheduled: readonly ScheduledToolCall[]): ToolCallGroup[] {
  const groups: ToolCallGroup[] = [];
  let current: ToolCallGroup | null = null;
  for (const item of scheduled) {
    if (isExclusiveToolCall(item.call, item.permission)) {
      groups.push({ exclusive: true, calls: [item] });
      current = null;
      continue;
    }
    if (!current) {
      current = { exclusive: false, calls: [] };
      groups.push(current);
    }
    current.calls.push(item);
  }
  return groups;
}

export function callPathArgument(call: ToolCall): string | null {
  let value: unknown = call.arguments;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  return typeof record.path === 'string' && record.path.trim() !== '' ? record.path : null;
}

export function normalizeSchedulerPath(
  cwd: string,
  rawPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === 'win32') {
    const absolute =
      /^[A-Za-z]:[\\/]/.test(rawPath) || rawPath.startsWith('\\\\')
        ? rawPath
        : win32Path.resolve(cwd, rawPath);
    return win32Path.normalize(absolute).toLowerCase();
  }
  const absolute = rawPath.startsWith('/') ? rawPath : `${cwd.replace(/\/+$/, '')}/${rawPath}`;
  return normalize(absolute);
}

export class PathLock {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(key: string | null | undefined, fn: () => Promise<T>): Promise<T> {
    if (!key) return fn();
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.tails.set(key, current);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.tails.get(key) === current) this.tails.delete(key);
    }
  }
}

export type RaceOutcome<T> =
  | { status: 'done'; value: T }
  | { status: 'aborted' }
  | { status: 'error'; error: unknown };

export function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<RaceOutcome<T>> {
  if (!signal) {
    return promise.then(
      (value) => ({ status: 'done' as const, value }),
      (error: unknown) => ({ status: 'error' as const, error }),
    );
  }
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.resolve({ status: 'aborted' });
  }
  return new Promise<RaceOutcome<T>>((resolve) => {
    let settled = false;
    const cleanup = (): void => {
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      promise.catch(() => undefined);
      resolve({ status: 'aborted' });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ status: 'done', value });
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ status: 'error', error });
      },
    );
  });
}

export function waitForAbort(signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise<void>(() => undefined);
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}
