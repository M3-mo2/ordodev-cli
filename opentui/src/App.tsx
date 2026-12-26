import { decodePasteBytes, type KeyEvent, type ScrollBoxRenderable } from '@opentui/core';
import {
  useKeyboard,
  usePaste,
  useRenderer,
  useTerminalDimensions,
} from '@opentui/react';
import { useEffect, useReducer, useRef } from 'react';
import type { ApprovalDecision, ApprovalRequest, TranscriptEntry } from '../../src/core/types.js';
import { VERSION } from '../../src/version.js';
import { displayWidth, splitGraphemes, truncateDisplay } from '../../src/ui/width.js';
import { HOME_VIEW_MAX_WIDTH } from '../../src/ui/layout.js';
import { createTheme } from './theme.js';
import {
  demoReducer,
  createInitialState,
  newId,
  type DemoAction,
  type DemoState,
} from './model.js';
import {
  DEMO_APPROVAL_REQUEST,
  DEMO_SESSIONS,
  FAKE_REPLY_PREFIX,
  RUN_COMMAND_ARGS,
  RUN_COMMAND_RESULT,
  SCRIPT_ASSISTANT,
  SCRIPT_REASONING,
  SCRIPT_USER,
  WRITE_FILE_ARGS,
  WRITE_FILE_RESULT,
  mentionCandidates,
  mentionQuery,
} from './script.js';
import { LaunchView } from './components/LaunchView.js';
import { EntryView } from './components/EntryView.js';
import { InputBar } from './components/InputBar.js';
import { ActivityBar, HintsRow, StatusBar } from './components/Footer.js';
import { CommandPalette } from './components/CommandPalette.js';
import { MentionPopup } from './components/MentionPopup.js';
import { ApprovalPanel } from './components/ApprovalPanel.js';
import { SessionPicker } from './components/SessionPicker.js';


const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const speedFactor = Math.max(
  0.05,
  Number(process.env.ORDODEV_OPENTUI_SPEED ?? '1') || 1,
);
const wait = (ms: number) => sleep(ms / speedFactor);

function actionForKey(key: KeyEvent): DemoAction | null {
  if (key.ctrl && key.name === 'c') return { type: 'quit' };
  if (key.ctrl && key.name === 'p') return { type: 'palette-toggle' };
  if (key.name === 'escape') return { type: 'escape' };
  if (key.name === 'return' || key.name === 'enter') {
    if (key.shift) return { type: 'newline' };
    return { type: 'enter' };
  }
  if (key.name === 'linefeed') return { type: 'newline' };
  if (key.name === 'backspace') return { type: 'backspace' };
  if (key.name === 'tab') return { type: 'tab' };
  if (key.name === 'up') return { type: 'up' };
  if (key.name === 'down') return { type: 'down' };
  if (key.name === 'pageup') return { type: 'pageup' };
  if (key.name === 'pagedown') return { type: 'pagedown' };
  if (key.name === 'home') return { type: 'home' };
  if (key.name === 'end') return { type: 'end' };
  if (
    !key.ctrl &&
    !key.meta &&
    typeof key.sequence === 'string' &&
    key.sequence !== '' &&
    !/[\x00-\x1f\x7f]/.test(key.sequence)
  ) {
    return { type: 'char', char: key.sequence };
  }
  return null;
}

export function App() {
  const renderer = useRenderer();
  const theme = createTheme();
  const { width, height } = useTerminalDimensions();
  const [state, dispatch] = useReducer(demoReducer, undefined, createInitialState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const scrollRef = useRef<ScrollBoxRenderable | null>(null);
  const approvalResolverRef = useRef<((decision: ApprovalDecision) => void) | null>(null);
  const startedScriptRef = useRef(false);
  const startedReplyRef = useRef<string | null>(null);

  useKeyboard((key) => {
    const action = actionForKey(key);
    if (action) dispatch(action);
  });

  usePaste((event) => {
    const text = decodePasteBytes(event.bytes).replace(/\r\n?/g, '\n');
    if (text !== '') dispatch({ type: 'char', char: text });
  });

  const animating =
    state.agent.status === 'streaming' ||
    state.agent.status === 'awaiting_approval' ||
    state.liveEntryId !== null ||
    state.agent.transcript.some(
      (entry) =>
        entry.tool?.status === 'running' ||
        entry.tool?.status === 'awaiting_approval',
    );
  useEffect(() => {
    if (!animating) return;
    const timer = setInterval(() => dispatch({ type: 'tick' }), 100);
    if (typeof timer.unref === 'function') timer.unref();
    return () => clearInterval(timer);
  }, [animating]);

  useEffect(() => {
    if (state.quitSeq <= 0) return;
    if (!renderer.isDestroyed) {
      renderer.setTerminalTitle('');
      renderer.destroy();
    }
  }, [state.quitSeq, renderer]);

  useEffect(() => {
    const command = state.scrollCommand;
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
  }, [state.scrollCommand, height]);

  useEffect(() => {
    const decision = state.approvalDecision;
    if (!decision) return;
    const resolver = approvalResolverRef.current;
    if (resolver) {
      if (!decision.manual || decision.manual) {
        approvalResolverRef.current = null;
        resolver(decision.decision);
      }
      return;
    }
    if (decision.manual) {
      dispatch({
        type: 'append-notice',
        text: `Approval decision: ${decision.decision} (demo)`,
      });
    }
  }, [state.approvalDecision]);

  const streamText = async (
    id: string,
    fullText: string,
    options: { chunk: number; delay: number },
  ) => {
    const graphemes = splitGraphemes(fullText);
    let acc = '';
    for (let index = 0; index < graphemes.length; index += options.chunk) {
      if (renderer.isDestroyed) return;
      acc += graphemes.slice(index, index + options.chunk).join('');
      dispatch({ type: 'update-entry', id, patch: { text: acc } });
      await wait(options.delay);
    }
    if (!renderer.isDestroyed) {
      dispatch({ type: 'update-entry', id, patch: { text: fullText } });
    }
  };

  const waitForApproval = (
    request: ApprovalRequest,
    autoMs: number,
  ): Promise<ApprovalDecision> =>
    new Promise<ApprovalDecision>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (decision: ApprovalDecision, viaTimer: boolean) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        if (viaTimer) {
          dispatch({ type: 'approval-decide', decision });
        }
        approvalResolverRef.current = null;
        resolve(decision);
      };
      approvalResolverRef.current = (decision) => finish(decision, false);
      dispatch({ type: 'open-approval', request, manual: false });
      timer = setTimeout(() => finish('once', true), autoMs / speedFactor);
    });

  useEffect(() => {
    if (startedScriptRef.current) return;
    if (process.env.ORDODEV_OPENTUI_AUTOSTART === '0') return;
    startedScriptRef.current = true;
    let disposed = false;
    const run = async () => {
      await wait(700);
      if (disposed || renderer.isDestroyed) return;
      const now = Date.now();
      const userId = newId('u');
      dispatch({
        type: 'append-entry',
        entry: { id: userId, kind: 'user', text: SCRIPT_USER },
      });
      dispatch({
        type: 'set-status',
        status: 'streaming',
        startedAt: now,
        liveStartedAt: now,
      });
      const reasoningId = newId('r');
      dispatch({
        type: 'append-entry',
        entry: { id: reasoningId, kind: 'reasoning', text: '' },
      });
      dispatch({
        type: 'set-status',
        status: 'streaming',
        liveEntryId: reasoningId,
        liveStartedAt: now,
      });
      await streamText(reasoningId, SCRIPT_REASONING, { chunk: 2, delay: 16 });
      if (disposed || renderer.isDestroyed) return;

      const writeId = newId('t');
      dispatch({
        type: 'append-entry',
        entry: {
          id: writeId,
          kind: 'tool',
          text: '',
          tool: {
            name: 'write_file',
            arguments: WRITE_FILE_ARGS,
            status: 'running',
          },
        },
      });
      dispatch({
        type: 'set-status',
        status: 'streaming',
        liveEntryId: writeId,
        liveStartedAt: Date.now(),
      });
      dispatch({
        type: 'usage',
        patch: {
          promptTokens: 420,
          completionTokens: 48,
          lastPromptTokens: 420,
          lastCompletionTokens: 48,
        },
      });
      await wait(380);
      dispatch({
        type: 'update-tool',
        id: writeId,
        status: 'done',
        result: WRITE_FILE_RESULT,
      });
      await wait(160);

      const runId = newId('t');
      dispatch({
        type: 'append-entry',
        entry: {
          id: runId,
          kind: 'tool',
          text: '',
          tool: {
            name: 'run_command',
            arguments: RUN_COMMAND_ARGS,
            status: 'awaiting_approval',
          },
        },
      });
      dispatch({
        type: 'set-status',
        status: 'awaiting_approval',
        liveEntryId: runId,
        liveStartedAt: Date.now(),
      });
      const decision = await waitForApproval(DEMO_APPROVAL_REQUEST, 900);
      if (disposed || renderer.isDestroyed) return;
      if (decision === 'deny') {
        dispatch({
          type: 'update-tool',
          id: runId,
          status: 'denied',
          result: 'ok: denied by user (demo)',
        });
        dispatch({ type: 'append-notice', text: 'Command denied (demo).' });
      } else {
        dispatch({
          type: 'update-tool',
          id: runId,
          status: 'running',
        });
        dispatch({
          type: 'set-status',
          status: 'streaming',
          liveEntryId: runId,
          liveStartedAt: Date.now(),
        });
        await wait(360);
        dispatch({
          type: 'update-tool',
          id: runId,
          status: 'done',
          result: RUN_COMMAND_RESULT,
        });
      }
      await wait(140);

      const assistantId = newId('a');
      dispatch({
        type: 'append-entry',
        entry: { id: assistantId, kind: 'assistant', text: '' },
      });
      dispatch({
        type: 'set-status',
        status: 'streaming',
        liveEntryId: assistantId,
        liveStartedAt: Date.now(),
      });
      await streamText(assistantId, SCRIPT_ASSISTANT, { chunk: 3, delay: 12 });
      if (disposed || renderer.isDestroyed) return;
      dispatch({
        type: 'set-status',
        status: 'idle',
        liveEntryId: null,
        liveStartedAt: null,
        startedAt: null,
      });
      dispatch({
        type: 'usage',
        patch: {
          promptTokens: 1200,
          completionTokens: 86,
          lastPromptTokens: 1200,
          lastCompletionTokens: 86,
          balanceCredits: 18.5,
        },
      });
      dispatch({
        type: 'append-notice',
        text: 'Demo complete · fake streaming · type a message, / for commands, @ for files',
      });
    };
    void run();
    return () => {
      disposed = true;
    };
  }, [renderer]);

  useEffect(() => {
    const pending = state.pendingReply;
    if (!pending) return;
    if (startedReplyRef.current === pending.id) return;
    startedReplyRef.current = pending.id;
    dispatch({ type: 'clear-pending-reply' });
    void (async () => {
      const assistantId = newId('a');
      dispatch({
        type: 'append-entry',
        entry: { id: assistantId, kind: 'assistant', text: '' },
      });
      dispatch({
        type: 'set-status',
        status: 'streaming',
        liveEntryId: assistantId,
        liveStartedAt: Date.now(),
      });
      const reply = [
        FAKE_REPLY_PREFIX,
        '',
        `> ${truncateDisplay(pending.prompt.replace(/\s+/g, ' '), 110, '…')}`,
        '',
        'جرب /sessions أو /approval أو /errors، أو اكتب @ لإظهار قائمة الملفات.',
      ].join('\n');
      await streamText(assistantId, reply, { chunk: 2, delay: 14 });
      if (renderer.isDestroyed) return;
      dispatch({
        type: 'set-status',
        status: 'idle',
        liveEntryId: null,
        liveStartedAt: null,
        startedAt: null,
      });
      dispatch({
        type: 'usage',
        patch: {
          promptTokens: stateRef.current.agent.promptTokens + 120,
          lastPromptTokens: stateRef.current.agent.lastPromptTokens + 120,
          lastCompletionTokens: 24,
          completionTokens: stateRef.current.agent.completionTokens + 24,
        },
      });
    })();
  }, [state.pendingReply, renderer]);

  const homeWidth = Math.min(Math.max(20, width), HOME_VIEW_MAX_WIDTH);
  const contentWidth = Math.max(8, width - 2);
  const hasTranscript = state.agent.transcript.length > 0;
  const overlayWidth = hasTranscript ? Math.max(20, width - 2) : homeWidth;
  const now = Date.now();

  const mentionText = mentionQuery(state.draft);
  const mentionOpen =
    !state.approval &&
    !state.sessionsOpen &&
    !state.paletteOpen &&
    mentionText !== null &&
    !state.mentionDismissed;
  const candidates = mentionText !== null ? mentionCandidates(mentionText) : [];

  let overlay: React.ReactNode = null;
  let overlayRows = 0;
  if (state.approval) {
    overlayRows = 11 + 1;
    overlay = (
      <ApprovalPanel
        request={state.approval.request}
        selectedIndex={state.approval.selected}
        width={overlayWidth}
        theme={theme}
      />
    );
  } else if (state.sessionsOpen) {
    overlayRows = Math.min(Math.max(1, DEMO_SESSIONS.length), 8) + 4 + 1;
    overlay = (
      <SessionPicker
        sessions={DEMO_SESSIONS}
        selectedIndex={state.sessionsIndex}
        width={overlayWidth}
        theme={theme}
      />
    );
  } else if (state.paletteOpen) {
    overlayRows = 8 + 2 + 1;
    overlay = (
      <CommandPalette
        query={state.draft.startsWith('/') ? state.draft : ''}
        selectedIndex={state.paletteIndex}
        width={overlayWidth}
        theme={theme}
      />
    );
  } else if (mentionOpen) {
    overlayRows = Math.min(Math.max(1, candidates.length), 8) + 2 + 1;
    overlay = (
      <MentionPopup
        candidates={candidates}
        selectedIndex={state.mentionIndex}
        width={overlayWidth}
        theme={theme}
        query={mentionText ?? ''}
      />
    );
  }

  if (!hasTranscript) {
    const inputRows = homeWidth >= 40 ? 3 : 1;
    const footerChromeRows = 2 + (overlay ? overlayRows + 1 : 0);
    const heroHeight = Math.max(1, height - footerChromeRows);
    const launchAvailableHeight = Math.max(1, heroHeight - inputRows);
    return (
      <box flexDirection="column" width="100%" height="100%">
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
              version={VERSION}
              agent={state.agent}
              env={process.env}
            />
            <box width="100%" alignItems="center">
              <InputBar width={homeWidth} theme={theme} draft={state.draft} />
            </box>
          </box>
        </box>
        <box width="100%" flexDirection="column" flexShrink={0}>
          {overlay ? (
            <box width="100%" alignItems="center" marginBottom={1}>
              {overlay}
            </box>
          ) : null}
          <StatusBar width={width} theme={theme} agent={state.agent} />
          <HintsRow
            width={width}
            theme={theme}
            agent={state.agent}
            hasDraft={state.draft.length > 0}
          />
        </box>
      </box>
    );
  }

  return (
    <box flexDirection="column" width="100%" height="100%">
      <box
        flexGrow={1}
        flexShrink={1}
        flexBasis={0}
        width="100%"
        minHeight={0}
        overflow="hidden"
      >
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
          <box
            flexDirection="column"
            width="100%"
            paddingX={1}
            paddingY={1}
            gap={2}
          >
            {state.agent.transcript.map((entry) => {
              const live = entry.id === state.liveEntryId;
              const toolLive =
                entry.tool?.status === 'running' || entry.tool?.status === 'awaiting_approval';
              const reasoningElapsedMs =
                entry.kind === 'reasoning' && live
                  ? Math.max(0, now - (state.liveStartedAt ?? state.startedAt ?? now))
                  : undefined;
              return (
                <EntryView
                  key={entry.id}
                  entry={entry}
                  theme={theme}
                  width={contentWidth}
                  live={live || toolLive}
                  tick={state.tick}
                  reasoningElapsedMs={reasoningElapsedMs}
                  terminalRows={height}
                />
              );
            })}
          </box>
        </scrollbox>
      </box>
      <box width="100%" flexDirection="column" flexShrink={0}>
        {overlay ? (
          <box width="100%" paddingX={1} marginBottom={1}>
            {overlay}
          </box>
        ) : null}
        <ActivityBar
          width={width}
          theme={theme}
          agent={state.agent}
          startedAt={state.startedAt}
          now={now}
          tick={state.tick}
        />
        <InputBar width={width} theme={theme} draft={state.draft} />
        <StatusBar width={width} theme={theme} agent={state.agent} />
        <HintsRow
          width={width}
          theme={theme}
          agent={state.agent}
          hasDraft={state.draft.length > 0}
        />
      </box>
    </box>
  );
}
