/** Renders parsed markdown blocks with simple syntax colouring for code fences. */

import React from 'react';
import { Box, Text } from 'ink';
import {
  parseInline,
  parseMarkdown,
  tokenizeCode,
  type CodeTokenType,
  type InlineToken,
  type MarkdownBlock,
} from '../markdown.js';
import { colorName, type Theme } from '../theme.js';

export interface MarkdownProps {
  text: string;
  theme: Theme;
}

export function Markdown({ text, theme }: MarkdownProps) {
  const blocks = React.useMemo(() => parseMarkdown(text), [text]);
  return (
    <Box flexDirection="column">
      {blocks.map((block, index) => (
        <Block key={index} block={block} theme={theme} />
      ))}
    </Box>
  );
}

function Block({ block, theme }: { block: MarkdownBlock; theme: Theme }) {
  if (block.type === 'heading') {
    return (
      <Text bold color={colorName(theme, block.level <= 2 ? 'cyan' : undefined)}>
        <Inline tokens={parseInline(block.text)} theme={theme} />
      </Text>
    );
  }
  if (block.type === 'paragraph') {
    return (
      <Text>
        <Inline tokens={parseInline(block.text)} theme={theme} />
      </Text>
    );
  }
  if (block.type === 'quote') {
    return (
      <Text dimColor italic>
        {theme.ascii ? '| ' : '│ '}
        <Inline tokens={parseInline(block.text)} theme={theme} />
      </Text>
    );
  }
  if (block.type === 'hr') {
    return <Text dimColor>{theme.ascii ? '---' : '────'}</Text>;
  }
  if (block.type === 'list') {
    return (
      <Box flexDirection="column">
        {block.items.map((item, index) => {
          const prefix = block.ordered
            ? `${block.start + index}. `
            : `${theme.glyphs.bullet} `;
          const [first, ...rest] = item.split('\n');
          return (
            <Box key={index} flexDirection="column">
              <Text>
                <Text color={colorName(theme, 'cyan')}>{prefix}</Text>
                <Inline tokens={parseInline(first ?? '')} theme={theme} />
              </Text>
              {rest.map((line, lineIndex) => (
                <Text key={lineIndex}>
                  {'  '}
                  <Inline tokens={parseInline(line)} theme={theme} />
                </Text>
              ))}
            </Box>
          );
        })}
      </Box>
    );
  }
  const lines = tokenizeCode(block.code, block.lang);
  return (
    <Box flexDirection="column" paddingLeft={1}>
      {lines.map((line, index) => (
        <Text key={index}>
          {line.tokens.length === 0 ? ' ' : line.tokens.map((token, tokenIndex) => (
            <Text key={tokenIndex} color={codeColor(token.type, theme)} dimColor={token.type === 'comment'}>
              {token.text}
            </Text>
          ))}
        </Text>
      ))}
    </Box>
  );
}

function codeColor(type: CodeTokenType, theme: Theme): string | undefined {
  switch (type) {
    case 'keyword':
      return colorName(theme, 'magenta');
    case 'string':
      return colorName(theme, 'green');
    case 'number':
      return colorName(theme, 'yellow');
    case 'comment':
      return undefined;
    case 'punct':
      return colorName(theme, 'gray');
    default:
      return undefined;
  }
}

function Inline({ tokens, theme }: { tokens: InlineToken[]; theme: Theme }) {
  return (
    <>
      {tokens.map((token, index) => {
        switch (token.type) {
          case 'bold':
            return (
              <Text key={index} bold>
                {token.text}
              </Text>
            );
          case 'italic':
            return (
              <Text key={index} italic>
                {token.text}
              </Text>
            );
          case 'code':
            return (
              <Text key={index} color={colorName(theme, 'cyan')}>
                {token.text}
              </Text>
            );
          case 'link':
            return (
              <Text key={index} color={colorName(theme, 'blue')}>
                {token.text}
              </Text>
            );
          default:
            return <Text key={index}>{token.text}</Text>;
        }
      })}
    </>
  );
}
