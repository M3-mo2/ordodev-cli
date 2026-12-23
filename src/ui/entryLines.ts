/** Pure entry -> styled display lines renderer shared by live Ink and static stdout output. */

import type { TranscriptEntry } from '../core/types.js';
import { bidiText } from './bidi.js';
import { buildDiff, diffNumberWidth, formatDiffLine } from './diff.js';
import { parseInline, parseMarkdown, tokenizeCode, type InlineToken } from './markdown.js';
import { formatElapsed, formatTokenCount } from './spinner.js';
import { colorName, type Theme } from './theme.js';
import { asArgsRecord, formatToolSummary, summarizeToolResult, toolStatusColor } from './toolFormat.js';
import { displayWidth, graphemeWidth, splitGraphemes, truncateDisplay, wrapText } from './width.js';

export interface StyledSegment {
  text: string;
  color?: string;
  dim?: boolean;
  bold?: boolean;
  italic?: boolean;
  inverse?: boolean;
}

export interface StyledLine {
  segments: StyledSegment[];
}

export interface EntryRenderOptions {
  expanded?: boolean;
  live?: boolean;
  reasoningElapsedMs?: number;
  reasoningTokens?: number;
}

export const MAX_REASONING_LINES = 8;

function segment(text: string, style: Omit<StyledSegment, 'text'> = {}): StyledSegment {
  return { text, ...style };
}

function lineFromText(text: string, style: Omit<StyledSegment, 'text'> = {}): StyledLine {
  return { segments: [segment(text, style)] };
}

function mergeSegments(segments: StyledSegment[]): StyledSegment[] {
  const result: StyledSegment[] = [];
  for (const seg of segments) {
    if (seg.text === '') continue;
    const previous = result[result.length - 1];
    if (
      previous &&
      previous.color === seg.color &&
      previous.dim === seg.dim &&
      previous.bold === seg.bold &&
      previous.italic === seg.italic &&
      previous.inverse === seg.inverse
    ) {
      previous.text += seg.text;
    } else {
      result.push({ ...seg });
    }
  }
  return result.length > 0 ? result : [segment('')];
}

interface Unit {
  g: string;
  style: Omit<StyledSegment, 'text'>;
}

function styleOf(seg: StyledSegment): Omit<StyledSegment, 'text'> {
  return {
    color: seg.color,
    dim: seg.dim,
    bold: seg.bold,
    italic: seg.italic,
    inverse: seg.inverse,
  };
}

function flattenSegments(segments: StyledSegment[]): Unit[][] {
  const lines: Unit[][] = [[]];
  for (const seg of segments) {
    const style = styleOf(seg);
    const parts = seg.text.split('\n');
    parts.forEach((part, index) => {
      if (index > 0) lines.push([]);
      for (const grapheme of splitGraphemes(part)) {
        lines[lines.length - 1]!.push({ g: grapheme, style });
      }
    });
  }
  return lines;
}

function unitsToLine(units: Unit[]): StyledLine {
  const segments: StyledSegment[] = units.map((unit) => ({
    text: unit.g,
    ...unit.style,
  }));
  return { segments: mergeSegments(segments) };
}

function wrapUnits(units: Unit[], width: number): StyledLine[] {
  const limit = Math.max(1, Math.floor(width));
  if (units.length === 0) return [{ segments: [segment('')] }];
  const lines: Unit[][] = [];
  let current: Unit[] = [];
  let currentWidth = 0;

  for (const unit of units) {
    let pending = unit;
    for (;;) {
      const unitWidth = graphemeWidth(pending.g);
      if (current.length === 0 || currentWidth + unitWidth <= limit) {
        current.push(pending);
        currentWidth += unitWidth;
        break;
      }
      let spaceIndex = -1;
      for (let index = current.length - 1; index >= 0; index -= 1) {
        if (current[index]!.g === ' ') {
          spaceIndex = index;
          break;
        }
      }
      if (spaceIndex > 0) {
        lines.push(current.slice(0, spaceIndex));
        const carried = current.slice(spaceIndex + 1);
        current = carried;
        currentWidth = carried.reduce((sum, item) => sum + graphemeWidth(item.g), 0);
        continue;
      }
      lines.push(current);
      current = [];
      currentWidth = 0;
    }
  }
  if (current.length > 0) lines.push(current);
  return lines.length > 0 ? lines.map(unitsToLine) : [{ segments: [segment('')] }];
}

export function wrapStyledSegments(segments: StyledSegment[], width: number): StyledLine[] {
  const result: StyledLine[] = [];
  for (const units of flattenSegments(segments)) {
    result.push(...wrapUnits(units, width));
  }
  return result;
}

export function styledLineText(line: StyledLine): string {
  return line.segments.map((seg) => seg.text).join('');
}

export function styledLinesText(lines: StyledLine[]): string {
  return lines.map(styledLineText).join('\n');
}

export function clipStyledLines(lines: StyledLine[], maxLines: number, theme: Theme): StyledLine[] {
  const limit = Math.max(1, Math.floor(maxLines));
  if (lines.length <= limit) return lines;
  if (limit === 1) {
    return [{ segments: [segment(theme.glyphs.ellipsis + ` +${lines.length - 1} lines`, { dim: true })] }];
  }
  const visible = lines.slice(0, limit - 1);
  const hidden = lines.length - visible.length;
  return [
    ...visible,
    { segments: [segment(`${theme.glyphs.ellipsis} +${hidden} lines`, { dim: true })] },
  ];
}

function inlineSegments(tokens: InlineToken[], theme: Theme): StyledSegment[] {
  const segments: StyledSegment[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'bold':
        segments.push(segment(bidiText(token.text), { bold: true }));
        break;
      case 'italic':
        segments.push(segment(bidiText(token.text), { italic: true }));
        break;
      case 'code':
        segments.push(segment(bidiText(token.text, { forceLtr: true }), { color: 'cyan' }));
        break;
      case 'link':
        segments.push(segment(bidiText(token.text), { color: 'blue' }));
        break;
      default:
        segments.push(segment(bidiText(token.text)));
    }
  }
  if (segments.length === 0) segments.push(segment(''));
  return segments;
}

function renderMarkdownLines(text: string, width: number, theme: Theme): StyledLine[] {
  const blocks = parseMarkdown(text);
  const lines: StyledLine[] = [];
  const safeWidth = Math.max(8, width);
  for (const block of blocks) {
    switch (block.type) {
      case 'heading': {
        const base = { bold: true, color: block.level <= 2 ? 'cyan' : undefined };
        const segments = inlineSegments(parseInline(block.text), theme).map((seg) => ({ ...seg, ...base }));
        lines.push(...wrapStyledSegments(segments, safeWidth));
        break;
      }
      case 'paragraph': {
        const segments = inlineSegments(parseInline(block.text), theme);
        lines.push(...wrapStyledSegments(segments, safeWidth));
        break;
      }
      case 'quote': {
        const prefix = theme.ascii ? '| ' : '│ ';
        const inner = inlineSegments(parseInline(block.text), theme).map((seg) => ({
          ...seg,
          dim: true,
          italic: true,
        }));
        const wrapped = wrapStyledSegments(inner, Math.max(4, safeWidth - 2));
        for (const wrappedLine of wrapped) {
          lines.push({
            segments: mergeSegments([segment(prefix, { dim: true, italic: true }), ...wrappedLine.segments]),
          });
        }
        break;
      }
      case 'hr':
        lines.push(lineFromText(theme.ascii ? '---' : '────', { dim: true }));
        break;
      case 'list': {
        block.items.forEach((item, index) => {
          const marker = block.ordered ? `${block.start + index}. ` : `${theme.glyphs.bullet} `;
          const itemLines = item.split('\n');
          const first = inlineSegments(parseInline(itemLines[0] ?? ''), theme);
          const markerWidth = displayWidth(marker);
          const wrapped = wrapStyledSegments(first, Math.max(4, safeWidth - markerWidth));
          wrapped.forEach((wrappedLine, lineIndex) => {
            const prefix = lineIndex === 0 ? marker : ' '.repeat(markerWidth);
            lines.push({
              segments: mergeSegments([
                segment(prefix, { color: lineIndex === 0 ? 'cyan' : undefined }),
                ...wrappedLine.segments,
              ]),
            });
          });
          for (const rest of itemLines.slice(1)) {
            const restSegments = inlineSegments(parseInline(rest), theme);
            const restWrapped = wrapStyledSegments(restSegments, Math.max(4, safeWidth - 2));
            for (const restLine of restWrapped) {
              lines.push({ segments: mergeSegments([segment('  '), ...restLine.segments]) });
            }
          }
        });
        break;
      }
      case 'code': {
        const codeLines = tokenizeCode(block.code, block.lang);
        for (const codeLine of codeLines) {
          const segments: StyledSegment[] = [];
          for (const token of codeLine.tokens) {
            const text = bidiText(token.text, { forceLtr: true });
            switch (token.type) {
              case 'keyword':
                segments.push(segment(text, { color: 'magenta' }));
                break;
              case 'string':
                segments.push(segment(text, { color: 'green' }));
                break;
              case 'number':
                segments.push(segment(text, { color: 'yellow' }));
                break;
              case 'comment':
                segments.push(segment(text, { dim: true }));
                break;
              case 'punct':
                segments.push(segment(text, { color: 'gray' }));
                break;
              default:
                segments.push(segment(text));
            }
          }
          const raw: StyledLine = { segments: mergeSegments(segments) };
          const available = Math.max(4, safeWidth - 1);
          lines.push({
            segments: [
              segment(' '),
              ...truncateStyledLine(raw, available).segments,
            ],
          });
        }
        break;
      }
      default:
        break;
    }
  }
  return lines.length > 0 ? lines : [lineFromText('')];
}

function truncateStyledLine(line: StyledLine, width: number): StyledLine {
  const text = styledLineText(line);
  if (displayWidth(text) <= width) return line;
  const truncated = truncateDisplay(text, width, '…');
  return { segments: [segment(truncated, styleOf(line.segments[0] ?? segment('')))] };
}

function prefixedLines(lines: StyledLine[], firstPrefix: string, restPrefix: string, theme: Theme, color?: string): StyledLine[] {
  return lines.map((line, index) => ({
    segments: mergeSegments([
      segment(index === 0 ? firstPrefix : restPrefix, { color: index === 0 ? color : undefined }),
      ...line.segments,
    ]),
  }));
}

function renderUser(entry: TranscriptEntry, width: number, theme: Theme): StyledLine[] {
  const prefix = `${theme.glyphs.user} `;
  const prefixWidth = displayWidth(prefix);
  const segments = [segment(bidiText(entry.text))];
  const wrapped = wrapStyledSegments(segments, Math.max(4, width - prefixWidth));
  return wrapped.map((line, index) => ({
    segments: mergeSegments([
      segment(index === 0 ? prefix : ' '.repeat(prefixWidth), {
        dim: index === 0,
        bold: index === 0,
      }),
      ...line.segments,
    ]),
  }));
}

function renderReasoning(entry: TranscriptEntry, width: number, theme: Theme, options: EntryRenderOptions): StyledLine[] {
  const tokens = options.reasoningTokens ?? Math.max(1, Math.round(entry.text.length / 4));
  const elapsed = options.reasoningElapsedMs;
  const live = options.live === true;
  const expanded = options.expanded === true;
  const label = live ? 'Thinking' : 'Thought';
  const meta =
    elapsed === undefined
      ? `${formatTokenCount(tokens)} tokens`
      : `${formatElapsed(elapsed)} · ${formatTokenCount(tokens)} tokens`;
  const header: StyledLine = {
    segments: mergeSegments([
      segment(`${theme.glyphs.assistant} `, { color: live ? 'cyan' : undefined, dim: !live }),
      segment(`${label} (${meta})`, { dim: true }),
    ]),
  };
  const allLines = entry.text.split('\n');
  const short = allLines.length <= 2;
  const showBody = live || expanded || short;
  if (!showBody) return [header];
  const wrappedBody: string[] = [];
  for (const rawLine of allLines) {
    wrappedBody.push(...wrapText(bidiText(rawLine), Math.max(4, width - 2)));
  }
  const limit = live ? MAX_REASONING_LINES : expanded ? Math.max(MAX_REASONING_LINES, wrappedBody.length) : 2;
  const visible = wrappedBody.slice(0, limit);
  const hidden = Math.max(0, wrappedBody.length - visible.length);
  const lines = [header];
  for (const rawLine of visible) {
    lines.push(lineFromText(`  ${rawLine}`, { dim: true, italic: true }));
  }
  if (hidden > 0) {
    lines.push(lineFromText(`  ${theme.glyphs.ellipsis} +${hidden} lines`, { dim: true }));
  }
  return lines;
}

function toolAction(tool: NonNullable<TranscriptEntry['tool']>): { label: string; isDiff: boolean } {
  const record = asArgsRecord(tool.arguments);
  const status = tool.status;
  const running = status === 'running' || status === 'awaiting_approval';
  const path = record && typeof record.path === 'string' ? record.path : '';
  const command = record && typeof record.command === 'string' ? record.command : '';
  const pattern = record && typeof record.pattern === 'string' ? record.pattern : '';
  switch (tool.name) {
    case 'run_command':
      return { label: `${running ? 'Running' : 'Ran'} ${command || 'command'}`, isDiff: false };
    case 'read_file':
      return { label: `${running ? 'Reading' : 'Read'} ${path || 'file'}`, isDiff: false };
    case 'write_file':
    case 'edit_file':
      return { label: `${running ? 'Editing' : 'Edited'} ${path || 'file'}`, isDiff: true };
    case 'list_files':
      return { label: `${running ? 'Listing files in' : 'Listed files in'} ${path || '.'}`, isDiff: false };
    case 'grep':
      return {
        label: `${running ? 'Searching for' : 'Searched for'} ${pattern || 'pattern'}${path ? ` in ${path}` : ''}`,
        isDiff: false,
      };
    default: {
      const summary = formatToolSummary(tool.name, tool.arguments, 48);
      return { label: `${running ? 'Running' : 'Ran'} ${tool.name}${summary ? ` ${summary}` : ''}`, isDiff: false };
    }
  }
}

function renderTool(entry: TranscriptEntry, width: number, theme: Theme, options: EntryRenderOptions): StyledLine[] {
  if (!entry.tool) return [lineFromText(entry.text, { dim: true })];
  const tool = entry.tool;
  const action = toolAction(tool);
  const statusColor = toolStatusColor(tool.status);
  const safeWidth = Math.max(8, width);
  const diff = buildDiff(tool.name, tool.arguments, { maxLines: options.expanded ? 30 : 8 });
  const failed = tool.status === 'error' || tool.status === 'denied';
  const bullet = theme.glyphs.bullet;
  const headerLabel = diff ? `${action.label} (+${diff.added} -${diff.removed})` : action.label;
  const lines: StyledLine[] = [
    {
      segments: mergeSegments([
        segment(`${bullet} `, { color: statusColor, dim: tool.status === 'running' }),
        segment(bidiText(headerLabel, { forceLtr: true }), { bold: true }),
      ]),
    },
  ];
  if (diff) {
    const numberWidth = diffNumberWidth(diff.lines);
    for (const diffLine of diff.lines) {
      const text = formatDiffLine(diffLine, numberWidth);
      const color = diffLine.kind === 'add' ? 'green' : diffLine.kind === 'del' ? 'red' : undefined;
      lines.push(
        lineFromText(`    ${bidiText(truncateDisplay(text, safeWidth - 4), { forceLtr: true })}`, {
          color,
          dim: diffLine.kind === 'context' || diffLine.kind === 'header',
        }),
      );
    }
    if (diff.hidden > 0) {
      lines.push(lineFromText(`    ${theme.glyphs.ellipsis} +${diff.hidden} lines`, { dim: true }));
    }
  }
  const result = tool.result;
  if (result && result.length > 0 && (!diff || failed)) {
    const summary = summarizeToolResult(result, {
      expanded: options.expanded || tool.status === 'running',
      width: Math.max(10, safeWidth - 6),
      ellipsis: theme.glyphs.ellipsis,
      fromEnd: tool.name === 'run_command',
    });
    summary.lines.forEach((lineText, index) => {
      const prefix = index === 0 ? '  └ ' : '    ';
      lines.push(
        lineFromText(`${prefix}${bidiText(truncateDisplay(lineText, safeWidth - prefix.length), { forceLtr: true })}`, {
          color: failed ? 'red' : undefined,
          dim: !failed,
        }),
      );
    });
    if (summary.hidden > 0) {
      lines.push(lineFromText(`    ${theme.glyphs.ellipsis} +${summary.hidden} lines`, { dim: true }));
    }
  }
  return lines;
}

export function renderEntryLines(
  entry: TranscriptEntry,
  width: number,
  theme: Theme,
  options: EntryRenderOptions = {},
): StyledLine[] {
  const safeWidth = Math.max(8, width);
  switch (entry.kind) {
    case 'user':
      return renderUser(entry, safeWidth, theme);
    case 'assistant': {
      const body = renderMarkdownLines(entry.text, safeWidth - 2, theme);
      return prefixedLines(body, `${theme.glyphs.assistant} `, '  ', theme);
    }
    case 'reasoning':
      return renderReasoning(entry, safeWidth, theme, options);
    case 'tool':
      return renderTool(entry, safeWidth, theme, options);
    case 'error': {
      const segments = [segment(bidiText(` ${entry.text}`))];
      const wrapped = wrapStyledSegments(segments, Math.max(4, safeWidth - 1));
      return wrapped.map((line) => ({
        segments: mergeSegments([
          segment(theme.glyphs.toolError, { color: 'red' }),
          ...line.segments.map((seg) => ({ ...seg, color: seg.color ?? 'red' })),
        ]),
      }));
    }
    default: {
      const segments = [segment(bidiText(entry.text))];
      return wrapStyledSegments(segments, safeWidth).map((line) => ({
        segments: line.segments.map((seg) => ({ ...seg, dim: true })),
      }));
    }
  }
}

const ANSI_COLORS: Record<string, string> = {
  black: '30',
  red: '31',
  green: '32',
  yellow: '33',
  blue: '34',
  magenta: '35',
  cyan: '36',
  white: '37',
  gray: '90',
  grey: '90',
};

function segmentToAnsi(seg: StyledSegment, theme: Theme): string {
  if (!theme.color) return seg.text;
  const codes: string[] = [];
  if (seg.bold) codes.push('1');
  if (seg.dim) codes.push('2');
  if (seg.italic) codes.push('3');
  if (seg.inverse) codes.push('7');
  const color = seg.color ? ANSI_COLORS[seg.color] : undefined;
  if (color) codes.push(color);
  if (codes.length === 0) return seg.text;
  return `\x1b[${codes.join(';')}m${seg.text}\x1b[0m`;
}

export function styledLineToAnsi(line: StyledLine, theme: Theme): string {
  return line.segments.map((seg) => segmentToAnsi(seg, theme)).join('');
}

export function styledLinesToAnsi(lines: StyledLine[], theme: Theme): string {
  return lines.map((line) => styledLineToAnsi(line, theme)).join('\n');
}

export function renderEntryAnsi(
  entry: TranscriptEntry,
  width: number,
  theme: Theme,
  options: EntryRenderOptions = {},
): string {
  return styledLinesToAnsi(renderEntryLines(entry, width, theme, options), theme);
}

export function segmentInkColor(theme: Theme, color: string | undefined): string | undefined {
  return colorName(theme, color);
}

export { formatElapsed };
