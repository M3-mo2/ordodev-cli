/** Public API surface for the experimental engine2 renderer. */

export {
  Engine2,
  createEngine2Renderer,
  resolveSyncOutput,
  resolveRendererColorSettings,
  SYNC_BEGIN,
  SYNC_END,
  type Engine2Options,
  type Engine2Stats,
  type Engine2WriteStream,
  type Engine2Stdin,
  type RenderInstance,
} from './renderer.js';
export {
  Box,
  Text,
  VirtualText,
  Static,
  Transform,
  Link,
  VirtualList,
  Engine2Context,
  renderEngine2,
  useInput,
  useApp,
  useStdout,
  useStdin,
  measureElement,
  type Engine2ContextValue,
  type RenderEngine2Options,
} from './components.js';
export { ensureYoga, ensureYoga as ensureEngine2Yoga, getYoga, isYogaAvailable, layoutTree, layoutStaticNode } from './layout.js';
export { resolveRenderer, rendererLabel, type RendererEngine } from './flag.js';
export { KeyParser, parseKeyChunk, type ParsedKey } from './input.js';
export { ScreenBuffer, createScreenPools, createDiffState, diffPlanes as diffScreens, renderLinesAnsi } from './screen.js';
export { visibleLineRange, virtualizeLines, sliceVisibleLines } from './virtual.js';
export { shapeRuns, type TextWrapMode, type TextRun, type ShapeResult } from './text.js';
export { StylePool, encodeStyle, parseColor, type EngineStyle } from './style.js';
