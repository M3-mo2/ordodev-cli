/** Interactive session picker used by /sessions and /resume (no id). */

import React from 'react';
import { Box, Text } from 'ink';
import type { SessionSummary } from '../../core/types.js';
import { clamp, truncateEnd } from '../layout.js';
import { displayWidth } from '../width.js';
import { colorName, type Theme } from '../theme.js';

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
  return Math.min(Math.max(1, count), MAX_PICKER_ROWS) + 2;
}

export interface SessionPickerProps {
  sessions: SessionSummary[];
  selectedIndex: number;
  width: number;
  theme: Theme;
  now?: Date;
}

export function SessionPicker({
  sessions,
  selectedIndex,
  width,
  theme,
  now = new Date(),
}: SessionPickerProps) {
  const count = sessions.length;
  const selected = clamp(selectedIndex, 0, Math.max(0, count - 1));
  const windowStart = Math.max(
    0,
    Math.min(selected - Math.floor(MAX_PICKER_ROWS / 2), count - MAX_PICKER_ROWS),
  );
  const visible = sessions.slice(windowStart, windowStart + MAX_PICKER_ROWS);
  const innerWidth = Math.max(20, width - 2);
  return (
    <Box flexDirection="column" width={width} paddingX={1}>
      <Text bold color={colorName(theme, 'cyan')}>
        Sessions
      </Text>
      {visible.map((session, offset) => {
        const isSelected = windowStart + offset === selected;
        const age = formatSessionAge(session.updatedAt, now);
        const meta = `${age} · ${session.messageCount} msg`;
        const titleWidth = Math.max(8, innerWidth - displayWidth(session.id) - displayWidth(meta) - 6);
        const title = truncateEnd(session.title || '(untitled)', titleWidth, theme.glyphs.ellipsis);
        return (
          <Text key={session.id}>
            <Text color={colorName(theme, isSelected ? 'cyan' : undefined)}>
              {isSelected ? `${theme.glyphs.user} ` : '  '}
            </Text>
            <Text bold={isSelected}>{session.id}</Text>
            <Text> {title}</Text>
            <Text dimColor> {meta}</Text>
          </Text>
        );
      })}
      <Text dimColor>
        {theme.glyphs.ellipsis === '...' ? '^v' : '↑↓'} move · Enter resume · Esc cancel
      </Text>
    </Box>
  );
}
