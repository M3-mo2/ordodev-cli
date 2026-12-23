/** Slash-command palette popup above the input (rounded box, filtered rows, accent selection). */

import React from 'react';
import { Box, Text } from 'ink';
import { commandUsage, matchCommands, type SlashCommandSpec } from '../cli/slashCommands.js';
import { clamp } from './layout.js';
import { displayWidth, truncateDisplay } from './width.js';
import { roleColor, type Theme } from './theme.js';

export const MAX_PALETTE_ROWS = 8;

export function moveSelection(index: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  const wrapped = ((index + delta) % count + count) % count;
  return clamp(wrapped, 0, count - 1);
}

export function paletteOverlayRows(query: string): number {
  const matches = matchCommands(query);
  if (matches.length === 0) return 1 + 2;
  return Math.min(matches.length, MAX_PALETTE_ROWS) + 2;
}

export interface CommandPaletteProps {
  query: string;
  selectedIndex: number;
  width: number;
  theme: Theme;
}

export function CommandPalette({ query, selectedIndex, width, theme }: CommandPaletteProps) {
  const matches = matchCommands(query);
  const innerWidth = Math.max(16, width - 4);
  if (matches.length === 0) {
    return (
      <Box
        flexDirection="column"
        width={width}
        paddingX={1}
        borderStyle={theme.ascii ? 'classic' : 'round'}
        borderColor={roleColor(theme, 'border')}
      >
        <Text dimColor italic>
          no matches
        </Text>
      </Box>
    );
  }
  const count = matches.length;
  const selected = clamp(selectedIndex, 0, count - 1);
  const windowStart = Math.max(
    0,
    Math.min(selected - Math.floor(MAX_PALETTE_ROWS / 2), count - MAX_PALETTE_ROWS),
  );
  const visible = matches.slice(windowStart, windowStart + MAX_PALETTE_ROWS);
  const nameColumn = Math.max(
    ...matches.map((spec) => displayWidth(commandUsage(spec))),
    Math.min(24, Math.floor(innerWidth * 0.4)),
  );
  return (
    <Box
      flexDirection="column"
      width={width}
      paddingX={1}
      borderStyle={theme.ascii ? 'classic' : 'round'}
      borderColor={roleColor(theme, 'accent')}
    >
      {visible.map((spec, offset) => (
        <PaletteRow
          key={spec.name}
          spec={spec}
          selected={windowStart + offset === selected}
          width={innerWidth}
          nameColumn={nameColumn}
          theme={theme}
        />
      ))}
    </Box>
  );
}

function PaletteRow({
  spec,
  selected,
  width,
  nameColumn,
  theme,
}: {
  spec: SlashCommandSpec;
  selected: boolean;
  width: number;
  nameColumn: number;
  theme: Theme;
}) {
  const usage = commandUsage(spec);
  const pad = ' '.repeat(Math.max(2, nameColumn - displayWidth(usage) + 2));
  const prefix = selected ? `${theme.glyphs.user} ` : '  ';
  const available = Math.max(8, width - displayWidth(prefix) - nameColumn - 2);
  const description = truncateDisplay(spec.description, available, theme.glyphs.ellipsis);
  return (
    <Text
      inverse={selected}
      bold={selected}
      backgroundColor={selected ? roleColor(theme, 'selectionBg') : undefined}
    >
      <Text color={roleColor(theme, selected ? 'accent' : 'muted')} bold={selected} inverse={selected}>
        {prefix}
      </Text>
      <Text color={selected ? roleColor(theme, 'accent') : undefined} bold={selected} inverse={selected}>
        {usage}
      </Text>
      {pad}
      <Text dimColor={!selected} inverse={selected}>
        {description}
      </Text>
    </Text>
  );
}
