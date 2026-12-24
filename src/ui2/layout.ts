/** Yoga-backed flexbox layout with a tiny pure-JS fallback when wasm cannot load. */

import type { ComputedLayout, EngineNode } from './nodes.js';
import { styleFromProps, wrapFromProps } from './nodes.js';
import type { EngineStyle } from './style.js';
import { mergeStyles, normalizeStyle } from './style.js';
import { shapeRuns, type TextRun, type TextWrapMode } from './text.js';

export interface YogaApi {
  Y: { Node: { create(): YogaNode }; Config?: { create(): unknown } };
  enums: Record<string, Record<string, number>>;
}

export interface YogaNode {
  calculateLayout(width?: number | 'auto', height?: number | 'auto', direction?: number): void;
  getComputedLayout(): { left: number; top: number; width: number; height: number };
  freeRecursive(): void;
  free(): void;
  reset(): void;
  insertChild(child: YogaNode, index: number): void;
  removeChild(child: YogaNode): void;
  setMeasureFunc(fn: ((width: number, widthMode: number, height: number, heightMode: number) => { width: number; height: number }) | null): void;
  markDirty(): void;
  [key: string]: unknown;
}

let yogaApi: YogaApi | null = null;
let yogaLoadError: Error | null = null;
let yogaPromise: Promise<YogaApi> | null = null;

export function getYoga(): YogaApi | null {
  return yogaApi;
}

export function getYogaLoadError(): Error | null {
  return yogaLoadError;
}

export function setYogaForTests(api: YogaApi | null): void {
  yogaApi = api;
}

export function isYogaAvailable(): boolean {
  return yogaApi !== null;
}

export async function ensureYoga(
  loader: () => Promise<unknown> = () => import('yoga-layout'),
): Promise<YogaApi> {
  if (yogaApi) return yogaApi;
  if (yogaPromise) return yogaPromise;
  yogaPromise = (async () => {
    try {
      const mod = (await loader()) as {
        default?: { Node?: { create?: () => YogaNode } };
        FlexDirection?: Record<string, number>;
      };
      const y = mod.default ?? (mod as unknown as { Node?: { create?: () => YogaNode } });
      if (!y?.Node?.create) throw new Error('yoga-layout module did not expose Node.create');
      const api: YogaApi = {
        Y: y as YogaApi['Y'],
        enums: mod as unknown as Record<string, Record<string, number>>,
      };
      yogaApi = api;
      yogaLoadError = null;
      return api;
    } catch (error) {
      yogaLoadError = error instanceof Error ? error : new Error(String(error));
      yogaPromise = null;
      throw yogaLoadError;
    }
  })();
  return yogaPromise;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function dimensionValue(value: unknown): number | `${number}%` | 'auto' | undefined {
  if (value === 'auto') return 'auto';
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.endsWith('%')) {
      const parsed = Number.parseFloat(trimmed);
      if (Number.isFinite(parsed)) return `${parsed}%`;
    }
    const parsed = Number.parseFloat(trimmed);
    if (Number.isFinite(parsed)) return Math.max(0, parsed);
  }
  return undefined;
}

function edgeValue(props: Record<string, unknown>, prefix: 'padding' | 'margin', side: string): unknown {
  const direct = props[`${prefix}${side}`];
  if (direct !== undefined) return direct;
  const axisX = props[`${prefix}X`] ?? props[`${prefix}Horizontal`];
  const axisY = props[`${prefix}Y`] ?? props[`${prefix}Vertical`];
  if (side === 'Left' || side === 'Right') {
    if (axisX !== undefined) return axisX;
  }
  if (side === 'Top' || side === 'Bottom') {
    if (axisY !== undefined) return axisY;
  }
  return props[prefix];
}

function collectTextRuns(node: EngineNode, inherited: EngineStyle, href: string | undefined): TextRun[] {
  const runs: TextRun[] = [];
  const visit = (current: EngineNode, parentStyle: EngineStyle, parentHref: string | undefined): void => {
    const props = current.props;
    if (current.type === 'raw-text') {
      runs.push({ text: current.text ?? '', style: parentStyle, href: parentHref });
      return;
    }
    const ownStyle = mergeStyles(parentStyle, styleFromProps(props));
    const ownHref =
      typeof props.href === 'string' && props.href !== ''
        ? props.href
        : current.type === 'link' && typeof props.url === 'string'
          ? props.url
          : parentHref;
    if (current.type === 'text' || current.type === 'virtual-text' || current.type === 'link') {
      if (current.children.length === 0 && current.text !== undefined) {
        runs.push({ text: current.text, style: ownStyle, href: ownHref });
        return;
      }
      for (const child of current.children) visit(child, ownStyle, ownHref);
      return;
    }
    if (current.type === 'transform') {
      const fn = props.transform;
      const start = runs.length;
      for (const child of current.children) visit(child, ownStyle, ownHref);
      if (typeof fn === 'function') {
        for (let index = start; index < runs.length; index += 1) {
          const run = runs[index]!;
          const transformed = (fn as (text: string) => string)(run.text);
          runs[index] = { ...run, text: typeof transformed === 'string' ? transformed : run.text };
        }
      }
      return;
    }
    for (const child of current.children) visit(child, parentStyle, parentHref);
  };
  visit(node, inherited, href);
  return runs;
}

function textRunsFor(node: EngineNode): TextRun[] {
  const base = styleFromProps(node.props);
  const href = typeof node.props.href === 'string' ? node.props.href : undefined;
  return collectTextRuns(node, base, href);
}

function measureTextNode(
  node: EngineNode,
  width: number,
  widthMode: number,
  api: YogaApi | null,
): { width: number; height: number } {
  const enums = api?.enums;
  const exactly = enums ? widthMode === enums.MeasureMode?.Exactly : false;
  const atMost = enums ? widthMode === enums.MeasureMode?.AtMost : true;
  const wrap = wrapFromProps(node.props);
  const runs = textRunsFor(node);
  const available =
    Number.isFinite(width) && width > 0 && (atMost || exactly)
      ? Math.max(1, Math.floor(width))
      : Number.isFinite(width) && width > 0
        ? Math.max(1, Math.floor(width))
        : 100000;
  if (wrap === 'wrap') {
    const shaped = shapeRuns(runs, {
      width: available,
      wrap,
      align: 'none',
      ellipsis: typeof node.props.ellipsis === 'string' ? node.props.ellipsis : '…',
    });
    const measuredWidth = exactly ? available : Math.min(available, Math.max(1, shaped.width));
    return { width: measuredWidth, height: Math.max(1, shaped.height) };
  }
  const shaped = shapeRuns(runs, {
    width: available,
    wrap,
    align: 'none',
    ellipsis: typeof node.props.ellipsis === 'string' ? node.props.ellipsis : '…',
  });
  return {
    width: exactly ? available : Math.min(available, Math.max(1, shaped.width)),
    height: 1,
  };
}

function isTextual(node: EngineNode): boolean {
  if (node.type === 'text' || node.type === 'link') return true;
  if (node.type === 'transform') {
    return node.children.length > 0 && node.children.every((child) => isTextual(child) || child.type === 'raw-text');
  }
  return false;
}

const BORDER_STYLES = new Set(['single', 'round', 'bold', 'double']);

export function nodeHasBorder(node: EngineNode): boolean {
  const style = node.props.borderStyle;
  return typeof style === 'string' && BORDER_STYLES.has(style);
}

function applyBoxStyle(yoga: YogaNode, node: EngineNode, api: YogaApi): void {
  const enums = api.enums;
  const props = node.props;
  const flexDirection = enums.FlexDirection ?? {};
  const direction =
    props.flexDirection === 'row'
      ? flexDirection.Row
      : props.flexDirection === 'row-reverse'
        ? flexDirection.RowReverse
        : props.flexDirection === 'column-reverse'
          ? flexDirection.ColumnReverse
          : props.flexDirection === 'column'
            ? flexDirection.Column
            : flexDirection.Row;
  (yoga as unknown as { setFlexDirection(v: number): void }).setFlexDirection(direction ?? 0);
  const grow = numberValue(props.flexGrow);
  if (grow !== undefined) (yoga as unknown as { setFlexGrow(v: number): void }).setFlexGrow(grow);
  const shrink = numberValue(props.flexShrink);
  if (shrink !== undefined) (yoga as unknown as { setFlexShrink(v: number): void }).setFlexShrink(shrink);
  if (props.flex !== undefined && props.flexGrow === undefined && props.flexShrink === undefined) {
    (yoga as unknown as { setFlex(v: number | undefined): void }).setFlex(numberValue(props.flex));
  }
  const basis = dimensionValue(props.flexBasis);
  if (basis !== undefined) (yoga as unknown as { setFlexBasis(v: unknown): void }).setFlexBasis(basis);
  const justifyContent = enums.Justify ?? {};
  if (props.justifyContent !== undefined) {
    const map: Record<string, number | undefined> = {
      'flex-start': justifyContent.FlexStart,
      start: justifyContent.FlexStart,
      center: justifyContent.Center,
      'flex-end': justifyContent.FlexEnd,
      end: justifyContent.FlexEnd,
      'space-between': justifyContent.SpaceBetween,
      'space-around': justifyContent.SpaceAround,
      'space-evenly': justifyContent.SpaceEvenly,
    };
    const value = map[String(props.justifyContent)];
    if (value !== undefined) (yoga as unknown as { setJustifyContent(v: number): void }).setJustifyContent(value);
  }
  const alignItems = enums.Align ?? {};
  const alignMap: Record<string, number | undefined> = {
    'flex-start': alignItems.FlexStart,
    start: alignItems.FlexStart,
    center: alignItems.Center,
    'flex-end': alignItems.FlexEnd,
    end: alignItems.FlexEnd,
    stretch: alignItems.Stretch,
    baseline: alignItems.Baseline,
  };
  if (props.alignItems !== undefined) {
    const value = alignMap[String(props.alignItems)];
    if (value !== undefined) (yoga as unknown as { setAlignItems(v: number): void }).setAlignItems(value);
  }
  if (props.alignSelf !== undefined) {
    const value = alignMap[String(props.alignSelf)];
    if (value !== undefined) (yoga as unknown as { setAlignSelf(v: number): void }).setAlignSelf(value);
  }
  const wrap = enums.Wrap ?? {};
  if (props.flexWrap !== undefined || props.wrap === 'wrap') {
    const value =
      props.flexWrap === 'nowrap' ? wrap.NoWrap : props.flexWrap === 'wrap-reverse' ? wrap.WrapReverse : wrap.Wrap;
    if (value !== undefined) (yoga as unknown as { setFlexWrap(v: number): void }).setFlexWrap(value);
  }
  const width = dimensionValue(props.width);
  if (width !== undefined) (yoga as unknown as { setWidth(v: unknown): void }).setWidth(width);
  const height = dimensionValue(props.height);
  if (height !== undefined) (yoga as unknown as { setHeight(v: unknown): void }).setHeight(height);
  const minWidth = dimensionValue(props.minWidth);
  if (minWidth !== undefined) (yoga as unknown as { setMinWidth(v: unknown): void }).setMinWidth(minWidth);
  const minHeight = dimensionValue(props.minHeight);
  if (minHeight !== undefined) (yoga as unknown as { setMinHeight(v: unknown): void }).setMinHeight(minHeight);
  const maxWidth = dimensionValue(props.maxWidth);
  if (maxWidth !== undefined) (yoga as unknown as { setMaxWidth(v: unknown): void }).setMaxWidth(maxWidth);
  const maxHeight = dimensionValue(props.maxHeight);
  if (maxHeight !== undefined) (yoga as unknown as { setMaxHeight(v: unknown): void }).setMaxHeight(maxHeight);

  const gap = props.gap;
  const gapTarget = yoga as unknown as { setGap?: (gutter: number, value: number | `${number}%`) => unknown };
  if (typeof gapTarget.setGap === 'function') {
    const gutter = enums.Gutter ?? {};
    if (typeof gap === 'number') {
      if (gutter.All !== undefined) gapTarget.setGap(gutter.All, gap);
    } else if (gap && typeof gap === 'object') {
      const record = gap as { row?: number; column?: number };
      if (typeof record.row === 'number' && gutter.Row !== undefined) gapTarget.setGap(gutter.Row, record.row);
      if (typeof record.column === 'number' && gutter.Column !== undefined) {
        gapTarget.setGap(gutter.Column, record.column);
      }
    }
  }
  const edge = enums.Edge ?? {};
  const edges: Array<[string, number | undefined]> = [
    ['Top', edge.Top],
    ['Right', edge.Right],
    ['Bottom', edge.Bottom],
    ['Left', edge.Left],
  ];
  for (const [side, enumValue] of edges) {
    if (enumValue === undefined) continue;
    const padding = dimensionValue(edgeValue(props, 'padding', side));
    if (padding !== undefined) {
      (yoga as unknown as { setPadding(edge: number, value: unknown): void }).setPadding(enumValue, padding);
    }
    const marginRaw = edgeValue(props, 'margin', side);
    const marginAuto = marginRaw === 'auto';
    if (marginAuto) {
      (yoga as unknown as { setMarginAuto(edge: number): void }).setMarginAuto(enumValue);
    } else {
      const margin = dimensionValue(marginRaw);
      if (margin !== undefined) {
        (yoga as unknown as { setMargin(edge: number, value: unknown): void }).setMargin(enumValue, margin);
      }
    }
  }
  const borderWidth = nodeHasBorder(node) ? 1 : 0;
  if (borderWidth > 0) {
    if (edge.All !== undefined) (yoga as unknown as { setBorder(edge: number, value: number): void }).setBorder(edge.All, 1);
    else {
      for (const [, enumValue] of edges) {
        if (enumValue !== undefined) {
          (yoga as unknown as { setBorder(edge: number, value: number): void }).setBorder(enumValue, 1);
        }
      }
    }
  }
  const positionType = enums.PositionType ?? {};
  if (props.position === 'absolute') {
    (yoga as unknown as { setPositionType(v: number): void }).setPositionType(positionType.Absolute ?? 1);
  } else if (props.position === 'relative') {
    (yoga as unknown as { setPositionType(v: number): void }).setPositionType(positionType.Relative ?? 0);
  } else if (props.position === 'static') {
    (yoga as unknown as { setPositionType(v: number): void }).setPositionType(positionType.Static ?? 2);
  }
  for (const [side, enumValue] of edges) {
    if (enumValue === undefined) continue;
    const key = side.toLowerCase();
    const inset = dimensionValue(props[key]);
    if (inset !== undefined) {
      (yoga as unknown as { setPosition(edge: number, value: unknown): void }).setPosition(enumValue, inset);
    }
  }
  const overflow = enums.Overflow ?? {};
  if (props.overflow === 'hidden') {
    (yoga as unknown as { setOverflow(v: number): void }).setOverflow(overflow.Hidden ?? 1);
  } else if (props.overflow === 'scroll') {
    (yoga as unknown as { setOverflow(v: number): void }).setOverflow(overflow.Scroll ?? 2);
  } else {
    (yoga as unknown as { setOverflow(v: number): void }).setOverflow(overflow.Visible ?? 0);
  }
  const display = enums.Display ?? {};
  if (props.display === 'none') {
    (yoga as unknown as { setDisplay(v: number): void }).setDisplay(display.None ?? 1);
  } else if (props.display === 'flex') {
    (yoga as unknown as { setDisplay(v: number): void }).setDisplay(display.Flex ?? 0);
  }
}

function getYogaChild(node: EngineNode, api: YogaApi): YogaNode {
  if (node.yoga) return node.yoga as YogaNode;
  const created = api.Y.Node.create();
  node.yoga = created;
  return created;
}

function freeYogaNode(node: EngineNode | null | undefined): void {
  const yoga = node?.yoga as YogaNode | null | undefined;
  if (!yoga) return;
  try {
    yoga.freeRecursive();
  } catch {
    try {
      yoga.free();
    } catch {
      // Ignore double-free/unsupported free.
    }
  }
  if (node) node.yoga = null;
}

function configureYogaTree(node: EngineNode, api: YogaApi): void {
  // Build a fresh Yoga node each commit: reset() on wasm nodes with measure
  // callbacks is fragile, and freeRecursive on the previous tree is reliable.
  const yoga = api.Y.Node.create();
  node.yoga = yoga;
  if (node.type === 'box' || node.type === 'root') {
    applyBoxStyle(yoga, node, api);
    const children: EngineNode[] = [];
    const collect = (current: EngineNode): void => {
      for (const child of current.children) {
        if (child.type === 'static') continue;
        if (child.type === 'box') {
          children.push(child);
          continue;
        }
        if (
          child.type === 'text' ||
          child.type === 'link' ||
          child.type === 'raw-text' ||
          child.type === 'virtual-text' ||
          isTextual(child)
        ) {
          children.push(child);
          continue;
        }
        // Transparent wrapper (e.g. fragments are flattened by the reconciler).
        collect(child);
      }
    };
    collect(node);
    for (const child of children) configureYogaTree(child, api);
    for (let index = 0; index < children.length; index += 1) {
      const childYoga = getYogaChild(children[index]!, api);
      yoga.insertChild(childYoga, index);
    }
    return;
  }
  if (isTextual(node)) {
    applyBoxStyle(yoga, node, api);
    const width = dimensionValue(node.props.width);
    if (width !== undefined) (yoga as unknown as { setWidth(v: unknown): void }).setWidth(width);
    else if (node.props.flexGrow === undefined) (yoga as unknown as { setFlexShrink(v: number): void }).setFlexShrink(0);
    yoga.setMeasureFunc((availableWidth, widthMode) =>
      measureTextNode(node, availableWidth, widthMode, api),
    );
    return;
  }
  // Raw text / virtual text outside of a Text wrapper: measure as text.
  applyBoxStyle(yoga, node, api);
  yoga.setMeasureFunc((availableWidth, widthMode) =>
    measureTextNode(node, availableWidth, widthMode, api),
  );
}

function assignLayout(node: EngineNode, offsetX: number, offsetY: number): void {
  if (node.type === 'static') return;
  if (node.yoga) {
    const computed = (node.yoga as YogaNode).getComputedLayout();
    const x = offsetX + computed.left;
    const y = offsetY + computed.top;
    const layout: ComputedLayout = {
      x,
      y,
      left: x,
      top: y,
      width: Math.max(0, computed.width),
      height: Math.max(0, computed.height),
    };
    node.layout = layout;
    for (const child of node.children) assignLayout(child, x, y);
    return;
  }
  // Container without yoga needs to visit children.
  for (const child of node.children) assignLayout(child, offsetX, offsetY);
  node.layout = { x: offsetX, y: offsetY, left: offsetX, top: offsetY, width: 0, height: 0 };
}

export interface LayoutResult {
  width: number;
  height: number;
}

export interface LayoutTreeOptions {
  /** When true the root takes the available height (fullscreen); otherwise intrinsic height. */
  fillHeight?: boolean;
}

/** Lay out the dynamic tree at width/height using Yoga. Returns the root layout. */
export function layoutTree(
  root: EngineNode,
  width: number,
  height: number,
  options: LayoutTreeOptions = {},
): LayoutResult | null {
  const api = yogaApi;
  if (!api) return fallbackLayout(root, width, height);
  freeYogaNode(root);
  const yogaRoot = getYogaChild(root, api);
  applyBoxStyle(yogaRoot, root, api);
  const enums = api.enums;
  const flexDirection = enums.FlexDirection ?? {};
  (yogaRoot as unknown as { setFlexDirection(v: number): void }).setFlexDirection(
    flexDirection.Column ?? 0,
  );
  (yogaRoot as unknown as { setWidth(v: unknown): void }).setWidth(Math.max(1, Math.floor(width)));
  if (typeof root.props.height === 'number') {
    (yogaRoot as unknown as { setHeight(v: unknown): void }).setHeight(Math.max(1, Math.floor(root.props.height)));
  }
  const children: EngineNode[] = [];
  const collect = (current: EngineNode): void => {
    for (const child of current.children) {
      if (child.type === 'static') continue;
      if (
        child.type === 'box' ||
        child.type === 'text' ||
        child.type === 'link' ||
        child.type === 'raw-text' ||
        child.type === 'virtual-text' ||
        isTextual(child)
      ) {
        children.push(child);
        continue;
      }
      collect(child);
    }
  };
  collect(root);
  for (const child of children) configureYogaTree(child, api);
  for (let index = 0; index < children.length; index += 1) {
    const childYoga = getYogaChild(children[index]!, api);
    yogaRoot.insertChild(childYoga, index);
  }
  yogaRoot.calculateLayout(
    Math.max(1, Math.floor(width)),
    options.fillHeight ? Math.max(1, Math.floor(height)) : undefined,
    enums.Direction?.LTR ?? 0,
  );
  assignLayout(root, 0, 0);
  if (!root.layout) {
    root.layout = { x: 0, y: 0, left: 0, top: 0, width, height };
  }
  return { width, height };
}

/** Lay out a single static node subtree at the given width (column flow). */
export function layoutStaticNode(node: EngineNode, width: number): { width: number; height: number } {
  const api = yogaApi;
  if (!api) {
    let y = 0;
    for (const child of node.children) {
      const box = fallbackNodeLayout(child, width, 0);
      child.layout = { ...box.layout, x: 0, y };
      y += box.layout.height;
    }
    node.layout = { x: 0, y: 0, left: 0, top: 0, width, height: Math.max(1, y) };
    return { width, height: Math.max(1, y) };
  }
  freeYogaNode(node);
  const yoga = getYogaChild(node, api);
  const flexDirection = api.enums.FlexDirection ?? {};
  (yoga as unknown as { setFlexDirection(v: number): void }).setFlexDirection(flexDirection.Column ?? 0);
  (yoga as unknown as { setWidth(v: unknown): void }).setWidth(Math.max(1, Math.floor(width)));
  for (let index = 0; index < node.children.length; index += 1) {
    const child = node.children[index]!;
    configureYogaTree(child, api);
    const childYoga = getYogaChild(child, api);
    yoga.insertChild(childYoga, index);
  }
  yoga.calculateLayout(Math.max(1, Math.floor(width)), undefined, api.enums.Direction?.LTR ?? 0);
  const computed = yoga.getComputedLayout();
  node.layout = {
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    width: Math.max(1, computed.width || width),
    height: Math.max(0, computed.height),
  };
  for (const child of node.children) assignLayout(child, 0, 0);
  return { width: node.layout.width, height: Math.max(1, node.layout.height) };
}

/** Pure-JS fallback used only if the Yoga wasm module failed to load in a direct unit test. */
function fallbackLayout(root: EngineNode, width: number, height: number): LayoutResult {
  const box = fallbackNodeLayout(root, width, height);
  assignFallback(root, 0, 0, box);
  return { width, height: Math.max(0, root.layout?.height ?? height) };
}

interface FallbackBox {
  layout: ComputedLayout;
  children: FallbackBox[];
}

function fallbackNodeLayout(node: EngineNode, availableWidth: number, availableHeight: number): FallbackBox {
  const props = node.props;
  const isRow = props.flexDirection === 'row' || (props.flexDirection === undefined && node.type === 'box' && node.children.some((child) => isTextual(child)));
  const paddingX = (numberValue(props.paddingX) ?? numberValue(props.padding) ?? 0) + (numberValue(props.paddingLeft) ?? 0) + (numberValue(props.paddingRight) ?? 0);
  const paddingY = (numberValue(props.paddingY) ?? numberValue(props.padding) ?? 0) + (numberValue(props.paddingTop) ?? 0) + (numberValue(props.paddingBottom) ?? 0);
  const border = nodeHasBorder(node) ? 1 : 0;
  const explicitWidth = dimensionValue(props.width);
  const width =
    typeof explicitWidth === 'number'
      ? explicitWidth
      : typeof explicitWidth === 'string' && explicitWidth.endsWith('%')
        ? (availableWidth * Number.parseFloat(explicitWidth)) / 100
        : availableWidth;
  const explicitHeight = dimensionValue(props.height);
  const childBoxes: FallbackBox[] = [];
  let contentHeight = 0;
  let contentWidth = 0;
  if (isTextual(node)) {
    const wrap = wrapFromProps(props);
    const shaped = shapeRuns(textRunsFor(node), { width: Math.max(1, width - paddingX - border * 2), wrap, align: 'none' });
    const measuredWidth = typeof explicitWidth === 'number' ? width : Math.min(width, shaped.width + paddingX + border * 2);
    const measuredHeight = (typeof explicitHeight === 'number' ? explicitHeight : shaped.height) + paddingY + border * 2;
    return {
      layout: { x: 0, y: 0, left: 0, top: 0, width: measuredWidth, height: measuredHeight },
      children: [],
    };
  }
  const innerWidth = Math.max(1, width - paddingX - border * 2);
  const kids = node.children.filter((child) => child.type !== 'static');
  if (isRow) {
    let x = 0;
    for (const child of kids) {
      const box = fallbackNodeLayout(child, innerWidth, availableHeight);
      box.layout.left = x;
      box.layout.top = 0;
      childBoxes.push(box);
      x += box.layout.width;
      contentWidth += box.layout.width;
      contentHeight = Math.max(contentHeight, box.layout.height);
    }
  } else {
    let y = 0;
    for (const child of kids) {
      const box = fallbackNodeLayout(child, innerWidth, availableHeight);
      box.layout.left = 0;
      box.layout.top = y;
      childBoxes.push(box);
      y += box.layout.height;
      contentHeight += box.layout.height;
      contentWidth = Math.max(contentWidth, box.layout.width);
    }
  }
  const totalWidth =
    typeof explicitWidth === 'number' ? width : Math.min(width, Math.max(contentWidth, paddingX) + (contentWidth > 0 ? paddingX : 0) + border * 2);
  const totalHeight =
    typeof explicitHeight === 'number' ? explicitHeight : contentHeight + paddingY + border * 2;
  return {
    layout: { x: 0, y: 0, left: 0, top: 0, width: totalWidth, height: totalHeight },
    children: childBoxes,
  };
}

function assignFallback(node: EngineNode, offsetX: number, offsetY: number, box: FallbackBox): void {
  const props = node.props;
  const paddingLeft = (numberValue(props.paddingLeft) ?? numberValue(props.paddingX) ?? numberValue(props.padding) ?? 0) + (nodeHasBorder(node) ? 1 : 0);
  const paddingTop = (numberValue(props.paddingTop) ?? numberValue(props.paddingY) ?? numberValue(props.padding) ?? 0) + (nodeHasBorder(node) ? 1 : 0);
  node.layout = {
    x: offsetX + box.layout.left,
    y: offsetY + box.layout.top,
    left: offsetX + box.layout.left,
    top: offsetY + box.layout.top,
    width: box.layout.width,
    height: box.layout.height,
  };
  const kids = node.children.filter((child) => child.type !== 'static');
  for (let index = 0; index < kids.length; index += 1) {
    const childBox = box.children[index];
    if (!childBox) continue;
    assignFallback(kids[index]!, node.layout.x + paddingLeft, node.layout.y + paddingTop, childBox);
  }
}

export function collectNodeText(node: EngineNode): string {
  const runs = textRunsFor(node);
  return runs.map((run) => run.text).join('');
}

export function collectNodeRuns(node: EngineNode): TextRun[] {
  return textRunsFor(node).map((run) => ({
    ...run,
    style: normalizeStyle(run.style),
  }));
}

export function collectNodeStyle(node: EngineNode): EngineStyle {
  return styleFromProps(node.props);
}

export function nodeWrapMode(node: EngineNode): TextWrapMode {
  return wrapFromProps(node.props);
}
