/** Pure queued-message state machine for typing while a turn is running. */

import { layoutText } from './textLayout.js';
import { displayWidth } from './width.js';

export interface QueueState {
  readonly items: readonly string[];
}

export function createQueue(initial: readonly string[] = []): QueueState {
  return { items: initial.map((item) => item.trim()).filter((item) => item.length > 0) };
}

export function enqueue(state: QueueState, text: string): QueueState {
  const message = text.trim();
  if (message === '') return state;
  return { items: [...state.items, message] };
}

export interface DequeueResult {
  queue: QueueState;
  next: string | null;
}

export function dequeue(state: QueueState): DequeueResult {
  if (state.items.length === 0) return { queue: state, next: null };
  const [first, ...rest] = state.items;
  return { queue: { items: rest }, next: first ?? null };
}

export function peekQueue(state: QueueState): string | null {
  return state.items[0] ?? null;
}

export function queueLength(state: QueueState): number {
  return state.items.length;
}

export function clearQueue(_state: QueueState): QueueState {
  return { items: [] };
}

/**
 * Interrupt semantics: caller interrupts the active turn; the first queued
 * message is handed back for submission when the controller becomes idle.
 */
export function interruptAndTakeFirst(state: QueueState): DequeueResult {
  return dequeue(state);
}

export interface QueuePreviewLine {
  kind: 'header' | 'item' | 'hint' | 'overflow';
  text: string;
}

export const MAX_QUEUE_PREVIEW_LINES_PER_ITEM = 3;

/**
 * Codex-style queued follow-up preview:
 *   • Queued follow-up inputs
 *     ↳ message
 *       ⇧← edit last queued message
 */
export function queuePreviewLines(
  items: readonly string[],
  width: number,
  theme: { ascii: boolean; glyphs: { bullet: string; queueItem: string; editQueued: string; ellipsis: string } },
): QueuePreviewLine[] {
  if (items.length === 0) return [];
  const lines: QueuePreviewLine[] = [
    { kind: 'header', text: `${theme.glyphs.bullet} Queued follow-up inputs (held)` },
  ];
  const safeWidth = Math.max(8, Math.floor(width));
  const firstPrefix = `  ${theme.glyphs.queueItem} queued: `;
  const restPrefix = '    ';
  for (const item of items) {
    const wrapped: string[] = [];
    for (const rawLine of item.split('\n')) {
      const prefix = wrapped.length === 0 ? firstPrefix : restPrefix;
      const laid = layoutText(`${prefix}${rawLine}`, safeWidth, {
        continuationIndent: displayWidth(restPrefix),
      });
      for (const visualLine of laid.lines) {
        wrapped.push(visualLine.map((grapheme) => grapheme.text).join(''));
      }
    }
    const shown = wrapped.slice(0, MAX_QUEUE_PREVIEW_LINES_PER_ITEM);
    shown.forEach((line) => {
      lines.push({ kind: 'item', text: line });
    });
    if (wrapped.length > shown.length) {
      lines.push({ kind: 'overflow', text: `${restPrefix}${theme.glyphs.ellipsis}` });
    }
  }
  lines.push({ kind: 'hint', text: `    ${theme.glyphs.editQueued} edit last queued message` });
  return lines;
}


/** Transient indicator for messages delivered into the running turn (steering). */
export function steeringPreviewLines(
  items: readonly string[],
  theme: { glyphs: { queueItem: string } },
): QueuePreviewLine[] {
  if (items.length === 0) return [];
  const suffix = items.length > 1 ? ` (${items.length} messages)` : '';
  return [{ kind: 'header', text: `${theme.glyphs.queueItem} steering…${suffix}` }];
}

export interface PopLastResult {
  queue: QueueState;
  text: string | null;
}

/** Pop the newest queued message for editing (Codex Shift+Left / Alt+Up). */
export function popLastQueue(state: QueueState): PopLastResult {
  if (state.items.length === 0) return { queue: state, text: null };
  const last = state.items[state.items.length - 1]!;
  return { queue: { items: state.items.slice(0, -1) }, text: last };
}
