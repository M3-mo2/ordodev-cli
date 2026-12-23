/** Pinned input box with block caret, multiline windowing and visible cursor. */

import React from 'react';
import { Box, Text } from 'ink';
import { MAX_INPUT_ROWS } from '../layout.js';
import { inputCursorSlice, type InputState } from '../inputModel.js';
import { colorName, type Theme } from '../theme.js';

export interface InputBoxProps {
  state: InputState;
  width: number;
  theme: Theme;
  active?: boolean;
}

export function InputBox({ state, width, theme, active = false }: InputBoxProps) {
  const lines = state.text.split('\n');
  const { line: cursorLine, column } = inputCursorSlice(state);
  const windowSize = MAX_INPUT_ROWS;
  let startLine = 0;
  if (lines.length > windowSize) {
    startLine = Math.max(0, Math.min(cursorLine - windowSize + 1, lines.length - windowSize));
  }
  const visible = lines.slice(startLine, startLine + windowSize);

  return (
    <Box flexDirection="column" width={width}>
      {visible.map((lineText, offset) => {
        const lineIndex = startLine + offset;
        const isCursorLine = lineIndex === cursorLine;
        const before = isCursorLine ? lineText.slice(0, column) : lineText;
        const atRaw = isCursorLine ? lineText.slice(column, column + 1) : '';
        const after = isCursorLine ? lineText.slice(column + 1) : '';
        const at = atRaw === '' || atRaw === '\n' ? ' ' : atRaw;
        return (
          <Box key={lineIndex} flexDirection="row">
            <Text color={colorName(theme, active ? 'gray' : 'cyan')} bold>
              {lineIndex === 0 ? `${theme.glyphs.user} ` : '  '}
            </Text>
            {isCursorLine ? (
              <>
                <Text>{before}</Text>
                <Text inverse>{at}</Text>
                <Text>{after}</Text>
              </>
            ) : (
              <Text>{lineText}</Text>
            )}
          </Box>
        );
      })}
    </Box>
  );
}
