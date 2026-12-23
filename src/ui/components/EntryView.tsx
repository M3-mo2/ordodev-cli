/** Memoized transcript entry renderer: user, assistant, reasoning, tool, error, system. */

import React from 'react';
import { Box, Text } from 'ink';
import type { TranscriptEntry } from '../../core/types.js';
import { buildDiff } from '../diff.js';
import { estimateEntryHeight, truncateEnd } from '../layout.js';
import { formatElapsed, formatTokenCount } from '../spinner.js';
import { colorName, type Theme } from '../theme.js';
import { formatToolSummary, summarizeToolResult, toolStatusColor, toolStatusGlyph } from '../toolFormat.js';
import { DiffView } from './DiffView.js';
import { Markdown } from './Markdown.js';

export interface EntryViewProps {
  entry: TranscriptEntry;
  width: number;
  theme: Theme;
  expanded?: boolean;
  live?: boolean;
  reasoningElapsedMs?: number;
  reasoningTokens?: number;
}

const MAX_REASONING_LINES = 8;

function EntryViewComponent({
  entry,
  width,
  theme,
  expanded = false,
  live = false,
  reasoningElapsedMs,
  reasoningTokens,
}: EntryViewProps) {
  if (entry.kind === 'user') {
    return (
      <Box marginTop={1}>
        <Text bold color={colorName(theme, 'cyan')}>
          {theme.glyphs.user}{' '}
        </Text>
        <Text>{entry.text}</Text>
      </Box>
    );
  }

  if (entry.kind === 'assistant') {
    return (
      <Box marginTop={1}>
        <Box flexShrink={0}>
          <Text color={colorName(theme, 'cyan')}>{theme.glyphs.assistant} </Text>
        </Box>
        <Box flexDirection="column" flexGrow={1}>
          <Markdown text={entry.text} theme={theme} />
        </Box>
      </Box>
    );
  }

  if (entry.kind === 'reasoning') {
    const tokens = reasoningTokens ?? Math.max(1, Math.round(entry.text.length / 4));
    const elapsed = reasoningElapsedMs;
    const label = live ? 'Thinking…' : 'Thought';
    const meta = elapsed === undefined
      ? `${formatTokenCount(tokens)} tokens`
      : `${formatElapsed(elapsed)} · ${formatTokenCount(tokens)} tokens`;
    const showBody = live || expanded;
    const allLines = entry.text.split('\n');
    const visibleLines = allLines.slice(0, MAX_REASONING_LINES);
    const hidden = Math.max(0, allLines.length - visibleLines.length);
    return (
      <Box flexDirection="column" marginTop={1}>
        <Text dimColor>
          {theme.glyphs.thinking} {label} ({meta})
        </Text>
        {showBody &&
          visibleLines.map((line, index) => (
            <Text key={index} dimColor italic>
              {'  '}
              {truncateEnd(line, Math.max(8, width - 2), theme.glyphs.ellipsis)}
            </Text>
          ))}
        {showBody && hidden > 0 && (
          <Text dimColor>
            {'  '}
            {theme.glyphs.ellipsis} +{hidden} lines
          </Text>
        )}
      </Box>
    );
  }

  if (entry.kind === 'tool' && entry.tool) {
    const tool = entry.tool;
    const glyph = toolStatusGlyph(tool.status, theme.glyphs);
    const statusColor = colorName(theme, toolStatusColor(tool.status));
    const nameWidth = tool.name.length;
    const summary = formatToolSummary(tool.name, tool.arguments, Math.max(8, width - nameWidth - 5));
    const diff = buildDiff(tool.name, tool.arguments, { maxLines: expanded ? 30 : 8 });
    const showExpanded = expanded || tool.status === 'running';
    const summaryResult =
      tool.result !== undefined && tool.result.length > 0
        ? summarizeToolResult(tool.result, {
            expanded: showExpanded,
            width: Math.max(10, width - 4),
            ellipsis: theme.glyphs.ellipsis,
          })
        : null;
    const failed = tool.status === 'error' || tool.status === 'denied';
    return (
      <Box flexDirection="column" marginTop={1}>
        <Text>
          <Text color={statusColor}>{glyph}</Text>
          <Text bold> {tool.name}</Text>
          {summary.length > 0 && <Text dimColor> {summary}</Text>}
        </Text>
        {diff && <DiffView lines={diff.lines} hidden={diff.hidden} theme={theme} />}
        {(!diff || failed) && summaryResult && (
          <Box flexDirection="column" paddingLeft={2}>
            {summaryResult.lines.map((line, index) => (
              <Text key={index} color={failed ? colorName(theme, 'red') : undefined} dimColor={!failed}>
                {line}
              </Text>
            ))}
            {summaryResult.hidden > 0 && (
              <Text dimColor>
                {theme.glyphs.ellipsis} +{summaryResult.hidden} lines
              </Text>
            )}
          </Box>
        )}
      </Box>
    );
  }

  if (entry.kind === 'error') {
    return (
      <Box marginTop={1}>
        <Text color={colorName(theme, 'red')}>
          {theme.glyphs.toolError} {entry.text}
        </Text>
      </Box>
    );
  }

  return (
    <Box marginTop={1}>
      <Text dimColor>{entry.text}</Text>
    </Box>
  );
}

export const EntryView = React.memo(EntryViewComponent);

export { estimateEntryHeight };
