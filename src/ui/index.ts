/** Public UI entry point: full-screen-by-default Ink app with inline fallback. */

export { runInkApp, resolveUiMode, type RunInkAppOptions } from './render.js';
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
