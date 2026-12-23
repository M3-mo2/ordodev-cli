/** Slash-command palette popup above the input (filtered live as you type). */

import React from 'react';
import { Box, Text } from 'ink';
import { commandUsage, matchCommands, type SlashCommandSpec } from '../cli/slashCommands.js';
import { clamp, truncateEnd } from './layout.js';
import { displayWidth } from './width.js';
import { colorName, type Theme } from './theme.js';

export const MAX_PALETTE_ROWS = 8;

export function moveSelection(index: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  const wrapped = ((index + delta) % count + count) % count;
  return clamp(wrapped, 0, count - 1);
}

export function paletteOverlayRows(query: string): number {
  const matches = matchCommands(query);
  if (matches.length === 0) return 2;
  return Math.min(matches.length, MAX_PALETTE_ROWS) + 1;
}

export interface CommandPaletteProps {
  query: string;
  selectedIndex: number;
  width: number;
  theme: Theme;
}

export function CommandPalette({ query, selectedIndex, width, theme }: CommandPaletteProps) {
  const matches = matchCommands(query);
  if (matches.length === 0) {
    return (
      <Box flexDirection="column" width={width} paddingX={1}>
        <Text dimColor>No matching commands — type /help for all commands</Text>
        <Text dimColor>Esc close</Text>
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
  return (
    <Box flexDirection="column" width={width} paddingX={1}>
      {visible.map((spec, offset) => (
        <PaletteRow
          key={spec.name}
          spec={spec}
          selected={windowStart + offset === selected}
          width={Math.max(20, width - 2)}
          theme={theme}
        />
      ))}
      <Text dimColor>
        {theme.glyphs.ellipsis === '...' ? '^v' : '↑↓'} move · Tab complete · Enter run · Esc close
      </Text>
    </Box>
  );
}

function PaletteRow({
  spec,
  selected,
  width,
  theme,
}: {
  spec: SlashCommandSpec;
  selected: boolean;
  width: number;
  theme: Theme;
}) {
  const usage = commandUsage(spec);
  const available = Math.max(8, width - displayWidth(usage) - 3);
  const description = truncateEnd(spec.description, available, theme.glyphs.ellipsis);
  return (
    <Text>
      <Text color={colorName(theme, selected ? 'cyan' : undefined)}>
        {selected ? `${theme.glyphs.user} ` : '  '}
      </Text>
      <Text bold={selected} color={colorName(theme, selected ? 'cyan' : undefined)}>
        {usage}
      </Text>
      <Text dimColor>  {description}</Text>
    </Text>
  );
}
