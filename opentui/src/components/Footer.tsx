import type { AgentState } from '../../../src/core/types.js';
import { displayModel } from '../../../src/core/modelLabel.js';
import { formatFooterHint } from '../../../src/ui/layout.js';
import {
  activityFrame,
  animatedEllipsis,
  contextPercentUsed,
  formatActivityLine,
  formatBalance,
  formatContextBar,
  formatElapsed,
  formatTokenCount,
  formatUsageSummary,
  shortenCwd,
} from '../../../src/ui/spinner.js';
import { displayWidth, truncateDisplay } from '../../../src/ui/width.js';
import type { Theme } from '../../../src/ui/theme.js';
import { role } from '../theme.js';

interface MetaPart {
  text: string;
  color?: string;
  dim?: boolean;
  bold?: boolean;
}

function buildMetaParts(
  agent: AgentState,
  width: number,
  theme: Theme,
  autoApprove = false,
): MetaPart[] {
  const ascii = theme.ascii;
  const sep = ascii ? ' | ' : ' · ';
  const accent = role(theme, 'accent');
  const muted = role(theme, 'muted');
  const success = role(theme, 'success');
  const warning = role(theme, 'warning');
  const active = agent.status === 'streaming' || agent.status === 'awaiting_approval';
  const sepPart: MetaPart = { text: sep, color: muted, dim: true };
  const session = agent.sessionId.slice(0, 8) || '-';
  const cwdMax = autoApprove
    ? Math.max(8, Math.min(10, Math.floor((width || 80) * 0.14)))
    : Math.max(10, Math.min(28, Math.floor((width || 80) * 0.3)));
  const cwd = shortenCwd(agent.cwd, cwdMax).replace(/…/g, ascii ? '...' : '…');
  const usage = formatUsageSummary(agent, undefined, ascii);
  const bar = formatContextBar(agent, undefined, { ascii });
  const balance = formatBalance(agent.balanceCredits, ascii);
  const percent = contextPercentUsed(agent) ?? 0;
  const barColor = percent >= 50 ? warning : success;

  const autoPart: MetaPart | null = autoApprove
    ? { text: 'auto-approve', color: warning, bold: true }
    : null;
  if (width < 50) {
    const parts: MetaPart[] = [
      { text: displayModel(), color: active ? accent : muted, bold: active },
      sepPart,
    ];
    if (autoPart) parts.push(autoPart, sepPart);
    if (bar) parts.push({ text: bar, color: barColor }, { text: ' ' });
    parts.push({ text: `ctx ${percent}%`, color: muted }, sepPart, { text: balance, color: muted });
    return parts;
  }

  const parts: MetaPart[] = [
    { text: displayModel(), color: active ? accent : muted, bold: active },
    sepPart,
    ...(autoPart ? [autoPart, sepPart] : []),
    { text: cwd, color: muted },
    sepPart,
    { text: usage, color: muted },
  ];
  if (bar) parts.push({ text: ' ' }, { text: bar, color: barColor });
  parts.push(sepPart, { text: balance, color: muted });
  if (width >= 86) parts.push(sepPart, { text: `sess ${session}`, color: muted });
  return parts;
}

function buildCompactMetaParts(
  agent: AgentState,
  width: number,
  theme: Theme,
  autoApprove = false,
): MetaPart[] {
  const ascii = theme.ascii;
  const sep = ascii ? ' | ' : ' · ';
  const muted = role(theme, 'muted');
  const warning = role(theme, 'warning');
  const percent = contextPercentUsed(agent) ?? 0;
  const balance = formatBalance(agent.balanceCredits, ascii);
  const sepPart: MetaPart = { text: sep, color: muted, dim: true };

  const head: MetaPart[] = [{ text: displayModel(), color: muted }];
  if (autoApprove) {
    head.push(sepPart, { text: 'auto-approve', color: warning, bold: true });
  }
  const withCtx: MetaPart[] = [
    ...head,
    sepPart,
    { text: `ctx ${percent}%`, color: muted },
    sepPart,
    { text: balance, color: muted },
  ];
  if (displayWidth(withCtx.map((part) => part.text).join('')) <= width) return withCtx;
  return [...head, sepPart, { text: balance, color: muted }];
}

function fitParts(parts: MetaPart[], width: number): MetaPart[] {
  const fitted: MetaPart[] = [];
  let used = 0;
  for (const part of parts) {
    const w = displayWidth(part.text);
    if (used + w > width) {
      const remaining = width - used;
      if (remaining > 1) {
        fitted.push({ ...part, text: truncateDisplay(part.text, remaining, '…') });
      }
      break;
    }
    fitted.push(part);
    used += w;
  }
  return fitted;
}

export function StatusBar({
  width,
  theme,
  agent,
  autoApprove = false,
  compact = false,
}: {
  width: number;
  theme: Theme;
  agent: AgentState;
  autoApprove?: boolean;
  compact?: boolean;
}) {
  const innerWidth = Math.max(1, width - 2);
  const parts = compact
    ? buildCompactMetaParts(agent, innerWidth, theme, autoApprove)
    : buildMetaParts(agent, width, theme, autoApprove);
  const fitted = fitParts(parts, innerWidth);
  return (
    <box width={width} paddingX={1} height={1}>
      <text height={1} wrapMode="none">
        {fitted.map((part, index) => (
          <span
            key={index}
            fg={part.color}
            attributes={part.bold ? 1 : part.dim ? 2 : 0}
          >
            {part.text}
          </span>
        ))}
      </text>
    </box>
  );
}

export function HintsRow({
  width,
  theme,
  agent,
  hasDraft,
  escArmed = false,
  ctrlCArmed = false,
}: {
  width: number;
  theme: Theme;
  agent: AgentState;
  hasDraft: boolean;
  escArmed?: boolean;
  ctrlCArmed?: boolean;
}) {
  const active = agent.status === 'streaming' || agent.status === 'awaiting_approval';
  const rawHint = formatFooterHint(Math.max(20, width), {
    active,
    awaitingApproval: agent.status === 'awaiting_approval',
    hasDraft,
    ascii: theme.ascii,
  });
  const escHint = escArmed
    ? 'esc again to interrupt'
    : theme.ascii
      ? 'esc x2 to interrupt'
      : 'esc ×2 to interrupt';
  const quitHints = theme.ascii ? ' | Esc x2 / Ctrl+C x2 quit' : ' · Esc×2/Ctrl+C×2 quit';
  const expandHint = theme.ascii ? ' | Ctrl+O expand' : ' · Ctrl+O expand';
  const compactIdleHint = theme.ascii
    ? '? shortcuts | / cmds | Ctrl+O expand | ^C x2 quit'
    : '? shortcuts · / cmds · Ctrl+O expand · ^C×2 quit';
  const idleHint =
    width >= 96
      ? `${rawHint}${expandHint}${quitHints}`
      : width >= 60
        ? `${theme.ascii ? '? for shortcuts | / commands' : '? for shortcuts · / commands'}${expandHint}${quitHints}`
        : compactIdleHint;
  const hintText = ctrlCArmed
    ? 'Ctrl+C again to quit'
    : escArmed && !active
      ? 'esc again to quit'
      : active
        ? rawHint.replace('esc to interrupt', escHint)
        : idleHint;
  const hint = truncateDisplay(
    hintText,
    Math.max(1, width - 2),
    theme.glyphs.ellipsis,
  );
  return (
    <box width={width} paddingX={1} height={1}>
      <text
        height={1}
        wrapMode="none"
        fg={role(theme, 'muted')}
        attributes={2}
      >
        {hint}
      </text>
    </box>
  );
}

export function ActivityBar({
  width,
  theme,
  agent,
  startedAt,
  now,
  tick,
  escArmed = false,
}: {
  width: number;
  theme: Theme;
  agent: AgentState;
  startedAt: number | null;
  now: number;
  tick: number;
  escArmed?: boolean;
}) {
  const active = agent.status === 'streaming' || agent.status === 'awaiting_approval';
  if (!active) return null;
  const ascii = theme.ascii;
  const label =
    agent.status === 'awaiting_approval' ? 'Waiting for approval' : 'Working';
  const elapsedMs = startedAt === null ? 0 : Math.max(0, now - startedAt);
  const glyph = activityFrame(tick, ascii, false);
  const ellipsis = animatedEllipsis(tick, ascii);
  const tokens =
    (agent.lastPromptTokens ?? agent.promptTokens ?? 0) +
    (agent.lastCompletionTokens ?? agent.completionTokens ?? 0);
  const tokenPart = tokens > 0 ? `${ascii ? ' | ' : ' · '}${ascii ? '^' : '↑'}${formatTokenCount(tokens)}` : '';
  const sep = ascii ? ' | ' : ' · ';
  const line = `${glyph} ${label}${ellipsis} (${formatElapsed(elapsedMs)}${tokenPart}${sep}${escArmed ? 'esc again to interrupt' : 'esc twice to interrupt'})${sep}${displayModel()}`;
  const shown = truncateDisplay(line, Math.max(1, width - 2), theme.glyphs.ellipsis);
  const rest = shown.slice(glyph.length);
  void formatActivityLine;
  return (
    <box width={width} paddingX={1} height={1}>
      <text height={1} wrapMode="none">
        <span fg={role(theme, 'accent')} attributes={1}>
          {shown.startsWith(glyph) ? glyph : shown.slice(0, 1)}
        </span>
        <span fg={role(theme, 'assistant')}>
          {shown.startsWith(glyph) ? rest : shown.slice(1)}
        </span>
      </text>
    </box>
  );
}
