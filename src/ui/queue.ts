/** Pure queued-message state machine for typing while a turn is running. */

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
