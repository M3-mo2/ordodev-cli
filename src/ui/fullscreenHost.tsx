/** React host that owns the alternate-screen viewport and paints full frames imperatively. */

import { useEffect, useLayoutEffect, useRef } from 'react';
import { useStdout } from './ink.js';
import type { AgentState, TranscriptEntry } from '../core/types.js';
import type { InputState } from './inputModel.js';
import type { QueueState } from './queue.js';
import type { TranscriptState } from './transcript.js';
import type { TerminalSize } from './useTerminalSize.js';
import type { Theme } from './theme.js';
import {
  FramePainter,
  FrameScheduler,
  ReflowCache,
  buildFullscreenFrame,
  resolveFrameIntervalMs,
  type FullscreenOverlayState,
  type ReflowAnchor,
} from './fullscreen.js';
import type { MentionCandidate } from './mentions.js';

export interface FullscreenHostProps {
  state: AgentState;
  size?: Partial<TerminalSize>;
  version: string;
  theme: Theme;
  input: InputState;
  queue: QueueState;
  steering?: readonly string[];
  transcriptState: TranscriptState;
  entries: readonly TranscriptEntry[];
  liveFromIndex: number;
  expanded: boolean;
  expandedPastes: boolean;
  overlay: FullscreenOverlayState;
  startedAt: number | null;
  clockTick: number;
  ctrlCArmed: boolean;
  activityLabel?: string;
  loadingSession?: boolean;
  showBanner?: boolean;
  reasoningTimes: ReadonlyMap<string, { start: number; last: number }>;
  onScrollTop?: (scrollTop: number) => void;
}

interface LayoutMemory {
  width: number;
  height: number;
  scrollTop: number;
  anchor: ReflowAnchor | null;
  mode: 'live' | 'scroll';
  totalLines: number;
}

export function FullscreenHost(props: FullscreenHostProps) {
  const { stdout } = useStdout();
  const propsRef = useRef(props);
  propsRef.current = props;
  const cacheRef = useRef<ReflowCache | null>(null);
  const painterRef = useRef<{
    stdout: unknown;
    theme: Theme;
    painter: FramePainter;
  } | null>(null);
  const schedulerRef = useRef<FrameScheduler | null>(null);
  const layoutRef = useRef<LayoutMemory | null>(null);
  const baselineRef = useRef<{ entries: number; total: number } | null>(null);
  const newLinesRef = useRef(0);
  const paintedOnceRef = useRef(false);

  const themeRef = useRef(props.theme);
  if (!cacheRef.current || themeRef.current !== props.theme) {
    cacheRef.current = new ReflowCache(props.theme);
    themeRef.current = props.theme;
    painterRef.current = null;
  }

  const readSize = (): TerminalSize => {
    const current = propsRef.current;
    const overrides = current.size;
    return {
      columns: Math.max(1, Math.floor(overrides?.columns ?? (stdout.columns || 80))),
      rows: Math.max(1, Math.floor(overrides?.rows ?? (stdout.rows || 24))),
    };
  };

  const getPainter = (theme: Theme): FramePainter => {
    const existing = painterRef.current;
    if (existing && existing.stdout === stdout && existing.theme === theme) return existing.painter;
    const syncUpdates = process.env.ORDODEV_NO_SYNC_UPDATE !== '1' && (stdout as unknown as { isTTY?: boolean }).isTTY !== false;
    const painter = new FramePainter((data) => stdout.write(data), theme, { syncUpdates });
    painterRef.current = { stdout, theme, painter };
    return painter;
  };

  const paint = () => {
    const current = propsRef.current;
    const cache = cacheRef.current!;
    const size = readSize();
    const theme = current.theme;
    const mode = current.transcriptState.mode;
    const scrolled = mode === 'scroll';
    const previous = layoutRef.current;

    let anchor: ReflowAnchor | null = null;
    if (scrolled && previous) {
      const incomingScroll = current.transcriptState.scrollTop;
      if (previous.mode === 'scroll') {
        if (previous.width !== size.columns) {
          anchor = previous.anchor;
        } else if (previous.scrollTop === incomingScroll) {
          anchor = previous.anchor;
        }
      }
    }

    if (!scrolled) {
      baselineRef.current = null;
      newLinesRef.current = 0;
    } else if (previous?.mode !== 'scroll') {
      baselineRef.current = { entries: current.entries.length, total: previous?.totalLines ?? 0 };
      newLinesRef.current = 0;
    }

    let newLines = newLinesRef.current;
    if (scrolled && baselineRef.current) {
      const entryDelta = Math.max(0, current.entries.length - baselineRef.current.entries);
      if (entryDelta > 0 || newLines > 0) {
        newLines = Math.max(newLines, entryDelta);
      }
    }

    const frame = buildFullscreenFrame({
      state: current.state,
      size,
      version: current.version,
      theme,
      input: current.input,
      queue: current.queue,
      steering: current.steering,
      transcriptState: current.transcriptState,
      entries: current.entries,
      liveFromIndex: current.liveFromIndex,
      expanded: current.expanded,
      expandedPastes: current.expandedPastes,
      overlay: current.overlay,
      startedAt: current.startedAt,
      clockTick: current.clockTick,
      ctrlCArmed: current.ctrlCArmed,
      activityLabel: current.activityLabel,
      loadingSession: current.loadingSession,
      showBanner: current.showBanner,
      reasoningTimes: current.reasoningTimes,
      cache,
      anchor,
      scrollTop: current.transcriptState.scrollTop,
      newLines,
    });

    const painter = getPainter(theme);
    const forceFull = (stdout as unknown as { isTTY?: boolean }).isTTY !== true;
    painter.paint(frame.lines, frame.width, frame.height, { forceFull });
    paintedOnceRef.current = true;

    layoutRef.current = {
      width: frame.width,
      height: frame.height,
      scrollTop: frame.viewport.scrollTop,
      anchor: frame.viewport.anchor,
      mode,
      totalLines: frame.viewport.totalLines,
    };

    if (scrolled && baselineRef.current) {
      const lineDelta = Math.max(0, frame.viewport.totalLines - baselineRef.current.total);
      if (lineDelta !== newLinesRef.current) {
        newLinesRef.current = lineDelta;
        // If the logical line count changed while scrolled, refresh the hint on the next frame.
        schedulerRef.current?.request();
      }
    }

    if (
      scrolled &&
      baselineRef.current &&
      frame.viewport.totalLines < baselineRef.current.total
    ) {
      baselineRef.current.total = frame.viewport.totalLines;
    }

    if (
      scrolled &&
      current.onScrollTop &&
      frame.viewport.scrollTop !== current.transcriptState.scrollTop &&
      (anchor !== null || (previous !== null && previous.width !== frame.width))
    ) {
      current.onScrollTop(frame.viewport.scrollTop);
    }
  };

  const paintRef = useRef(paint);
  paintRef.current = paint;

  if (!schedulerRef.current) {
    schedulerRef.current = new FrameScheduler(
      () => paintRef.current(),
      resolveFrameIntervalMs(),
    );
  }

  useEffect(() => {
    const scheduler = schedulerRef.current!;
    const requestPaint = () => {
      scheduler.request();
    };
    const onResize = () => {
      // Leading-edge: paint in the same tick as the resize event.
      scheduler.request();
    };
    stdout.on('resize', onResize);
    process.on('SIGWINCH', onResize);
    return () => {
      stdout.off('resize', onResize);
      process.off('SIGWINCH', onResize);
      scheduler.cancel();
    };
  }, [stdout]);

  useLayoutEffect(() => {
    const scheduler = schedulerRef.current;
    if (!scheduler) return;
    scheduler.request();
  });

  useEffect(
    () => () => {
      schedulerRef.current?.cancel();
    },
    [],
  );

  return null;
}
