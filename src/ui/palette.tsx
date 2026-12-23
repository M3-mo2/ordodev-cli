/** Slash-command palette popup above the input (rounded box, filtered rows, accent selection). */

import React from 'react';
import { Box, Text } from 'ink';
import { commandUsage, matchCommands, type SlashCommandSpec } from '../cli/slashCommands.js';
import { clamp } from './layout.js';
import { layoutStyledRuns } from './textLayout.js';
import { displayWidth, truncateDisplay } from './width.js';
import { colorName, roleColor, selectionColors, type Theme } from './theme.js';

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

export interface PaletteRowStyle {
  marker: string;
  markerColor?: string;
  nameColor?: string;
  descriptionColor?: string;
  backgroundColor?: string;
  foregroundColor?: string;
  bold: boolean;
  dimDescription: boolean;
  inverse: boolean;
}

export function paletteRowStyle(theme: Theme, selected: boolean): PaletteRowStyle {
  const selection = selectionColors(theme, selected);
  return {
    marker: selected ? `${theme.glyphs.user} ` : '  ',
    markerColor: selected ? selection.foreground : roleColor(theme, 'accentAlt'),
    nameColor: selected ? selection.foreground : roleColor(theme, 'accent'),
    descriptionColor: selected ? selection.foreground : roleColor(theme, 'description'),
    backgroundColor: selection.background,
    foregroundColor: selection.foreground,
    bold: selection.bold,
    dimDescription: !selected,
    inverse: selection.inverse,
  };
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
  const styles = paletteRowStyle(theme, selected);
  const pad = ' '.repeat(Math.max(2, nameColumn - displayWidth(usage) + 2));
  const prefix = styles.marker;
  const available = Math.max(8, width - displayWidth(prefix) - nameColumn - 2);
  const description = truncateDisplay(spec.description, available, theme.glyphs.ellipsis);
  const runs = [
    { text: prefix, style: { color: styles.markerColor, bg: styles.backgroundColor, bold: styles.bold } },
    { text: usage, style: { color: styles.nameColor, bg: styles.backgroundColor, bold: styles.bold } },
    { text: pad, style: { bg: styles.backgroundColor } },
    {
      text: description,
      style: {
        color: styles.descriptionColor,
        bg: styles.backgroundColor,
        dim: styles.dimDescription,
      },
    },
  ];
  const layout = layoutStyledRuns(runs, width, { align: 'auto' });
  return (
    <Box flexDirection="column">
      {layout.lines.map((line, lineIndex) => (
        <Text
          key={lineIndex}
          bold={styles.bold}
          backgroundColor={styles.backgroundColor}
          color={styles.foregroundColor}
        >
          {line.map((grapheme, index) => (
            <Text
              key={index}
              color={colorName(theme, grapheme.style.color)}
              backgroundColor={colorName(theme, grapheme.style.bg)}
              bold={grapheme.style.bold}
              dimColor={grapheme.style.dim}
            >
              {grapheme.text}
            </Text>
          ))}
        </Text>
      ))}
    </Box>
  );
}
