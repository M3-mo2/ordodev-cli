/** React host for default inline chat: stable scroll geometry + incremental live/footer overlays. */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStdout } from 'ink';
import type { AgentState, TranscriptEntry } from '../core/types.js';
import { displayModel } from '../core/modelLabel.js';
import type { InputState } from './inputModel.js';
import type { QueueState } from './queue.js';
import type { Theme } from './theme.js';
import type { BackgroundStatus } from './components/StatusBar.js';
import {
  FrameScheduler,
  buildStickyFooter,
  fitStyledLine,
  resolveFrameIntervalMs,
  stickyBaseHeight,
  type FullscreenOverlayState,
} from './fullscreen.js';
import { formatBannerLines } from './banner.js';
import { brandRevealFrames } from './logo.js';
import { renderEntryLines, type StyledLine } from './entryLines.js';
import { StickyTerminal } from './stickyFooter.js';

export type StickyScrollItem =
  | { kind: 'banner'; key: string }
  | { kind: 'notice'; key: string; text: string }
  | { kind: 'entry'; key: string; entry: TranscriptEntry }
  | { kind: 'lines'; key: string; lines: StyledLine[]; blankAfter?: boolean };

export interface StickyInlineProps {
  state: AgentState;
  version: string;
  theme: Theme;
  columns: number;
  rows: number;
  input: InputState;
  queue: QueueState;
  steering?: readonly string[];
  overlay: FullscreenOverlayState;
  expanded: boolean;
  expandedPastes: boolean;
  liveLines: StyledLine[];
  liveKey?: string;
  liveTail?: boolean;
  scrollItems: StickyScrollItem[];
  clearToken: number;
  bannerRevealed: boolean;
  animateBanner: boolean;
  showBanner?: boolean;
  home?: boolean;
  bannerFrame: number;
  startedAt: number | null;
  clockTick: number;
  ctrlCArmed: boolean;
  activityLabel?: string;
  background?: BackgroundStatus;
  detach?: boolean;
  reasoningTimes: ReadonlyMap<string, { start: number; last: number }>;
  onTerminal?: (terminal: StickyTerminal | null) => void;
}

/** Fixed row budget for the live streaming tail above the pinned footer. */
export const STICKY_LIVE_TAIL_ROWS = 8;

function blankLine(): StyledLine {
  return { segments: [{ text: '' }] };
}

function withMargin(
  lines: readonly StyledLine[],
  margin: number,
  columns: number,
): StyledLine[] {
  return lines.map((line) => {
    if (margin <= 0) return fitStyledLine(line, columns);
    return fitStyledLine(
      { segments: [{ text: ' '.repeat(margin) }, ...line.segments] },
      columns,
    );
  });
}

export function StickyInline(props: StickyInlineProps) {
  const { stdout } = useStdout();
  const terminalRef = useRef<StickyTerminal | null>(null);
  const sourceRef = useRef<{ stdout: unknown; theme: Theme } | null>(null);
  const printedKeysRef = useRef<Set<string>>(new Set());
  const clearTokenRef = useRef(props.clearToken);
  const sizeRef = useRef<{ columns: number; rows: number } | null>(null);
  const liveAnchorRef = useRef<{ key: string; height: number }>({ key: '', height: 0 });
  const scrollScanRef = useRef<{ count: number; firstKey: string; lastKey: string }>({
    count: 0,
    firstKey: '',
    lastKey: '',
  });
  const propsRef = useRef(props);
  propsRef.current = props;
  const [, setResumeTick] = useState(0);
  const schedulerRef = useRef<FrameScheduler | null>(null);

  if (
    !terminalRef.current ||
    sourceRef.current?.stdout !== stdout ||
    sourceRef.current.theme !== props.theme
  ) {
    terminalRef.current?.restore();
    terminalRef.current = new StickyTerminal({
      write: (data) => stdout.write(data),
      theme: props.theme,
      columns: props.columns,
      rows: props.rows,
    });
    sourceRef.current = { stdout, theme: props.theme };
    printedKeysRef.current = new Set();
    clearTokenRef.current = props.clearToken;
    sizeRef.current = { columns: props.columns, rows: props.rows };
    scrollScanRef.current = { count: 0, firstKey: '', lastKey: '' };
    liveAnchorRef.current = { key: '', height: 0 };
  }
  const terminal = terminalRef.current;
  const revealFrames = useMemo(
    () => (props.animateBanner ? brandRevealFrames(props.columns, props.theme) : []),
    [props.animateBanner, props.columns, props.theme],
  );

  const renderScrollItem = (
    item: StickyScrollItem,
    current: StickyInlineProps,
    footer: ReturnType<typeof buildStickyFooter>,
  ): { lines: StyledLine[]; blankAfter: boolean } => {
    let lines: StyledLine[];
    let blankAfter = true;
    if (item.kind === 'banner') {
      lines = formatBannerLines({
        version: current.version,
        model: displayModel(),
        cwd: current.state.cwd,
        sessionId: current.state.sessionId,
        balanceCredits: current.state.balanceCredits,
        width: footer.contentWidth + 2,
        theme: current.theme,
      });
    } else if (item.kind === 'notice') {
      lines = [{ segments: [{ text: item.text }] }];
    } else if (item.kind === 'lines') {
      lines = item.lines;
      blankAfter = item.blankAfter === true;
    } else {
      const timing = current.reasoningTimes.get(item.entry.id);
      const elapsed = timing ? Math.max(0, timing.last - timing.start) : undefined;
      lines = renderEntryLines(item.entry, footer.contentWidth, current.theme, {
        expanded: current.expanded,
        live: false,
        reasoningElapsedMs: elapsed,
      });
    }
    const framed = withMargin(lines, footer.margin, current.columns);
    return { lines: framed, blankAfter };
  };

  const paint = () => {
    const current = propsRef.current;
    const { columns, rows, theme } = current;
    terminal.enter();
    const now = Date.now();
    const footer = buildStickyFooter({
      state: current.state,
      columns,
      rows,
      theme,
      input: current.input,
      queue: current.queue,
      steering: current.steering,
      overlay: current.overlay,
      expandedPastes: current.expandedPastes,
      startedAt: current.startedAt,
      now,
      clockTick: current.clockTick,
      ctrlCArmed: current.ctrlCArmed,
      activityLabel: current.activityLabel,
      background: current.background,
      detach: current.detach,
      home: current.home === true,
    });
    const baseHeight = stickyBaseHeight(columns, rows, { home: current.home === true });
    const regionRows = Math.max(1, rows - baseHeight);
    const extraFooterRows = Math.max(0, footer.height - baseHeight);
    const active =
      current.liveTail ??
      (current.state.status === 'streaming' || current.state.status === 'awaiting_approval');
    const animating = !current.bannerRevealed && current.animateBanner;
    const minTranscriptRows =
      rows <= 12
        ? Math.max(1, Math.floor(regionRows * 0.4))
        : Math.min(2, Math.max(1, regionRows - 1));
    const maxLiveRows = Math.max(
      1,
      Math.min(STICKY_LIVE_TAIL_ROWS, regionRows - extraFooterRows - minTranscriptRows),
    );

    let sourceLive: StyledLine[] = [];
    if (animating && revealFrames.length > 0) {
      const frame =
        revealFrames[Math.min(current.bannerFrame, Math.max(0, revealFrames.length - 1))] ?? [];
      sourceLive = frame;
    } else if (active || current.liveTail) {
      sourceLive = current.liveLines;
    }
    const visibleLive = sourceLive.slice(0, maxLiveRows);

    const liveKey = animating
      ? `banner:${current.bannerFrame}`
      : active || current.liveTail
        ? current.liveKey ?? 'live'
        : '';
    if (liveKey === '') {
      liveAnchorRef.current = { key: '', height: 0 };
    } else {
      if (liveAnchorRef.current.key !== liveKey) {
        liveAnchorRef.current = { key: liveKey, height: 0 };
      }
      liveAnchorRef.current.height = Math.min(
        maxLiveRows,
        Math.max(liveAnchorRef.current.height, visibleLive.length),
      );
    }
    const anchorHeight =
      liveKey === ''
        ? 0
        : animating && revealFrames.length > 0
          ? Math.max(
              visibleLive.length,
              Math.min(
                maxLiveRows,
                revealFrames.reduce((max, frame) => Math.max(max, frame.length), 0),
              ),
            )
          : Math.max(visibleLive.length, liveAnchorRef.current.height);
    const liveLayer = visibleLive;

    const compact = terminal.compact;
    const pending = compact
      ? current.scrollItems.filter((item) => !printedKeysRef.current.has(item.key))
      : (() => {
          const items = current.scrollItems;
          const scan = scrollScanRef.current;
          const firstKey = items[0]?.key ?? '';
          const canContinue =
            scan.count <= items.length &&
            scan.firstKey === firstKey &&
            (scan.count === 0 || items[scan.count - 1]?.key === scan.lastKey);
          const start = canContinue ? scan.count : 0;
          const result: StickyScrollItem[] = [];
          for (let index = start; index < items.length; index += 1) {
            const item = items[index]!;
            if (!printedKeysRef.current.has(item.key)) result.push(item);
          }
          const last = items[items.length - 1];
          scrollScanRef.current = {
            count: items.length,
            firstKey,
            lastKey: last?.key ?? '',
          };
          return result;
        })();

    const scrollback: StyledLine[] = [];
    const compactTranscript: StyledLine[] = [];
    for (const item of pending) {
      const rendered = renderScrollItem(item, current, footer);
      if (compact) {
        compactTranscript.push(...rendered.lines);
        if (rendered.blankAfter) compactTranscript.push(blankLine());
        continue;
      }
      printedKeysRef.current.add(item.key);
      scrollback.push(...rendered.lines);
      if (rendered.blankAfter) scrollback.push(blankLine());
    }
    if (compact) {
      const liveMargin = withMargin(visibleLive, footer.margin, columns);
      compactTranscript.push(...liveMargin);
    }

    terminal.paintFrame({
      footer: footer.lines,
      baseHeight,
      live: liveLayer,
      liveAnchorHeight: anchorHeight,
      transcript: compactTranscript,
      scrollback,
    });
  };
  const paintRef = useRef(paint);
  paintRef.current = paint;

  if (!schedulerRef.current) {
    schedulerRef.current = new FrameScheduler(() => paintRef.current(), resolveFrameIntervalMs());
  }

  useLayoutEffect(() => {
    props.onTerminal?.(terminal);
    return () => {
      terminal.restore();
      props.onTerminal?.(null);
    };
  }, [terminal]);

  useEffect(() => {
    const onContinue = () => {
      terminalRef.current?.resume();
      setResumeTick((value) => value + 1);
    };
    process.on('SIGCONT', onContinue);
    return () => {
      process.off('SIGCONT', onContinue);
    };
  }, []);

  useEffect(
    () => () => {
      schedulerRef.current?.cancel();
    },
    [],
  );

  useLayoutEffect(() => {
    const scheduler = schedulerRef.current!;
    const size = sizeRef.current;
    if (!size || size.columns !== props.columns || size.rows !== props.rows) {
      terminal.resize(props.columns, props.rows);
      sizeRef.current = { columns: props.columns, rows: props.rows };
      scrollScanRef.current = { count: 0, firstKey: '', lastKey: '' };
      liveAnchorRef.current = { key: '', height: 0 };
    }
    if (clearTokenRef.current !== props.clearToken) {
      clearTokenRef.current = props.clearToken;
      printedKeysRef.current = new Set();
      scrollScanRef.current = { count: 0, firstKey: '', lastKey: '' };
      liveAnchorRef.current = { key: '', height: 0 };
      terminal.clearAll();
    }
    scheduler.request();
  });

  return null;
}
