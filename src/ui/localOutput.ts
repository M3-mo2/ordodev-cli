/** Transient local-command output slot shared by the OpenTUI real app. */

import type { TranscriptEntry } from '../core/types.js';

export type LocalOutputEvent =
  | { type: 'command'; entry: TranscriptEntry }
  | { type: 'submit' }
  | { type: 'stream-start' }
  | { type: 'reset' };

/**
 * Local command output lives in one replaceable slot.
 * - A new local command replaces the previous command result.
 * - Sending a message to the AI (`submit`), starting a stream (`stream-start`),
 *   or resetting/clearing/new-session (`reset`) clears the slot.
 */
export function reduceLocalOutput(
  _current: TranscriptEntry | null,
  event: LocalOutputEvent,
): TranscriptEntry | null {
  switch (event.type) {
    case 'command':
      return event.entry;
    case 'submit':
    case 'stream-start':
    case 'reset':
      return null;
  }
}
