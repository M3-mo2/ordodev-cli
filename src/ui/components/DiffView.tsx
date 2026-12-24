/** Coloured Codex-style mini diff with subtle add/del backgrounds. */

import React from 'react';
import { Box, Text } from '../ink.js';
import { diffLineBackground, diffLineColor, diffNumberWidth, formatDiffLine, type DiffLine } from '../diff.js';
import { colorName, type Theme } from '../theme.js';

export interface DiffViewProps {
  lines: DiffLine[];
  hidden: number;
  theme: Theme;
}

export function DiffView({ lines, hidden, theme }: DiffViewProps) {
  const numberWidth = diffNumberWidth(lines);
  return (
    <Box flexDirection="column" paddingLeft={4}>
      {lines.map((line, index) => (
        <Text
          key={index}
          color={colorName(theme, diffLineColor(line.kind, theme))}
          backgroundColor={colorName(theme, diffLineBackground(line.kind, theme))}
          dimColor={line.kind === 'context' || line.kind === 'header'}
          bold={line.kind === 'header'}
        >
          {formatDiffLine(line, numberWidth)}
        </Text>
      ))}
      {hidden > 0 && (
        <Text dimColor>
          {theme.glyphs.ellipsis} +{hidden} lines
        </Text>
      )}
    </Box>
  );
}
