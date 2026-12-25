/** React host for default inline chat: stable-budget live tail + sticky footer via scroll region. */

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
  type FullscreenOverlayState,
} from './fullscreen.js';
import { formatBannerLines } from './banner.js';
import { brandRevealFrames } from './logo.js';
import { renderEntryLines, type StyledLine } from './entryLines.js';
import { StickyTerminal } from './stickyFooter.js';

export type StickyScrollItem =
  | { kind: 'banner'; key: string }
  | { kind: 'notice'; key: string; text: string }
  | { kind: 'entry'; key: string; entry: TranscriptEntry };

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
  const reservedBudgetRef = useRef(0);
  const sizeRef = useRef<{ columns: number; rows: number } | null>(null);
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
    reservedBudgetRef.current = 0;
    sizeRef.current = { columns: props.columns, rows: props.rows };
  }
  const terminal = terminalRef.current;
  const revealFrames = useMemo(
    () => (props.animateBanner ? brandRevealFrames(props.columns, props.theme) : []),
    [props.animateBanner, props.columns, props.theme],
  );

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

    const maxReserved = rows >= 2 ? rows - 1 : 1;
    const active =
      current.liveTail ??
      (current.state.status === 'streaming' || current.state.status === 'awaiting_approval');
    const animating = !current.bannerRevealed && current.animateBanner;
    const available = Math.max(0, maxReserved - footer.height);

    let targetHeight = footer.height;
    if (active) {
      const liveBudget = Math.min(STICKY_LIVE_TAIL_ROWS, available);
      targetHeight = Math.max(reservedBudgetRef.current, footer.height + liveBudget);
      reservedBudgetRef.current = targetHeight;
    } else if (animating && revealFrames.length > 0) {
      const maxFrame = revealFrames.reduce((max, frame) => Math.max(max, frame.length), 0);
      targetHeight = footer.height + Math.min(maxFrame, available);
    } else if (reservedBudgetRef.current > 0) {
      // Keep footer geometry stable after a stream settles (no downward jump).
      targetHeight = Math.max(reservedBudgetRef.current, footer.height);
    }
    targetHeight = Math.min(maxReserved, Math.max(footer.height, targetHeight));
    const liveAreaRows = Math.max(0, targetHeight - footer.height);

    let dynamic: StyledLine[];
    if (animating) {
      const frame =
        revealFrames[Math.min(current.bannerFrame, Math.max(0, revealFrames.length - 1))] ?? [];
      dynamic = withMargin(frame, footer.margin, columns);
    } else {
      dynamic = withMargin(current.liveLines, footer.margin, columns);
    }
    const liveSlice =
      dynamic.length > liveAreaRows ? dynamic.slice(dynamic.length - liveAreaRows) : dynamic;
    const paddedLive: StyledLine[] = [];
    for (let index = 0; index < liveAreaRows - liveSlice.length; index += 1) {
      paddedLive.push(blankLine());
    }
    paddedLive.push(...liveSlice);
    const reserved = [...paddedLive, ...footer.lines];

    const scrollback: StyledLine[] = [];
    const compact = terminal.compact;
    const pending = current.scrollItems.filter((item) => !printedKeysRef.current.has(item.key));
    for (const item of pending) {
      if (compact) continue;
      printedKeysRef.current.add(item.key);
      let lines: StyledLine[];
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
      } else {
        const timing = current.reasoningTimes.get(item.entry.id);
        const elapsed = timing ? Math.max(0, timing.last - timing.start) : undefined;
        lines = renderEntryLines(item.entry, footer.contentWidth, current.theme, {
          expanded: current.expanded,
          live: false,
          reasoningElapsedMs: elapsed,
        });
      }
      const framed = withMargin(lines, footer.margin, columns);
      scrollback.push(...framed, blankLine());
    }

    terminal.paintFrame({ reserved, scrollback });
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
      reservedBudgetRef.current = 0;
    }
    if (clearTokenRef.current !== props.clearToken) {
      clearTokenRef.current = props.clearToken;
      printedKeysRef.current = new Set();
      reservedBudgetRef.current = 0;
      terminal.clearAll();
    }
    scheduler.request();
  });

  return null;
}
