/** Interactive session picker used by /sessions and /resume (no id). */

import React, { useEffect, useState } from 'react';
import { Box, Text } from '../ink.js';
import type { SessionSummary } from '../../core/types.js';
import { clamp, truncateEnd } from '../layout.js';
import { displayWidth } from '../width.js';
import { layoutStyledRuns, type StyledGrapheme } from '../textLayout.js';
import { colorName, roleColor, roleHex, selectionColors, type Theme } from '../theme.js';
import { activityFrame, formatBalance } from '../spinner.js';

export const MAX_PICKER_ROWS = 8;

export function formatSessionAge(updatedAt: string, now: Date): string {
  const then = Date.parse(updatedAt);
  if (!Number.isFinite(then)) return updatedAt;
  const seconds = Math.max(0, Math.floor((now.getTime() - then) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function sessionPickerOverlayRows(count: number): number {
  return Math.min(Math.max(1, count), MAX_PICKER_ROWS) + 4;
}

export interface SessionPickerProps {
  sessions: SessionSummary[];
  selectedIndex: number;
  width: number;
  theme: Theme;
  now?: Date;
}

function liveStateLabel(
  state: SessionPickerProps['sessions'][number]['state'],
  tick: number,
  ascii: boolean,
): string {
  if (state === undefined) return '';
  if (state === 'running') return `${activityFrame(tick, ascii)} running`;
  if (state === 'waiting_approval') return `${ascii ? '*' : '●'} needs approval`;
  if (state === 'error') return `${ascii ? 'x' : '✘'} error`;
  return `${ascii ? 'o' : '○'} idle`;
}

export function SessionPicker({
  sessions,
  selectedIndex,
  width,
  theme,
  now = new Date(),
}: SessionPickerProps) {
  const hasRunning = sessions.some((session) => session.state === 'running');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!hasRunning) return;
    const timer = setInterval(() => setTick((value) => value + 1), 120);
    if (typeof timer.unref === 'function') timer.unref();
    return () => clearInterval(timer);
  }, [hasRunning]);
  const count = sessions.length;
  const selected = clamp(selectedIndex, 0, Math.max(0, count - 1));
  const windowStart = Math.max(
    0,
    Math.min(selected - Math.floor(MAX_PICKER_ROWS / 2), count - MAX_PICKER_ROWS),
  );
  const visible = sessions.slice(windowStart, windowStart + MAX_PICKER_ROWS);
  const innerWidth = Math.max(20, width - 2);
  return (
    <Box
      flexDirection="column"
      width={width}
      paddingX={1}
      borderStyle={theme.ascii ? 'classic' : 'round'}
      borderColor={roleColor(theme, 'accent')}
    >
      <Text bold color={roleColor(theme, 'accent')}>
        Sessions
      </Text>
      {visible.map((session, offset) => {
        const isSelected = windowStart + offset === selected;
        const age = formatSessionAge(session.updatedAt, now);
        const sep = theme.ascii ? ' | ' : ' · ';
        const stateText = liveStateLabel(session.state, tick, theme.ascii);
        const balance =
          session.balanceCredits !== undefined
            ? `${sep}${formatBalance(session.balanceCredits, theme.ascii)}`
            : '';
        const meta = `${stateText ? `${stateText}${sep}` : ''}${age}${sep}${session.messageCount} msg${balance}`;
        const titleWidth = Math.max(8, innerWidth - displayWidth(session.id) - displayWidth(meta) - 6);
        const title = truncateEnd(session.title || '(untitled)', titleWidth, theme.glyphs.ellipsis);
        const selection = selectionColors(theme, isSelected);
        const runs = [
          {
            text: isSelected ? `${theme.glyphs.user} ` : '  ',
            style: {
              color: roleHex(theme, 'accent'),
              bold: isSelected,
            },
          },
          {
            text: session.id,
            style: {
              color: selection.foreground,
              bg: selection.background,
              bold: isSelected,
            },
          },
          {
            text: ` ${title}`,
            style: {
              color: selection.foreground,
              bg: selection.background,
            },
          },
          {
            text: ` ${meta}`,
            style: {
              color: selection.foreground,
              bg: selection.background,
              dim: !isSelected,
            },
          },
        ];
        const layout = layoutStyledRuns(runs, innerWidth, { align: 'auto' });
        return (
          <Box key={session.id} flexDirection="column">
            {layout.lines.map((line, lineIndex) => (
              <Text key={lineIndex}>
                {line.map((grapheme, index) => (
                  <Text
                    key={index}
                    color={colorName(theme, grapheme.style.color)}
                    backgroundColor={colorName(theme, grapheme.style.bg)}
                    bold={grapheme.style.bold}
                    dimColor={grapheme.style.dim}
                  >
                    {grapheme.text}
                  </Text>
                ))}
              </Text>
            ))}
          </Box>
        );
      })}
      <Text dimColor>
        {theme.ascii ? '^v move | Enter resume | Esc cancel' : '↑↓ move · Enter resume · Esc cancel'}
      </Text>
    </Box>
  );
}
