/** Renders parsed markdown blocks through the shared styled-cluster layout pipeline. */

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
import { layoutStyledRuns, type StyledGrapheme, type TextStyle } from '../textLayout.js';
import { renderMarkdownTableLines, type StyledLine } from '../entryLines.js';
import { colorName, roleColor, roleHex, type Theme } from '../theme.js';
import { displayWidth } from '../width.js';

export interface MarkdownProps {
  text: string;
  theme: Theme;
  width?: number;
}

interface Run {
  text: string;
  style?: TextStyle;
}

function inlineRuns(tokens: InlineToken[], theme: Theme, base: TextStyle = {}): Run[] {
  const runs: Run[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'bold':
        runs.push({ text: token.text, style: { ...base, bold: true } });
        break;
      case 'italic':
        runs.push({ text: token.text, style: { ...base, italic: true } });
        break;
      case 'code':
        runs.push({ text: token.text, style: { ...base, color: roleHex(theme, 'codeInline'), dim: true } });
        break;
      case 'link':
        runs.push({ text: token.text, style: { ...base, color: roleHex(theme, 'accentAlt') } });
        break;
      default:
        runs.push({ text: token.text, style: base });
    }
  }
  return runs;
}

function renderGraphemes(line: readonly StyledGrapheme[], theme: Theme) {
  return line.map((grapheme, index) => (
    <Text
      key={index}
      color={colorName(theme, grapheme.style.color)}
      backgroundColor={colorName(theme, grapheme.style.bg)}
      dimColor={grapheme.style.dim}
      bold={grapheme.style.bold}
      italic={grapheme.style.italic}
      inverse={grapheme.style.inverse}
      strikethrough={grapheme.style.strike}
    >
      {grapheme.text}
    </Text>
  ));
}

function LayoutRuns({
  runs,
  width,
  theme,
  options,
}: {
  runs: Run[];
  width: number;
  theme: Theme;
  options?: Parameters<typeof layoutStyledRuns>[2];
}) {
  const layout = layoutStyledRuns(runs, width, options);
  return (
    <>
      {layout.lines.map((line, index) => (
        <Text key={index}>{renderGraphemes(line, theme)}</Text>
      ))}
    </>
  );
}

export function Markdown({ text, theme, width = 80 }: MarkdownProps) {
  const blocks = React.useMemo(() => parseMarkdown(text), [text]);
  return (
    <Box flexDirection="column">
      {blocks.map((block, index) => (
        <Block key={index} block={block} theme={theme} width={width} />
      ))}
    </Box>
  );
}

function Block({ block, theme, width }: { block: MarkdownBlock; theme: Theme; width: number }) {
  if (block.type === 'heading') {
    const base: TextStyle = {
      bold: true,
      color: block.level <= 2 ? roleHex(theme, 'accent') : undefined,
    };
    return <LayoutRuns runs={inlineRuns(parseInline(block.text), theme, base)} width={width} theme={theme} />;
  }
  if (block.type === 'paragraph') {
    return <LayoutRuns runs={inlineRuns(parseInline(block.text), theme)} width={width} theme={theme} />;
  }
  if (block.type === 'quote') {
    const prefix = theme.ascii ? '| ' : '│ ';
    const base: TextStyle = { dim: true, italic: true };
    const runs = [
      { text: prefix, style: base },
      ...inlineRuns(parseInline(block.text), theme, base),
    ];
    return (
      <LayoutRuns
        runs={runs}
        width={width}
        theme={theme}
        options={{ continuationIndent: displayWidth(prefix) }}
      />
    );
  }
  if (block.type === 'hr') {
    return <Text dimColor>{theme.ascii ? '---' : '────'}</Text>;
  }
  if (block.type === 'table') {
    const lines = renderMarkdownTableLines(block, width, theme);
    return (
      <Box flexDirection="column">
        {lines.map((line: StyledLine, index: number) => (
          <Text key={index}>
            {line.segments.map((segment, segmentIndex) => (
              <Text
                key={segmentIndex}
                color={colorName(theme, segment.color)}
                backgroundColor={colorName(theme, segment.bg)}
                dimColor={segment.dim}
                bold={segment.bold}
                italic={segment.italic}
                inverse={segment.inverse}
                strikethrough={segment.strike}
              >
                {segment.text}
              </Text>
            ))}
          </Text>
        ))}
      </Box>
    );
  }
  if (block.type === 'list') {
    return (
      <Box flexDirection="column">
        {block.items.map((item, index) => {
          const marker = block.ordered ? `${block.start + index}. ` : `${theme.glyphs.bullet} `;
          const [first, ...rest] = item.split('\n');
          const firstRuns = [
            { text: marker, style: { color: roleHex(theme, 'accent') } },
            ...inlineRuns(parseInline(first ?? ''), theme),
          ];
          return (
            <Box key={index} flexDirection="column">
              <LayoutRuns
                runs={firstRuns}
                width={width}
                theme={theme}
                options={{ continuationIndent: displayWidth(marker) }}
              />
              {rest.map((line, lineIndex) => (
                <LayoutRuns
                  key={lineIndex}
                  runs={[{ text: '  ' }, ...inlineRuns(parseInline(line), theme)]}
                  width={width}
                  theme={theme}
                  options={{ continuationIndent: 2 }}
                />
              ))}
            </Box>
          );
        })}
      </Box>
    );
  }
  const lines = tokenizeCode(block.code, block.lang);
  const box = theme.glyphs.box;
  const borderColor = roleHex(theme, 'codeBorder');
  const accent = roleHex(theme, 'accent');
  const label = ` ${(block.lang || 'code').trim()} `;
  const rem = Math.max(0, width - 3 - displayWidth(label));
  const inner = Math.max(2, width - 4);
  return (
    <Box flexDirection="column">
      <Text color={borderColor}>
        <Text color={accent}>
          {box.topLeft}
          {box.horizontal}
        </Text>
        <Text color={accent} bold>
          {label}
        </Text>
        {box.horizontal.repeat(rem)}
        {box.topRight}
      </Text>
      {lines.map((line, index) => {
        const tokens =
          line.tokens.length === 0
            ? [<Text key="empty"> </Text>]
            : line.tokens.map((token, tokenIndex) => (
                <Text
                  key={tokenIndex}
                  color={colorName(theme, codeColor(token.type, theme))}
                  dimColor={token.type === 'comment'}
                >
                  {token.text}
                </Text>
              ));
        const lineText = line.tokens.map((token) => token.text).join('');
        const pad = Math.max(0, inner - displayWidth(lineText));
        return (
          <Text key={index}>
            <Text color={accent}>{box.vertical}</Text>
            <Text> </Text>
            {tokens}
            {' '.repeat(pad + 1)}
            <Text color={borderColor}>{box.vertical}</Text>
          </Text>
        );
      })}
      <Text color={borderColor}>
        {box.bottomLeft}
        {box.horizontal.repeat(Math.max(0, width - 2))}
        {box.bottomRight}
      </Text>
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
    case 'operator':
      return roleHex(theme, 'codeOperator');
    case 'function':
      return roleHex(theme, 'codeFunction');
    case 'type':
      return roleHex(theme, 'codeType');
    case 'operator':
      return roleHex(theme, 'codeOperator');
    case 'function':
      return roleHex(theme, 'codeFunction');
    case 'type':
      return roleHex(theme, 'codeType');
    default:
      return undefined;
  }
}
