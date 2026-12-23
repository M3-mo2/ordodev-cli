/** Activity/status/footer formatting with Codex-style Working line and elapsed time. */

import type { AgentState } from '../core/types.js';
import { displayWidth, truncateDisplay, truncateMiddleDisplay } from './width.js';

export function spinnerFrame(tick: number, ascii = false): string {
  const frames = ascii ? ['*', '-'] : ['•', '◦'];
  const index = ((Math.floor(tick) % frames.length) + frames.length) % frames.length;
  return frames[index]!;
}

/** Codex's activity indicator blinks between a solid and dim bullet every 600ms. */
export function activityIndicator(elapsedMs: number, ascii = false): string {
  const blink = Math.floor(Math.max(0, elapsedMs) / 600) % 2 === 0;
  if (ascii) return blink ? '*' : '-';
  return blink ? '•' : '◦';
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
  if (seconds < 3600) {
    const minutes = Math.floor(seconds / 60);
    const rest = seconds % 60;
    return `${minutes}m ${String(rest).padStart(2, '0')}s`;
  }
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return `${hours}h ${String(minutes).padStart(2, '0')}m ${String(rest).padStart(2, '0')}s`;
}

export interface ActivityOptions {
  startedAt: number | null;
  now: number;
  tick?: number;
  ascii?: boolean;
  ctrlCArmed?: boolean;
  label?: string;
}

export function formatActivityLine(
  state: Pick<AgentState, 'status'>,
  options: ActivityOptions,
): string {
  const sep = options.ascii ? ' | ' : ' • ';
  if (state.status === 'streaming' || state.status === 'awaiting_approval') {
    const elapsedMs = options.startedAt === null ? 0 : Math.max(0, options.now - options.startedAt);
    const indicator = activityIndicator(elapsedMs, options.ascii);
    const label =
      options.label ??
      (state.status === 'awaiting_approval' ? 'Waiting for approval' : 'Working');
    return `${indicator} ${label} (${formatElapsed(elapsedMs)}${sep}esc to interrupt)`;
  }
  if (state.status === 'error') {
    return options.ascii ? 'x Error' : '✘ Error';
  }
  if (options.ctrlCArmed) {
    return 'Ctrl+C again to quit';
  }
  return '';
}

export const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000;

export function formatUsageSummary(
  state: Pick<AgentState, 'promptTokens' | 'completionTokens'>,
  contextWindowTokens: number = DEFAULT_CONTEXT_WINDOW_TOKENS,
  ascii = false,
): string {
  const total = Math.max(0, state.promptTokens) + Math.max(0, state.completionTokens);
  const safeLimit = Math.max(1, contextWindowTokens);
  const percent = Math.max(0, Math.min(100, Math.round((total / safeLimit) * 100)));
  const separators = ascii ? ' | ' : ' · ';
  return `${formatTokenCount(total)} tok${separators}${percent}% ctx`;
}

export function formatContextLeft(
  state: Pick<AgentState, 'promptTokens' | 'completionTokens'>,
  contextWindowTokens: number = DEFAULT_CONTEXT_WINDOW_TOKENS,
): string {
  const total = Math.max(0, state.promptTokens) + Math.max(0, state.completionTokens);
  const safeLimit = Math.max(1, contextWindowTokens);
  const used = Math.max(0, Math.min(100, Math.round((total / safeLimit) * 100)));
  return `${100 - used}% context left`;
}

export function formatBalance(balanceCents: number | null, ascii = false): string {
  if (balanceCents === null || !Number.isFinite(balanceCents)) return ascii ? 'balance -' : 'balance —';
  return `$${(balanceCents / 100).toFixed(2)}`;
}

export function shortenCwd(cwd: string, maxWidth = 28): string {
  if (!cwd) return '.';
  const trimmed = cwd.replace(/[\\/]+$/u, '') || cwd;
  const separator = trimmed.includes('\\') ? '\\' : '/';
  const parts = trimmed.split(/[\\/]+/u).filter((part) => part.length > 0);
  let shortened: string;
  if (parts.length <= 2) {
    shortened = trimmed;
  } else {
    shortened = `…${separator}${parts.slice(-2).join(separator)}`;
  }
  if (maxWidth <= 0) return '';
  return displayWidth(shortened) <= maxWidth ? shortened : truncateMiddleDisplay(shortened, maxWidth);
}

export function formatStatusMeta(
  state: Pick<AgentState, 'model' | 'cwd' | 'balanceCents' | 'promptTokens' | 'completionTokens'>,
  options: { width?: number; ascii?: boolean } = {},
): string {
  const model = state.model || 'auto';
  const ascii = options.ascii === true;
  let cwd = shortenCwd(state.cwd, Math.max(10, Math.min(28, Math.floor((options.width ?? 80) * 0.3))));
  if (ascii) cwd = cwd.replace(/…/g, '...');
  const usage = formatUsageSummary(state, DEFAULT_CONTEXT_WINDOW_TOKENS, ascii);
  const balance = formatBalance(state.balanceCents, ascii);
  const separator = ascii ? ' | ' : ' · ';
  return `${model}${separator}${cwd}${separator}${usage}${separator}${balance}`;
}

export function formatStatusLine(
  state: Pick<AgentState, 'status' | 'promptTokens' | 'completionTokens' | 'model' | 'cwd' | 'balanceCents'>,
  options: ActivityOptions & { width?: number },
): string {
  const activity = formatActivityLine(state, options);
  const meta = formatStatusMeta(state, { width: options.width, ascii: options.ascii });
  const combined = activity ? `${activity} · ${meta}` : meta;
  return options.width ? truncateDisplay(combined, options.width) : combined;
}
