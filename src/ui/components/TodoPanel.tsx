import React from 'react';
import { Box } from 'ink';
import type { TodoItem } from '../../core/types.js';
import { renderTodoPanelLines } from '../entryLines.js';
import type { Theme } from '../theme.js';
import { StyledLinesView } from './EntryView.js';

export function TodoPanel({
  todos,
  width,
  theme,
  maxItems = 5,
}: {
  todos: readonly TodoItem[];
  width: number;
  theme: Theme;
  maxItems?: number;
}) {
  const lines = renderTodoPanelLines(todos, width, theme, { maxItems });
  if (lines.length === 0) return null;
  return (
    <Box paddingX={1} flexDirection="column">
      <StyledLinesView lines={lines} theme={theme} />
    </Box>
  );
}
