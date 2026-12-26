/** Activity/status/footer formatting with Codex-style Working line and elapsed time. */

import { formatBalanceCredits, formatCostCredits, formatCredits } from '../core/credits.js';
import { displayModel } from '../core/modelLabel.js';
import type { AgentState } from '../core/types.js';
import { reorderText } from './textLayout.js';
import { displayWidth, truncateDisplay, truncateMiddleDisplay } from './width.js';

export const SPINNER_FRAME_MS = 100;
export const CLAUDE_SPINNER_FRAMES = ['✻', '✽', '✶', '✢', '·'] as const;
const ASCII_SPINNER_FRAMES = ['|', '/', '-', '\\'] as const;
const ASCII_THINKING_FRAMES = ['*', '+', 'x', '+'] as const;

export function activityFrame(tick: number, ascii = false, thinking = false): string {
  const frames: readonly string[] = ascii
    ? thinking
      ? ASCII_THINKING_FRAMES
      : ASCII_SPINNER_FRAMES
    : CLAUDE_SPINNER_FRAMES;
  const index = ((Math.floor(tick) % frames.length) + frames.length) % frames.length;
  return frames[index]!;
}

export function spinnerFrame(tick: number, ascii = false): string {
  return activityFrame(tick, ascii);
}

export function animatedEllipsis(tick: number, ascii = false): string {
  const frames = ascii ? ['', '.', '..', '...'] : ['', '.', '..', '…'];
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
  return `${millions.toFixed(1).replace(/\.0$/, '')}M`;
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
  model?: string;
  interruptHint?: string;
}

export function formatActivityLine(
  state: Pick<AgentState, 'status'> &
    Partial<Pick<AgentState, 'promptTokens' | 'completionTokens' | 'lastPromptTokens' | 'lastCompletionTokens'>>,
  options: ActivityOptions,
): string {
  const sep = options.ascii ? ' | ' : ' · ';
  const modelSuffix = options.model !== undefined ? `${sep}${displayModel(options.model)}` : '';
  if (state.status === 'streaming' || state.status === 'awaiting_approval') {
    const elapsedMs = options.startedAt === null ? 0 : Math.max(0, options.now - options.startedAt);
    const tick = options.tick ?? Math.floor(elapsedMs / 250);
    const label =
      options.label ??
      (state.status === 'awaiting_approval' ? 'Waiting for approval' : 'Working');
    const thinking = label.toLowerCase().startsWith('thinking');
    const indicator = activityFrame(tick, options.ascii, thinking);
    const ellipsis = options.ascii ? '...' : '…';
    const interruptHint = options.interruptHint ?? 'esc to interrupt';
    const promptPart =
      typeof state.lastPromptTokens === 'number' ? state.lastPromptTokens : state.promptTokens ?? 0;
    const completionPart =
      typeof state.lastCompletionTokens === 'number'
        ? state.lastCompletionTokens
        : state.completionTokens ?? 0;
    const tokens = Math.max(0, promptPart) + Math.max(0, completionPart);
    const tokenPart = tokens > 0 ? `${sep}${options.ascii ? '^' : '↑'}${formatTokenCount(tokens)}` : '';
    return `${indicator} ${label}${ellipsis} (${formatElapsed(elapsedMs)}${tokenPart}${sep}${interruptHint})${modelSuffix}`;
  }
  if (state.status === 'error') {
    return `${options.ascii ? 'x Error' : '✘ Error'}${modelSuffix}`;
  }
  if (options.ctrlCArmed) {
    return 'Ctrl+C again to quit';
  }
  return '';
}

type ContextState = Partial<
  Pick<
    AgentState,
    'promptTokens' | 'completionTokens' | 'lastPromptTokens' | 'lastCompletionTokens' | 'contextWindow'
  >
>;

export const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000;

/** Context size actually sent on the most recent /chat request. */
export function contextTokens(state: ContextState): number {
  if (typeof state.lastPromptTokens === 'number' && Number.isFinite(state.lastPromptTokens)) {
    return Math.max(0, state.lastPromptTokens);
  }
  return Math.max(0, state.promptTokens ?? 0);
}

export function contextWindowFor(
  state: ContextState,
  explicitWindow?: number,
): number | null {
  if ('contextWindow' in state) {
    const fromState = state.contextWindow;
    if (typeof fromState === 'number' && Number.isFinite(fromState) && fromState > 0) return fromState;
    return null;
  }
  if (typeof explicitWindow === 'number' && Number.isFinite(explicitWindow) && explicitWindow > 0) {
    return explicitWindow;
  }
  return null;
}

export function contextPercentUsed(state: ContextState, contextWindowTokens?: number): number | null {
  const window = contextWindowFor(state, contextWindowTokens);
  if (window === null) return null;
  const tokens = contextTokens(state);
  const ratio = Math.max(0, Math.min(1, tokens / window));
  return Math.round(ratio * 100);
}

export function formatContextBar(
  state: ContextState,
  contextWindowTokens?: number,
  options: { segments?: number; ascii?: boolean } = {},
): string {
  const percent = contextPercentUsed(state, contextWindowTokens);
  if (percent === null) return '';
  const segments = Math.max(2, Math.floor(options.segments ?? 4));
  let filled = Math.round((percent / 100) * segments);
  if (percent > 0 && filled === 0) filled = 1;
  filled = Math.max(0, Math.min(segments, filled));
  const full = options.ascii ? '#' : '▰';
  const empty = options.ascii ? '-' : '▱';
  const left = options.ascii ? '[' : '';
  const right = options.ascii ? ']' : '';
  return `${left}${full.repeat(filled)}${empty.repeat(segments - filled)}${right}`;
}

export function formatUsageSummary(
  state: ContextState,
  contextWindowTokens?: number,
  ascii = false,
): string {
  const tokens = contextTokens(state);
  const window = contextWindowFor(state, contextWindowTokens);
  const separators = ascii ? ' | ' : ' · ';
  if (window === null) return `${formatTokenCount(tokens)} tok`;
  const percent = contextPercentUsed(state, window) ?? 0;
  return `${formatTokenCount(tokens)} / ${formatTokenCount(window)} ctx${separators}${percent}% used`;
}

export function formatContextLeft(
  state: ContextState,
  contextWindowTokens?: number,
): string {
  const window = contextWindowFor(state, contextWindowTokens);
  if (window === null) return '';
  const used = contextPercentUsed(state, window) ?? 0;
  return `${100 - used}% context left`;
}

export function formatBalance(balanceCredits: number | null | undefined, ascii = false): string {
  return formatBalanceCredits(balanceCredits, ascii);
}

export function formatCost(costCredits: number | null | undefined, ascii = false): string {
  return formatCostCredits(costCredits, ascii);
}

export { formatCredits };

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
  state: Pick<AgentState, 'model' | 'cwd' | 'balanceCredits' | 'promptTokens' | 'completionTokens'> &
    ContextState,
  options: { width?: number; ascii?: boolean } = {},
): string {
  const model = displayModel();
  const ascii = options.ascii === true;
  let cwd = shortenCwd(state.cwd, Math.max(10, Math.min(28, Math.floor((options.width ?? 80) * 0.3))));
  if (ascii) cwd = cwd.replace(/…/g, '...');
  cwd = reorderText(cwd, { direction: 'ltr' });
  const usage = formatUsageSummary(state, undefined, ascii);
  const balance = formatBalance(state.balanceCredits, ascii);
  const separator = ascii ? ' | ' : ' · ';
  return `${model}${separator}${cwd}${separator}${usage}${separator}${balance}`;
}

export function formatStatusLine(
  state: Pick<AgentState, 'status' | 'promptTokens' | 'completionTokens' | 'model' | 'cwd' | 'balanceCredits'> &
    ContextState,
  options: ActivityOptions & { width?: number },
): string {
  const activity = formatActivityLine(state, options);
  const meta = formatStatusMeta(state, { width: options.width, ascii: options.ascii });
  const combined = activity ? `${activity}${options.ascii ? ' | ' : ' · '}${meta}` : meta;
  return options.width ? truncateDisplay(combined, options.width) : combined;
}
