/** Coloured Codex-style mini diff for write_file/edit_file tool calls. */

import React from 'react';
import { Box, Text } from 'ink';
import { diffNumberWidth, formatDiffLine, type DiffLine } from '../diff.js';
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
          color={lineColor(line, theme)}
          dimColor={line.kind === 'context' || line.kind === 'header'}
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

function lineColor(line: DiffLine, theme: Theme): string | undefined {
  if (line.kind === 'add') return colorName(theme, 'green');
  if (line.kind === 'del') return colorName(theme, 'red');
  return undefined;
}
