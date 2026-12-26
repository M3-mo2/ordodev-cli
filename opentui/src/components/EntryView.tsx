import type { TranscriptEntry } from '../../../src/core/types.js';
import type { EntryRenderOptions, StyledLine } from '../../../src/ui/entryLines.js';
import { renderEntryLines } from '../../../src/ui/entryLines.js';
import type { Theme } from '../../../src/ui/theme.js';
import { StyledLines } from '../Segments.js';

export function EntryView({
  entry,
  theme,
  width,
  live = false,
  tick = 0,
  reasoningElapsedMs,
  reasoningTokens,
  expanded = false,
  terminalRows,
  onToggleTool,
}: {
  entry: TranscriptEntry;
  theme: Theme;
  width: number;
  live?: boolean;
  tick?: number;
  reasoningElapsedMs?: number;
  reasoningTokens?: number;
  expanded?: boolean;
  terminalRows?: number;
  onToggleTool?: (entryId: string) => void;
}) {
  const options: EntryRenderOptions = {
    live,
    tick,
    expanded,
    terminalRows,
    reasoningElapsedMs,
    reasoningTokens,
  };
  const lines: StyledLine[] = renderEntryLines(entry, width, theme, options);
  const interactive =
    entry.kind === 'tool' && onToggleTool
      ? () => onToggleTool(entry.id)
      : undefined;
  return (
    <box flexDirection="column" width="100%">
      <StyledLines lines={lines} theme={theme} onInteractiveLineClick={interactive} />
    </box>
  );
}
