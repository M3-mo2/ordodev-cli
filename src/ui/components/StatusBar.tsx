/** Codex-style activity row (above composer) and coloured status/footer rows (below composer). */

import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import { displayModel } from '../../core/modelLabel.js';
import type { AgentState } from '../../core/types.js';
import { formatFooterHint, truncateEnd } from '../layout.js';
import {
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  activityFrame,
  animatedEllipsis,
  formatActivityLine,
  formatBalance,
  formatContextBar,
  formatContextLeft,
  formatStatusMeta,
  formatUsageSummary,
  shortenCwd,
} from '../spinner.js';
import { gradientColors } from '../gradient.js';
import { colorName, roleColor, roleHex, type Theme, type ThemeRoles } from '../theme.js';
import { displayWidth } from '../width.js';

export const CONFIRM_LOGOUT_ROWS = 4;

export interface ActivityBarProps {
  state: AgentState;
  startedAt: number | null;
  theme: Theme;
  width: number;
  label?: string;
  now?: number;
  tick?: number;
}

export function ActivityBar({
  state,
  startedAt,
  theme,
  width,
  label,
  now,
  tick,
}: ActivityBarProps) {
  const [localNow, setLocalNow] = useState(() => Date.now());
  const fixed = now !== undefined && tick !== undefined;
  const active = state.status === 'streaming' || state.status === 'awaiting_approval';

  useEffect(() => {
    if (fixed || !active) return;
    const timer = setInterval(() => setLocalNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, [fixed, active]);

  const effectiveNow = now ?? localNow;
  const effectiveTick = tick ?? Math.floor(Math.max(0, startedAt === null ? 0 : effectiveNow - startedAt) / 250);
  const line = formatActivityLine(state, {
    startedAt,
    now: effectiveNow,
    tick: effectiveTick,
    ascii: theme.ascii,
    label,
    model: displayModel(),
  });
  if (line === '') return null;
  const thinking = label === 'Thinking';
  const activeLine = active;
  const glyph = activeLine ? activityFrame(effectiveTick, theme.ascii, thinking) : '';
  const rest = activeLine && line.startsWith(glyph) ? line.slice(glyph.length) : line;
  const gradient = gradientColors(
    8,
    roleHex(theme, 'gradientStart'),
    roleHex(theme, 'gradientEnd'),
    theme.colorDepth,
  );
  const glyphColor = colorName(theme, gradient[((Math.floor(effectiveTick) % gradient.length) + gradient.length) % gradient.length]);
  const color =
    state.status === 'error'
      ? roleColor(theme, 'error')
      : activeLine
        ? roleColor(theme, 'assistant')
        : roleColor(theme, 'muted');
  return (
    <Box paddingX={1} width={width}>
      <Text color={color} dimColor={!activeLine}>
        {activeLine && glyph ? (
          <Text color={glyphColor} bold>
            {glyph}
          </Text>
        ) : null}
        {truncateEnd(rest, Math.max(1, width - displayWidth(glyph)), theme.glyphs.ellipsis)}
      </Text>
    </Box>
  );
}

interface MetaPart {
  text: string;
  color?: keyof ThemeRoles;
  dim?: boolean;
  bold?: boolean;
}

function buildMetaParts(state: AgentState, width: number, theme: Theme): MetaPart[] {
  const ascii = theme.ascii;
  const sep = ascii ? ' | ' : ' · ';
  const model = displayModel();
  const cwd = shortenCwd(state.cwd, Math.max(10, Math.min(28, Math.floor((width || 80) * 0.3)))).replace(
    /…/g,
    ascii ? '...' : '…',
  );
  const usage = formatUsageSummary(state, DEFAULT_CONTEXT_WINDOW_TOKENS, ascii);
  const bar = formatContextBar(state, DEFAULT_CONTEXT_WINDOW_TOKENS, { ascii });
  const balance = formatBalance(state.balanceCents, ascii);
  const total = Math.max(0, state.promptTokens) + Math.max(0, state.completionTokens);
  const percent = Math.max(0, Math.min(100, Math.round((total / DEFAULT_CONTEXT_WINDOW_TOKENS) * 100)));
  const barRole: keyof ThemeRoles = percent >= 80 ? 'error' : percent >= 50 ? 'warning' : 'success';
  return [
    { text: model, color: 'accent', bold: true },
    { text: sep, dim: true },
    { text: cwd, color: 'muted' },
    { text: sep, dim: true },
    { text: usage, color: 'assistant' },
    { text: ' ' },
    { text: bar, color: barRole },
    { text: sep, dim: true },
    { text: balance, color: 'warning', bold: true },
  ];
}

function fitParts(parts: MetaPart[], width: number, theme: Theme): MetaPart[] {
  const result: MetaPart[] = [];
  let used = 0;
  for (const part of parts) {
    const remaining = width - used;
    if (remaining <= 0) break;
    const partWidth = displayWidth(part.text);
    if (partWidth <= remaining) {
      result.push(part);
      used += partWidth;
      continue;
    }
    if (remaining > 1) {
      result.push({ ...part, text: truncateEnd(part.text, remaining, theme.glyphs.ellipsis) });
    }
    break;
  }
  return result;
}

export interface StatusBarProps {
  state: AgentState;
  startedAt: number | null;
  theme: Theme;
  width: number;
  ctrlCArmed?: boolean;
  now?: number;
  tick?: number;
  hasDraft?: boolean;
  transcript?: boolean;
  showMeta?: boolean;
}

export function StatusBar({
  state,
  theme,
  width,
  ctrlCArmed = false,
  hasDraft = false,
  transcript = false,
  showMeta = true,
}: StatusBarProps) {
  const active = state.status === 'streaming' || state.status === 'awaiting_approval';
  const metaParts = fitParts(buildMetaParts(state, width, theme), width, theme);
  const contextLeft = formatContextLeft(state);
  const hint = formatFooterHint(width, {
    active,
    awaitingApproval: state.status === 'awaiting_approval',
    hasDraft,
    ctrlCArmed,
    transcript,
    ascii: theme.ascii,
  });
  const contextWidth = displayWidth(contextLeft);
  const hintWidth = Math.max(8, width - contextWidth - 1);
  return (
    <Box flexDirection="column" width={width}>
      {showMeta && (
        <Text color={state.status === 'error' ? roleColor(theme, 'error') : undefined}>
          {metaParts.map((part, index) => (
            <Text
              key={index}
              color={part.color ? roleColor(theme, part.color) : undefined}
              dimColor={part.dim || (state.status === 'idle' && !ctrlCArmed)}
              bold={part.bold}
            >
              {part.text}
            </Text>
          ))}
        </Text>
      )}
      <Box flexDirection="row" width={width} justifyContent="space-between">
        <Text dimColor>{truncateEnd(hint, hintWidth, theme.glyphs.ellipsis)}</Text>
        <Text dimColor color={colorName(theme, state.status === 'error' ? roleHex(theme, 'error') : undefined)}>
          {contextLeft}
        </Text>
      </Box>
    </Box>
  );
}

export function ConfirmLogoutPanel({ width, theme }: { width: number; theme: Theme }) {
  return (
    <Box
      flexDirection="column"
      width={width}
      paddingX={1}
      borderStyle={theme.ascii ? 'classic' : 'round'}
      borderColor={roleColor(theme, 'warning')}
    >
      <Text bold color={roleColor(theme, 'warning')}>
        Log out of Ordo? This revokes and deletes the saved token.
      </Text>
      <Text dimColor>
        {theme.ascii ? '[y] yes | [n] cancel | Esc cancel' : '[y] yes · [n] cancel · Esc cancel'}
      </Text>
    </Box>
  );
}
