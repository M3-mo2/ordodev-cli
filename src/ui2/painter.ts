/** Paints a laid-out engine2 tree into the packed ScreenBuffer. */

import { collectNodeRuns, nodeHasBorder, nodeWrapMode } from './layout.js';
import type { EngineNode } from './nodes.js';
import { styleFromProps } from './nodes.js';
import { ScreenBuffer } from './screen.js';
import { normalizeStyle, type EngineStyle } from './style.js';
import { shapeRuns, type ShapedCell, type TextWrapMode } from './text.js';
import { splitGraphemes, graphemeWidth } from '../ui/width.js';

interface ClipRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const BORDER_GLYPHS: Record<string, { tl: string; tr: string; bl: string; br: string; h: string; v: string }> = {
  single: { tl: '┌', tr: '┐', bl: '└', br: '┘', h: '─', v: '│' },
  round: { tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│' },
  bold: { tl: '┏', tr: '┓', bl: '┗', br: '┛', h: '━', v: '┃' },
  double: { tl: '╔', tr: '╗', bl: '╚', br: '╝', h: '═', v: '║' },
};

export interface PaintOptions {
  clip?: ClipRect;
  rootWidth?: number;
  /** Vertical pixel offset applied to the whole tree (used for bottom-anchored viewports). */
  shiftY?: number;
}

function intersectClip(a: ClipRect, b: ClipRect): ClipRect {
  return {
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  };
}

function colorProp(value: unknown): string | number | undefined {
  return typeof value === 'string' || typeof value === 'number' ? value : undefined;
}

function paintCell(
  buffer: ScreenBuffer,
  col: number,
  row: number,
  text: string,
  width: number,
  style: EngineStyle,
  href: string | undefined,
  clip: ClipRect,
): void {
  if (col < clip.left || row < clip.top || col >= clip.right || row >= clip.bottom) return;
  if (width <= 0) return;
  const maxWidth = clip.right - col;
  if (width > maxWidth) {
    if (maxWidth >= 1 && text !== ' ') {
      const fitted = fitGrapheme(text, maxWidth);
      if (fitted !== '') {
        const styleId = buffer.pools.styles.intern(normalizeStyle(style));
        const linkId = buffer.pools.links.intern(href);
        buffer.setCell(col, row, fitted, Math.min(2, maxWidth), styleId, linkId);
      }
    }
    return;
  }
  const styleId = buffer.pools.styles.intern(normalizeStyle(style));
  const linkId = buffer.pools.links.intern(href);
  buffer.setCell(col, row, text, width, styleId, linkId);
}

function fitGrapheme(text: string, maxWidth: number): string {
  let out = '';
  let used = 0;
  for (const grapheme of splitGraphemes(text)) {
    const width = graphemeWidth(grapheme);
    if (used + width > maxWidth) break;
    out += grapheme;
    used += width;
  }
  return out;
}

function paintBorder(
  buffer: ScreenBuffer,
  node: EngineNode,
  clip: ClipRect,
  shiftY = 0,
): void {
  if (!nodeHasBorder(node) || !node.layout) return;
  const styleName = typeof node.props.borderStyle === 'string' ? node.props.borderStyle : 'single';
  const glyphs = BORDER_GLYPHS[styleName] ?? BORDER_GLYPHS.single!;
  const baseColor = colorProp(node.props.borderColor);
  const topColor = colorProp(node.props.borderTopColor) ?? baseColor;
  const bottomColor = colorProp(node.props.borderBottomColor) ?? baseColor;
  const leftColor = colorProp(node.props.borderLeftColor) ?? baseColor;
  const rightColor = colorProp(node.props.borderRightColor) ?? baseColor;
  const { x, width, height } = node.layout;
  const y = node.layout.y + shiftY;
  if (width < 1 || height < 1) return;
  const maxCol = x + width - 1;
  const maxRow = y + height - 1;
  const put = (col: number, row: number, text: string, color: string | number | undefined) => {
    const style: EngineStyle = color !== undefined ? { color } : {};
    paintCell(buffer, col, row, text, 1, style, undefined, clip);
  };
  if (height >= 1) {
    for (let col = x + 1; col < maxCol; col += 1) put(col, y, glyphs.h, topColor);
    for (let col = x + 1; col < maxCol; col += 1) put(col, maxRow, glyphs.h, bottomColor);
  }
  if (width >= 1) {
    for (let row = y + 1; row < maxRow; row += 1) put(x, row, glyphs.v, leftColor);
    for (let row = y + 1; row < maxRow; row += 1) put(maxCol, row, glyphs.v, rightColor);
  }
  put(x, y, glyphs.tl, topColor);
  put(maxCol, y, glyphs.tr, topColor);
  put(x, maxRow, glyphs.bl, bottomColor);
  put(maxCol, maxRow, glyphs.br, bottomColor);
}

function paintShapedLine(
  buffer: ScreenBuffer,
  cells: readonly ShapedCell[],
  startCol: number,
  row: number,
  clip: ClipRect,
): void {
  let col = startCol;
  for (const cell of cells) {
    if (cell.text === '') {
      col += cell.width;
      continue;
    }
    if (/^ {2,}$/.test(cell.text)) {
      const count = cell.text.length;
      for (let index = 0; index < count; index += 1) {
        paintCell(buffer, col + index, row, ' ', 1, cell.style, cell.href, clip);
      }
      col += count;
      continue;
    }
    if (cell.width > 2) {
      const graphemes = splitGraphemes(cell.text);
      for (const grapheme of graphemes) {
        const width = graphemeWidth(grapheme);
        paintCell(buffer, col, row, grapheme, width, cell.style, cell.href, clip);
        col += width;
      }
      continue;
    }
    paintCell(buffer, col, row, cell.text, cell.width, cell.style, cell.href, clip);
    col += cell.width;
  }
}

function paintTextNode(
  buffer: ScreenBuffer,
  node: EngineNode,
  clip: ClipRect,
  rootWidth: number,
  shiftY = 0,
): void {
  if (!node.layout) return;
  const width = Math.max(1, Math.floor(node.layout.width || rootWidth));
  const wrap: TextWrapMode = nodeWrapMode(node);
  const shaped = shapeRuns(collectNodeRuns(node), {
    width,
    wrap,
    align: 'auto',
    ellipsis: typeof node.props.ellipsis === 'string' ? node.props.ellipsis : '…',
  });
  for (let lineIndex = 0; lineIndex < shaped.lines.length; lineIndex += 1) {
    const line = shaped.lines[lineIndex]!;
    paintShapedLine(buffer, line.cells, node.layout.x, node.layout.y + shiftY + lineIndex, clip);
  }
}

function paintNode(
  buffer: ScreenBuffer,
  node: EngineNode,
  clip: ClipRect,
  rootWidth: number,
  shiftY = 0,
): void {
  if (node.props.display === 'none') return;
  if (!node.layout) return;
  if (
    node.layout.x >= clip.right ||
    node.layout.x + node.layout.width <= clip.left ||
    node.layout.y + shiftY >= clip.bottom ||
    node.layout.y + shiftY + node.layout.height <= clip.top
  ) {
    return;
  }
  if (!node.yoga && (node.type === 'raw-text' || node.type === 'virtual-text')) {
    // Handled through parent text node.
    return;
  }
  let currentClip = clip;
  if (node.type === 'box' && node.props.overflow === 'hidden') {
    currentClip = intersectClip(clip, {
      left: node.layout.x,
      top: node.layout.y + shiftY,
      right: node.layout.x + node.layout.width,
      bottom: node.layout.y + shiftY + node.layout.height,
    });
  }
  const transformIsTextual =
    node.type === 'transform' &&
    node.children.length > 0 &&
    node.children.every((child) => child.type === 'text' || child.type === 'link' || child.type === 'raw-text' || child.type === 'virtual-text' || child.type === 'transform');
  if ((node.type === 'box' || node.type === 'root' || node.type === 'transform') && !transformIsTextual) {
    const bg = colorProp(node.props.backgroundColor);
    if (bg !== undefined && node.type !== 'transform') {
      const style: EngineStyle = { backgroundColor: bg };
      const styleId = buffer.pools.styles.intern(style);
      for (let row = node.layout.y + shiftY; row < node.layout.y + shiftY + node.layout.height; row += 1) {
        for (let col = node.layout.x; col < node.layout.x + node.layout.width; col += 1) {
          if (col < currentClip.left || row < currentClip.top || col >= currentClip.right || row >= currentClip.bottom) continue;
          buffer.setBlank(col, row, styleId);
        }
      }
    }
    if (node.type === 'box') paintBorder(buffer, node, currentClip, shiftY);
    for (const child of node.children) paintNode(buffer, child, currentClip, rootWidth, shiftY);
    return;
  }
  if (node.type === 'text' || node.type === 'link') {
    paintTextNode(buffer, node, currentClip, rootWidth, shiftY);
    return;
  }
  if (node.type === 'transform' && transformIsTextual) {
    paintTextNode(buffer, node, currentClip, rootWidth, shiftY);
    return;
  }
  if (node.type === 'raw-text' || node.type === 'virtual-text') {
    paintTextNode(buffer, node, currentClip, rootWidth, shiftY);
  }
}

export function paintTree(
  root: EngineNode,
  buffer: ScreenBuffer,
  options: PaintOptions = {},
): void {
  buffer.clearBack();
  paintNode(
    buffer,
    root,
    { left: 0, top: 0, right: buffer.columns, bottom: buffer.rows },
    buffer.columns,
    options.shiftY ?? 0,
  );
}

/** Paint a static subtree into a fresh buffer (used for one-time scrollback commits). */
export function paintStaticNode(
  node: EngineNode,
  width: number,
  height: number,
): ScreenBuffer {
  const buffer = new ScreenBuffer(Math.max(1, width), Math.max(1, height));
  for (const child of node.children) {
    paintNode(
      buffer,
      child,
      { left: 0, top: 0, right: buffer.columns, bottom: buffer.rows },
      buffer.columns,
      0,
    );
  }
  return buffer;
}

export function nodeBackgroundStyle(node: EngineNode): EngineStyle {
  return styleFromProps(node.props);
}
