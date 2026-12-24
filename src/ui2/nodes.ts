/** Engine2 host node model shared by the reconciler, layout engine and painter. */

import type { EngineStyle } from './style.js';
import type { TextWrapMode } from './text.js';

export type EngineNodeType =
  | 'root'
  | 'box'
  | 'text'
  | 'virtual-text'
  | 'static'
  | 'link'
  | 'transform'
  | 'raw-text';

export interface ComputedLayout {
  x: number;
  y: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface EngineNode {
  type: EngineNodeType;
  props: Record<string, unknown>;
  children: EngineNode[];
  parent: EngineNode | null;
  layout: ComputedLayout | null;
  yoga: unknown;
  text?: string;
  key: string | null;
  hidden: boolean;
  /** Internal instance identity used by static commit dedupe. */
  revision: number;
}

let nextNodeRevision = 1;

export function createNode(
  type: EngineNodeType,
  props: Record<string, unknown> = {},
  text?: string,
): EngineNode {
  return {
    type,
    props,
    children: [],
    parent: null,
    layout: null,
    yoga: null,
    ...(text !== undefined ? { text } : {}),
    key:
      typeof props.itemKey === 'string' || typeof props.itemKey === 'number'
        ? String(props.itemKey)
        : null,
    hidden: false,
    revision: nextNodeRevision++,
  };
}

export function appendChild(parent: EngineNode, child: EngineNode): void {
  if (child.parent) removeChild(child.parent, child);
  child.parent = parent;
  parent.children.push(child);
}

export function insertBefore(parent: EngineNode, child: EngineNode, before: EngineNode): void {
  if (child.parent) removeChild(child.parent, child);
  const index = parent.children.indexOf(before);
  child.parent = parent;
  if (index === -1) parent.children.push(child);
  else parent.children.splice(index, 0, child);
}

export function removeChild(parent: EngineNode, child: EngineNode): void {
  const index = parent.children.indexOf(child);
  if (index >= 0) parent.children.splice(index, 1);
  child.parent = null;
}

export function replaceText(node: EngineNode, text: string): void {
  node.text = text;
  node.revision += 1;
}

export function updateNodeProps(node: EngineNode, props: Record<string, unknown>): void {
  node.props = props;
  node.key =
    typeof props.itemKey === 'string' || typeof props.itemKey === 'number'
      ? String(props.itemKey)
      : null;
  node.revision += 1;
}

export function isTextStyleProp(key: string): boolean {
  return (
    key === 'color' ||
    key === 'backgroundColor' ||
    key === 'bold' ||
    key === 'dim' ||
    key === 'dimColor' ||
    key === 'italic' ||
    key === 'underline' ||
    key === 'strikethrough' ||
    key === 'inverse' ||
    key === 'wrap' ||
    key === 'href' ||
    key === 'ellipsis'
  );
}

export interface StyleProps {
  color?: string | number;
  backgroundColor?: string | number;
  bold?: boolean;
  dim?: boolean;
  dimColor?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  inverse?: boolean;
  wrap?: TextWrapMode;
  href?: string;
  ellipsis?: string;
}

export function styleFromProps(props: Record<string, unknown>): EngineStyle {
  const style: EngineStyle = {};
  const color = props.color;
  if (typeof color === 'string' || typeof color === 'number') style.color = color;
  const bg = props.backgroundColor;
  if (typeof bg === 'string' || typeof bg === 'number') style.backgroundColor = bg;
  if (props.bold) style.bold = true;
  if (props.dim || props.dimColor) style.dim = true;
  if (props.italic) style.italic = true;
  if (props.underline) style.underline = true;
  if (props.strikethrough) style.strikethrough = true;
  if (props.inverse) style.inverse = true;
  return style;
}

export function wrapFromProps(props: Record<string, unknown>): TextWrapMode {
  const wrap = props.wrap;
  if (typeof wrap === 'string') {
    if (
      wrap === 'wrap' ||
      wrap === 'truncate' ||
      wrap === 'truncate-start' ||
      wrap === 'truncate-middle' ||
      wrap === 'truncate-end'
    ) {
      return wrap;
    }
  }
  const truncate = props.truncate;
  if (typeof truncate === 'string' && truncate !== '') {
    if (
      truncate === 'truncate' ||
      truncate === 'truncate-start' ||
      truncate === 'truncate-middle' ||
      truncate === 'truncate-end'
    ) {
      return truncate;
    }
  }
  return 'wrap';
}
