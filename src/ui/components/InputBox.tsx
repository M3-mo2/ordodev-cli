/** Pinned inline composer: luminous rounded box, visual-order text, grapheme caret and paste/mention chips. */

import React from 'react';
import { Box, Text } from '../ink.js';
import { MAX_INPUT_ROWS } from '../layout.js';
import { layoutComposer, type ComposerCell } from '../composer.js';
import type { InputState } from '../inputModel.js';
import { roleColor, type Theme } from '../theme.js';
import { displayWidth, truncateDisplay } from '../width.js';

export interface InputBoxProps {
  state: InputState;
  width: number;
  theme: Theme;
  placeholder?: string;
  focused?: boolean;
  active?: boolean;
  expandedPastes?: boolean;
}

export const COMPOSER_PLACEHOLDER = 'Ask OrdoDev to do anything';
export const COMPOSER_BORDER_MIN_WIDTH = 40;

export interface ComposerBorderStyle {
  colorRole: 'composerBorder';
  color?: string;
  bold: boolean;
  dim: boolean;
}

export function composerBorderStyle(
  theme: Theme,
  focused = false,
  active = false,
): ComposerBorderStyle {
  return {
    colorRole: 'composerBorder',
    color: roleColor(theme, 'composerBorder'),
    bold: true,
    dim: !(focused || active),
  };
}

export function InputBox({
  state,
  width,
  theme,
  placeholder = COMPOSER_PLACEHOLDER,
  focused = true,
  active = false,
  expandedPastes = false,
}: InputBoxProps) {
  const bordered = width >= COMPOSER_BORDER_MIN_WIDTH;
  const horizontalChrome = bordered ? 4 : 0;
  const prompt = `${theme.glyphs.prompt} `;
  const promptWidth = displayWidth(prompt);
  const continuation = ' '.repeat(promptWidth);
  const innerWidth = Math.max(4, width - horizontalChrome - promptWidth);
  const border = composerBorderStyle(theme, focused, active);
  const accent = roleColor(theme, 'accent');
  const accentAlt = roleColor(theme, 'accentAlt');
  const layout = layoutComposer(state, innerWidth, { maxRows: MAX_INPUT_ROWS });
  const visibleRows = layout.rows.slice(layout.visibleStart, layout.visibleEnd);
  const hiddenTotal = layout.hiddenAbove + layout.hiddenBelow;
  const overflowText = `${theme.glyphs.ellipsis} +${hiddenTotal} lines`;

  const renderRow = (
    cells: readonly ComposerCell[],
    rowIndex: number,
    rowCaretCell: number | undefined,
  ) => {
    const parts: React.ReactNode[] = [];
    const hasCaret = rowIndex === layout.cursorRow && rowCaretCell !== undefined;
    const caretAtEnd = hasCaret && rowCaretCell! >= cells.length;
    cells.forEach((cell, index) => {
      const color = cell.kind === 'mention' ? accent : cell.kind === 'paste' ? accentAlt : undefined;
      const inverse = hasCaret && rowCaretCell === index;
      parts.push(
        <Text key={`${index}-${cell.logicalStart}`} color={color} bold={cell.kind !== 'text'} inverse={inverse}>
          {cell.text}
        </Text>,
      );
    });
    if (caretAtEnd) {
      parts.push(
        <Text key="caret-end" inverse>
          {' '}
        </Text>,
      );
    }
    return parts;
  };

  const content =
    state.text === '' ? (
      <Box flexDirection="column">
        <Box flexDirection="row">
          <Text bold color={accent}>
            {prompt}
          </Text>
          <Text inverse>{' '}</Text>
          <Text dimColor>{truncateDisplay(placeholder, Math.max(4, innerWidth - 1), theme.glyphs.ellipsis)}</Text>
        </Box>
      </Box>
    ) : (
      <Box flexDirection="column">
        {state.notice && (
          <Box flexDirection="row">
            <Text color={roleColor(theme, 'warning')}>{continuation}</Text>
            <Text color={roleColor(theme, 'warning')}>
              {truncateDisplay(state.notice, innerWidth, theme.glyphs.ellipsis)}
            </Text>
          </Box>
        )}
        {layout.hiddenAbove > 0 && layout.hiddenBelow === 0 && (
          <Box flexDirection="row">
            <Text color={accent}>{continuation}</Text>
            <Text dimColor>{overflowText}</Text>
          </Box>
        )}
        {visibleRows.map((row, offset) => {
          const globalRow = layout.visibleStart + offset;
          const prefix = globalRow === 0 ? prompt : continuation;
          const padLeft = row.direction === 'rtl' ? Math.max(0, innerWidth - row.width) : 0;
          return (
            <Box key={globalRow} flexDirection="row">
              <Text bold color={accent}>
                {prefix}
              </Text>
              {padLeft > 0 && <Text>{' '.repeat(padLeft)}</Text>}
              {renderRow(row.cells, globalRow, row.caretCell)}
            </Box>
          );
        })}
        {layout.hiddenBelow > 0 && (
          <Box flexDirection="row">
            <Text color={accent}>{continuation}</Text>
            <Text dimColor>{overflowText}</Text>
          </Box>
        )}
        {expandedPastes && (state.pastes?.length ?? 0) > 0 && (
          <Box flexDirection="row">
            <Text color={accentAlt}>{continuation}</Text>
            <Text dimColor italic>
              {truncateDisplay(
                `${state.pastes![0]!.text.split('\n').slice(0, 3).join(' ⏎ ')}${state.pastes![0]!.lines > 3 ? ' …' : ''}`,
                innerWidth,
                theme.glyphs.ellipsis,
              )}
            </Text>
          </Box>
        )}
      </Box>
    );

  if (!bordered) {
    return (
      <Box flexDirection="column" width={width}>
        {content}
      </Box>
    );
  }
  return (
    <Box
      flexDirection="column"
      width={width}
      borderStyle={theme.ascii ? 'classic' : 'round'}
      borderColor={border.color}
      borderDimColor={border.dim}
      paddingX={1}
    >
      {content}
    </Box>
  );
}
