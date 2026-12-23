/** Pinned status/activity line plus footer hint; spinner ticks locally. */

import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import type { AgentState } from '../../core/types.js';
import { formatFooterHint, truncateEnd } from '../layout.js';
import { formatStatusLine } from '../spinner.js';
import { colorName, type Theme } from '../theme.js';

export const CONFIRM_LOGOUT_ROWS = 2;

export interface StatusBarProps {
  state: AgentState;
  startedAt: number | null;
  theme: Theme;
  width: number;
  ctrlCArmed?: boolean;
  now?: number;
  tick?: number;
}

export function StatusBar({
  state,
  startedAt,
  theme,
  width,
  ctrlCArmed = false,
  now,
  tick,
}: StatusBarProps) {
  const [localTick, setLocalTick] = useState(0);
  const [localNow, setLocalNow] = useState(() => Date.now());
  const fixed = now !== undefined && tick !== undefined;

  useEffect(() => {
    if (fixed || state.status !== 'streaming') return;
    const timer = setInterval(() => {
      setLocalTick((value) => value + 1);
      setLocalNow(Date.now());
    }, 100);
    return () => clearInterval(timer);
  }, [fixed, state.status]);

  const effectiveNow = now ?? localNow;
  const effectiveTick = tick ?? localTick;
  const activity = formatStatusLine(state, {
    startedAt,
    now: effectiveNow,
    tick: effectiveTick,
    ascii: theme.ascii,
    ctrlCArmed,
    width,
  });
  const color = ctrlCArmed
    ? colorName(theme, 'yellow')
    : state.status === 'error'
      ? colorName(theme, 'red')
      : state.status === 'streaming' || state.status === 'awaiting_approval'
        ? colorName(theme, 'cyan')
        : undefined;

  return (
    <Box flexDirection="column" width={width}>
      <Text color={color} dimColor={state.status === 'idle' && !ctrlCArmed}>
        {truncateEnd(activity, width, theme.glyphs.ellipsis)}
      </Text>
      <Text dimColor>{truncateEnd(formatFooterHint(width), width, theme.glyphs.ellipsis)}</Text>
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
