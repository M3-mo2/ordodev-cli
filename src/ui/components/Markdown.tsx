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
import { colorName, roleColor, roleHex, type Theme } from '../theme.js';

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
      <Text bold color={block.level <= 2 ? roleColor(theme, 'accent') : undefined}>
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
  if (block.type === 'table') {
    return (
      <Box flexDirection="column">
        <Text bold color={roleColor(theme, 'accent')}>
          {block.header.join(' | ')}
        </Text>
        {block.rows.map((row, index) => (
          <Text key={index}>{row.join(' | ')}</Text>
        ))}
      </Box>
    );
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
                <Text color={roleColor(theme, 'accent')}>{prefix}</Text>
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
          <Text dimColor>{theme.glyphs.box.vertical} </Text>
          {line.tokens.length === 0 ? ' ' : line.tokens.map((token, tokenIndex) => (
            <Text key={tokenIndex} color={colorName(theme, codeColor(token.type, theme))} dimColor={token.type === 'comment'}>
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
      return roleHex(theme, 'codeKeyword');
    case 'string':
      return roleHex(theme, 'codeString');
    case 'number':
      return roleHex(theme, 'codeNumber');
    case 'comment':
      return roleHex(theme, 'codeComment');
    case 'punct':
      return roleHex(theme, 'codePunct');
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
              <Text key={index} color={roleColor(theme, 'accent')}>
                {token.text}
              </Text>
            );
          case 'link':
            return (
              <Text key={index} color={roleColor(theme, 'accentAlt')}>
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
