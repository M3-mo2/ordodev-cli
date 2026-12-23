/** @-mention path autocomplete popup above the composer (LTR path rows, accent selection). */

import React from 'react';
import { Box, Text } from 'ink';
import { layoutStyledRuns } from '../textLayout.js';
import { clamp } from '../layout.js';
import type { MentionCandidate } from '../mentions.js';
import { colorName, roleColor, roleHex, selectionColors, type Theme } from '../theme.js';
import { displayWidth, truncateMiddleDisplay } from '../width.js';

export const MAX_MENTION_ROWS = 8;

export function mentionOverlayRows(count: number): number {
  return Math.min(Math.max(1, count), MAX_MENTION_ROWS) + 2;
}

export interface MentionPopupProps {
  candidates: readonly MentionCandidate[];
  selectedIndex: number;
  width: number;
  theme: Theme;
  query?: string;
}

export function mentionCandidateLabel(candidate: MentionCandidate): string {
  const suffix = candidate.isDirectory && !candidate.path.endsWith('/') ? '/' : '';
  return `@${candidate.path}${suffix}`;
}

export function MentionPopup({
  candidates,
  selectedIndex,
  width,
  theme,
  query,
}: MentionPopupProps) {
  const innerWidth = Math.max(12, width - 4);
  const count = candidates.length;
  const selected = clamp(selectedIndex, 0, Math.max(0, count - 1));
  const windowStart = Math.max(
    0,
    Math.min(selected - Math.floor(MAX_MENTION_ROWS / 2), count - MAX_MENTION_ROWS),
  );
  const visible = candidates.slice(windowStart, windowStart + MAX_MENTION_ROWS);
  const borderColor = roleColor(theme, 'tableBorder');
  if (count === 0) {
    return (
      <Box
        flexDirection="column"
        width={width}
        paddingX={1}
        borderStyle={theme.ascii ? 'classic' : 'round'}
        borderColor={borderColor}
      >
        <Text dimColor italic>
          {query ? `no matching paths for @${query}` : 'no paths'}
        </Text>
      </Box>
    );
  }
  return (
    <Box
      flexDirection="column"
      width={width}
      paddingX={1}
      borderStyle={theme.ascii ? 'classic' : 'round'}
      borderColor={borderColor}
    >
      {visible.map((candidate, offset) => {
        const isSelected = windowStart + offset === selected;
        const selection = selectionColors(theme, isSelected);
        const label = mentionCandidateLabel(candidate);
        const available = Math.max(8, innerWidth - 2);
        const shown = displayWidth(label) <= available ? label : truncateMiddleDisplay(label, available, theme.glyphs.ellipsis);
        const runs = [
          {
            text: isSelected ? `${theme.glyphs.user} ` : '  ',
            style: {
              color: selection.foreground ?? roleHex(theme, 'accentAlt'),
              bg: selection.background,
              bold: isSelected,
            },
          },
          {
            text: shown,
            style: {
              color: selection.foreground ?? roleHex(theme, 'accent'),
              bg: selection.background,
              bold: isSelected,
            },
          },
        ];
        const layout = layoutStyledRuns(runs, innerWidth, { align: 'auto', forceLtr: true, codeContext: true });
        return (
          <Box key={`${candidate.path}-${candidate.isDirectory ? 'd' : 'f'}`} flexDirection="column">
            {layout.lines.map((line, lineIndex) => (
              <Text
                key={lineIndex}
                color={selection.foreground}
                backgroundColor={selection.background}
                bold={isSelected}
              >
                {line.map((grapheme, index) => (
                  <Text key={index} color={colorName(theme, grapheme.style.color)}>
                    {grapheme.text}
                  </Text>
                ))}
              </Text>
            ))}
          </Box>
        );
      })}
    </Box>
  );
}
