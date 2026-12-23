/** Pure entry -> styled display lines renderer shared by live Ink and static stdout output. */

import type { TranscriptEntry } from '../core/types.js';
import { bidiText } from './bidi.js';
import { buildDiff, diffLineBackground, diffLineColor, diffNumberWidth, formatDiffLine } from './diff.js';
import { parseInline, parseMarkdown, tokenizeCode, type InlineToken } from './markdown.js';
import { animatedEllipsis, formatElapsed, formatTokenCount } from './spinner.js';
import { ansiColorCode, shimmerSegments } from './gradient.js';
import { colorName, roleColor, roleHex, type Theme } from './theme.js';
import { asArgsRecord, formatToolSummary, summarizeToolResult, toolStatusColor } from './toolFormat.js';
import { displayWidth, graphemeWidth, splitGraphemes, truncateDisplay, wrapText } from './width.js';

export interface StyledSegment {
  text: string;
  color?: string;
  bg?: string;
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
  tick?: number;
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
      previous.bg === seg.bg &&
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
    bg: seg.bg,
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
        segments.push(segment(bidiText(token.text, { forceLtr: true }), { color: roleHex(theme, 'accent') }));
        break;
      case 'link':
        segments.push(segment(bidiText(token.text), { color: roleHex(theme, 'accentAlt') }));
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
        const base = { bold: true, color: block.level <= 2 ? roleHex(theme, 'accent') : undefined };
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
                segment(prefix, { color: lineIndex === 0 ? roleHex(theme, 'accent') : undefined }),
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
                segments.push(segment(text, { color: roleHex(theme, 'codeKeyword') }));
                break;
              case 'string':
                segments.push(segment(text, { color: roleHex(theme, 'codeString') }));
                break;
              case 'number':
                segments.push(segment(text, { color: roleHex(theme, 'codeNumber') }));
                break;
              case 'comment':
                segments.push(segment(text, { color: roleHex(theme, 'codeComment'), dim: true }));
                break;
              case 'punct':
                segments.push(segment(text, { color: roleHex(theme, 'codePunct') }));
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

export function truncateStyledLine(line: StyledLine, width: number, ellipsis = '…'): StyledLine {
  const text = styledLineText(line);
  if (displayWidth(text) <= width) return line;
  const truncated = truncateDisplay(text, width, ellipsis);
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
        color: index === 0 ? roleHex(theme, 'user') : undefined,
        bg: index === 0 && theme.color ? roleHex(theme, 'userBg') : undefined,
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
  const tokenCount = formatTokenCount(tokens);
  const collapsedMeta =
    elapsed === undefined ? `${tokenCount} tokens` : `${formatElapsed(elapsed)} · ${tokenCount} tokens`;
  const liveMeta =
    elapsed === undefined
      ? `${theme.glyphs.scrollUp}${tokenCount}`
      : `${formatElapsed(elapsed)}${theme.ascii ? ' | ' : ' · '}${theme.glyphs.scrollUp}${tokenCount}`;
  const label = live
    ? `Thinking${animatedEllipsis(options.tick ?? 0, theme.ascii)}`
    : 'Thought';
  const header: StyledLine = {
    segments: mergeSegments([
      segment(`${live ? theme.glyphs.thinking : theme.glyphs.assistant} `, {
        color: live ? roleHex(theme, 'accent') : undefined,
        dim: !live,
      }),
      segment(`${label} (${live ? liveMeta : collapsedMeta})`, { dim: !live, color: live ? roleHex(theme, 'assistant') : undefined }),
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

function toolStatusHex(theme: Theme, status: NonNullable<TranscriptEntry['tool']>['status']): string {
  const role = toolStatusColor(status);
  switch (role) {
    case 'green':
      return roleHex(theme, 'success');
    case 'red':
      return roleHex(theme, 'error');
    case 'magenta':
      return roleHex(theme, 'accentAlt');
    case 'yellow':
      return roleHex(theme, 'warning');
    default:
      return roleHex(theme, 'warning');
  }
}

function renderTool(entry: TranscriptEntry, width: number, theme: Theme, options: EntryRenderOptions): StyledLine[] {
  if (!entry.tool) return [lineFromText(entry.text, { dim: true })];
  const tool = entry.tool;
  const action = toolAction(tool);
  const statusColor = toolStatusHex(theme, tool.status);
  const safeWidth = Math.max(8, width);
  const diff = buildDiff(tool.name, tool.arguments, { maxLines: options.expanded ? 30 : 8 });
  const failed = tool.status === 'error' || tool.status === 'denied';
  const running = tool.status === 'running';
  const bullet = theme.glyphs.bullet;
  const headerLabel = diff ? `${action.label} (+${diff.added} -${diff.removed})` : action.label;
  const labelText = bidiText(headerLabel, { forceLtr: true });
  let labelSegments: StyledSegment[];
  if (running && options.live && options.tick !== undefined) {
    const shimmered = shimmerSegments(
      labelText,
      options.tick,
      theme.color ? roleHex(theme, 'muted') : undefined,
      theme.color ? roleHex(theme, 'accent') : undefined,
      theme.colorDepth,
    );
    labelSegments = shimmered.map((part) => segment(part.text, { bold: true, color: part.color }));
    labelSegments.push(
      segment(animatedEllipsis(options.tick, theme.ascii), { bold: true, color: theme.color ? roleHex(theme, 'muted') : undefined }),
    );
  } else {
    labelSegments = [segment(labelText, { bold: true })];
  }
  const lines: StyledLine[] = [
    {
      segments: mergeSegments([
        segment(`${bullet} `, { color: statusColor }),
        ...labelSegments,
      ]),
    },
  ];
  if (diff) {
    const numberWidth = diffNumberWidth(diff.lines);
    for (const diffLine of diff.lines) {
      const text = formatDiffLine(diffLine, numberWidth);
      const color = diffLineColor(diffLine.kind, theme);
      const bg = diffLineBackground(diffLine.kind, theme);
      lines.push(
        lineFromText(`    ${bidiText(truncateDisplay(text, safeWidth - 4, theme.glyphs.ellipsis), { forceLtr: true })}`, {
          color,
          bg,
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
    const connector = theme.glyphs.connector;
    summary.lines.forEach((lineText, index) => {
      const prefix = index === 0 ? `  ${connector} ` : '    ';
      const text = `${prefix}${bidiText(truncateDisplay(lineText, safeWidth - displayWidth(prefix), theme.glyphs.ellipsis), { forceLtr: true })}`;
      if (index === 0) {
        lines.push({
          segments: mergeSegments([
            segment(`  ${connector} `, { color: roleHex(theme, 'accentAlt'), dim: true }),
            segment(bidiText(truncateDisplay(lineText, safeWidth - displayWidth(prefix), theme.glyphs.ellipsis), { forceLtr: true }), {
              color: failed ? roleHex(theme, 'error') : undefined,
              dim: !failed,
            }),
          ]),
        });
      } else {
        lines.push(lineFromText(text, { color: failed ? roleHex(theme, 'error') : undefined, dim: !failed }));
      }
    });
    if (summary.hidden > 0) {
      lines.push(lineFromText(`    ${theme.glyphs.ellipsis} +${summary.hidden} lines`, { dim: true }));
    }
  }
  return lines;
}

function renderHelp(text: string, width: number, theme: Theme): StyledLine[] {
  const box = theme.glyphs.box;
  const borderColor = roleColor(theme, 'border');
  const safeWidth = Math.max(16, width);
  const frameWidth = Math.min(safeWidth, 78);
  const innerWidth = Math.max(8, frameWidth - 4);
  const rawLines = text.split('\n');
  const rows: StyledLine[] = [];
  const topTitle = ' Help ';
  rows.push({
    segments: [
      segment(box.topLeft, { color: borderColor }),
      segment(box.horizontal, { color: borderColor }),
      segment(topTitle, { bold: true, color: roleColor(theme, 'accent') }),
      segment(box.horizontal.repeat(Math.max(0, frameWidth - 3 - displayWidth(topTitle))), { color: borderColor }),
      segment(box.topRight, { color: borderColor }),
    ],
  });
  const pushRow = (segments: StyledSegment[]) => {
    const plain = segments.map((seg) => seg.text).join('');
    const content =
      displayWidth(plain) <= innerWidth
        ? [...segments, segment(' '.repeat(innerWidth - displayWidth(plain)))]
        : [segment(truncateDisplay(plain, innerWidth, theme.glyphs.ellipsis), { dim: true })];
    rows.push({
      segments: [
        segment(box.vertical, { color: borderColor }),
        segment(' '),
        ...content,
        segment(' '),
        segment(box.vertical, { color: borderColor }),
      ],
    });
  };
  let section = '';
  for (const raw of rawLines) {
    const line = raw.replace(/\s+$/u, '');
    if (line === '') continue;
    if (/^[A-Za-z ]+:$/.test(line.trim())) {
      section = line.trim().slice(0, -1);
      if (section === 'Keys' && rows.length > 2) pushRow([segment(' ')]);
      pushRow([segment(section, { bold: true, color: roleColor(theme, 'accentAlt') })]);
      continue;
    }
    const commandMatch = /^\s{2}(\/\S+(?: \[[^\]]*\])?)\s+(.*)$/.exec(line);
    if (commandMatch) {
      const usage = commandMatch[1]!;
      const description = commandMatch[2]!;
      const usageWidth = Math.min(22, Math.max(...rawLines
        .map((entry) => /^\s{2}(\/\S+(?: \[[^\]]*\])?)\s+/.exec(entry)?.[1])
        .filter((value): value is string => Boolean(value))
        .map((value) => displayWidth(value)), 8));
      const gap = ' '.repeat(Math.max(2, usageWidth - displayWidth(usage) + 2));
      pushRow([
        segment(usage, { color: roleColor(theme, 'accent'), bold: true }),
        segment(gap),
        segment(truncateDisplay(description, Math.max(8, innerWidth - displayWidth(usage) - displayWidth(gap)), theme.glyphs.ellipsis), { dim: true }),
      ]);
      continue;
    }
    if (section === 'Keys') {
      const textPart = line.trim();
      const wrapped = wrapText(textPart, Math.max(8, innerWidth - 2));
      wrapped.forEach((part, index) => {
        pushRow(index === 0
          ? [segment(`${theme.glyphs.bullet} `, { color: roleColor(theme, 'accentAlt') }), segment(part)]
          : [segment('  '), segment(part)]);
      });
      continue;
    }
    pushRow([segment(line.trim(), { dim: true })]);
  }
  rows.push({
    segments: [
      segment(box.bottomLeft, { color: borderColor }),
      segment(box.horizontal.repeat(Math.max(0, frameWidth - 2)), { color: borderColor }),
      segment(box.bottomRight, { color: borderColor }),
    ],
  });
  return rows;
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
    case 'help':
      return renderHelp(entry.text, safeWidth, theme);
    case 'error': {
      const segments = [segment(bidiText(` ${entry.text}`))];
      const wrapped = wrapStyledSegments(segments, Math.max(4, safeWidth - 1));
      return wrapped.map((line) => ({
        segments: mergeSegments([
          segment(theme.glyphs.cross, { color: roleHex(theme, 'error') }),
          ...line.segments.map((seg) => ({ ...seg, color: seg.color ?? roleHex(theme, 'error') })),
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
  const depth = theme.colorDepth;
  if (seg.color) {
    if (seg.color.startsWith('#')) {
      const code = ansiColorCode(seg.color, depth, false);
      if (code) codes.push(code);
    } else {
      const color = ANSI_COLORS[seg.color];
      if (color) codes.push(color);
    }
  }
  if (seg.bg && seg.bg.startsWith('#')) {
    const code = ansiColorCode(seg.bg, depth, true);
    if (code) codes.push(code);
  }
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
