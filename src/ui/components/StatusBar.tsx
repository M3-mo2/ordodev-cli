/** Codex-style activity row (above composer) and coloured status/footer rows (below composer). */

import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import { displayModel } from '../../core/modelLabel.js';
import type { AgentState } from '../../core/types.js';
import { formatFooterHint, truncateEnd } from '../layout.js';
import {
  activityFrame,
  animatedEllipsis,
  contextPercentUsed,
  formatActivityLine,
  formatBalance,
  formatContextBar,
  formatUsageSummary,
  shortenCwd,
} from '../spinner.js';
import { gradientColors } from '../gradient.js';
import { colorName, roleColor, roleHex, type Theme, type ThemeRoles } from '../theme.js';
import { displayWidth } from '../width.js';
import { layoutStyledRuns, type StyledGrapheme } from '../textLayout.js';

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
  const formatted = formatActivityLine(state, {
    startedAt,
    now: effectiveNow,
    tick: effectiveTick,
    ascii: theme.ascii,
    label,
    model: displayModel(),
  });
  const line = formatted !== '' ? formatted : state.activity ?? '';
  if (line === '') return null;
  const thinking = label === 'Thinking';
  const activeLine = active || Boolean(state.activity);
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
  const available = Math.max(1, width - 2);
  const runs = activeLine && glyph
    ? [
        { text: glyph, style: { color: roleHex(theme, 'accent'), bold: true } },
        {
          text: truncateEnd(rest, Math.max(1, available - displayWidth(glyph)), theme.glyphs.ellipsis),
          style: {},
        },
      ]
    : [{ text: truncateEnd(rest || line, available, theme.glyphs.ellipsis), style: {} }];
  const laid = layoutStyledRuns(runs, available, { align: 'auto' });
  return (
    <Box paddingX={1} width={width} flexDirection="column">
      {laid.lines.map((lineGraphemes, lineIndex) => (
        <Text key={lineIndex} color={color} dimColor={!activeLine}>
          {lineGraphemes.map((grapheme, index) => (
            <Text
              key={index}
              color={colorName(theme, grapheme.style.color)}
              bold={grapheme.style.bold}
              dimColor={grapheme.style.dim}
              italic={grapheme.style.italic}
            >
              {grapheme.text}
            </Text>
          ))}
        </Text>
      ))}
    </Box>
  );
}

interface MetaPart {
  text: string;
  color?: keyof ThemeRoles;
  dim?: boolean;
  bold?: boolean;
}

export interface BackgroundStatus {
  running: number;
  waitingApproval: number;
  otherApproval: boolean;
  total: number;
}

function buildMetaParts(
  state: AgentState,
  width: number,
  theme: Theme,
  background?: BackgroundStatus,
): MetaPart[] {
  const ascii = theme.ascii;
  const sep = ascii ? ' | ' : ' · ';
  const model = displayModel();
  const session = state.sessionId.slice(0, 8) || (ascii ? '-' : '—');
  const cwd = shortenCwd(state.cwd, Math.max(10, Math.min(28, Math.floor((width || 80) * 0.3)))).replace(
    /…/g,
    ascii ? '...' : '…',
  );
  const usage = formatUsageSummary(state, undefined, ascii);
  const bar = formatContextBar(state, undefined, { ascii });
  const balance = formatBalance(state.balanceCredits, ascii);
  const percent = contextPercentUsed(state) ?? 0;
  const active = state.status === 'streaming' || state.status === 'awaiting_approval';
  const barRole: keyof ThemeRoles = percent >= 50 ? 'warning' : 'success';
  const bullet = ascii ? '*' : '●';
  const sepPart: MetaPart = { text: sep, dim: true };

  if ((width || 80) < 46) {
    const parts: MetaPart[] = [
      { text: model, color: active ? 'accent' : 'muted', bold: active },
      sepPart,
      { text: `ctx ${percent}%`, color: 'muted' },
      sepPart,
      { text: balance, color: 'muted', bold: false },
    ];
    if (bar) parts.splice(2, 0, { text: bar, color: barRole }, { text: ' ' });
    return parts;
  }

  const parts: MetaPart[] = [
    { text: model, color: active ? 'accent' : 'muted', bold: active },
    sepPart,
    { text: cwd, color: 'muted' },
    sepPart,
    { text: usage, color: 'muted' },
  ];
  if (bar) {
    parts.push({ text: ' ' }, { text: bar, color: barRole });
  }
  parts.push(sepPart, { text: balance, color: 'muted', bold: false });
  if (background && background.running > 0) {
    parts.push(sepPart, {
      text: `${bullet} ${background.running} running`,
      color: 'accent',
      bold: true,
    });
  }
  if (background?.otherApproval) {
    parts.push(sepPart, {
      text: `${bullet} needs approval`,
      color: 'warning',
      bold: true,
    });
  }
  if ((width || 80) >= 64) {
    parts.push(sepPart, { text: `sess ${session}`, color: 'muted' });
  }
  return parts;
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
  detach?: boolean;
  background?: BackgroundStatus;
}

export function StatusBar({
  state,
  theme,
  width,
  ctrlCArmed = false,
  hasDraft = false,
  transcript = false,
  showMeta = true,
  detach = false,
  background,
}: StatusBarProps) {
  const active = state.status === 'streaming' || state.status === 'awaiting_approval';
  void active;
  const metaParts = fitParts(buildMetaParts(state, width, theme, background), width, theme);
  const hint = formatFooterHint(width, {
    active,
    awaitingApproval: state.status === 'awaiting_approval',
    hasDraft,
    ctrlCArmed,
    transcript,
    ascii: theme.ascii,
    detach,
  });
  const metaRuns = metaParts.map((part) => ({
    text: part.text,
    style: {
      color: part.color ? roleHex(theme, part.color) : undefined,
      dim: part.dim,
      bold: part.bold,
    },
  }));
  const metaLayout = layoutStyledRuns(metaRuns, width, { align: 'auto' });
  const hintLayout = layoutStyledRuns(
    [{ text: truncateEnd(hint, Math.max(8, width), theme.glyphs.ellipsis), style: { dim: true } }],
    width,
    { align: 'auto' },
  );
  const renderLine = (line: readonly StyledGrapheme[], dimDefault: boolean) =>
    line.map((grapheme, index) => (
      <Text
        key={index}
        color={colorName(theme, grapheme.style.color)}
        dimColor={grapheme.style.dim ?? dimDefault}
        bold={grapheme.style.bold}
        italic={grapheme.style.italic}
      >
        {grapheme.text}
      </Text>
    ));
  return (
    <Box flexDirection="column" width={width}>
      {showMeta && (
        <Box flexDirection="column" width={width}>
          {metaLayout.lines.map((line, lineIndex) => (
            <Text key={lineIndex} color={state.status === 'error' ? roleColor(theme, 'error') : undefined}>
              {renderLine(line, state.status === 'idle' && !ctrlCArmed)}
            </Text>
          ))}
        </Box>
      )}
      <Box flexDirection="column" width={width}>
        {hintLayout.lines.map((line, lineIndex) => (
          <Text key={lineIndex} dimColor>
            {line.map((grapheme) => grapheme.text).join('')}
          </Text>
        ))}
      </Box>
    </Box>
  );
}

export function ConfirmLogoutPanel({ width, theme }: { width: number; theme: Theme }) {
  const innerWidth = Math.max(8, width - 4);
  const question = layoutStyledRuns(
    [{ text: 'Log out of Ordo? This revokes and deletes the saved token.', style: { bold: true, color: roleHex(theme, 'warning') } }],
    innerWidth,
    { align: 'auto' },
  );
  const hint = layoutStyledRuns(
    [{ text: theme.ascii ? '[y] yes | [n] cancel | Esc cancel' : '[y] yes · [n] cancel · Esc cancel', style: { dim: true } }],
    innerWidth,
    { align: 'auto' },
  );
  return (
    <Box
      flexDirection="column"
      width={width}
      paddingX={1}
      borderStyle={theme.ascii ? 'classic' : 'round'}
      borderColor={roleColor(theme, 'warning')}
    >
      {question.lines.map((line, index) => (
        <Text key={`q${index}`} bold color={roleColor(theme, 'warning')}>
          {line.map((grapheme) => grapheme.text).join('')}
        </Text>
      ))}
      {hint.lines.map((line, index) => (
        <Text key={`h${index}`} dimColor>
          {line.map((grapheme) => grapheme.text).join('')}
        </Text>
      ))}
    </Box>
  );
}
