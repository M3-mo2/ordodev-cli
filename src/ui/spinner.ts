/** Spinner / activity-line formatting with elapsed time and token counters. */

import type { AgentState } from '../core/types.js';

export function spinnerFrame(tick: number, ascii = false): string {
  const frames = ascii ? ['|', '/', '-', '\\'] : ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
  const index = ((Math.floor(tick) % frames.length) + frames.length) % frames.length;
  return frames[index]!;
}

export function formatTokenCount(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0';
  if (value < 1000) return String(Math.floor(value));
  if (value < 1_000_000) {
    const thousands = value / 1000;
    return `${thousands >= 100 ? Math.round(thousands) : thousands.toFixed(1).replace(/\.0$/, '')}k`;
  }
  const millions = value / 1_000_000;
  return `${millions.toFixed(1).replace(/\.0$/, '')}m`;
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}m ${String(rest).padStart(2, '0')}s`;
}

export interface ActivityOptions {
  startedAt: number | null;
  now: number;
  tick: number;
  ascii?: boolean;
  ctrlCArmed?: boolean;
}

export function formatActivityLine(
  state: Pick<AgentState, 'status' | 'promptTokens' | 'completionTokens'>,
  options: ActivityOptions,
): string {
  if (state.status === 'streaming') {
    const elapsedMs = options.startedAt === null ? 0 : options.now - options.startedAt;
    const frame = spinnerFrame(options.tick, options.ascii);
    const prompt = formatTokenCount(state.promptTokens);
    const completion = formatTokenCount(state.completionTokens);
    return `${frame} Thinking… (${formatElapsed(elapsedMs)} · ↑ ${prompt} ↓ ${completion})`;
  }
  if (state.status === 'awaiting_approval') {
    return 'Waiting for approval…';
  }
  if (options.ctrlCArmed) {
    return 'Press Ctrl+C again to quit';
  }
  return `Ready · ↑ ${formatTokenCount(state.promptTokens)} ↓ ${formatTokenCount(state.completionTokens)}`;
}
