/** Codex-style activity row (above composer) and status/footer rows (below composer). */

import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import type { AgentState } from '../../core/types.js';
import { formatFooterHint, truncateEnd } from '../layout.js';
import { formatActivityLine, formatContextLeft, formatStatusMeta } from '../spinner.js';
import { colorName, type Theme } from '../theme.js';
import { displayWidth } from '../width.js';

export const CONFIRM_LOGOUT_ROWS = 2;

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

  const line = formatActivityLine(state, {
    startedAt,
    now: now ?? localNow,
    tick,
    ascii: theme.ascii,
    label,
  });
  if (line === '') return null;
  const color = state.status === 'error' ? colorName(theme, 'red') : undefined;
  return (
    <Box paddingX={1} width={width}>
      <Text color={color}>{truncateEnd(line, width, theme.glyphs.ellipsis)}</Text>
    </Box>
  );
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
  const meta = formatStatusMeta(state, { width, ascii: theme.ascii });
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
  const metaColor =
    state.status === 'error'
      ? colorName(theme, 'red')
      : active
        ? colorName(theme, 'cyan')
        : undefined;
  return (
    <Box flexDirection="column" width={width}>
      {showMeta && (
        <Text color={metaColor} dimColor={state.status === 'idle' && !ctrlCArmed}>
          {truncateEnd(meta, width, theme.glyphs.ellipsis)}
        </Text>
      )}
      <Box flexDirection="row" width={width} justifyContent="space-between">
        <Text dimColor>{truncateEnd(hint, hintWidth, theme.glyphs.ellipsis)}</Text>
        <Text dimColor>{contextLeft}</Text>
      </Box>
    </Box>
  );
}

export function ConfirmLogoutPanel({ width, theme }: { width: number; theme: Theme }) {
  return (
    <Box flexDirection="column" width={width} paddingX={1}>
      <Text bold color={colorName(theme, 'yellow')}>
        Log out of Ordo? This revokes and deletes the saved token.
      </Text>
      <Text dimColor>[y] yes · [n] cancel · Esc cancel</Text>
    </Box>
  );
}
