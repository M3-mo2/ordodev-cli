/** Public UI entry point: inline scrollback chat with sticky footer (full-screen opt-in). */

export { runInkApp, resolveUiMode, type RunInkAppOptions } from './render.js';
export { resolveStickyFooter, StickyTerminal, type StickySupportInput } from './stickyFooter.js';
export type { InkOutcome } from './app.js';
export {
  FramePainter,
  FrameScheduler,
  ReflowCache,
  buildFullscreenFrame,
  layoutTranscriptViewport,
  resolveFrameIntervalMs,
  renderFrameRows,
  stripAnsi,
} from './fullscreen.js';
