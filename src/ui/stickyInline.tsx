/** React host for default inline chat: transcript in scrollback, sticky footer via scroll region. */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStdout } from 'ink';
import type { AgentState, TranscriptEntry } from '../core/types.js';
import { displayModel } from '../core/modelLabel.js';
import type { InputState } from './inputModel.js';
import type { QueueState } from './queue.js';
import type { Theme } from './theme.js';
import type { BackgroundStatus } from './components/StatusBar.js';
import { buildStickyFooter, fitStyledLine, type FullscreenOverlayState } from './fullscreen.js';
import { formatBannerLines } from './banner.js';
import { logoRevealFrames } from './logo.js';
import { renderEntryLines, type StyledLine } from './entryLines.js';
import { StickyTerminal } from './stickyFooter.js';

export type StickyScrollItem =
  | { kind: 'banner'; key: string }
  | { kind: 'entry'; key: string; entry: TranscriptEntry };

export interface StickyInlineProps {
  state: AgentState;
  version: string;
  theme: Theme;
  columns: number;
  rows: number;
  input: InputState;
  queue: QueueState;
  overlay: FullscreenOverlayState;
  expanded: boolean;
  expandedPastes: boolean;
  liveLines: StyledLine[];
  scrollItems: StickyScrollItem[];
  clearToken: number;
  bannerRevealed: boolean;
  animateBanner: boolean;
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
  const [, setResumeTick] = useState(0);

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
  }
  const terminal = terminalRef.current;
  const revealFrames = useMemo(
    () => (props.animateBanner ? logoRevealFrames(props.columns, props.theme) : []),
    [props.animateBanner, props.columns, props.theme],
  );

  useLayoutEffect(() => {
    props.onTerminal?.(terminal);
    return () => {
      terminal.restore();
      props.onTerminal?.(null);
    };
  }, [terminal]);

  useEffect(() => {
    const onContinue = () => setResumeTick((value) => value + 1);
    process.on('SIGCONT', onContinue);
    return () => {
      process.off('SIGCONT', onContinue);
    };
  }, []);

  useLayoutEffect(() => {
    terminal.enter();
    terminal.resize(props.columns, props.rows);

    if (clearTokenRef.current !== props.clearToken) {
      clearTokenRef.current = props.clearToken;
      printedKeysRef.current = new Set();
      terminal.clearAll();
    }

    const footer = buildStickyFooter({
      state: props.state,
      columns: props.columns,
      rows: props.rows,
      theme: props.theme,
      input: props.input,
      queue: props.queue,
      overlay: props.overlay,
      expandedPastes: props.expandedPastes,
      startedAt: props.startedAt,
      clockTick: props.clockTick,
      ctrlCArmed: props.ctrlCArmed,
      activityLabel: props.activityLabel,
      background: props.background,
      detach: props.detach,
    });

    const maxReserved = props.rows >= 2 ? props.rows - 1 : 1;
    const maxDynamic = Math.max(0, maxReserved - footer.height);

    let dynamic: StyledLine[] = [];
    if (!props.bannerRevealed && props.animateBanner) {
      const frame =
        revealFrames[Math.min(props.bannerFrame, Math.max(0, revealFrames.length - 1))] ?? [];
      dynamic = withMargin(frame, footer.margin, props.columns);
    } else {
      dynamic = withMargin(props.liveLines, footer.margin, props.columns);
    }
    const liveSlice =
      dynamic.length > maxDynamic ? dynamic.slice(dynamic.length - maxDynamic) : dynamic;
    const reserved = [...liveSlice, ...footer.lines];

    terminal.paintReserved(reserved);

    const pending = props.scrollItems.filter(
      (item) => !printedKeysRef.current.has(item.key),
    );
    for (const item of pending) {
      printedKeysRef.current.add(item.key);
      let lines: StyledLine[];
      if (item.kind === 'banner') {
        lines = formatBannerLines({
          version: props.version,
          model: displayModel(),
          cwd: props.state.cwd,
          sessionId: props.state.sessionId,
          balanceCents: props.state.balanceCents,
          width: footer.contentWidth + 2,
          theme: props.theme,
        });
      } else {
        const timing = props.reasoningTimes.get(item.entry.id);
        const elapsed = timing ? Math.max(0, timing.last - timing.start) : undefined;
        lines = renderEntryLines(item.entry, footer.contentWidth, props.theme, {
          expanded: props.expanded,
          live: false,
          reasoningElapsedMs: elapsed,
        });
      }
      const framed = withMargin(lines, footer.margin, props.columns);
      terminal.writeScrollback([...framed, blankLine()]);
    }
  });

  return null;
}

