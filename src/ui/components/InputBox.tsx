/** Pinned inline composer: prompt glyph, placeholder, grapheme-aware cursor and width windowing. */

import React from 'react';
import { Box, Text } from 'ink';
import { MAX_INPUT_ROWS } from '../layout.js';
import type { InputState } from '../inputModel.js';
import { colorName, type Theme } from '../theme.js';
import { displayWidth, graphemeWidth, splitGraphemes, truncateDisplay } from '../width.js';

export interface InputBoxProps {
  state: InputState;
  width: number;
  theme: Theme;
  active?: boolean;
  placeholder?: string;
}

export const COMPOSER_PLACEHOLDER = 'Ask OrdoDev to do anything…';

interface WindowParts {
  before: string;
  at: string;
  after: string;
  truncatedLeft: boolean;
  truncatedRight: boolean;
}

function windowLine(line: string, column: number, available: number): WindowParts {
  const graphemes = splitGraphemes(line);
  let offset = 0;
  let cursorIndex = graphemes.length;
  for (let index = 0; index < graphemes.length; index += 1) {
    if (offset === column) {
      cursorIndex = index;
      break;
    }
    offset += graphemes[index]!.length;
  }
  if (offset < column) cursorIndex = graphemes.length;
  const beforeGraphemes = graphemes.slice(0, cursorIndex);
  const atGrapheme = graphemes[cursorIndex] ?? '';
  const afterGraphemes = graphemes.slice(cursorIndex + (atGrapheme === '' ? 0 : 1));
  const totalWidth = graphemes.reduce((sum, grapheme) => sum + graphemeWidth(grapheme), 0);
  if (totalWidth <= available) {
    return {
      before: beforeGraphemes.join(''),
      at: atGrapheme,
      after: afterGraphemes.join(''),
      truncatedLeft: false,
      truncatedRight: false,
    };
  }
  const cursorWidth = atGrapheme === '' ? 1 : graphemeWidth(atGrapheme);
  const budget = Math.max(2, available);
  let leftBudget = Math.floor((budget - cursorWidth) / 2);
  if (beforeGraphemes.reduce((sum, g) => sum + graphemeWidth(g), 0) <= leftBudget) {
    leftBudget = Math.max(0, budget - cursorWidth);
  }
  let truncatedLeft = false;
  const visibleBefore: string[] = [];
  let usedLeft = 0;
  for (let index = beforeGraphemes.length - 1; index >= 0; index -= 1) {
    const grapheme = beforeGraphemes[index]!;
    const w = graphemeWidth(grapheme);
    if (usedLeft + w > leftBudget) {
      truncatedLeft = true;
      break;
    }
    visibleBefore.unshift(grapheme);
    usedLeft += w;
  }
  if (truncatedLeft && usedLeft > 0) {
    const ellipsisWidth = 1;
    while (visibleBefore.length > 0 && usedLeft + ellipsisWidth > leftBudget) {
      const removed = visibleBefore.shift()!;
      usedLeft -= graphemeWidth(removed);
    }
  }
  let rightBudget = Math.max(0, budget - usedLeft - cursorWidth - (truncatedLeft ? 1 : 0));
  const visibleAfter: string[] = [];
  let usedRight = 0;
  let truncatedRight = false;
  for (const grapheme of afterGraphemes) {
    const w = graphemeWidth(grapheme);
    if (usedRight + w > rightBudget) {
      truncatedRight = true;
      break;
    }
    visibleAfter.push(grapheme);
    usedRight += w;
  }
  return {
    before: `${truncatedLeft ? '…' : ''}${visibleBefore.join('')}`,
    at: atGrapheme,
    after: `${visibleAfter.join('')}${truncatedRight ? '…' : ''}`,
    truncatedLeft,
    truncatedRight,
  };
}

export function InputBox({
  state,
  width,
  theme,
  active = false,
  placeholder = COMPOSER_PLACEHOLDER,
}: InputBoxProps) {
  const prompt = `${theme.glyphs.prompt} `;
  const promptWidth = displayWidth(prompt);
  const continuation = ' '.repeat(promptWidth);
  const lines = state.text.split('\n');
  const beforeCursor = state.text.slice(0, state.cursor);
  const cursorLine = beforeCursor.split('\n').length - 1;
  const lastBreak = beforeCursor.lastIndexOf('\n');
  const cursorColumn = state.cursor - (lastBreak + 1);
  const windowSize = MAX_INPUT_ROWS;
  let startLine = 0;
  if (lines.length > windowSize) {
    startLine = Math.max(0, Math.min(cursorLine - windowSize + 1, lines.length - windowSize));
  }
  const visible = lines.slice(startLine, startLine + windowSize);
  const innerWidth = Math.max(4, width - promptWidth);

  if (state.text === '') {
    return (
      <Box flexDirection="column" width={width}>
        <Box flexDirection="row">
          <Text color={colorName(theme, active ? 'gray' : 'cyan')} bold>
            {prompt}
          </Text>
          <Text inverse>{' '}</Text>
          <Text dimColor>{placeholder}</Text>
        </Box>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" width={width}>
      {visible.map((lineText, offset) => {
        const lineIndex = startLine + offset;
        const isCursorLine = lineIndex === cursorLine;
        if (!isCursorLine) {
          return (
            <Box key={lineIndex} flexDirection="row">
              <Text color={colorName(theme, active ? 'gray' : 'cyan')} bold>
                {lineIndex === 0 ? prompt : continuation}
              </Text>
              <Text>{truncateDisplay(lineText, innerWidth, theme.glyphs.ellipsis)}</Text>
            </Box>
          );
        }
        const parts = windowLine(lineText, cursorColumn, innerWidth);
        const at = parts.at === '' ? ' ' : parts.at;
        return (
          <Box key={lineIndex} flexDirection="row">
            <Text color={colorName(theme, active ? 'gray' : 'cyan')} bold>
              {lineIndex === 0 ? prompt : continuation}
            </Text>
            <Text>{parts.before}</Text>
            <Text inverse>{at}</Text>
            <Text>{parts.after}</Text>
          </Box>
        );
      })}
    </Box>
  );
}
