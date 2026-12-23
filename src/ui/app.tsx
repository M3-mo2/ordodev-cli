/** Full-screen interactive app: fixed header/viewport/input/status + slash commands. */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Static, Text, useApp } from 'ink';
import type {
  AgentController,
  SessionRecord,
  SessionSummary,
  TranscriptEntry,
} from '../core/types.js';
import type { HistoryStore } from '../cli/history.js';
import { pushHistoryEntry } from '../cli/history.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../cli/commands/types.js';
import { matchCommands, parseSlash } from '../cli/slashCommands.js';
import {
  backspace,
  createHistoryNav,
  createInputState,
  deleteForward,
  insertNewline,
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
  STATUS_ROWS,
  clamp,
  computeLayout,
  estimateEntryHeight,
  sliceViewport,
} from './layout.js';
import { CommandPalette, moveSelection, paletteOverlayRows } from './palette.js';
import { colorName, resolveTheme, type Theme } from './theme.js';
import { useAgentState } from './useAgentState.js';
import { useTerminalInput, type ParsedKey } from './useTerminalInput.js';
import type { TerminalSize } from './useTerminalSize.js';
import { useTerminalSize } from './useTerminalSize.js';
import {
  APPROVAL_OPTIONS,
  APPROVAL_OVERLAY_ROWS,
  ApprovalPanel,
  decisionForChar,
  nextApprovalSelection,
} from './components/ApprovalPanel.js';
import { EntryView } from './components/EntryView.js';
import { Header } from './components/Header.js';
import { InputBox } from './components/InputBox.js';
import { SessionPicker, sessionPickerOverlayRows } from './components/SessionPicker.js';
import { ConfirmLogoutPanel, CONFIRM_LOGOUT_ROWS, StatusBar } from './components/StatusBar.js';

export type InkOutcome = { type: 'quit' } | { type: 'resume'; record: SessionRecord };

export interface AppProps {
  controller: AgentController;
  dispatcher: CommandDispatcher;
  version: string;
  history?: HistoryStore;
  theme?: Theme;
  size?: Partial<TerminalSize>;
  mode?: 'fullscreen' | 'inline';
  onOutcome?: (outcome: InkOutcome) => void;
}

export function App({
  controller,
  dispatcher,
  version,
  history,
  theme: themeProp,
  size,
  mode = 'fullscreen',
  onOutcome,
}: AppProps) {
  const state = useAgentState(controller);
  const { columns, rows } = useTerminalSize(size);
  const { exit } = useApp();
  const theme = useMemo(() => themeProp ?? resolveTheme(), [themeProp]);
  const [input, setInput] = useState<InputState>(() => createInputState());
  const [historyEntries, setHistoryEntries] = useState<string[]>([]);
  const [historyNav, setHistoryNav] = useState<HistoryNav>(() => createHistoryNav());
  const [ctrlCArmed, setCtrlCArmed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [hiddenBefore, setHiddenBefore] = useState(0);
  const [extras, setExtras] = useState<TranscriptEntry[]>([]);
  const [picker, setPicker] = useState<{ sessions: SessionSummary[]; selected: number } | null>(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [paletteDismissed, setPaletteDismissed] = useState(false);
  const [paletteSelection, setPaletteSelection] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [follow, setFollow] = useState(true);
  const [approvalSelection, setApprovalSelection] = useState(0);
  const [startedAt, setStartedAt] = useState<number | null>(null);

  const stateRef = useRef(state);
  stateRef.current = state;
  const localIdRef = useRef(0);
  const finishedRef = useRef(false);
  const reasoningTimes = useRef(new Map<string, { start: number; last: number }>());
  const prevStatusRef = useRef(state.status);

  const finish = (outcome: InkOutcome) => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    onOutcome?.(outcome);
    exit();
  };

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
    prevStatusRef.current = state.status;
  }, [state.status]);

  useEffect(() => {
    setApprovalSelection(0);
  }, [state.pendingApproval?.id]);

  useEffect(() => {
    const now = Date.now();
    const lastEntry = state.transcript[state.transcript.length - 1];
    for (const entry of state.transcript) {
      if (entry.kind !== 'reasoning') continue;
      const existing = reasoningTimes.current.get(entry.id);
      if (!existing) {
        reasoningTimes.current.set(entry.id, { start: now, last: now });
      } else if (state.status === 'streaming' && lastEntry?.id === entry.id) {
        existing.last = now;
      }
    }
  }, [state]);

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

  const active = state.status === 'streaming' || state.status === 'awaiting_approval';
  const paletteOpen =
    !paletteDismissed && input.text.startsWith('/') && !/\s/.test(input.text) && input.text.length > 0;
  const matches = paletteOpen ? matchCommands(input.text) : [];
  const showPalette = paletteOpen && !state.pendingApproval && !picker && !confirmLogout;

  const transcript = state.transcript.slice(hiddenBefore);
  const entries: TranscriptEntry[] = [...transcript, ...extras];
  const lastTranscriptId = transcript[transcript.length - 1]?.id;

  const isExpandedFor = (entry: TranscriptEntry): boolean => {
    if (expanded) return true;
    if (entry.kind === 'reasoning') {
      return state.status === 'streaming' && entry.id === lastTranscriptId;
    }
    return false;
  };

  const inputRowsCount = input.text.split('\n').length;
  let rawOverlayRows = 0;
  if (state.pendingApproval) rawOverlayRows = APPROVAL_OVERLAY_ROWS;
  else if (picker) rawOverlayRows = sessionPickerOverlayRows(picker.sessions.length);
  else if (confirmLogout) rawOverlayRows = CONFIRM_LOGOUT_ROWS;
  else if (showPalette) rawOverlayRows = paletteOverlayRows(input.text);
  const provisionalLayout = computeLayout({ columns, rows, inputLines: inputRowsCount, overlayRows: rawOverlayRows });
  const cappedOverlayRows = Math.min(
    rawOverlayRows,
    Math.max(0, rows - 1 - provisionalLayout.inputRows - STATUS_ROWS - 1),
  );
  const layout = computeLayout({ columns, rows, inputLines: inputRowsCount, overlayRows: cappedOverlayRows });

  const viewportEntries = entries.map((entry) => ({
    id: entry.id,
    height: estimateEntryHeight(entry, layout.contentWidth, { expanded: isExpandedFor(entry) }),
  }));
  const totalLines = viewportEntries.reduce((sum, item) => sum + Math.max(1, item.height), 0);
  const maxScrollTop = Math.max(0, totalLines - layout.viewportHeight);
  const slice = sliceViewport(viewportEntries, {
    height: layout.viewportHeight,
    scrollTop,
    follow,
  });
  const visible = mode === 'inline' ? entries : entries.slice(slice.start, slice.end);

  const appendLocal = (lines: string[], kind: 'system' | 'error') => {
    if (lines.length === 0) return;
    localIdRef.current += 1;
    const entry: TranscriptEntry = {
      id: `local-${localIdRef.current}`,
      kind,
      text: lines.join('\n'),
    };
    setExtras((current) => [...current, entry]);
  };

  const recordHistory = (text: string) => {
    setHistoryEntries((current) => pushHistoryEntry(current, text));
    setHistoryNav(createHistoryNav());
    if (history) {
      void history.append(stateRef.current.sessionId, text).catch(() => undefined);
    }
  };

  const scrollBy = (delta: number) => {
    const start = follow ? maxScrollTop : scrollTop;
    const next = clamp(start + delta, 0, maxScrollTop);
    setScrollTop(next);
    setFollow(next >= maxScrollTop);
  };

  const applyCommandResult = async (result: CommandResult) => {
    const effect = result.effect;
    if (effect?.type === 'quit') {
      controller.quit();
      finish({ type: 'quit' });
      return;
    }
    if (effect?.type === 'new') {
      await controller.newSession();
      setExtras([]);
      setHiddenBefore(0);
      setScrollTop(0);
      setFollow(true);
      setPicker(null);
      setConfirmLogout(false);
    } else if (effect?.type === 'clear') {
      setHiddenBefore(stateRef.current.transcript.length);
      setExtras([]);
      setScrollTop(0);
      setFollow(true);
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
      appendLocal(result.lines, result.error ? 'error' : 'system');
    }
    setFollow(true);
  };

  const runInvocation = async (invocation: SlashInvocation) => {
    try {
      const result = await dispatcher.dispatch(invocation);
      await applyCommandResult(result);
    } catch (error) {
      appendLocal(
        [`Command failed: ${error instanceof Error ? error.message : String(error)}`],
        'error',
      );
    }
  };

  const handleKey = (key: ParsedKey) => {
    if (key.type === 'ctrl' && key.key === 'c') {
      if (!ctrlCArmed) {
        setCtrlCArmed(true);
        if (active) controller.interrupt();
      } else {
        controller.quit();
        finish({ type: 'quit' });
      }
      return;
    }

    if (state.pendingApproval) {
      const id = state.pendingApproval.id;
      if (key.type === 'text') {
        const decision = decisionForChar(key.text);
        if (decision) controller.approve(id, decision);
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
        const decision = APPROVAL_OPTIONS[clamp(approvalSelection, 0, 2)] ?? 'deny';
        controller.approve(id, decision);
        return;
      }
      if (key.type === 'escape') {
        controller.interrupt();
      }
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
          setInput(createInputState(`/${chosen.name} `));
          setPaletteDismissed(true);
          setPaletteSelection(0);
          setHistoryNav(createHistoryNav());
        }
        return;
      }
      if (key.type === 'enter') {
        const chosen = matches[clamp(paletteSelection, 0, Math.max(0, matches.length - 1))];
        const raw = chosen ? `/${chosen.name}` : input.text;
        setInput(createInputState());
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

    if (key.type === 'pageup' || (key.type === 'ctrl' && key.key === 'u')) {
      scrollBy(-Math.max(1, layout.viewportHeight - 1));
      return;
    }
    if (key.type === 'pagedown' || (key.type === 'ctrl' && key.key === 'd')) {
      scrollBy(Math.max(1, layout.viewportHeight - 1));
      return;
    }
    if (key.type === 'ctrl' && key.key === 'o') {
      setExpanded((value) => !value);
      return;
    }
    if (key.type === 'escape') {
      if (active) controller.interrupt();
      else if (!follow) {
        setFollow(true);
        setScrollTop(maxScrollTop);
      } else if (paletteOpen) {
        setPaletteDismissed(true);
      }
      return;
    }
    if (key.type === 'enter') {
      if (active) return;
      if (input.text.trim() === '') return;
      if (input.text.trimStart().startsWith('/')) {
        const parsed = parseSlash(input.text);
        if (!parsed) return;
        recordHistory(parsed.raw);
        setInput(createInputState());
        setPaletteDismissed(false);
        setPaletteSelection(0);
        void runInvocation(parsed);
        return;
      }
      if (isContinuation(input.text)) {
        setInput(createInputState(`${input.text.slice(0, -1)}\n`));
        return;
      }
      const text = input.text;
      setInput(createInputState());
      setPaletteDismissed(false);
      setPaletteSelection(0);
      setCtrlCArmed(false);
      setHistoryNav(createHistoryNav());
      recordHistory(text);
      setScrollTop(0);
      setFollow(true);
      void controller.submit(text);
      return;
    }
    if (key.type === 'newline') {
      setInput((current) => insertNewline(current));
      setPaletteDismissed(true);
      return;
    }
    if (key.type === 'tab') {
      return;
    }
    if (key.type === 'text') {
      setInput((current) => insertText(current, key.text));
      setPaletteDismissed(false);
      setPaletteSelection(0);
      setHistoryNav(createHistoryNav());
      return;
    }
    if (key.type === 'backspace') {
      setInput((current) => backspace(current));
      setPaletteDismissed(false);
      setPaletteSelection(0);
      return;
    }
    if (key.type === 'delete') {
      setInput((current) => deleteForward(current));
      return;
    }
    if (key.type === 'left') {
      setInput((current) => moveLeft(current));
      return;
    }
    if (key.type === 'right') {
      setInput((current) => moveRight(current));
      return;
    }
    if (key.type === 'home' || (key.type === 'ctrl' && key.key === 'a')) {
      setInput((current) => moveHome(current));
      return;
    }
    if (key.type === 'end' || (key.type === 'ctrl' && key.key === 'e')) {
      setInput((current) => moveEnd(current));
      return;
    }
    if (key.type === 'up') {
      if (input.text.includes('\n')) {
        setInput((current) => moveVertical(current, 'up'));
        return;
      }
      const recall = navigateHistory(historyEntries, historyNav, 'up', input.text);
      setHistoryNav(recall.nav);
      if (recall.text !== null) setInput(createInputState(recall.text));
      return;
    }
    if (key.type === 'down') {
      if (input.text.includes('\n')) {
        setInput((current) => moveVertical(current, 'down'));
        return;
      }
      const recall = navigateHistory(historyEntries, historyNav, 'down', input.text);
      setHistoryNav(recall.nav);
      if (recall.text !== null) setInput(createInputState(recall.text));
      return;
    }
  };

  useTerminalInput(handleKey);

  const renderEntry = (entry: TranscriptEntry, index: number, key?: string) => {
    const isLiveReasoning =
      entry.kind === 'reasoning' && state.status === 'streaming' && entry.id === lastTranscriptId;
    const reasoningTime = reasoningTimes.current.get(entry.id);
    const reasoningElapsedMs = reasoningTime
      ? Math.max(0, (isLiveReasoning ? Date.now() : reasoningTime.last) - reasoningTime.start)
      : undefined;
    return (
      <EntryView
        key={key ?? entry.id}
        entry={entry}
        width={layout.contentWidth}
        theme={theme}
        expanded={isExpandedFor(entry)}
        live={isLiveReasoning}
        reasoningElapsedMs={reasoningElapsedMs}
      />
    );
  };

  const overlay = (
    <>
      {state.pendingApproval && (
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
    </>
  );

  const header = (
    <Box paddingX={1}>
      <Header
        version={version}
        model={state.model}
        cwd={state.cwd}
        sessionId={state.sessionId}
        balance={state.balanceCents === null ? 'balance —' : `$${(state.balanceCents / 100).toFixed(2)}`}
        width={layout.contentWidth}
        theme={theme}
      />
    </Box>
  );

  const inputBox = (
    <Box paddingX={1}>
      <InputBox state={input} width={layout.contentWidth} theme={theme} active={active} />
    </Box>
  );

  const statusBar = (
    <Box paddingX={1} flexDirection="column">
      <StatusBar
        state={state}
        startedAt={startedAt}
        theme={theme}
        width={layout.contentWidth}
        ctrlCArmed={ctrlCArmed}
      />
    </Box>
  );

  if (mode === 'inline') {
    const finalized = entries.length > 0 ? entries.slice(0, -1) : [];
    const liveEntry = entries.length > 0 ? entries[entries.length - 1] : undefined;
    return (
      <Box flexDirection="column" width={columns}>
        {header}
        <Static items={finalized}>
          {(entry) => (
            <Box paddingX={1} key={entry.id}>
              {renderEntry(entry, 0)}
            </Box>
          )}
        </Static>
        {liveEntry && <Box paddingX={1}>{renderEntry(liveEntry, 0)}</Box>}
        {overlay}
        {inputBox}
        {statusBar}
      </Box>
    );
  }

  return (
    <Box flexDirection="column" width={columns} height={rows}>
      {header}
      <Box
        flexDirection="column"
        height={layout.viewportHeight}
        overflow="hidden"
        paddingX={1}
      >
        {visible.map((entry) => renderEntry(entry, 0))}
        {entries.length === 0 && (
          <Text dimColor>
            Ask Ordo anything. Type / for commands.
          </Text>
        )}
      </Box>
      {overlay}
      {inputBox}
      {statusBar}
    </Box>
  );
}

