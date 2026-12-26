/** Shared contracts between the CLI command dispatcher and presentation UIs. */

import type { ContextReport, SessionRecord, SessionSummary } from '../../core/types.js';

export interface SlashInvocation {
  name: string;
  args: string[];
  argText: string;
  raw: string;
}

export type CommandEffect =
  | { type: 'quit' }
  | { type: 'new' }
  | { type: 'clear' }
  | { type: 'confirm-logout' }
  | { type: 'show-sessions'; sessions: SessionSummary[] }
  | { type: 'resume'; record: SessionRecord }
  | { type: 'attach'; sessionId: string }
  | { type: 'auto-approve'; enabled: boolean };

export interface CommandResult {
  lines: string[];
  error?: boolean;
  effect?: CommandEffect;
  context?: ContextReport;
  contextAll?: boolean;
}

/** Executes slash commands; implemented by the CLI and fakeable in tests. */
export interface CommandDispatcher {
  dispatch(invocation: SlashInvocation): Promise<CommandResult>;
}
