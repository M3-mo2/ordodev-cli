/** Inline-by-default interactive app: static scrollback, bounded live area, composer, status. */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { randomUUID } from 'node:crypto';
import { Box, Static, Text, useApp, useStdout } from 'ink';
import type {
  AgentController,
  SessionRecord,
  SessionSummary,
  TranscriptEntry,
} from '../core/types.js';
import { displayModel, sanitizeModelText } from '../core/modelLabel.js';
import type { HistoryStore } from '../cli/history.js';
import type { LiveSessionSummary } from '../daemon/protocol.js';
import { isMultiSessionController } from '../daemon/client.js';
import { pushHistoryEntry } from '../cli/history.js';
import { TranscriptProjection, entrySessionKeys, entryStableKey, isDuplicateEntry } from '../core/transcript.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../cli/commands/types.js';
import { matchCommands, parseSlash } from '../cli/slashCommands.js';
import {
  backspace,
  createHistoryNav,
  createInputState,
  deleteForward,
  expandInputText,
  expandPasteText,
  insertMention,
  insertNewline,
  insertPaste,
  insertText,
  isContinuation,
  moveEnd,
  moveHome,
  moveLeft,
  moveRight,
  moveVertical,
  navigateHistory,
  type HistoryNav,
  type InputState,
} from './inputModel.js';
import {
  MAX_LIVE_ENTRY_LINES,
  STATUS_ROWS,
  clamp,
  computeLayout,
  formatFooterHint,
  formatTranscriptHeader,
} from './layout.js';
import { CommandPalette, moveSelection, paletteOverlayRows } from './commandPalette.js';
import { colorName, resolveTheme, roleColor, type Theme } from './theme.js';
import { useAgentState } from './useAgentState.js';
import { useTerminalInput, type ParsedKey } from './useTerminalInput.js';
import type { TerminalSize } from './useTerminalSize.js';
import { useTerminalSize } from './useTerminalSize.js';
import { FullscreenHost } from './fullscreenHost.js';
import {
  APPROVAL_OPTIONS,
  APPROVAL_OVERLAY_ROWS,
  ApprovalPanel,
  decisionForChar,
  nextApprovalSelection,
} from './components/ApprovalPanel.js';
import { EntryView, StyledLinesView } from './components/EntryView.js';
import { InputBox } from './components/InputBox.js';
import { SessionPicker, sessionPickerOverlayRows } from './components/SessionPicker.js';
import { MentionPopup, mentionOverlayRows } from './components/MentionPopup.js';
import { composerRowCount } from './composer.js';
import { expandMentions, findMentionQuery, type MentionCandidate } from './mentions.js';
import { createMentionResolver, listMentionCandidates } from './mentionFs.js';
import { ActivityBar, ConfirmLogoutPanel, CONFIRM_LOGOUT_ROWS, StatusBar } from './components/StatusBar.js';
import { TodoPanel } from './components/TodoPanel.js';
import { formatBannerLines } from './banner.js';
import { CLEAR_SCREEN_AND_SCROLLBACK } from './terminal.js';
import { resolveStickyFooter } from './stickyFooter.js';
import { StickyInline } from './stickyInline.js';
import type { StickyTerminal } from './stickyFooter.js';
import { preloadInkInstances, resetInkStaticOutput } from './inkReset.js';
import { BANNER_REVEAL_FRAME_MS, brandRevealFrames } from './logo.js';
import {
  AssistantStream,
  clipStyledLines,
  renderEntryLines,
  renderTodoPanelLines,
  type EntryRenderOptions,
  type StyledLine,
} from './entryLines.js';
import {
  clampScrollTop,
  createTranscriptState,
  enterTranscript,
  exitTranscript,
  jumpTopTranscript,
  pageDownTranscript,
  pageUpTranscript,
  resetOnMessage,
  resizeTranscript,
  scrollTranscript,
  toggleTranscript,
  type TranscriptState,
} from './transcript.js';
import {
  appendScrollbar,
  buildTranscriptLines,
  dedupeTranscriptEntries,
  sliceLines,
  splitLiveTail,
} from './viewport.js';
import {
  clearQueue,
  createQueue,
  dequeue,
  enqueue,
  popLastQueue,
  queueLength,
  queuePreviewLines,
  steeringPreviewLines,
  type QueueState,
} from './queue.js';

export type InkOutcome = { type: 'quit' } | { type: 'resume'; record: SessionRecord };

export interface AppProps {
  controller: AgentController;
  dispatcher: CommandDispatcher;
  version: string;
  history?: HistoryStore;
  theme?: Theme;
  size?: Partial<TerminalSize>;
  mode?: 'fullscreen' | 'inline';
  sticky?: boolean;
  animateBanner?: boolean;
  showBanner?: boolean;
  updateCheck?: () => Promise<string | null>;
  initialAutoApprove?: boolean;
  onOutcome?: (outcome: InkOutcome) => void;
  onSuspend?: () => void;
}

type StaticItem =
  | { kind: 'banner'; key: string }
  | { kind: 'notice'; key: string; text: string }
  | { kind: 'entry'; key: string; entry: TranscriptEntry }
  | { kind: 'lines'; key: string; lines: StyledLine[]; blankAfter?: boolean };

export function App({
  controller,
  dispatcher,
  version,
  history,
  theme: themeProp,
  size,
  mode = 'inline',
  sticky,
  animateBanner = false,
  showBanner = true,
  updateCheck,
  initialAutoApprove,
  onOutcome,
  onSuspend,
}: AppProps) {
  const state = useAgentState(controller, mode === 'fullscreen' ? { throttleMs: 0 } : undefined);
  const { columns, rows } = useTerminalSize(size);
  const { exit } = useApp();
  const { write: writeAbove, stdout } = useStdout();
  const stickyEnabled =
    mode === 'inline' &&
    (sticky ??
      resolveStickyFooter({
        env: process.env,
        isTTY: Boolean((stdout as unknown as { isTTY?: boolean }).isTTY),
      }));
  const theme = useMemo(() => themeProp ?? resolveTheme(), [themeProp]);
  const [input, setInput] = useState<InputState>(() => createInputState());
  const [historyEntries, setHistoryEntries] = useState<string[]>([]);
  const [historyNav, setHistoryNav] = useState<HistoryNav>(() => createHistoryNav());
  const [ctrlCArmed, setCtrlCArmed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [autoApprove, setAutoApprove] = useState(initialAutoApprove === true);
  const autoApproveRef = useRef(autoApprove);
  autoApproveRef.current = autoApprove;
  const autoApprovedIdsRef = useRef(new Set<string>());
  const [hiddenBefore, setHiddenBefore] = useState(0);
  const [extras, setExtras] = useState<TranscriptEntry[]>([]);
  const [optimisticEntries, setOptimisticEntries] = useState<TranscriptEntry[]>([]);
  const [picker, setPicker] = useState<{ sessions: SessionSummary[]; selected: number } | null>(null);
  const [liveSessions, setLiveSessions] = useState<LiveSessionSummary[] | null>(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [paletteDismissed, setPaletteDismissed] = useState(false);
  const [paletteSelection, setPaletteSelection] = useState(0);
  const [mentionCandidates, setMentionCandidates] = useState<MentionCandidate[]>([]);
  const [mentionSelection, setMentionSelection] = useState(0);
  const [mentionDismissedKey, setMentionDismissedKey] = useState<string | null>(null);
  const [expandedPastes, setExpandedPastes] = useState(false);
  const [approvalSelection, setApprovalSelection] = useState(0);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [staticEntries, setStaticEntries] = useState<TranscriptEntry[]>([]);
  const [staticGeneration, setStaticGeneration] = useState(0);
  const [inlineClearToken, setInlineClearToken] = useState(0);
  const [sessionSwitching, setSessionSwitching] = useState<'new' | 'attach' | null>(null);
  const [transcriptState, setTranscriptState] = useState<TranscriptState>(() => createTranscriptState());
  const [queue, setQueue] = useState<QueueState>(() => createQueue());
  const [steeringNotices, setSteeringNotices] = useState<string[]>([]);
  const [clockTick, setClockTick] = useState(0);
  const shouldAnimateBanner = showBanner && animateBanner && mode === 'inline' && theme.color;
  const [bannerRevealed, setBannerRevealed] = useState(!shouldAnimateBanner);
  const [bannerFrame, setBannerFrame] = useState(0);
  const [updateNotice, setUpdateNotice] = useState<string | null>(null);

  const stateRef = useRef(state);
  stateRef.current = state;
  const inputRef = useRef(input);
  inputRef.current = input;
  const localIdRef = useRef(0);
  const nextClientMessageId = () => randomUUID();
  const lastPromptRef = useRef<string | null>(null);
  const finishedRef = useRef(false);
  const flushingRef = useRef(false);
  const flushedKeysRef = useRef(new Set<string>());
  const reasoningTimes = useRef(new Map<string, { start: number; last: number }>());
  const prevStatusRef = useRef(state.status);
  const prevActiveRef = useRef(false);
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const transcriptStateRef = useRef(transcriptState);
  transcriptStateRef.current = transcriptState;
  const ctrlCArmedAtRef = useRef(0);
  const ctrlCTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stickyTerminalRef = useRef<StickyTerminal | null>(null);
  const transcriptProjectionRef = useRef(new TranscriptProjection());
  const splitCacheRef = useRef<{ finalized: TranscriptEntry[]; live: TranscriptEntry[] } | null>(null);
  const finalizedScanRef = useRef<{
    entries: readonly TranscriptEntry[] | null;
    count: number;
    sessionId: string;
    generation: number;
  }>({ entries: null, count: 0, sessionId: '', generation: -1 });
  const streamRenderersRef = useRef(
    new Map<string, { renderer: AssistantStream; width: number; theme: Theme }>(),
  );
  const streamChunksRef = useRef(
    new Map<string, Array<{ key: string; lines: StyledLine[]; blankAfter?: boolean }>>(),
  );
  const streamExportedRef = useRef(new Map<string, number>());
  const streamFinalizedRef = useRef(new Set<string>());
  const pendingLocalEntriesRef = useRef<TranscriptEntry[]>([]);
  const draftStashRef = useRef<InputState | null>(null);
  const pendingStaticFlushRef = useRef(false);

  const finish = (outcome: InkOutcome) => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    onOutcome?.(outcome);
    exit();
  };

  const resetStatic = () => {
    flushedKeysRef.current = new Set();
    streamRenderersRef.current.clear();
    streamChunksRef.current.clear();
    streamExportedRef.current.clear();
    streamFinalizedRef.current.clear();
    pendingLocalEntriesRef.current = [];
    finalizedScanRef.current = { entries: null, count: 0, sessionId: '', generation: -1 };
    setStaticEntries([]);
    setStaticGeneration((value) => value + 1);
  };

  const active = state.status === 'streaming' || state.status === 'awaiting_approval';
  const todos = state.todos ?? [];
  const multiSession = isMultiSessionController(controller);
  const backgroundStatus = useMemo(() => {
    if (!liveSessions) return undefined;
    const running = liveSessions.filter((session) => session.state === 'running').length;
    const waitingApproval = liveSessions.filter((session) => session.state === 'waiting_approval').length;
    return {
      running,
      waitingApproval,
      otherApproval: liveSessions.some(
        (session) => session.state === 'waiting_approval' && session.id !== state.sessionId,
      ),
      total: liveSessions.length,
    };
  }, [liveSessions, state.sessionId]);
  const lastTranscriptEntry = state.transcript[state.transcript.length - 1];
  const activityLabel =
    state.activity ??
    (state.status === 'streaming' && lastTranscriptEntry?.kind === 'reasoning' ? 'Thinking' : undefined);
  const dedupedTranscript = useMemo(
    () => transcriptProjectionRef.current.sync(state.transcript),
    [state.transcript],
  );
  const transcriptEntries = useMemo(
    () => dedupedTranscript.slice(hiddenBefore),
    [dedupedTranscript, hiddenBefore],
  );
  const optimisticPending = useMemo(
    () =>
      optimisticEntries.filter(
        (pending) =>
          !state.transcript.some(
            (entry) =>
              entry.kind === 'user' &&
              entry.clientMessageId !== undefined &&
              entry.clientMessageId === pending.clientMessageId,
          ),
      ),
    [optimisticEntries, state.transcript],
  );
  const composerTextHidden = optimisticPending.some(
    (pending) => input.text !== '' && input.text === pending.text,
  );
  const displayInput = composerTextHidden ? createInputState() : input;
  const mergedEntries = useMemo(
    () =>
      optimisticPending.length === 0
        ? transcriptEntries
        : dedupeTranscriptEntries([...transcriptEntries, ...optimisticPending]),
    [transcriptEntries, optimisticPending],
  );
  const allEntries = useMemo(
    () =>
      extras.length === 0
        ? mergedEntries
        : dedupeTranscriptEntries([...mergedEntries, ...extras]),
    [mergedEntries, extras],
  );
  const staticKeySet = useMemo(() => {
    const keys = new Set<string>();
    for (const entry of staticEntries) {
      for (const key of entrySessionKeys(state.sessionId, entry)) keys.add(key);
    }
    return keys;
  }, [staticEntries, state.sessionId]);
  const renderActive = active || optimisticPending.length > 0;
  const homeView = mergedEntries.length === 0 && extras.length === 0 && !active;
  const splitEntries = useMemo(() => {
    const next = splitLiveTail(mergedEntries, renderActive);
    const previous = splitCacheRef.current;
    if (
      previous &&
      previous.finalized.length === next.finalized.length &&
      previous.finalized.every((entry, index) => entry === next.finalized[index])
    ) {
      next.finalized = previous.finalized;
    }
    splitCacheRef.current = next;
    return next;
  }, [mergedEntries, renderActive]);
  const pendingFinalized = useMemo(
    () =>
      splitEntries.finalized.filter(
        (entry) => !isDuplicateEntry(staticKeySet, entry, `${state.sessionId}:`),
      ),
    [splitEntries.finalized, staticKeySet, state.sessionId],
  );
  const displayStaticEntries = useMemo(
    () => dedupeTranscriptEntries([...staticEntries, ...pendingFinalized]),
    [staticEntries, pendingFinalized],
  );
  const committedKeySet = useMemo(() => {
    const keys = new Set<string>();
    for (const entry of displayStaticEntries) {
      for (const key of entrySessionKeys(state.sessionId, entry)) keys.add(key);
    }
    return keys;
  }, [displayStaticEntries, state.sessionId]);
  const liveEntries = useMemo(
    () =>
      splitEntries.live.filter(
        (entry) => !isDuplicateEntry(committedKeySet, entry, `${state.sessionId}:`),
      ),
    [splitEntries.live, committedKeySet, state.sessionId],
  );

  const isExpandedFor = (entry: TranscriptEntry): boolean => {
    if (expanded) return true;
    return false;
  };

  const reasoningOptions = (entry: TranscriptEntry, live: boolean): EntryRenderOptions => {
    const timing = reasoningTimes.current.get(entry.id);
    const now = Date.now();
    const elapsed = timing
      ? Math.max(0, (live ? now : timing.last) - timing.start)
      : undefined;
    return {
      expanded: isExpandedFor(entry),
      live,
      reasoningElapsedMs: elapsed,
      terminalRows: rows,
      tick: live ? clockTick : undefined,
    };
  };

  const paletteOpen =
    !paletteDismissed && input.text.startsWith('/') && !/\s/.test(input.text) && input.text.length > 0;
  const matches = paletteOpen ? matchCommands(input.text) : [];
  const showPalette = paletteOpen && !state.pendingApproval && !picker && !confirmLogout;
  const mentionQuery =
    paletteOpen || input.text.startsWith('/') || state.pendingApproval || picker || confirmLogout
      ? null
      : findMentionQuery(input.text, input.cursor);
  const mentionKey = mentionQuery
    ? `${mentionQuery.start}:${mentionQuery.end}:${mentionQuery.query}`
    : '';
  const showMention = Boolean(
    mentionQuery &&
      mentionDismissedKey !== mentionKey &&
      (mentionCandidates.length > 0 || mentionQuery.query.length > 0),
  );

  useEffect(() => {
    if (!mentionQuery) {
      setMentionCandidates([]);
      setMentionSelection(0);
      return;
    }
    let cancelled = false;
    const query = mentionQuery.query;
    listMentionCandidates(state.cwd, query)
      .then((candidates) => {
        if (cancelled) return;
        setMentionCandidates(candidates);
        setMentionSelection(0);
      })
      .catch(() => {
        if (!cancelled) setMentionCandidates([]);
      });
    return () => {
      cancelled = true;
    };
  }, [state.cwd, mentionQuery?.start, mentionQuery?.end, mentionQuery?.query, input.text, input.cursor]);

  const composerInnerWidth = Math.max(4, Math.max(20, Math.floor(columns) || 80) - 10);
  const inputRowsCount = Math.max(
    1,
    composerRowCount(displayInput, composerInnerWidth) + (displayInput.notice ? 1 : 0),
  );
  let rawOverlayRows = 0;
  if (state.pendingApproval && !autoApprove) rawOverlayRows = APPROVAL_OVERLAY_ROWS;
  else if (picker) rawOverlayRows = sessionPickerOverlayRows(picker.sessions.length);
  else if (confirmLogout) rawOverlayRows = CONFIRM_LOGOUT_ROWS;
  else if (showPalette) rawOverlayRows = paletteOverlayRows(input.text);
  else if (showMention) rawOverlayRows = mentionOverlayRows(mentionCandidates.length);
  const terminalHeight = Math.max(6, Math.floor(rows) || 24);
  const todoMaxItems = terminalHeight < 20 ? 3 : terminalHeight < 32 ? 4 : 5;
  const todoPanelLines = renderTodoPanelLines(
    todos,
    Math.max(8, Math.max(20, Math.floor(columns) || 80) - 2),
    theme,
    { maxItems: todoMaxItems },
  );
  const todoPanelRows = todoPanelLines.length;
  const provisionalLayout = computeLayout({ columns, rows, inputLines: inputRowsCount, overlayRows: rawOverlayRows });
  const cappedOverlayRows = Math.min(
    rawOverlayRows,
    Math.max(0, provisionalLayout.height - 1 - provisionalLayout.inputRows - STATUS_ROWS - 1 - todoPanelRows),
  );
  const layout = computeLayout({ columns, rows, inputLines: inputRowsCount, overlayRows: cappedOverlayRows });
  const streamThemeKey = `${theme.color ? 1 : 0}:${theme.colorDepth}:${theme.mode}:${theme.scheme}:${theme.ascii ? 1 : 0}`;
  const liveRenderBlocks: StyledLine[][] = [];
  const liveEntryIds: string[] = [];
  liveEntries.forEach((entry, index) => {
    if (entry.kind === 'assistant') {
      let slot = streamRenderersRef.current.get(entry.id);
      if (!slot || slot.width !== layout.contentWidth || slot.theme !== theme) {
        slot = {
          renderer: new AssistantStream(entry.id, layout.contentWidth, theme),
          width: layout.contentWidth,
          theme,
        };
        streamRenderersRef.current.set(entry.id, slot);
        streamExportedRef.current.delete(entry.id);
        streamChunksRef.current.delete(entry.id);
        streamFinalizedRef.current.delete(entry.id);
      }
      const frame = slot.renderer.update(entry.text, reasoningOptions(entry, true));
      const exported = streamExportedRef.current.get(entry.id) ?? 0;
      if (frame.frozenLines.length > exported) {
        const chunkLines = frame.frozenLines.slice(exported);
        const chunks = streamChunksRef.current.get(entry.id) ?? [];
        chunks.push({
          key: `${entry.id}:stream:${chunks.length}`,
          lines: [...chunkLines],
          blankAfter: false,
        });
        streamChunksRef.current.set(entry.id, chunks);
        streamExportedRef.current.set(entry.id, frame.frozenLines.length);
      }
      liveRenderBlocks.push(frame.activeLines);
      liveEntryIds.push(entry.id);
    } else {
      const rendered = renderEntryLines(
        entry,
        layout.contentWidth,
        theme,
        reasoningOptions(entry, true),
      );
      const block =
        entry.kind === 'user' || entry.kind === 'reasoning'
          ? rendered
          : clipStyledLines(rendered, MAX_LIVE_ENTRY_LINES, theme);
      liveRenderBlocks.push(block);
      liveEntryIds.push(entry.id);
    }
  });
  const liveLines = liveRenderBlocks.flatMap((block, index) =>
    index === 0 ? block : [{ segments: [{ text: '' }] }, ...block],
  );
  const liveKey = liveEntryIds[liveEntryIds.length - 1] ?? '';
  const queuePreview = queuePreviewLines(queue.items, layout.contentWidth, theme);
  const queueRows = queuePreview.length;
  const transcriptViewHeight = Math.max(
    1,
    layout.height - layout.inputRows - STATUS_ROWS - cappedOverlayRows - queueRows - todoPanelRows - 4,
  );
  const pageHeight = mode === 'fullscreen' ? layout.viewportHeight : transcriptViewHeight;
  const transcriptLinesCacheRef = useRef<{
    entries: readonly TranscriptEntry[];
    width: number;
    theme: Theme;
    expanded: boolean;
    lines: StyledLine[];
  } | null>(null);
  const getTranscriptLines = (): StyledLine[] => {
    const cached = transcriptLinesCacheRef.current;
    if (
      cached &&
      cached.entries === allEntries &&
      cached.width === layout.contentWidth &&
      cached.theme === theme &&
      cached.expanded === expanded
    ) {
      return cached.lines;
    }
    const lines = buildTranscriptLines(allEntries, layout.contentWidth, theme, { expanded });
    transcriptLinesCacheRef.current = {
      entries: allEntries,
      width: layout.contentWidth,
      theme,
      expanded,
      lines,
    };
    return lines;
  };
  const getTranscriptLineCount = (): number => getTranscriptLines().length;
  const scrollTotalLines = transcriptState.mode === 'scroll' ? getTranscriptLineCount() : 0;

  const bannerLines = useMemo(
    () =>
      formatBannerLines({
        version,
        model: displayModel(),
        cwd: state.cwd,
        sessionId: state.sessionId,
        balanceCredits: state.balanceCredits,
        width: layout.width,
        theme,
      }),
    [version, state.cwd, state.sessionId, state.balanceCredits, layout.width, theme],
  );
  const revealFrames = useMemo(
    () => (shouldAnimateBanner ? brandRevealFrames(layout.width, theme) : []),
    [shouldAnimateBanner, layout.width, theme],
  );

  const finalizeStreamEntry = (entry: TranscriptEntry): void => {
    if (
      entry.kind !== 'assistant' ||
      !streamRenderersRef.current.has(entry.id) ||
      streamFinalizedRef.current.has(entry.id)
    ) {
      return;
    }
    const slot = streamRenderersRef.current.get(entry.id)!;
    const frame = slot.renderer.finalize(entry.text, reasoningOptions(entry, false));
    const exported = streamExportedRef.current.get(entry.id) ?? 0;
    const remaining = frame.frozenLines.slice(exported);
    const chunks = streamChunksRef.current.get(entry.id) ?? [];
    if (remaining.length > 0) {
      chunks.push({
        key: `${entry.id}:stream:${chunks.length}`,
        lines: [...remaining, { segments: [{ text: '' }] }],
        blankAfter: false,
      });
    } else {
      chunks.push({
        key: `${entry.id}:stream:${chunks.length}`,
        lines: [{ segments: [{ text: '' }] }],
        blankAfter: false,
      });
    }
    streamChunksRef.current.set(entry.id, chunks);
    streamExportedRef.current.set(entry.id, frame.frozenLines.length);
    streamFinalizedRef.current.add(entry.id);
    streamRenderersRef.current.delete(entry.id);
  };
  const lastFinalizedEntry = splitEntries.finalized[splitEntries.finalized.length - 1];
  if (lastFinalizedEntry) finalizeStreamEntry(lastFinalizedEntry);

  const bannerItems: StaticItem[] = [];
  if (showBanner && mode === 'inline' && bannerRevealed) {
    bannerItems.push({ kind: 'banner', key: `banner-${staticGeneration}` });
  }
  const staticItems: StaticItem[] = [];
  if (mode === 'inline') {
    staticItems.push(...bannerItems);
    if (updateNotice && !active) {
      staticItems.push({ kind: 'notice', key: `update-notice-${staticGeneration}`, text: updateNotice });
    }
    for (const entry of displayStaticEntries) {
      const chunks = streamChunksRef.current.get(entry.id);
      if (chunks) {
        for (const chunk of chunks) {
          staticItems.push({
            kind: 'lines',
            key: chunk.key,
            lines: chunk.lines,
            blankAfter: chunk.blankAfter,
          });
        }
      } else {
        staticItems.push({
          kind: 'entry',
          key: `${staticGeneration}:${entryStableKey(entry)}`,
          entry,
        });
      }
    }
    for (const entry of liveEntries) {
      if (entry.kind !== 'assistant') continue;
      const chunks = streamChunksRef.current.get(entry.id);
      if (!chunks) continue;
      for (const chunk of chunks) {
        staticItems.push({
          kind: 'lines',
          key: chunk.key,
          lines: chunk.lines,
          blankAfter: chunk.blankAfter,
        });
      }
    }
  }

  useEffect(() => {
    void preloadInkInstances();
  }, []);

  useEffect(() => {
    if (!updateCheck) return;
    let cancelled = false;
    updateCheck()
      .then((line) => {
        if (!cancelled && line) setUpdateNotice(line);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [updateCheck]);

  useEffect(() => {
    if (!isMultiSessionController(controller)) {
      setLiveSessions(null);
      return;
    }
    return controller.subscribeSessions((sessions) => {
      setLiveSessions(sessions);
    });
  }, [controller]);

  useEffect(() => {
    if (!picker || liveSessions === null) return;
    setPicker((current) => {
      if (!current) return current;
      const selectedId = current.sessions[current.selected]?.id;
      const found = selectedId ? liveSessions.findIndex((session) => session.id === selectedId) : -1;
      const selected =
        found >= 0 ? found : Math.min(current.selected, Math.max(0, liveSessions.length - 1));
      return { ...current, sessions: liveSessions, selected };
    });
  }, [liveSessions]);

  useEffect(() => {
    if (state.status === 'exited') {
      finish({ type: 'quit' });
    }
  }, [state.status]);

  useEffect(() => {
    const previous = prevStatusRef.current;
    if (state.status === 'streaming' && (previous === 'idle' || previous === 'error')) {
      setStartedAt(Date.now());
    }
    if (state.status !== 'streaming' && state.status !== 'awaiting_approval') {
      setSteeringNotices((current) => (current.length === 0 ? current : []));
    }
    prevStatusRef.current = state.status;
  }, [state.status]);

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setClockTick((value) => value + 1), 250);
    return () => clearInterval(timer);
  }, [active]);

  useEffect(
    () => () => {
      if (ctrlCTimerRef.current !== null) {
        clearTimeout(ctrlCTimerRef.current);
        ctrlCTimerRef.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    if (!shouldAnimateBanner) {
      setBannerRevealed(true);
      return;
    }
    const total = revealFrames.length;
    if (total <= 1) {
      setBannerFrame(0);
      setBannerRevealed(true);
      return;
    }
    let frame = 0;
    setBannerFrame(0);
    setBannerRevealed(false);
    const timer = setInterval(() => {
      frame += 1;
      if (frame >= total - 1) {
        clearInterval(timer);
        setBannerFrame(total - 1);
        setBannerRevealed(true);
      } else {
        setBannerFrame(frame);
      }
    }, BANNER_REVEAL_FRAME_MS);
    return () => clearInterval(timer);
  }, [shouldAnimateBanner, revealFrames.length, staticGeneration]);

  useEffect(() => {
    setApprovalSelection(0);
  }, [state.pendingApproval?.id]);

  useEffect(() => {
    const pending = state.pendingApproval;
    if (!pending || !autoApprove || autoApprovedIdsRef.current.has(pending.id)) return;
    autoApprovedIdsRef.current.add(pending.id);
    controller.approve(pending.id, 'once');
  }, [autoApprove, controller, state.pendingApproval]);

  useEffect(() => {
    const lastEntry = state.transcript[state.transcript.length - 1];
    if (lastEntry && lastEntry.kind === 'reasoning') {
      const now = Date.now();
      const existing = reasoningTimes.current.get(lastEntry.id);
      if (!existing) {
        reasoningTimes.current.set(lastEntry.id, { start: now, last: now });
      } else if (state.status === 'streaming') {
        existing.last = now;
      }
    }
    if (reasoningTimes.current.size > 128) {
      const keep = new Set(
        state.transcript
          .slice(-64)
          .filter((entry) => entry.kind === 'reasoning')
          .map((entry) => entry.id),
      );
      for (const key of [...reasoningTimes.current.keys()]) {
        if (!keep.has(key)) reasoningTimes.current.delete(key);
      }
    }
  }, [state.transcript, state.status]);

  useEffect(() => {
    let cancelled = false;
    setHistoryNav(createHistoryNav());
    if (!history) {
      setHistoryEntries([]);
      return;
    }
    history
      .load(state.sessionId)
      .then((entries) => {
        if (!cancelled) setHistoryEntries(entries);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [history, state.sessionId]);

  useEffect(() => {
    if (mode !== 'inline') return;
    const scan = finalizedScanRef.current;
    const resetKey = scan.sessionId !== state.sessionId || scan.generation !== staticGeneration;
    let start = 0;
    if (!resetKey) {
      if (scan.entries === splitEntries.finalized) {
        start = scan.count;
      } else if (
        scan.entries &&
        splitEntries.finalized.length >= scan.count &&
        (scan.count === 0 || scan.entries[scan.count - 1] === splitEntries.finalized[scan.count - 1])
      ) {
        start = scan.count;
      }
    }
    finalizedScanRef.current = {
      entries: splitEntries.finalized,
      count: splitEntries.finalized.length,
      sessionId: state.sessionId,
      generation: staticGeneration,
    };
    const pending: TranscriptEntry[] = [];
    const processEntry = (entry: TranscriptEntry) => {
      const keys = entrySessionKeys(state.sessionId, entry);
      if (keys.some((key) => flushedKeysRef.current.has(key))) return;
      for (const key of keys) flushedKeysRef.current.add(key);
      if (
        entry.kind === 'assistant' &&
        streamRenderersRef.current.has(entry.id) &&
        !streamFinalizedRef.current.has(entry.id)
      ) {
        const slot = streamRenderersRef.current.get(entry.id)!;
        const frame = slot.renderer.finalize(entry.text, reasoningOptions(entry, false));
        const exported = streamExportedRef.current.get(entry.id) ?? 0;
        const remaining = frame.frozenLines.slice(exported);
        const chunks = streamChunksRef.current.get(entry.id) ?? [];
        if (remaining.length > 0) {
          chunks.push({
            key: `${entry.id}:stream:${chunks.length}`,
            lines: [...remaining, { segments: [{ text: '' }] }],
            blankAfter: false,
          });
        } else {
          chunks.push({
            key: `${entry.id}:stream:${chunks.length}`,
            lines: [{ segments: [{ text: '' }] }],
            blankAfter: false,
          });
        }
        streamChunksRef.current.set(entry.id, chunks);
        streamExportedRef.current.set(entry.id, frame.frozenLines.length);
        streamFinalizedRef.current.add(entry.id);
        streamRenderersRef.current.delete(entry.id);
      }
      pending.push(entry);
    };
    for (let index = start; index < splitEntries.finalized.length; index += 1) {
      processEntry(splitEntries.finalized[index]!);
    }
    for (const entry of extras) processEntry(entry);
    if (pending.length > 0) {
      setStaticEntries((current) => [...current, ...pending]);
    }
  }, [mode, state.sessionId, state.status, state.transcript, hiddenBefore, extras, active, staticGeneration, splitEntries.finalized]);

  useEffect(() => {
    if (mode !== 'inline' || active) return;
    const queued = pendingLocalEntriesRef.current;
    if (queued.length === 0) return;
    pendingLocalEntriesRef.current = [];
    setStaticEntries((current) => [...current, ...queued]);
  }, [mode, active, state.status]);

  useEffect(() => {
    const wasActive = prevActiveRef.current;
    prevActiveRef.current = active;
    if (!wasActive || active) return;
    if (finishedRef.current || state.status === 'exited') return;
    if (queueRef.current.items.length === 0) return;
    const result = dequeue(queueRef.current);
    if (result.next === null) return;
    queueRef.current = result.queue;
    setQueue(result.queue);
    setTranscriptState((prev) => (prev.mode === 'live' ? prev : resetOnMessage(prev)));
    const clientMessageId = nextClientMessageId();
    addOptimisticUser(result.next, clientMessageId);
    submitToController(result.next, clientMessageId);
  }, [active, controller, state.status]);

  useEffect(() => {
    if (mode === 'fullscreen') return;
    if (transcriptState.mode !== 'scroll') return;
    setTranscriptState((prev) => {
      if (prev.mode !== 'scroll') return prev;
      const next = resizeTranscript(prev, scrollTotalLines, pageHeight);
      if (next.mode === prev.mode && next.scrollTop === prev.scrollTop) return prev;
      return next;
    });
  }, [transcriptState.mode, scrollTotalLines, pageHeight]);

  const leavesTranscript = () => {
    setTranscriptState((prev) => (prev.mode === 'live' ? prev : resetOnMessage(prev)));
  };

  const replaceInput = (next: InputState) => {
    inputRef.current = next;
    setInput(next);
  };

  const applyInput = (updater: (current: InputState) => InputState) => {
    const next = updater(inputRef.current);
    inputRef.current = next;
    setInput(next);
  };

  const addOptimisticUser = (text: string, clientMessageId: string) => {
    const entry: TranscriptEntry = {
      id: `optimistic-${clientMessageId}`,
      kind: 'user',
      text,
      clientMessageId,
    };
    setOptimisticEntries((current) => [...current, entry]);
  };

  const submitToController = (text: string, clientMessageId: string) => {
    const pruneIfMissing = () => {
      const hasCanonical = stateRef.current.transcript.some(
        (entry) => entry.kind === 'user' && entry.clientMessageId === clientMessageId,
      );
      if (hasCanonical) return;
      const status = controller.getState().status;
      if (status === 'streaming' || status === 'awaiting_approval') return;
      setOptimisticEntries((current) =>
        current.filter((entry) => entry.clientMessageId !== clientMessageId),
      );
    };
    void Promise.resolve(controller.submit(text, { clientMessageId }))
      .catch(() => undefined)
      .finally(() => {
        const hasCanonical = stateRef.current.transcript.some(
          (entry) => entry.kind === 'user' && entry.clientMessageId === clientMessageId,
        );
        if (hasCanonical) return;
        if (isMultiSessionController(controller)) {
          setTimeout(pruneIfMissing, 50);
        } else {
          pruneIfMissing();
        }
      });
  };

  const appendLocal = (
    lines: string[],
    kind: 'system' | 'error' | 'help' | 'context',
    context?: { report?: CommandResult['context']; all?: boolean },
  ) => {
    if (lines.length === 0) return;
    localIdRef.current += 1;
    const entry: TranscriptEntry = {
      id: `local-${localIdRef.current}`,
      kind,
      text: sanitizeModelText(lines.join('\n'), [stateRef.current.model]),
      ...(context?.report ? { contextReport: context.report } : {}),
      ...(context?.all ? { contextAll: true } : {}),
    };
    if (mode === 'inline') {
      for (const key of entrySessionKeys(stateRef.current.sessionId, entry)) {
        flushedKeysRef.current.add(key);
      }
      const status = stateRef.current.status;
      if (status === 'streaming' || status === 'awaiting_approval') {
        pendingLocalEntriesRef.current.push(entry);
        return;
      }
      setStaticEntries((current) => [...current, entry]);
      return;
    }
    setExtras((current) => [...current, entry]);
  };

  const recordHistory = (text: string) => {
    setHistoryEntries((current) => pushHistoryEntry(current, text));
    setHistoryNav(createHistoryNav());
    if (history) {
      void history.append(stateRef.current.sessionId, text).catch(() => undefined);
    }
  };

  const updateQueue = (updater: (current: QueueState) => QueueState) => {
    setQueue((current) => {
      const next = updater(current);
      queueRef.current = next;
      return next;
    });
  };

  const clearQueueWithNote = () => {
    const count = queueLength(queueRef.current);
    if (count === 0) return;
    updateQueue(clearQueue);
    if (mode === 'inline') {
      writeAbove?.(`Cleared ${count} queued message${count === 1 ? '' : 's'}.\n`);
    }
  };

  const disarmCtrlC = () => {
    ctrlCArmedAtRef.current = 0;
    if (ctrlCTimerRef.current !== null) {
      clearTimeout(ctrlCTimerRef.current);
      ctrlCTimerRef.current = null;
    }
    setCtrlCArmed(false);
  };

  const quitNow = () => {
    disarmCtrlC();
    clearQueueWithNote();
    controller.quit();
    finish({ type: 'quit' });
  };

  const resetForSessionSwitch = () => {
    if (mode === 'inline' && !stickyEnabled) {
      writeAbove?.(CLEAR_SCREEN_AND_SCROLLBACK);
      resetInkStaticOutput(stdout);
    }
    setExtras([]);
    setOptimisticEntries([]);
    setHiddenBefore(0);
    setSteeringNotices([]);
    setTranscriptState(createTranscriptState());
    autoApprovedIdsRef.current.clear();
    setPicker(null);
    setConfirmLogout(false);
    disarmCtrlC();
    setStartedAt(null);
    setPaletteDismissed(false);
    setPaletteSelection(0);
    setBannerRevealed(!shouldAnimateBanner);
    setBannerFrame(0);
    updateQueue((current) => clearQueue(current));
    resetStatic();
    if (mode === 'inline' && stickyEnabled) {
      setInlineClearToken((value) => value + 1);
    }
  };

  const applyCommandResult = async (result: CommandResult, invocation?: SlashInvocation) => {
    const effect = result.effect;
    if (effect?.type === 'quit') {
      clearQueueWithNote();
      controller.quit();
      finish({ type: 'quit' });
      return;
    }
    if (effect?.type === 'new') {
      setSessionSwitching('new');
      if (mode !== 'inline') resetForSessionSwitch();
      try {
        await controller.newSession();
        if (mode === 'inline') resetForSessionSwitch();
      } finally {
        setSessionSwitching(null);
      }
    } else if (effect?.type === 'attach') {
      if (isMultiSessionController(controller)) {
        setSessionSwitching('attach');
        if (mode !== 'inline') resetForSessionSwitch();
        try {
          await controller.attachSession(effect.sessionId);
          if (mode === 'inline') resetForSessionSwitch();
        } finally {
          setSessionSwitching(null);
        }
      } else {
        appendLocal([`Cannot attach to session ${effect.sessionId}: daemon sessions are unavailable.`], 'error');
      }
    } else if (effect?.type === 'clear') {
      setHiddenBefore(stateRef.current.transcript.length);
      setExtras([]);
      setOptimisticEntries([]);
      setTranscriptState((prev) => (prev.mode === 'live' ? prev : resetOnMessage(prev)));
      if (mode === 'inline') resetStatic();
    } else if (effect?.type === 'auto-approve') {
      autoApprovedIdsRef.current.clear();
      setAutoApprove(effect.enabled);
    } else if (effect?.type === 'confirm-logout') {
      setConfirmLogout(true);
      return;
    } else if (effect?.type === 'show-sessions') {
      if (effect.sessions.length === 0) {
        appendLocal(['No saved sessions.'], 'system');
      } else {
        setPicker({ sessions: effect.sessions, selected: 0 });
      }
      return;
    } else if (effect?.type === 'resume') {
      finish({ type: 'resume', record: effect.record });
      return;
    }
    if (result.lines.length > 0) {
      const kind = result.error
        ? 'error'
        : invocation?.name === 'help'
          ? 'help'
          : invocation?.name === 'context'
            ? 'context'
            : 'system';
      appendLocal(result.lines, kind, {
        report: result.context,
        all: result.contextAll === true,
      });
    }
  };

  const runInvocation = async (invocation: SlashInvocation) => {
    try {
      const effectiveInvocation =
        invocation.name.toLowerCase() === 'auto' && invocation.args.length === 0
          ? {
              ...invocation,
              args: [autoApproveRef.current ? 'off' : 'on'],
              argText: autoApproveRef.current ? 'off' : 'on',
              raw: `/auto ${autoApproveRef.current ? 'off' : 'on'}`,
            }
          : invocation;
      const result = await dispatcher.dispatch(effectiveInvocation);
      await applyCommandResult(result, effectiveInvocation);
    } catch (error) {
      appendLocal(
        [`Command failed: ${sanitizeModelText(error instanceof Error ? error.message : String(error), [stateRef.current.model])}`],
        'error',
      );
    }
  };

  const prepareOutgoing = async (
    current: InputState,
  ): Promise<{ outgoing: string; visibleText: string; errors: string[] }> => {
    const resolved = await expandMentions(
      current.text,
      createMentionResolver(stateRef.current.cwd),
    );
    const errors = [
      ...resolved.missing.map((path) => `Mention not found: ${path}`),
      ...resolved.errors.map((error) => `Mention error: ${error}`),
    ];
    const outgoing = expandPasteText(resolved.text, current.pastes);
    const visibleText = expandInputText(current);
    return { outgoing, visibleText, errors };
  };

  const applyMention = (candidate: MentionCandidate) => {
    if (!mentionQuery) return;
    const path =
      candidate.isDirectory && !candidate.path.endsWith('/')
        ? `${candidate.path}/`
        : candidate.path;
    applyInput((current) =>
      insertMention(current, mentionQuery.start, mentionQuery.end, path, candidate.isDirectory),
    );
    setMentionDismissedKey(null);
    setMentionSelection(0);
    setPaletteDismissed(false);
    setHistoryNav(createHistoryNav());
    leavesTranscript();
  };

  const queueCurrent = (text: string) => {
    const trimmed = text.trim();
    if (trimmed === '') return;
    if (trimmed.startsWith('/')) {
      const parsed = parseSlash(text);
      replaceInput(createInputState());
      setPaletteDismissed(false);
      setPaletteSelection(0);
      setHistoryNav(createHistoryNav());
      if (!parsed) return;
      recordHistory(parsed.raw);
      leavesTranscript();
      void runInvocation(parsed);
      return;
    }
    const current = inputRef.current;
    replaceInput(createInputState());
    setPaletteDismissed(false);
    setPaletteSelection(0);
    disarmCtrlC();
    setHistoryNav(createHistoryNav());
    leavesTranscript();
    void (async () => {
      const prepared = await prepareOutgoing(current);
      if (prepared.errors.length > 0) appendLocal(prepared.errors, 'error');
      recordHistory(prepared.outgoing);
      updateQueue((queue) => enqueue(queue, prepared.outgoing));
    })();
  };

  const submitCurrentInput = (hold = false) => {
    if (inputRef.current.text.trim() === '') return;
    if (active && hold) {
      queueCurrent(inputRef.current.text);
      return;
    }
    if (inputRef.current.text.trimStart().startsWith('/')) {
      const parsed = parseSlash(inputRef.current.text);
      if (!parsed) return;
      recordHistory(parsed.raw);
      replaceInput(createInputState());
      setPaletteDismissed(false);
      setPaletteSelection(0);
      leavesTranscript();
      void runInvocation(parsed);
      return;
    }
    const current = inputRef.current;
    const wasActive = active;
    const clientMessageId = nextClientMessageId();
    addOptimisticUser(current.text, clientMessageId);
    const stashedDraft = draftStashRef.current;
    draftStashRef.current = null;
    replaceInput(stashedDraft ? createInputState(stashedDraft.text) : createInputState());
    setPaletteDismissed(false);
    setPaletteSelection(0);
    disarmCtrlC();
    setHistoryNav(createHistoryNav());
    leavesTranscript();
    void (async () => {
      const prepared = await prepareOutgoing(current);
      if (prepared.errors.length > 0) appendLocal(prepared.errors, 'error');
      recordHistory(prepared.visibleText);
      lastPromptRef.current = prepared.outgoing;
      const statusNow = controller.getState().status;
      const stillActive =
        wasActive && (statusNow === 'streaming' || statusNow === 'awaiting_approval');
      if (stillActive) {
        setSteeringNotices((items) => [...items, prepared.visibleText]);
      }
      submitToController(prepared.outgoing, clientMessageId);
    })();
  };

  const editInputKey = (key: ParsedKey): boolean => {
    if (key.type === 'text') {
      applyInput((current) => insertText(current, key.text));
      setPaletteDismissed(false);
      setPaletteSelection(0);
      setHistoryNav(createHistoryNav());
      leavesTranscript();
      return true;
    }
    if (key.type === 'paste') {
      applyInput((current) => insertPaste(current, key.text));
      setExpandedPastes(false);
      setPaletteDismissed(false);
      setPaletteSelection(0);
      setHistoryNav(createHistoryNav());
      leavesTranscript();
      return true;
    }
    if (key.type === 'newline') {
      applyInput((current) => insertNewline(current));
      setPaletteDismissed(true);
      leavesTranscript();
      return true;
    }
    if (key.type === 'backspace') {
      applyInput((current) => backspace(current));
      setPaletteDismissed(false);
      setPaletteSelection(0);
      setMentionDismissedKey(null);
      leavesTranscript();
      return true;
    }
    if (key.type === 'delete') {
      applyInput((current) => deleteForward(current));
      setMentionDismissedKey(null);
      leavesTranscript();
      return true;
    }
    return false;
  };

  const handleKey = (key: ParsedKey) => {
    if (key.type === 'ctrl' && key.key === 'q') {
      quitNow();
      return;
    }

    if (key.type === 'ctrl' && key.key === 'z') {
      disarmCtrlC();
      stickyTerminalRef.current?.suspend();
      onSuspend?.();
      return;
    }

    if (key.type === 'ctrl' && key.key === 'c') {
      if (active) {
        const now = Date.now();
        if (ctrlCArmedAtRef.current > 0 && now - ctrlCArmedAtRef.current <= 1500) {
          quitNow();
          return;
        }
        ctrlCArmedAtRef.current = now;
        setCtrlCArmed(true);
        if (ctrlCTimerRef.current !== null) clearTimeout(ctrlCTimerRef.current);
        ctrlCTimerRef.current = setTimeout(() => {
          ctrlCArmedAtRef.current = 0;
          ctrlCTimerRef.current = null;
          setCtrlCArmed(false);
        }, 1500);
        controller.interrupt();
        return;
      }
      quitNow();
      return;
    }

    if (key.type === 'ctrl' && key.key === 't') {
      setTranscriptState((prev) => toggleTranscript(prev, getTranscriptLineCount(), pageHeight));
      return;
    }

    if (key.type === 'wheelup' || key.type === 'wheeldown') {
      const direction = key.type === 'wheelup' ? -3 : 3;
      const total = getTranscriptLineCount();
      setTranscriptState((prev) => {
        if (prev.mode !== 'scroll' && direction > 0) return prev;
        const entered = prev.mode === 'scroll' ? prev : enterTranscript(prev, total, pageHeight);
        const next = scrollTranscript(entered, direction, total, pageHeight);
        if (direction > 0 && next.scrollTop >= clampScrollTop(total - pageHeight, total, pageHeight)) {
          return exitTranscript(next);
        }
        return next;
      });
      return;
    }

    if (state.pendingApproval && !autoApprove) {
      const id = state.pendingApproval.id;
      if (key.type === 'text') {
        if (inputRef.current.text === '' && key.text.length === 1) {
          const decision = decisionForChar(key.text);
          if (decision) {
            controller.approve(id, decision);
            return;
          }
        }
        editInputKey(key);
        return;
      }
      if (key.type === 'up' || key.type === 'left') {
        setApprovalSelection((value) => nextApprovalSelection(value, -1));
        return;
      }
      if (key.type === 'down' || key.type === 'right') {
        setApprovalSelection((value) => nextApprovalSelection(value, 1));
        return;
      }
      if (key.type === 'enter') {
        if (inputRef.current.text.trim() !== '') {
          submitCurrentInput();
          return;
        }
        const decision = APPROVAL_OPTIONS[clamp(approvalSelection, 0, 2)] ?? 'deny';
        controller.approve(id, decision);
        return;
      }
      if (key.type === 'tab' && inputRef.current.text.trim() !== '') {
        submitCurrentInput(true);
        return;
      }
      if (key.type === 'escape') {
        if (transcriptState.mode === 'scroll') {
          setTranscriptState(exitTranscript(transcriptState));
        } else {
          controller.interrupt();
        }
        return;
      }
      if (editInputKey(key)) return;
      return;
    }

    if (picker) {
      if (key.type === 'up') {
        setPicker((current) =>
          current ? { ...current, selected: Math.max(0, current.selected - 1) } : current,
        );
        return;
      }
      if (key.type === 'down') {
        setPicker((current) =>
          current
            ? { ...current, selected: Math.min(current.sessions.length - 1, current.selected + 1) }
            : current,
        );
        return;
      }
      if (key.type === 'escape') {
        setPicker(null);
        return;
      }
      if (key.type === 'enter') {
        const chosen = picker.sessions[picker.selected];
        setPicker(null);
        if (chosen) {
          void runInvocation({
            name: 'resume',
            args: [chosen.id],
            argText: chosen.id,
            raw: `/resume ${chosen.id}`,
          });
        }
        return;
      }
      return;
    }

    if (confirmLogout) {
      if (key.type === 'escape') {
        setConfirmLogout(false);
        return;
      }
      if (key.type === 'text') {
        const lower = key.text.toLowerCase();
        if (lower === 'y') {
          setConfirmLogout(false);
          void runInvocation({ name: 'logout', args: ['--yes'], argText: '--yes', raw: '/logout --yes' });
        } else if (lower === 'n') {
          setConfirmLogout(false);
        }
        return;
      }
      if (key.type === 'enter') {
        setConfirmLogout(false);
        void runInvocation({ name: 'logout', args: ['--yes'], argText: '--yes', raw: '/logout --yes' });
      }
      return;
    }

    if (paletteOpen) {
      if (key.type === 'up') {
        setPaletteSelection((value) => moveSelection(value, -1, matches.length));
        return;
      }
      if (key.type === 'down') {
        setPaletteSelection((value) => moveSelection(value, 1, matches.length));
        return;
      }
      if (key.type === 'escape') {
        setPaletteDismissed(true);
        return;
      }
      if (key.type === 'tab') {
        const chosen = matches[clamp(paletteSelection, 0, Math.max(0, matches.length - 1))];
        if (chosen) {
          replaceInput(createInputState(`/${chosen.name} `));
          setPaletteDismissed(true);
          setPaletteSelection(0);
          setHistoryNav(createHistoryNav());
        }
        return;
      }
      if (key.type === 'enter') {
        const chosen = matches[clamp(paletteSelection, 0, Math.max(0, matches.length - 1))];
        const raw = chosen ? `/${chosen.name}` : inputRef.current.text;
        replaceInput(createInputState());
        setPaletteDismissed(false);
        setPaletteSelection(0);
        const parsed = parseSlash(raw);
        if (parsed) {
          recordHistory(raw);
          leavesTranscript();
          void runInvocation(parsed);
        }
        return;
      }
    }

    if (showMention && key.type === 'up') {
      setMentionSelection((value) => moveSelection(value, -1, Math.max(1, mentionCandidates.length)));
      return;
    }
    if (showMention && key.type === 'down') {
      setMentionSelection((value) => moveSelection(value, 1, Math.max(1, mentionCandidates.length)));
      return;
    }
    if (showMention && key.type === 'escape') {
      setMentionDismissedKey(mentionKey);
      return;
    }
    if (showMention && (key.type === 'tab' || key.type === 'enter')) {
      const chosen = mentionCandidates[clamp(mentionSelection, 0, Math.max(0, mentionCandidates.length - 1))];
      if (chosen) {
        applyMention(chosen);
        return;
      }
      if (key.type === 'tab') return;
      setMentionDismissedKey(mentionKey);
    }

    if (key.type === 'edit-queued') {
      if (queueRef.current.items.length === 0) return;
      const popped = popLastQueue(queueRef.current);
      queueRef.current = popped.queue;
      setQueue(popped.queue);
      if (popped.text !== null) {
        const currentDraft = inputRef.current;
        if (currentDraft.text.trim() !== '') {
          draftStashRef.current = createInputState(currentDraft.text);
          replaceInput({
            ...createInputState(popped.text),
            notice: `Draft stashed: ${currentDraft.text.slice(0, 40)}`,
          });
        } else {
          replaceInput(createInputState(popped.text));
        }
      }
      setHistoryNav(createHistoryNav());
      leavesTranscript();
      return;
    }

    if (transcriptState.mode === 'scroll') {
      if (
        key.type === 'end' ||
        key.type === 'escape' ||
        (key.type === 'text' && key.text.toLowerCase() === 'q')
      ) {
        setTranscriptState(exitTranscript(transcriptState));
        return;
      }
      if (key.type === 'home') {
        setTranscriptState(jumpTopTranscript(transcriptState, getTranscriptLineCount(), pageHeight));
        return;
      }
      if (key.type === 'pageup' || (key.type === 'ctrl' && key.key === 'u')) {
        setTranscriptState(
          scrollTranscript(transcriptState, -Math.max(1, pageHeight - 1), getTranscriptLineCount(), pageHeight),
        );
        return;
      }
      if (key.type === 'pagedown' || (key.type === 'ctrl' && key.key === 'd')) {
        setTranscriptState(
          scrollTranscript(transcriptState, Math.max(1, pageHeight - 1), getTranscriptLineCount(), pageHeight),
        );
        return;
      }
      if (key.type === 'up') {
        setTranscriptState(scrollTranscript(transcriptState, -1, getTranscriptLineCount(), pageHeight));
        return;
      }
      if (key.type === 'down') {
        const total = getTranscriptLineCount();
        const next = scrollTranscript(transcriptState, 1, total, pageHeight);
        if (
          mode === 'fullscreen' &&
          next.scrollTop >= clampScrollTop(total - pageHeight, total, pageHeight)
        ) {
          setTranscriptState(createTranscriptState());
        } else {
          setTranscriptState(next);
        }
        return;
      }
    }

    if (key.type === 'pageup' || (key.type === 'ctrl' && key.key === 'u')) {
      setTranscriptState((prev) =>
        pageUpTranscript(prev, getTranscriptLineCount(), pageHeight),
      );
      return;
    }
    if (key.type === 'pagedown' || (key.type === 'ctrl' && key.key === 'd')) {
      setTranscriptState((prev) => {
        const total = getTranscriptLineCount();
        const next = pageDownTranscript(prev, total, pageHeight);
        if (
          mode === 'fullscreen' &&
          next.mode === 'scroll' &&
          next.scrollTop >= clampScrollTop(total - pageHeight, total, pageHeight)
        ) {
          return createTranscriptState();
        }
        return next;
      });
      return;
    }
    if (key.type === 'ctrl' && (key.key === 'o' || key.key === 'r')) {
      setExpanded((value) => !value);
      return;
    }
    if (key.type === 'escape') {
      if (draftStashRef.current) {
        const stashed = draftStashRef.current;
        draftStashRef.current = null;
        replaceInput(createInputState(stashed.text));
        return;
      }
      if (active) {
        controller.interrupt();
      } else if (paletteOpen) {
        setPaletteDismissed(true);
      }
      return;
    }
    if (key.type === 'enter') {
      if (isContinuation(inputRef.current.text)) {
        replaceInput(createInputState(`${inputRef.current.text.slice(0, -1)}\n`));
        setPaletteDismissed(true);
        leavesTranscript();
        return;
      }
      if (
        inputRef.current.text.trim() === '' &&
        !active &&
        stateRef.current.status === 'error' &&
        lastPromptRef.current
      ) {
        disarmCtrlC();
        setHistoryNav(createHistoryNav());
        leavesTranscript();
        const clientMessageId = nextClientMessageId();
        addOptimisticUser(lastPromptRef.current, clientMessageId);
        submitToController(lastPromptRef.current, clientMessageId);
        return;
      }
      submitCurrentInput();
      return;
    }
    if (editInputKey(key)) return;
    if (key.type === 'tab') {
      submitCurrentInput(true);
      return;
    }
    if (key.type === 'left') {
      applyInput((current) => moveLeft(current));
      return;
    }
    if (key.type === 'right') {
      applyInput((current) => moveRight(current));
      return;
    }
    if (key.type === 'home' || (key.type === 'ctrl' && key.key === 'a')) {
      applyInput((current) => moveHome(current));
      return;
    }
    if (key.type === 'ctrl' && key.key === 'e' && (inputRef.current.pastes?.length ?? 0) > 0) {
      setExpandedPastes((value) => !value);
      return;
    }
    if (key.type === 'end' || (key.type === 'ctrl' && key.key === 'e')) {
      applyInput((current) => moveEnd(current));
      return;
    }
    if (key.type === 'up') {
      if (inputRef.current.text.includes('\n')) {
        applyInput((current) => moveVertical(current, 'up'));
        return;
      }
      const recall = navigateHistory(historyEntries, historyNav, 'up', inputRef.current.text);
      setHistoryNav(recall.nav);
      if (recall.text !== null) replaceInput(createInputState(recall.text));
      return;
    }
    if (key.type === 'down') {
      if (inputRef.current.text.includes('\n')) {
        applyInput((current) => moveVertical(current, 'down'));
        return;
      }
      const recall = navigateHistory(historyEntries, historyNav, 'down', inputRef.current.text);
      setHistoryNav(recall.nav);
      if (recall.text !== null) replaceInput(createInputState(recall.text));
      return;
    }
  };

  useTerminalInput(handleKey);

  const renderBannerItem = (key: string) => (
    <Box key={key} paddingX={1} marginBottom={1}>
      <StyledLinesView lines={bannerLines} theme={theme} />
    </Box>
  );

  const renderStaticEntry = (entry: TranscriptEntry) => {
    const lines = renderEntryLines(entry, layout.contentWidth, theme, reasoningOptions(entry, false));
    return (
      <Box key={`${staticGeneration}:${entryStableKey(entry)}`} paddingX={1} marginBottom={1}>
        <StyledLinesView lines={lines} theme={theme} />
      </Box>
    );
  };


  const transcriptSlice =
    transcriptState.mode === 'scroll'
      ? sliceLines(getTranscriptLines(), {
          height: pageHeight,
          scrollTop: transcriptState.scrollTop,
          follow: false,
        })
      : null;

  const overlay = (
    <>
      {state.pendingApproval && !autoApprove && (
        <ApprovalPanel
          request={state.pendingApproval}
          theme={theme}
          width={layout.width}
          autoInput={false}
          selectedIndex={approvalSelection}
        />
      )}
      {picker && (
        <SessionPicker
          sessions={picker.sessions}
          selectedIndex={picker.selected}
          width={layout.width}
          theme={theme}
        />
      )}
      {confirmLogout && <ConfirmLogoutPanel width={layout.width} theme={theme} />}
      {showPalette && (
        <CommandPalette
          query={input.text}
          selectedIndex={paletteSelection}
          width={layout.width}
          theme={theme}
        />
      )}
      {showMention && (
        <MentionPopup
          candidates={mentionCandidates}
          selectedIndex={mentionSelection}
          width={layout.width}
          theme={theme}
          query={mentionQuery?.query}
        />
      )}
    </>
  );

  const steeringLines = steeringPreviewLines(steeringNotices, theme);
  const steeringView = steeringLines.length > 0 && (
    <Box flexDirection="column" paddingX={1}>
      {steeringLines.map((line, index) => (
        <Text key={index} color={roleColor(theme, 'accent')} italic>
          {line.text}
        </Text>
      ))}
    </Box>
  );

  const queueView = queuePreview.length > 0 && (
    <Box flexDirection="column" paddingX={1}>
      {queuePreview.map((line, index) => (
        <Text
          key={index}
          color={
            line.kind === 'header'
              ? roleColor(theme, 'accent')
              : line.kind === 'item'
                ? roleColor(theme, 'assistant')
                : undefined
          }
          dimColor={line.kind !== 'header'}
          italic={line.kind === 'item'}
        >
          {line.text}
        </Text>
      ))}
    </Box>
  );

  const rule = <Box height={1} />;

  const todoView = todos.length > 0 ? (
    <TodoPanel todos={todos} width={layout.contentWidth} theme={theme} maxItems={todoMaxItems} />
  ) : null;

  const inputBox = (
    <InputBox
      state={displayInput}
      width={layout.width}
      theme={theme}
      focused={(!state.pendingApproval || autoApprove) && !picker && !confirmLogout}
      active={active}
      expandedPastes={expandedPastes}
      home={homeView}
    />
  );

  const statusBar = (
    <Box paddingX={1} width={layout.width} flexDirection="column">
      <StatusBar
        state={state}
        startedAt={startedAt}
        theme={theme}
        width={layout.contentWidth}
        ctrlCArmed={ctrlCArmed}
        hasDraft={displayInput.text.trim() !== ''}
        transcript={transcriptState.mode === 'scroll'}
        detach={multiSession}
        background={backgroundStatus}
      />
    </Box>
  );

  const activityBar = active || Boolean(state.activity) ? (
    <ActivityBar
      state={state}
      startedAt={startedAt}
      theme={theme}
      width={layout.contentWidth}
      label={activityLabel}
      now={Date.now()}
      tick={clockTick}
    />
  ) : null;

  const overlayState = {
    pendingApproval: autoApprove ? null : state.pendingApproval,
    approvalSelection,
    picker,
    confirmLogout,
    paletteOpen: showPalette,
    paletteSelection,
    mentionCandidates,
    mentionSelection,
    mentionQuery: mentionQuery ? { query: mentionQuery.query } : null,
  };

  if (mode === 'inline' && stickyEnabled) {
    return (
      <StickyInline
        state={state}
        version={version}
        theme={theme}
        columns={columns}
        rows={rows}
        input={displayInput}
        queue={queue}
        steering={steeringNotices}
        overlay={overlayState}
        expanded={expanded}
        expandedPastes={expandedPastes}
        liveLines={liveLines}
        liveKey={liveKey}
        liveTail={renderActive}
        scrollItems={staticItems}
        clearToken={inlineClearToken}
        bannerRevealed={bannerRevealed}
        animateBanner={shouldAnimateBanner}
        showBanner={showBanner}
        home={homeView}
        bannerFrame={bannerFrame}
        startedAt={startedAt}
        clockTick={clockTick}
        ctrlCArmed={ctrlCArmed}
        activityLabel={activityLabel}
        background={backgroundStatus}
        detach={multiSession}
        reasoningTimes={reasoningTimes.current}
        onTerminal={(terminal) => {
          stickyTerminalRef.current = terminal;
        }}
      />
    );
  }

  if (mode === 'inline') {
    return (
      <Box flexDirection="column" width={layout.width}>
        <Static key={staticGeneration} items={staticItems}>
          {(item) =>
            item.kind === 'banner' ? (
              renderBannerItem(item.key)
            ) : item.kind === 'notice' ? (
              <Box key={item.key} paddingX={1}>
                <Text>{item.text}</Text>
              </Box>
            ) : item.kind === 'lines' ? (
              <Box
                key={item.key}
                paddingX={1}
                marginBottom={item.blankAfter ? 1 : 0}
              >
                <StyledLinesView lines={item.lines} theme={theme} />
              </Box>
            ) : (
              renderStaticEntry(item.entry)
            )
          }
        </Static>
        {!bannerRevealed && shouldAnimateBanner && revealFrames.length > 0 && (
          <Box paddingX={1} marginBottom={1}>
            <StyledLinesView lines={revealFrames[Math.min(bannerFrame, revealFrames.length - 1)]!} theme={theme} />
          </Box>
        )}
        {transcriptState.mode === 'scroll' && transcriptSlice && (
          <Box flexDirection="column" paddingX={1}>
            <Text dimColor>{formatTranscriptHeader()}</Text>
            <Text dimColor>
              {formatFooterHint(layout.contentWidth, { transcript: true, ascii: theme.ascii })}
            </Text>
            <StyledLinesView
              lines={appendScrollbar(
                transcriptSlice.lines,
                { totalLines: transcriptSlice.totalLines, scrollTop: transcriptSlice.scrollTop },
                pageHeight,
                layout.contentWidth,
                theme,
              )}
              theme={theme}
            />
          </Box>
        )}
        {!(transcriptState.mode === 'scroll') && liveEntries.length > 0 && (() => {
          const availableLiveRows = Math.max(
            1,
            layout.height -
              layout.inputRows -
              STATUS_ROWS -
              cappedOverlayRows -
              queueRows -
              (activityBar ? 1 : 0) -
              (steeringLines.length > 0 ? 1 : 0) -
              todoPanelRows -
              3,
          );
          const bounded =
            liveLines.length > availableLiveRows
              ? liveLines.slice(liveLines.length - availableLiveRows)
              : liveLines;
          return (
            <Box paddingX={1} marginBottom={1}>
              <StyledLinesView lines={bounded} theme={theme} />
            </Box>
          );
        })()}
        {activityBar}
        {overlay}
        {steeringView}
        {queueView}
        {todoView}
        {rule}
        {inputBox}
        {statusBar}
      </Box>
    );
  }

  const liveCount = liveEntries.length;
  const liveFromIndex = Math.max(0, transcriptEntries.length - liveCount);
  return (
    <FullscreenHost
      state={state}
      size={size}
      version={version}
      theme={theme}
      input={input}
      queue={queue}
      steering={steeringNotices}
      transcriptState={transcriptState}
      entries={sessionSwitching === 'new' ? [] : allEntries}
      liveFromIndex={liveFromIndex}
      expanded={expanded}
      expandedPastes={expandedPastes}
      overlay={overlayState}
      startedAt={startedAt}
      clockTick={clockTick}
      ctrlCArmed={ctrlCArmed}
      activityLabel={activityLabel}
      loadingSession={sessionSwitching === 'attach' || state.loading === true}
      showBanner={showBanner}
      reasoningTimes={reasoningTimes.current}
      onScrollTop={(scrollTop) =>
        setTranscriptState((prev) =>
          prev.mode === 'scroll' && prev.scrollTop !== scrollTop
            ? { mode: 'scroll', scrollTop }
            : prev,
        )
      }
    />
  );
}

export { formatFooterHint, EntryView };
