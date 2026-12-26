import { CliRenderEvents, decodePasteBytes, type KeyEvent, type ScrollBoxRenderable } from '@opentui/core';
import { useKeyboard, usePaste, useRenderer, useTerminalDimensions } from '@opentui/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { randomUUID } from 'node:crypto';
import type {
  AgentController,
  SessionRecord,
  SessionSummary,
  TranscriptEntry,
} from '../../src/core/types.js';
import { displayModel, sanitizeModelText } from '../../src/core/modelLabel.js';
import type { HistoryStore } from '../../src/cli/history.js';
import { pushHistoryEntry } from '../../src/cli/history.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../../src/cli/commands/types.js';
import { parseSlash } from '../../src/cli/slashCommands.js';
import { TranscriptProjection, dedupeTranscriptEntries } from '../../src/core/transcript.js';
import { isMultiSessionController } from '../../src/daemon/client.js';
import type { LiveSessionSummary } from '../../src/daemon/protocol.js';
import {
  createHistoryNav,
  createInputState,
  insertMention,
  navigateHistory,
  type HistoryNav,
  type InputState,
} from '../../src/ui/inputModel.js';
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
} from '../../src/ui/queue.js';
import { HOME_VIEW_MAX_WIDTH, clamp } from '../../src/ui/layout.js';
import { resolveTheme, type Theme, type ThemeMode } from '../../src/ui/theme.js';
import { useAgentState } from '../../src/ui/useAgentState.js';
import { expandMentions } from '../../src/ui/mentions.js';
import { createMentionResolver, listMentionCandidates } from '../../src/ui/mentionFs.js';
import type { MentionCandidate } from '../../src/ui/mentions.js';
import { displayWidth } from '../../src/ui/width.js';
import { reduceLocalOutput } from '../../src/ui/localOutput.js';
import { buildOsc52Sequence } from '../../src/ui/clipboard.js';
import {
  CTRL_C_QUIT_WINDOW_MS,
  DoublePressGate,
  ESC_INTERRUPT_WINDOW_MS,
} from '../../src/ui/doublePress.js';
import { SPINNER_FRAME_MS } from '../../src/ui/spinner.js';
import {
  APPROVAL_OPTIONS,
  applyEditorAction,
  approvalShortcutDecision,
  createEditor,
  hasSelection,
  inputVisibleText,
  mapKey,
  mentionQueryFor,
  moveSelection,
  nextApprovalSelection,
  paletteMatches,
  paletteSelectedSpec,
  prepareInputText,
  routeSubmit,
  type EditorState,
  type KeyAction,
} from '../../src/ui/opentuiModel.js';
import { LaunchView } from './components/LaunchView.js';
import { EntryView } from './components/EntryView.js';
import { InputBar } from './components/InputBar.js';
import { inputBarHeight, mentionOverlayHeight, paletteOverlayHeight } from './layoutMetrics.js';
import { ActivityBar, HintsRow, StatusBar } from './components/Footer.js';
import { CommandPalette } from './components/CommandPalette.js';
import { MentionPopup } from './components/MentionPopup.js';
import { ApprovalPanel } from './components/ApprovalPanel.js';
import { SessionPicker } from './components/SessionPicker.js';
import { TodoPanel } from './components/TodoPanel.js';
import { StyledLines } from './Segments.js';
import { parseAutoApproveFlag } from '../../src/config/config.js';
import { toolDisplayLabel } from '../../src/ui/toolFormat.js';
import { renderTodoPanelLines } from '../../src/ui/entryLines.js';
import { useMascotCursor } from './hooks/useMascotCursor.js';
import { copyTextToSystemClipboard, createSelectionCopyHandler, type SelectionLike } from './selectionCopy.js';

export type OpenTuiOutcome = { type: 'quit' } | { type: 'resume'; record: SessionRecord };

export interface RealAppProps {
  controller: AgentController;
  dispatcher: CommandDispatcher;
  version: string;
  history?: HistoryStore;
  theme?: ThemeMode;
  showBanner?: boolean;
  updateCheck?: () => Promise<string | null>;
  env?: NodeJS.ProcessEnv;
  initialAutoApprove?: boolean;
  onOutcome: (outcome: OpenTuiOutcome) => void;
}

function overlayHeight(kind: 'approval' | 'picker' | 'palette' | 'mention' | 'logout', count: number): number {
  if (kind === 'approval') return 11;
  if (kind === 'picker') return Math.min(Math.max(1, count), 8) + 4;
  if (kind === 'palette') return Math.min(Math.max(1, count), 8) + 2;
  if (kind === 'mention') return Math.min(Math.max(1, count), 8) + 2;
  return 4;
}

export function RealApp({
  controller,
  dispatcher,
  version,
  history,
  theme: themeProp,
  showBanner = true,
  updateCheck,
  env,
  initialAutoApprove,
  onOutcome,
}: RealAppProps) {
  const renderer = useRenderer();
  const { width, height } = useTerminalDimensions();
  const environment = env ?? process.env;
  const theme = useMemo<Theme>(
    () => resolveTheme(environment, true, { theme: themeProp }),
    [environment, themeProp],
  );
  const mascotMouse = useMascotCursor(true);
  useEffect(() => {
    if (renderer.isDestroyed) return;
    renderer.setCursorStyle({ style: 'line', blinking: true });
  }, [renderer]);
  const clearSelection = useCallback(() => {
    try {
      renderer.clearSelection?.();
    } catch {
      // Selection clearing must never break keyboard input.
    }
  }, [renderer]);
  const state = useAgentState(controller, { throttleMs: 20 });
  const stateRef = useRef(state);
  stateRef.current = state;

  const [editor, setEditor] = useState<EditorState>(() => createEditor());
  const editorRef = useRef(editor);
  editorRef.current = editor;
  const replaceEditor = useCallback((next: EditorState) => {
    editorRef.current = next;
    setEditor(next);
  }, []);

  const [historyEntries, setHistoryEntries] = useState<string[]>([]);
  const [historyNav, setHistoryNav] = useState<HistoryNav>(() => createHistoryNav());
  const historyNavRef = useRef(historyNav);
  historyNavRef.current = historyNav;

  const [ctrlCArmed, setCtrlCArmed] = useState(false);
  const ctrlCGateRef = useRef<DoublePressGate<'quit'> | null>(null);
  if (ctrlCGateRef.current === null) {
    ctrlCGateRef.current = new DoublePressGate<'quit'>({
      windowMs: CTRL_C_QUIT_WINDOW_MS,
      onArmedChange: setCtrlCArmed,
    });
  }
  const [escArmed, setEscArmed] = useState(false);
  const escGateRef = useRef<DoublePressGate<'interrupt' | 'quit'> | null>(null);
  if (escGateRef.current === null) {
    escGateRef.current = new DoublePressGate<'interrupt' | 'quit'>({
      windowMs: ESC_INTERRUPT_WINDOW_MS,
      onArmedChange: setEscArmed,
    });
  }
  const [expanded, setExpanded] = useState(false);
  const [toolExpanded, setToolExpanded] = useState<Record<string, boolean>>({});
  const [autoApprove, setAutoApprove] = useState(() => {
    if (initialAutoApprove !== undefined) return initialAutoApprove;
    return parseAutoApproveFlag(environment.ORDODEV_AUTO_APPROVE) === true;
  });
  const autoApproveRef = useRef(autoApprove);
  autoApproveRef.current = autoApprove;
  const autoApprovedIdsRef = useRef(new Set<string>());
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = useCallback((text: string) => {
    setToast(text);
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 2000);
    if (typeof toastTimerRef.current.unref === 'function') toastTimerRef.current.unref();
  }, []);
  const [hiddenBefore, setHiddenBefore] = useState(0);
  const [localOutput, setLocalOutput] = useState<TranscriptEntry | null>(null);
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
  const [queue, setQueue] = useState<QueueState>(() => createQueue());
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const [steeringNotices, setSteeringNotices] = useState<string[]>([]);
  const [clockTick, setClockTick] = useState(0);
  const [updateNotice, setUpdateNotice] = useState<string | null>(null);
  const [scrollCommand, setScrollCommand] = useState<{ seq: number; direction: 'up' | 'down' | 'pageup' | 'pagedown' | 'home' | 'end' } | null>(null);
  const scrollRef = useRef<ScrollBoxRenderable | null>(null);
  const finishedRef = useRef(false);
  const localIdRef = useRef(0);
  const lastPromptRef = useRef<string | null>(null);
  const draftStashRef = useRef<InputState | null>(null);
  const transcriptProjectionRef = useRef(new TranscriptProjection());
  const reasoningTimes = useRef(new Map<string, { start: number; last: number }>());
  const prevStatusRef = useRef(state.status);
  const prevActiveRef = useRef(false);

  const active = state.status === 'streaming' || state.status === 'awaiting_approval';
  const multiSession = isMultiSessionController(controller);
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
  const mergedEntries = useMemo(
    () =>
      optimisticPending.length === 0
        ? transcriptEntries
        : dedupeTranscriptEntries([...transcriptEntries, ...optimisticPending]),
    [transcriptEntries, optimisticPending],
  );
  const allEntries = useMemo(
    () =>
      localOutput === null
        ? mergedEntries
        : dedupeTranscriptEntries([...mergedEntries, localOutput]),
    [mergedEntries, localOutput],
  );

  const outputSignature = useMemo(
    () => allEntries.map((entry) => entry.id).join('\u0000'),
    [allEntries],
  );
  const lastOutputSignatureRef = useRef(outputSignature);

  useEffect(() => {
    if (lastOutputSignatureRef.current === outputSignature) return;
    lastOutputSignatureRef.current = outputSignature;
    const activeSelection = renderer.getSelection?.();
    if (activeSelection?.isDragging) return;
    clearSelection();
  }, [clearSelection, outputSignature, renderer]);

  const clearLocalOutput = useCallback((event: 'submit' | 'stream-start' | 'reset') => {
    setLocalOutput((current) => reduceLocalOutput(current, { type: event }));
  }, []);

  const mentionQuery = useMemo(() => {
    const text = editor.input.text;
    if (
      text.startsWith('/') ||
      state.pendingApproval ||
      picker ||
      confirmLogout
    ) {
      return null;
    }
    return mentionQueryFor(editor);
  }, [editor, state.pendingApproval, picker, confirmLogout]);
  const mentionKey = mentionQuery ? `${mentionQuery.start}:${mentionQuery.end}:${mentionQuery.query}` : '';
  const showMention = Boolean(
    mentionQuery &&
      mentionDismissedKey !== mentionKey &&
      (mentionCandidates.length > 0 || mentionQuery.query.length > 0),
  );
  const paletteOpen =
    !paletteDismissed && editor.input.text.startsWith('/') && !/\s/.test(editor.input.text) && editor.input.text.length > 0;
  const matches = paletteOpen ? paletteMatches(editor.input.text) : [];
  const showPalette = paletteOpen && !state.pendingApproval && !picker && !confirmLogout;

  useEffect(() => {
    if (!mentionQuery) {
      setMentionCandidates([]);
      setMentionSelection(0);
      return;
    }
    let cancelled = false;
    listMentionCandidates(state.cwd, mentionQuery.query)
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
  }, [state.cwd, mentionQuery?.start, mentionQuery?.end, mentionQuery?.query]);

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
    if (!multiSession) {
      setLiveSessions(null);
      return;
    }
    return controller.subscribeSessions?.((sessions) => setLiveSessions(sessions));
  }, [controller, multiSession]);

  useEffect(() => {
    if (!picker || liveSessions === null) return;
    setPicker((current) => {
      if (!current) return current;
      const selectedId = current.sessions[current.selected]?.id;
      const found = selectedId ? liveSessions.findIndex((session) => session.id === selectedId) : -1;
      const selected = found >= 0 ? found : Math.min(current.selected, Math.max(0, liveSessions.length - 1));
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
    if (state.status === 'streaming') {
      setLocalOutput((current) => reduceLocalOutput(current, { type: 'stream-start' }));
    }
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
    const timer = setInterval(() => setClockTick((value) => value + 1), SPINNER_FRAME_MS);
    if (typeof timer.unref === 'function') timer.unref();
    return () => clearInterval(timer);
  }, [active]);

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
    const copyOsc52 = (text: string): boolean => {
      try {
        if (
          (typeof renderer.isOsc52Supported !== 'function' || renderer.isOsc52Supported() !== false) &&
          typeof renderer.copyToClipboardOSC52 === 'function' &&
          renderer.copyToClipboardOSC52(text)
        ) {
          return true;
        }
      } catch {
        // Fall through to the raw OSC 52 writer.
      }
      try {
        process.stdout.write(buildOsc52Sequence(text, { tmux: Boolean(environment.TMUX) }));
        return true;
      } catch {
        return false;
      }
    };
    const { handleSelection, dispose } = createSelectionCopyHandler({
      copyToClipboardOSC52: copyOsc52,
      showToast: (message) => showToast(message),
      copyTextToSystemClipboardImpl: (text, options) =>
        copyTextToSystemClipboard(text, {
          env: environment,
          platform: process.platform,
          signal: options?.signal,
        }),
    });
    const handler = (selection: SelectionLike) => {
      try {
        handleSelection(selection);
      } catch {
        // Never crash on an empty or malformed selection.
      }
    };
    renderer.on(CliRenderEvents.SELECTION, handler);
    return () => {
      dispose();
      renderer.off(CliRenderEvents.SELECTION, handler);
    };
  }, [environment, renderer, showToast]);

  useEffect(() => {
    const lastEntry = state.transcript[state.transcript.length - 1];
    if (lastEntry && lastEntry.kind === 'reasoning') {
      const now = Date.now();
      const existing = reasoningTimes.current.get(lastEntry.id);
      if (!existing) reasoningTimes.current.set(lastEntry.id, { start: now, last: now });
      else if (state.status === 'streaming') existing.last = now;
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

  useEffect(
    () => () => {
      ctrlCGateRef.current?.dispose();
      escGateRef.current?.dispose();
      if (toastTimerRef.current !== null) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    const command = scrollCommand;
    if (!command) return;
    const box = scrollRef.current;
    if (!box) return;
    const page = Math.max(1, Math.floor((box.height || height || 24) / 2));
    switch (command.direction) {
      case 'up':
        box.scrollBy(-1);
        break;
      case 'down':
        box.scrollBy(1);
        break;
      case 'pageup':
        box.scrollBy(-page);
        break;
      case 'pagedown':
        box.scrollBy(page);
        break;
      case 'home':
        box.scrollTo(0);
        break;
      case 'end':
        box.scrollTo(box.scrollHeight);
        break;
    }
  }, [scrollCommand, height]);

  const finish = useCallback(
    (outcome: OpenTuiOutcome) => {
      if (finishedRef.current) return;
      finishedRef.current = true;
      onOutcome(outcome);
    },
    [onOutcome],
  );

  const appendLocal = useCallback(
    (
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
      setLocalOutput((current) => reduceLocalOutput(current, { type: 'command', entry }));
    },
    [],
  );

  const recordHistory = useCallback(
    (text: string) => {
      setHistoryEntries((current) => pushHistoryEntry(current, text));
      setHistoryNav(createHistoryNav());
      if (history) {
        void history.append(stateRef.current.sessionId, text).catch(() => undefined);
      }
    },
    [history],
  );

  const updateQueue = useCallback((updater: (current: QueueState) => QueueState) => {
    setQueue((current) => {
      const next = updater(current);
      queueRef.current = next;
      return next;
    });
  }, []);

  const clearQueueWithNote = useCallback(() => {
    const count = queueLength(queueRef.current);
    if (count === 0) return;
    updateQueue(clearQueue);
    appendLocal([`Cleared ${count} queued message${count === 1 ? '' : 's'}.`], 'system');
  }, [appendLocal, updateQueue]);

  const toggleToolExpanded = useCallback((entryId: string) => {
    setToolExpanded((current) => {
      const wasExpanded = entryId in current ? current[entryId] === true : expanded;
      return { ...current, [entryId]: !wasExpanded };
    });
  }, [expanded]);

  const disarmCtrlC = useCallback(() => {
    ctrlCGateRef.current?.reset();
  }, []);

  const disarmEsc = useCallback(() => {
    escGateRef.current?.reset();
  }, []);

  const quitNow = useCallback(() => {
    disarmCtrlC();
    disarmEsc();
    clearQueueWithNote();
    controller.quit();
    finish({ type: 'quit' });
  }, [clearQueueWithNote, controller, disarmCtrlC, disarmEsc, finish]);

  // Two presses within the same second (inclusive) are required for both
  // interrupting an active turn and quitting from an idle home screen: one Esc
  // arms the window and shows a hint, the second performs the action.
  const armEsc = useCallback(
    (action: 'interrupt' | 'quit') => {
      const result = escGateRef.current?.press(action);
      if (result !== 'fire') return;
      if (action === 'interrupt') controller.interrupt();
      else quitNow();
    },
    [controller, quitNow],
  );

  const armEscOrInterrupt = useCallback(() => armEsc('interrupt'), [armEsc]);
  const armEscOrQuit = useCallback(() => armEsc('quit'), [armEsc]);

  const resetForSessionSwitch = useCallback(() => {
    clearLocalOutput('reset');
    setOptimisticEntries([]);
    setHiddenBefore(0);
    setToolExpanded({});
    autoApprovedIdsRef.current.clear();
    setSteeringNotices([]);
    setPicker(null);
    setConfirmLogout(false);
    disarmCtrlC();
    setStartedAt(null);
    setPaletteDismissed(false);
    setPaletteSelection(0);
    setExpandedPastes(false);
    replaceEditor(createEditor());
    updateQueue(clearQueue);
    setScrollCommand({ seq: Date.now(), direction: 'end' });
  }, [clearLocalOutput, disarmCtrlC, replaceEditor, updateQueue]);

  const addOptimisticUser = useCallback((text: string, clientMessageId: string) => {
    const entry: TranscriptEntry = {
      id: `optimistic-${clientMessageId}`,
      kind: 'user',
      text,
      clientMessageId,
    };
    setOptimisticEntries((current) => [...current, entry]);
  }, []);

  const submitToController = useCallback(
    (text: string, clientMessageId: string) => {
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
          if (isMultiSessionController(controller)) setTimeout(pruneIfMissing, 50);
          else pruneIfMissing();
        });
    },
    [controller],
  );

  const applyCommandResult = useCallback(
    async (result: CommandResult, invocation?: SlashInvocation) => {
      const effect = result.effect;
      if (effect?.type === 'quit') {
        clearQueueWithNote();
        controller.quit();
        finish({ type: 'quit' });
        return;
      }
      if (effect?.type === 'new') {
        try {
          await controller.newSession();
        } finally {
          resetForSessionSwitch();
        }
      } else if (effect?.type === 'attach') {
        if (isMultiSessionController(controller) && controller.attachSession) {
          try {
            await controller.attachSession(effect.sessionId);
          } finally {
            resetForSessionSwitch();
          }
        } else {
          appendLocal([`Cannot attach to session ${effect.sessionId}: daemon sessions are unavailable.`], 'error');
        }
      } else if (effect?.type === 'clear') {
        setHiddenBefore(stateRef.current.transcript.length);
        clearLocalOutput('reset');
        setOptimisticEntries([]);
      } else if (effect?.type === 'auto-approve') {
        autoApprovedIdsRef.current.clear();
        setAutoApprove(effect.enabled);
      } else if (effect?.type === 'confirm-logout') {
        setConfirmLogout(true);
        return;
      } else if (effect?.type === 'show-sessions') {
        if (effect.sessions.length === 0) appendLocal(['No saved sessions.'], 'system');
        else setPicker({ sessions: effect.sessions, selected: 0 });
        return;
      } else if (effect?.type === 'resume') {
        clearLocalOutput('reset');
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
        appendLocal(result.lines, kind, { report: result.context, all: result.contextAll === true });
      }
    },
    [appendLocal, clearLocalOutput, clearQueueWithNote, controller, finish, resetForSessionSwitch],
  );

  const runInvocation = useCallback(
    async (invocation: SlashInvocation) => {
      setLocalOutput((current) => reduceLocalOutput(current, { type: 'reset' }));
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
    },
    [appendLocal, applyCommandResult, dispatcher],
  );

  const prepareOutgoing = useCallback(async (current: InputState) => {
    const resolved = await expandMentions(current.text, createMentionResolver(stateRef.current.cwd));
    const errors = [
      ...resolved.missing.map((path) => `Mention not found: ${path}`),
      ...resolved.errors.map((error) => `Mention error: ${error}`),
    ];
    const prepared = prepareInputText(current);
    return {
      outgoing: prepareInputText({ ...current, text: resolved.text }).outgoing,
      visibleText: prepared.visibleText,
      errors,
    };
  }, []);

  const queueCurrent = useCallback(
    (editorState: EditorState) => {
      const text = editorState.input.text;
      const trimmed = text.trim();
      if (trimmed === '') return;
      if (trimmed.startsWith('/')) {
        const parsed = parseSlash(text);
        replaceEditor(createEditor());
        setPaletteDismissed(false);
        setPaletteSelection(0);
        setHistoryNav(createHistoryNav());
        if (!parsed) return;
        recordHistory(parsed.raw);
        void runInvocation(parsed);
        return;
      }
      const current = editorState.input;
      replaceEditor(createEditor());
      setPaletteDismissed(false);
      setPaletteSelection(0);
      disarmCtrlC();
      setHistoryNav(createHistoryNav());
      clearLocalOutput('submit');
      void (async () => {
        const prepared = await prepareOutgoing(current);
        if (prepared.errors.length > 0) appendLocal(prepared.errors, 'error');
        recordHistory(prepared.outgoing);
        updateQueue((queueState) => enqueue(queueState, prepared.outgoing));
      })();
    },
    [appendLocal, clearLocalOutput, disarmCtrlC, prepareOutgoing, recordHistory, replaceEditor, runInvocation, updateQueue],
  );

  const submitCurrentInput = useCallback(
    (hold = false) => {
      const currentEditor = editorRef.current;
      const text = currentEditor.input.text;
      if (text.trim() === '') return;
      if (text.trimStart().startsWith('/')) {
        const parsed = parseSlash(text);
        if (!parsed) return;
        recordHistory(parsed.raw);
        replaceEditor(createEditor());
        disarmEsc();
        setPaletteDismissed(false);
        setPaletteSelection(0);
        void runInvocation(parsed);
        return;
      }
      const statusNow = controller.getState().status;
      const isActive = statusNow === 'streaming' || statusNow === 'awaiting_approval';
      const route = routeSubmit(isActive, hold);
      if (route === 'queue') {
        queueCurrent(currentEditor);
        return;
      }
      const clientMessageId = randomUUID();
      const visibleText = inputVisibleText(currentEditor.input);
      clearLocalOutput('submit');
      addOptimisticUser(currentEditor.input.text, clientMessageId);
      const stashed = draftStashRef.current;
      draftStashRef.current = null;
      replaceEditor(createEditor(stashed ? stashed.text : ''));
      setPaletteDismissed(false);
      setPaletteSelection(0);
      disarmCtrlC();
      disarmEsc();
      setHistoryNav(createHistoryNav());
      void (async () => {
        const prepared = await prepareOutgoing(currentEditor.input);
        if (prepared.errors.length > 0) appendLocal(prepared.errors, 'error');
        recordHistory(prepared.visibleText);
        lastPromptRef.current = prepared.outgoing;
        const nowStatus = controller.getState().status;
        const stillActive = route === 'steer' && (nowStatus === 'streaming' || nowStatus === 'awaiting_approval');
        if (stillActive) {
          setSteeringNotices((items) => [...items, visibleText]);
        }
        submitToController(prepared.outgoing, clientMessageId);
      })();
    },
    [
      addOptimisticUser,
      appendLocal,
      clearLocalOutput,
      controller,
      disarmCtrlC,
      prepareOutgoing,
      queueCurrent,
      recordHistory,
      replaceEditor,
      runInvocation,
      submitToController,
    ],
  );

  const applyMention = useCallback(
    (candidate: MentionCandidate) => {
      if (!mentionQuery) return;
      const path =
        candidate.isDirectory && !candidate.path.endsWith('/') ? `${candidate.path}/` : candidate.path;
      const nextInput = insertMention(
        editorRef.current.input,
        mentionQuery.start,
        mentionQuery.end,
        path,
        candidate.isDirectory,
      );
      replaceEditor({ ...editorRef.current, input: nextInput, anchor: null });
      const nextQuery = mentionQueryFor({ ...editorRef.current, input: nextInput, anchor: null });
      setMentionDismissedKey(
        nextQuery ? `${nextQuery.start}:${nextQuery.end}:${nextQuery.query}` : null,
      );
      setMentionSelection(0);
      setPaletteDismissed(false);
      setHistoryNav(createHistoryNav());
    },
    [mentionQuery, replaceEditor],
  );

  const applyEdit = useCallback(
    (action: KeyAction) => {
      const current = editorRef.current;
      const next = applyEditorAction(current, action);
      if (next === current) return false;
      replaceEditor(next);
      setPaletteDismissed(false);
      setPaletteSelection(0);
      setHistoryNav(createHistoryNav());
      if (action.type === 'newline') setPaletteDismissed(true);
      if (action.type === 'backspace' || action.type === 'delete' || action.type === 'paste' || action.type === 'text') {
        setMentionDismissedKey(null);
      }
      return true;
    },
    [replaceEditor],
  );

  const handleApprovalKey = useCallback(
    (key: KeyEvent, action: KeyAction | null): boolean => {
      const pending = stateRef.current.pendingApproval;
      if (!pending) return false;
      const id = pending.id;
      const draft = editorRef.current.input.text;
      const shortcut = approvalShortcutDecision(action, draft === '');
      if (shortcut) {
        controller.approve(id, shortcut);
        return true;
      }
      if (action?.type === 'up' || action?.type === 'left') {
        setApprovalSelection((value) => nextApprovalSelection(value, -1));
        return true;
      }
      if (action?.type === 'down' || action?.type === 'right') {
        setApprovalSelection((value) => nextApprovalSelection(value, 1));
        return true;
      }
      if (action?.type === 'enter') {
        if (draft.trim() !== '') {
          submitCurrentInput();
          return true;
        }
        const decision = APPROVAL_OPTIONS[clamp(approvalSelection, 0, 2)] ?? 'deny';
        controller.approve(id, decision);
        return true;
      }
      if (action?.type === 'tab' && draft.trim() !== '') {
        submitCurrentInput(true);
        return true;
      }
      if (action?.type === 'escape') {
        disarmEsc();
        controller.approve(id, 'deny');
        return true;
      }
      if (action && applyEdit(action)) return true;
      return true;
    },
    [applyEdit, approvalSelection, controller, disarmEsc, submitCurrentInput],
  );

  const handleKey = useCallback(
    (key: KeyEvent) => {
      const action = mapKey(key);
      if (action?.type === 'escape') clearSelection();
      if (action?.type === 'quit') {
        quitNow();
        return;
      }
      if (action?.type === 'ctrl-c') {
        const result = ctrlCGateRef.current?.press('quit');
        if (result === 'fire') quitNow();
        return;
      }
      if (action?.type === 'transcript-toggle') {
        setScrollCommand({ seq: Date.now(), direction: scrollCommand?.direction === 'home' ? 'end' : 'home' });
        return;
      }
      if (action?.type === 'ctrl-o' || action?.type === 'ctrl-r') {
        setExpanded((value) => !value);
        setToolExpanded({});
        return;
      }
      if (action?.type === 'ctrl-u') {
        setScrollCommand({ seq: Date.now(), direction: 'pageup' });
        return;
      }
      if (action?.type === 'ctrl-d') {
        setScrollCommand({ seq: Date.now(), direction: 'pagedown' });
        return;
      }

      if (stateRef.current.pendingApproval && !autoApproveRef.current) {
        handleApprovalKey(key, action);
        return;
      }

      if (picker) {
        if (action?.type === 'up') {
          setPicker((current) =>
            current ? { ...current, selected: Math.max(0, current.selected - 1) } : current,
          );
          return;
        }
        if (action?.type === 'down') {
          setPicker((current) =>
            current
              ? { ...current, selected: Math.min(current.sessions.length - 1, current.selected + 1) }
              : current,
          );
          return;
        }
        if (action?.type === 'escape') {
          disarmEsc();
          setPicker(null);
          return;
        }
        if (action?.type === 'enter') {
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
        if (action?.type === 'escape') {
          disarmEsc();
          setConfirmLogout(false);
          return;
        }
        if (action?.type === 'text') {
          const lower = action.text.toLowerCase();
          if (lower === 'y') {
            setConfirmLogout(false);
            void runInvocation({ name: 'logout', args: ['--yes'], argText: '--yes', raw: '/logout --yes' });
          } else if (lower === 'n') {
            setConfirmLogout(false);
          }
          return;
        }
        if (action?.type === 'enter') {
          setConfirmLogout(false);
          void runInvocation({ name: 'logout', args: ['--yes'], argText: '--yes', raw: '/logout --yes' });
          return;
        }
        return;
      }

      if (showPalette) {
        if (action?.type === 'up') {
          setPaletteSelection((value) => moveSelection(value, -1, Math.max(1, matches.length)));
          return;
        }
        if (action?.type === 'down') {
          setPaletteSelection((value) => moveSelection(value, 1, Math.max(1, matches.length)));
          return;
        }
        if (action?.type === 'escape') {
          disarmEsc();
          setPaletteDismissed(true);
          return;
        }
        if (action?.type === 'tab') {
          const chosen = paletteSelectedSpec(editorRef.current.input.text, paletteSelection);
          if (chosen) {
            replaceEditor(createEditor(`/${chosen.name} `));
            setPaletteDismissed(true);
            setPaletteSelection(0);
            setHistoryNav(createHistoryNav());
          }
          return;
        }
        if (action?.type === 'enter') {
          const chosen = paletteSelectedSpec(editorRef.current.input.text, paletteSelection);
          const raw = chosen ? `/${chosen.name}` : editorRef.current.input.text;
          replaceEditor(createEditor());
          setPaletteDismissed(false);
          setPaletteSelection(0);
          const parsed = parseSlash(raw);
          if (parsed) {
            recordHistory(raw);
            void runInvocation(parsed);
          }
          return;
        }
      }

      if (showMention) {
        if (action?.type === 'up') {
          setMentionSelection((value) => moveSelection(value, -1, Math.max(1, mentionCandidates.length)));
          return;
        }
        if (action?.type === 'down') {
          setMentionSelection((value) => moveSelection(value, 1, Math.max(1, mentionCandidates.length)));
          return;
        }
        if (action?.type === 'escape') {
          disarmEsc();
          setMentionDismissedKey(mentionKey);
          return;
        }
        if (action?.type === 'tab' || action?.type === 'enter') {
          const chosen = mentionCandidates[clamp(mentionSelection, 0, Math.max(0, mentionCandidates.length - 1))];
          if (chosen) {
            applyMention(chosen);
            return;
          }
          if (action.type === 'tab') return;
          setMentionDismissedKey(mentionKey);
        }
      }

      if (action?.type === 'edit-queued') {
        if (queueRef.current.items.length === 0) return;
        const popped = popLastQueue(queueRef.current);
        queueRef.current = popped.queue;
        setQueue(popped.queue);
        if (popped.text !== null) {
          const currentDraft = editorRef.current.input;
          if (currentDraft.text.trim() !== '') {
            draftStashRef.current = createInputState(currentDraft.text);
            replaceEditor({
              ...createEditor(popped.text),
              input: { ...createEditor(popped.text).input, notice: `Draft stashed: ${currentDraft.text.slice(0, 40)}` },
            });
          } else {
            replaceEditor(createEditor(popped.text));
          }
        }
        setHistoryNav(createHistoryNav());
        return;
      }

      if (action?.type === 'pageup') {
        setScrollCommand({ seq: Date.now(), direction: 'pageup' });
        return;
      }
      if (action?.type === 'pagedown') {
        setScrollCommand({ seq: Date.now(), direction: 'pagedown' });
        return;
      }
      if ((action?.type === 'home' || action?.type === 'end') && editorRef.current.input.text === '' && allEntries.length > 0) {
        setScrollCommand({ seq: Date.now(), direction: action.type === 'home' ? 'home' : 'end' });
        return;
      }

      if (action?.type === 'escape') {
        if (draftStashRef.current) {
          disarmEsc();
          const stashed = draftStashRef.current;
          draftStashRef.current = null;
          replaceEditor(createEditor(stashed.text));
          return;
        }
        if (active) armEscOrInterrupt();
        else if (showPalette) {
          disarmEsc();
          setPaletteDismissed(true);
        } else if (editorRef.current.input.text === '') armEscOrQuit();
        else disarmEsc();
        return;
      }

      if (action?.type === 'enter') {
        const currentText = editorRef.current.input.text;
        if (currentText.endsWith('\\') && /(?:^|[^\\])(?:\\\\)*\\$/.test(currentText)) {
          replaceEditor(createEditor(`${currentText.slice(0, -1)}\n`));
          setPaletteDismissed(true);
          return;
        }
        if (currentText.trim() === '' && !active && stateRef.current.status === 'error' && lastPromptRef.current) {
          disarmCtrlC();
          setHistoryNav(createHistoryNav());
          const clientMessageId = randomUUID();
          clearLocalOutput('submit');
          addOptimisticUser(lastPromptRef.current, clientMessageId);
          submitToController(lastPromptRef.current, clientMessageId);
          return;
        }
        submitCurrentInput();
        return;
      }

      if (action?.type === 'tab') {
        submitCurrentInput(true);
        return;
      }

      if (action?.type === 'up' || action?.type === 'down') {
        if (editorRef.current.input.text.includes('\n')) {
          applyEdit(action);
          return;
        }
        const recall = navigateHistory(
          historyEntries,
          historyNavRef.current,
          action.type,
          editorRef.current.input.text,
        );
        setHistoryNav(recall.nav);
        if (recall.text !== null) replaceEditor(createEditor(recall.text));
        return;
      }

      if (action && applyEdit(action)) return;
    },
    [
      addOptimisticUser,
      allEntries.length,
      applyEdit,
      clearLocalOutput,
      clearSelection,
      applyMention,
      active,
      armEscOrInterrupt,
      armEscOrQuit,
      controller,
      disarmCtrlC,
      disarmEsc,
      handleApprovalKey,
      historyEntries,
      mentionCandidates,
      mentionKey,
      mentionSelection,
      matches.length,
      picker,
      paletteSelection,
      quitNow,
      recordHistory,
      replaceEditor,
      runInvocation,
      scrollCommand?.direction,
      showMention,
      showPalette,
      submitCurrentInput,
      submitToController,
    ],
  );

  useKeyboard(handleKey);
  usePaste((event) => {
    const text = decodePasteBytes(event.bytes).replace(/\r\n?/g, '\n');
    if (text !== '') applyEdit({ type: 'paste', text });
  });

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
    const clientMessageId = randomUUID();
    clearLocalOutput('submit');
    addOptimisticUser(result.next, clientMessageId);
    submitToController(result.next, clientMessageId);
  }, [active, addOptimisticUser, clearLocalOutput, state.status, submitToController]);

  const homeWidth = Math.min(Math.max(20, width), HOME_VIEW_MAX_WIDTH);
  const contentWidth = Math.max(8, width - 2);
  const todos = state.todos ?? [];
  const todoMaxItems = height < 16 ? 2 : height < 24 ? 3 : height < 32 ? 4 : 5;
  const todoPanelRows =
    todos.length > 0
      ? renderTodoPanelLines(todos, Math.max(8, homeWidth - 2), theme, {
          maxItems: todoMaxItems,
        }).length
      : 0;
  const hasTranscript = allEntries.length > 0 || active;
  const inputWidth = hasTranscript ? width : homeWidth;
  const overlayWidth = hasTranscript ? Math.max(20, width - 2) : homeWidth;
  const now = Date.now();
  const liveId = active ? allEntries[allEntries.length - 1]?.id ?? null : null;
  const queuePreview = queuePreviewLines(queue.items, contentWidth, theme);
  const steeringLines = steeringPreviewLines(steeringNotices, theme);
  const paletteSpecs = paletteMatches(editor.input.text);
  const candidates = mentionCandidates;
  const inputHeight = inputBarHeight(inputWidth, editor.input, expandedPastes);
  const idleFooterRows = 2;
  const activeBelowRows = (active ? 1 : 0) + (updateNotice && !active ? 1 : 0) + 2;
  const aboveMiscRows = steeringLines.length + queuePreview.length + (toast ? 1 : 0);
  const popupSpace = hasTranscript
    ? Math.max(0, height - inputHeight - activeBelowRows - aboveMiscRows)
    : Math.max(0, height - inputHeight - idleFooterRows);

  let modalOverlay: React.ReactNode = null;
  let modalRows = 0;
  let anchoredOverlay: React.ReactNode = null;
  let anchoredRows = 0;
  let anchoredPlacement: 'above' | 'below' = 'above';
  let anchoredMaxRows = 8;

  if (state.pendingApproval && !autoApprove) {
    modalRows = overlayHeight('approval', 0) + 1;
    modalOverlay = (
      <ApprovalPanel
        request={state.pendingApproval}
        selectedIndex={approvalSelection}
        width={overlayWidth}
        theme={theme}
      />
    );
  } else if (picker) {
    modalRows = overlayHeight('picker', picker.sessions.length) + 1;
    modalOverlay = (
      <SessionPicker
        sessions={picker.sessions}
        selectedIndex={picker.selected}
        width={overlayWidth}
        theme={theme}
      />
    );
  } else if (confirmLogout) {
    modalRows = overlayHeight('logout', 0) + 1;
    modalOverlay = (
      <box
        flexDirection="column"
        width={overlayWidth}
        paddingX={1}
        border
        borderStyle={theme.ascii ? 'single' : 'rounded'}
        borderColor={roleHex(theme, 'warning')}
        backgroundColor={roleHex(theme, 'dialogBg')}
      >
        <text selectable={false} fg={roleHex(theme, 'warning')} attributes={1} height={1} wrapMode="none">
          Log out of Ordo? This revokes and deletes the saved token.
        </text>
        <text selectable={false} fg={roleHex(theme, 'muted')} attributes={2} height={1} wrapMode="none">
          {theme.ascii ? '[y] yes | [n] cancel | Esc cancel' : '[y] yes · [n] cancel · Esc cancel'}
        </text>
      </box>
    );
  } else if (showPalette) {
    const desiredHeight = paletteOverlayHeight(paletteSpecs.length);
    if (popupSpace >= desiredHeight) {
      anchoredPlacement = 'above';
      anchoredMaxRows = 8;
      anchoredRows = desiredHeight;
    } else {
      anchoredPlacement = 'below';
      anchoredMaxRows = Math.max(1, Math.min(8, popupSpace - 2));
      anchoredRows = paletteOverlayHeight(paletteSpecs.length, anchoredMaxRows);
    }
    anchoredOverlay = (
      <CommandPalette
        query={editor.input.text}
        selectedIndex={paletteSelection}
        width={inputWidth}
        theme={theme}
        matches={paletteSpecs}
        maxRows={anchoredMaxRows}
      />
    );
  } else if (showMention) {
    const desiredHeight = mentionOverlayHeight(candidates.length);
    if (popupSpace >= desiredHeight) {
      anchoredPlacement = 'above';
      anchoredMaxRows = 8;
      anchoredRows = desiredHeight;
    } else {
      anchoredPlacement = 'below';
      anchoredMaxRows = Math.max(1, Math.min(8, popupSpace - 2));
      anchoredRows = mentionOverlayHeight(candidates.length, anchoredMaxRows);
    }
    anchoredOverlay = (
      <MentionPopup
        candidates={candidates}
        selectedIndex={mentionSelection}
        width={inputWidth}
        theme={theme}
        query={mentionQuery?.query ?? ''}
        maxRows={anchoredMaxRows}
      />
    );
  }

  const inputFocused = !modalOverlay && !anchoredOverlay;

  const queueView =
    queuePreview.length > 0 ? (
      <box flexDirection="column" width="100%" paddingX={1} flexShrink={0}>
        {queuePreview.map((line, index) => (
          <text
            key={index}
            height={1}
            wrapMode="none"
            selectable={false}
            fg={line.kind === 'header' ? roleHex(theme, 'accent') : line.kind === 'item' ? roleHex(theme, 'assistant') : roleHex(theme, 'muted')}
            attributes={line.kind === 'item' ? 3 : line.kind === 'header' ? 1 : 2}
          >
            {line.text}
          </text>
        ))}
      </box>
    ) : null;

  const steeringView =
    steeringLines.length > 0 ? (
      <box flexDirection="column" width="100%" paddingX={1} flexShrink={0}>
        {steeringLines.map((line, index) => (
          <text selectable={false} key={index} height={1} wrapMode="none" fg={roleHex(theme, 'accent')} attributes={3}>
            {line.text}
          </text>
        ))}
      </box>
    ) : null;

  const toastView =
    toast ? (
      <box width="100%" paddingX={1} flexShrink={0} height={1}>
        <text selectable={false} fg={roleHex(theme, 'muted')} attributes={2} height={1} wrapMode="none">
          {toast}
        </text>
      </box>
    ) : null;

  const noticeView =
    updateNotice && !active ? (
      <box width="100%" paddingX={1} flexShrink={0} height={1}>
        <text selectable={false} fg={roleHex(theme, 'muted')} attributes={2} height={1} wrapMode="none">
          {updateNotice}
        </text>
      </box>
    ) : null;

  if (!hasTranscript) {
    const launchAvailableHeight = Math.max(
      1,
      height - inputHeight - idleFooterRows - todoPanelRows - anchoredRows - modalRows - aboveMiscRows,
    );
    return (
      <box
        flexDirection="column"
        width="100%"
        height="100%"
        onMouseMove={mascotMouse.onMouseMove}
      >
        <box
          flexGrow={1}
          flexShrink={1}
          flexBasis={0}
          width="100%"
          minHeight={0}
          alignItems="center"
          justifyContent="center"
          overflow="hidden"
        >
          <box flexDirection="column" alignItems="center" width="100%">
            <LaunchView
              width={homeWidth}
              height={height}
              terminalWidth={width}
              availableHeight={launchAvailableHeight}
              theme={theme}
              version={version}
              agent={state}
              env={environment}
              cursor={mascotMouse.cursor}
            />
            {modalOverlay ? (
              <box width={homeWidth} flexShrink={0} marginBottom={1}>
                {modalOverlay}
              </box>
            ) : null}
            {anchoredOverlay && anchoredPlacement === 'above' ? (
              <box width={homeWidth} flexShrink={0}>
                {anchoredOverlay}
              </box>
            ) : null}
            <InputBar
              width={homeWidth}
              theme={theme}
              input={editor.input}
              home
              expandedPastes={expandedPastes}
              focused={inputFocused}
            />
            {anchoredOverlay && anchoredPlacement === 'below' ? (
              <box width={homeWidth} flexShrink={0}>
                {anchoredOverlay}
              </box>
            ) : null}
            {steeringView}
            {queueView}
            <TodoPanel todos={todos} width={homeWidth} theme={theme} maxItems={todoMaxItems} />
            {toastView}
            {noticeView}
            <box width={homeWidth} flexDirection="column" flexShrink={0}>
              <StatusBar
                width={homeWidth}
                theme={theme}
                agent={state}
                autoApprove={autoApprove}
                compact
              />
              <HintsRow
                width={homeWidth}
                theme={theme}
                agent={state}
                hasDraft={editor.input.text.length > 0}
                escArmed={escArmed}
                ctrlCArmed={ctrlCArmed}
              />
            </box>
          </box>
        </box>
      </box>
    );
  }

  return (
    <box flexDirection="column" width="100%" height="100%">
      <box flexGrow={1} flexShrink={1} flexBasis={0} width="100%" minHeight={0} overflow="hidden">
        <scrollbox
          ref={scrollRef}
          flexGrow={1}
          flexShrink={1}
          flexBasis={0}
          width="100%"
          height="100%"
          stickyScroll
          stickyStart="bottom"
          scrollY
          verticalScrollbarOptions={{ visible: false }}
        >
          <box flexDirection="column" width="100%" paddingX={1} paddingY={1} gap={2}>
            {allEntries.map((entry) => {
              const live = entry.id === liveId;
              const toolLive =
                entry.tool?.status === 'running' || entry.tool?.status === 'awaiting_approval';
              const timing = reasoningTimes.current.get(entry.id);
              const reasoningElapsedMs =
                entry.kind === 'reasoning' && live
                  ? Math.max(0, now - (timing?.start ?? startedAt ?? now))
                  : timing
                    ? Math.max(0, timing.last - timing.start)
                    : undefined;
              return (
                <EntryView
                  key={entry.id}
                  entry={entry}
                  theme={theme}
                  width={contentWidth}
                  live={live || toolLive}
                  tick={clockTick}
                  reasoningElapsedMs={reasoningElapsedMs}
                  expanded={
                    entry.kind === 'tool' && entry.id in toolExpanded
                      ? toolExpanded[entry.id] === true
                      : expanded
                  }
                  terminalRows={height}
                  onToggleTool={entry.kind === 'tool' ? toggleToolExpanded : undefined}
                />
              );
            })}
          </box>
        </scrollbox>
      </box>
      <box width="100%" flexDirection="column" flexShrink={0}>
        {modalOverlay ? (
          <box width="100%" paddingX={1} marginBottom={1}>
            {modalOverlay}
          </box>
        ) : null}
        {steeringView}
        {queueView}
        <TodoPanel todos={todos} width={width} theme={theme} maxItems={todoMaxItems} />
        {toastView}
        {anchoredOverlay && anchoredPlacement === 'above' ? (
          <box width="100%" flexShrink={0}>
            {anchoredOverlay}
          </box>
        ) : null}
        <InputBar
          width={width}
          theme={theme}
          input={editor.input}
          expandedPastes={expandedPastes}
          focused={inputFocused}
        />
        {anchoredOverlay && anchoredPlacement === 'below' ? (
          <box width="100%" flexShrink={0}>
            {anchoredOverlay}
          </box>
        ) : null}
        <ActivityBar
          width={width}
          theme={theme}
          agent={state}
          startedAt={startedAt}
          now={now}
          tick={clockTick}
          label={activityLabel}
          escArmed={escArmed}
        />
        {noticeView}
        <StatusBar width={width} theme={theme} agent={state} autoApprove={autoApprove} />
        <HintsRow width={width} theme={theme} agent={state} hasDraft={editor.input.text.length > 0} escArmed={escArmed} ctrlCArmed={ctrlCArmed} />
      </box>
    </box>
  );
}

function roleHex(theme: Theme, role: keyof Theme['roles']): string | undefined {
  if (!theme.color) return undefined;
  return theme.roles[role];
}
