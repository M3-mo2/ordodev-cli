/** Transcript entry renderer backed by the pure styled-line renderer. */

import React from 'react';
import { Box, Text } from 'ink';
import type { TranscriptEntry } from '../../core/types.js';
import { estimateEntryHeight } from '../layout.js';
import { renderEntryLines, type EntryRenderOptions, type StyledLine } from '../entryLines.js';
import { colorName, type Theme } from '../theme.js';

export interface EntryViewProps extends EntryRenderOptions {
  entry: TranscriptEntry;
  width: number;
  theme: Theme;
}

export function StyledLineView({ line, theme }: { line: StyledLine; theme: Theme }) {
  if (line.segments.every((segment) => segment.text === '')) {
    return <Text> </Text>;
  }
  return (
    <Text>
      {line.segments.map((segment, index) => (
        <Text
          key={index}
          color={colorName(theme, segment.color)}
          backgroundColor={colorName(theme, segment.bg)}
          dimColor={segment.dim}
          bold={segment.bold}
          italic={segment.italic}
          underline={segment.underline}
          strikethrough={segment.strikethrough || segment.strike}
          inverse={segment.inverse}
        >
          {segment.text}
        </Text>
      ))}
    </Text>
  );
}

export function StyledLinesView({ lines, theme }: { lines: StyledLine[]; theme: Theme }) {
  return (
    <Box flexDirection="column">
      {lines.map((line, index) => (
        <StyledLineView key={index} line={line} theme={theme} />
      ))}
    </Box>
  );
}

function EntryViewComponent({ entry, width, theme, ...options }: EntryViewProps) {
  const lines = React.useMemo(
    () => renderEntryLines(entry, width, theme, options),
    [entry, width, theme, options.expanded, options.live, options.reasoningElapsedMs, options.reasoningTokens, options.tick],
  );
  return <StyledLinesView lines={lines} theme={theme} />;
}

export const EntryView = React.memo(EntryViewComponent);

export { estimateEntryHeight };
