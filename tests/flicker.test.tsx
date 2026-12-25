import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { AgentController, AgentState, SessionSummary, TranscriptEntry } from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { App } from '../src/ui/app.js';
import { resolveTheme } from '../src/ui/theme.js';
import { ReflowCache, FramePainter, buildFullscreenFrame, resolveFrameIntervalMs } from '../src/ui/fullscreen.js';
import { createInputState, insertText } from '../src/ui/inputModel.js';
import { createQueue } from '../src/ui/queue.js';
import { createTranscriptState } from '../src/ui/transcript.js';
import { OrdoAgentController } from '../src/engine/agentController.js';
import type { SessionStore } from '../src/core/interfaces.js';
import { FakeClock, ScriptedApiClient, fakeToolExecutor } from './helpers/fakes.js';
import { TerminalModel } from './helpers/terminalModel.js';

const plain = resolveTheme({ NO_COLOR: '1' }, false);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');

class Disp implements CommandDispatcher {
  async dispatch(_invocation: SlashInvocation): Promise<CommandResult> {
    return { lines: [] };
  }
}

function baseState(overrides: Partial<AgentState> = {}): AgentState {
  return {
    status: 'idle',
    sessionId: 'sess-flicker',
    cwd: '/work/project',
    model: 'mock-model',
    balanceCredits: 12,
    costCredits: 0,
    promptTokens: 0,
    completionTokens: 0,
    lastPromptTokens: 0,
    lastCompletionTokens: 0,
    contextWindow: null,
    transcript: [],
    pendingApproval: null,
    error: null,
    ...overrides,
  };
}

class StreamingController implements AgentController {
  state: AgentState = baseState();
  listeners = new Set<(state: AgentState) => void>();
  submitted: string[] = [];
  async submit(text: string): Promise<void> {
    this.submitted.push(text);
  }
  steer(): boolean {
    return false;
  }
  approve(): void {}
  interrupt(): void {}
  async newSession(): Promise<void> {}
  quit(): void {}
  getState(): AgentState {
    return this.state;
  }
  subscribe(listener: (state: AgentState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  setState(patch: Partial<AgentState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }
}

class ReplayController extends StreamingController {
  multiSession = true as const;
  async listSessions(): Promise<SessionSummary[]> {
    return [];
  }
  subscribeSessions(): () => void {
    return () => undefined;
  }
  async attachSession(sessionId: string): Promise<void> {
    this.setState(
      baseState({
        sessionId,
        transcript: [
          { id: 'replay-user', kind: 'user', text: 'REPLAY_USER_MARK' },
          { id: 'replay-assistant', kind: 'assistant', text: 'replay reply' },
        ],
      }),
    );
  }
}

afterEach(() => cleanup());

function renderSticky(controller: AgentController) {
  return render(
    <App
      controller={controller}
      dispatcher={new Disp()}
      version="0.12.1"
      theme={plain}
      mode="inline"
      sticky
      size={{ columns: 80, rows: 24 }}
      animateBanner={false}
      history={createMemoryHistoryStore()}
    />,
  );
}

function feedInto(model: TerminalModel, frames: readonly string[], from: number): number {
  for (let index = from; index < frames.length; index += 1) model.write(frames[index]!);
  return frames.length;
}

function lastIndexWhere(values: readonly string[], predicate: (value: string) => boolean): number {
  for (let index = values.length - 1; index >= 0; index -= 1) {
    if (predicate(values[index]!)) return index;
  }
  return -1;
}

const STREAM_CHUNKS = [
  'Intro paragraph with **bold** and `inline code`.\n',
  '```ts\nconst value = 1;\nfunction demo() { return value + 1; }\n```\n',
  '| Name | Value |\n| --- | ---: |\n| alpha | 12 |\n| beta | 34 |\n\n',
  'مرحبا بالعالم هذا نص عربي طويل لاختبار ثبات الارتفاع أثناء البث المستمر\n\n',
  'More prose that wraps around the terminal width so the live tail reflows constantly.\n',
];

describe('inline sticky streaming geometry (flicker/jitter)', () => {
  it('keeps 60 streaming deltas in a fixed live region with no clears, cursor jumps, duplicates or geometry shifts', async () => {
    const controller = new StreamingController();
    const view = renderSticky(controller);
    await wait(90);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let fed = feedInto(model, view.frames, 0);
    expect(model.scrollRegionHistory.length).toBeGreaterThan(0);

    const base = baseState();
    const userEntry: TranscriptEntry = { id: 'u1', kind: 'user', text: 'USER_MARK question' };
    const toolEntry: TranscriptEntry = {
      id: 't1',
      kind: 'tool',
      text: 'write_file',
      tool: {
        name: 'write_file',
        arguments: { path: 'TOOL_MARK.txt', content: 'x' },
        status: 'running',
      },
    };
    controller.setState({
      status: 'streaming',
      transcript: [userEntry, toolEntry],
    });
    await wait(70);
    fed = feedInto(model, view.frames, fed);

    let assistantText = 'ASSISTANT_START_MARK\n';
    controller.setState({
      status: 'streaming',
      transcript: [userEntry, toolEntry, { id: 'a1', kind: 'assistant', text: assistantText }],
    });
    await wait(70);
    fed = feedInto(model, view.frames, fed);

    const streamStartFrames = view.frames.length;
    const regionBottom = model.regionBottom;
    const regionHistoryLength = model.scrollRegionHistory.length;
    const footerTop = Array.from({ length: model.rows }, (_, row) => model.row(row)).findIndex((row) =>
      row.includes('What can I do for you'),
    );
    const statusHintRow = lastIndexWhere(
      Array.from({ length: model.rows }, (_, row) => model.row(row)),
      (row) => row.includes('esc to interrupt'),
    );
    expect(footerTop).toBeGreaterThanOrEqual(0);
    expect(statusHintRow).toBeGreaterThan(footerTop);

    const snapshots: Array<{ regionBottom: number; footerTop: number; statusHintRow: number; scrollback: number }> = [];
    const bytesPerFrame: number[] = [];
    const writesDuringStream: string[] = [];

    for (let index = 0; index < 60; index += 1) {
      const chunk = STREAM_CHUNKS[index % STREAM_CHUNKS.length]!;
      assistantText += `delta-${index} ${chunk}`;
      const before = view.frames.length;
      controller.setState({
        status: 'streaming',
        transcript: [userEntry, toolEntry, { id: 'a1', kind: 'assistant', text: assistantText }],
      });
      await wait(50);
      const writes = view.frames.slice(before).filter((write) => write.length > 0);
      writesDuringStream.push(...writes);
      for (const write of writes) bytesPerFrame.push(write.length);
      fed = feedInto(model, view.frames, fed);
      const rows = Array.from({ length: model.rows }, (_, row) => model.row(row));
      snapshots.push({
        regionBottom: model.regionBottom,
        footerTop: rows.findIndex((row) => row.includes('What can I do for you')),
        statusHintRow: lastIndexWhere(rows, (row) => row.includes('esc to interrupt')),
        scrollback: model.scrollback.length,
      });
    }

    // Finish the stream: live tail is committed to scrollback once and geometry stays fixed.
    controller.setState({
      status: 'idle',
      transcript: [userEntry, toolEntry, { id: 'a1', kind: 'assistant', text: `${assistantText}\nFINAL_UNIQUE_MARK` }],
    });
    await wait(90);
    fed = feedInto(model, view.frames, fed);
    const finalRows = Array.from({ length: model.rows }, (_, row) => model.row(row));

    const streamRaw = writesDuringStream.join('');
    expect(streamRaw).not.toContain('\x1b[2J');
    expect(streamRaw).not.toContain('\x1b[3J');
    expect(streamRaw).not.toMatch(/\x1b\[\d+;\d+H/); // no absolute cursor jumps into scrollback
    expect(streamRaw).not.toMatch(/\x1b\[\d+;\d+r/); // scroll region geometry unchanged during stream
    expect(streamRaw).not.toContain('\x1b[r');
    expect(streamRaw).toContain('\x1b[1B'); // relative in-place updates only

    // Geometry is identical across every streamed frame and after settle;
    // completed rows commit to scrollback incrementally (monotonic, never repeated).
    for (const snapshot of snapshots) {
      expect(snapshot.regionBottom).toBe(regionBottom);
      expect(snapshot.footerTop).toBe(footerTop);
      expect(snapshot.statusHintRow).toBe(statusHintRow);
      expect(snapshot.scrollback).toBeGreaterThanOrEqual(snapshots[0]!.scrollback);
    }
    const finalScrollback = model.scrollback;
    expect(finalScrollback.length).toBeGreaterThanOrEqual(snapshots[0]!.scrollback);
    expect(model.regionBottom).toBe(regionBottom);
    expect(model.scrollRegionHistory.length).toBe(regionHistoryLength);
    expect(finalRows.findIndex((row) => row.includes('What can I do for you'))).toBe(footerTop);
    expect(finalRows.findIndex((row) => row.includes('? for shortcuts'))).toBeGreaterThan(footerTop);

    // Writes are bounded: at most one write per streamed frame tick plus clock ticks, small frames.
    const maxPerFrame = 60 + 30;
    expect(writesDuringStream.length).toBeLessThanOrEqual(maxPerFrame);
    expect(Math.max(...bytesPerFrame)).toBeLessThan(4096);

    // Every committed line is printed exactly once in scrollback/screen.
    const all = stripAnsi(model.allText());
    expect(all.split('USER_MARK').length - 1).toBe(1);
    expect(all.split('TOOL_MARK.txt').length - 1).toBe(1);
    expect(all.split('ASSISTANT_START_MARK').length - 1).toBe(1);
    expect(all.split('FINAL_UNIQUE_MARK').length - 1).toBe(1);
    expect(all).toContain('مرحبا بالعالم');
    expect(all.split('delta-59').length - 1).toBe(1);
    view.unmount();
  });

  it('full-screen renderer shares the hardened frame invariants (no clears, stable footer, bounded diff frames)', () => {
    const cache = new ReflowCache(plain);
    const writes: string[] = [];
    const painter = new FramePainter((data) => writes.push(data), plain, { syncUpdates: true });
    const user: TranscriptEntry = { id: 'u1', kind: 'user', text: 'fullscreen question' };
    const tool: TranscriptEntry = {
      id: 't1',
      kind: 'tool',
      text: 'read_file',
      tool: { name: 'read_file', arguments: { path: 'a.txt' }, status: 'running' },
    };
    let assistant = 'fullscreen start\n';
    const baseInput = {
      size: { columns: 80, rows: 24 },
      version: '0.12.1',
      theme: plain,
      input: createInputState(),
      queue: createQueue(),
      transcriptState: createTranscriptState(),
      expanded: false,
      expandedPastes: false,
      overlay: {
        pendingApproval: null,
        approvalSelection: 0,
        picker: null,
        confirmLogout: false,
        paletteOpen: false,
        paletteSelection: 0,
        mentionCandidates: [],
        mentionSelection: 0,
        mentionQuery: null,
      },
      startedAt: 1000,
      clockTick: 0,
      ctrlCArmed: false,
      cache,
    };
    const footerGeometry: number[] = [];
    for (let index = 0; index < 20; index += 1) {
      assistant += `fs-delta-${index} ${STREAM_CHUNKS[index % STREAM_CHUNKS.length]}`;
      const entries: TranscriptEntry[] = [user, tool, { id: 'a1', kind: 'assistant', text: assistant }];
      const frame = buildFullscreenFrame({
        ...baseInput,
        state: baseState({ status: 'streaming' }),
        entries,
        liveFromIndex: 2,
        clockTick: Math.floor(index / 5),
        now: 1000 + index * 50,
      });
      expect(frame.lines).toHaveLength(24);
      footerGeometry.push(
        frame.lines.findIndex((line) => line.segments.map((seg) => seg.text).join('').includes('What can I do for you')),
      );
      painter.paint(frame.lines, frame.width, frame.height);
    }
    const geometryAfter = new Set(footerGeometry.filter((value) => value >= 0));
    expect(geometryAfter.size).toBe(1);
    const raw = writes.join('');
    expect(raw).not.toContain('\x1b[2J');
    expect(raw).not.toContain('\x1b[3J');
    expect(writes.length).toBeLessThanOrEqual(20 + 5);
    expect(Math.max(...writes.map((write) => write.length))).toBeLessThan(12000);
    expect(resolveFrameIntervalMs({})).toBeGreaterThan(0);
    expect(stripAnsi(raw)).toContain('fs-delta-19');
  });
});

describe('user message dedupe (exactly once)', () => {
  function makeStore(): SessionStore {
    return {
      save: async () => {},
      load: async () => null,
      list: async () => [],
      delete: async () => {},
    };
  }

  it('send -> streaming -> finalize shows one local user entry in state and frame, and replay keeps one', async () => {
    const api = new ScriptedApiClient();
    const controller = new OrdoAgentController({
      api,
      tools: fakeToolExecutor(),
      sessions: makeStore(),
      clock: new FakeClock(),
      cwd: '/work',
      approvalMode: 'noninteractive',
      yolo: true,
      generateId: () => 'sess-dup',
    });
    // Gate streaming so we can inspect the mid-stream frame state deterministically.
    let emitDelta: (() => void) | null = null;
    api.chat = async (request, handlers, signal) => {
      api.chatRequests.push(request);
      handlers.onEvent({ type: 'started', session_id: request.session_id, model: 'mock-model' });
      await new Promise<void>((resolve) => {
        emitDelta = () => {
          handlers.onEvent({ type: 'delta', text: 'reply body' });
          handlers.onEvent({ type: 'usage', prompt_tokens: 1, completion_tokens: 1 });
          handlers.onEvent({ type: 'done', finish_reason: 'stop' });
          resolve();
        };
      });
      void signal;
    };
    const view = renderSticky(controller);
    await wait(90);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let fed = feedInto(model, view.frames, 0);
    view.stdin.write('DUP_USER_MARK');
    await wait(40);
    view.stdin.write('\r');
    await wait(80);
    fed = feedInto(model, view.frames, fed);
    expect(controller.getState().transcript.filter((entry) => entry.kind === 'user')).toHaveLength(1);
    expect(stripAnsi(model.allText()).split('DUP_USER_MARK').length - 1).toBe(1);

    (emitDelta as (() => void) | null)?.();
    await wait(120);
    fed = feedInto(model, view.frames, fed);
    expect(controller.getState().status).toBe('idle');
    expect(controller.getState().transcript.filter((entry) => entry.kind === 'user')).toHaveLength(1);
    expect(controller.getState().transcript.filter((entry) => entry.kind === 'assistant')).toHaveLength(1);
    const finalAll = stripAnsi(model.allText());
    expect(finalAll.split('DUP_USER_MARK').length - 1).toBe(1);
    expect(finalAll.split('reply body').length - 1).toBe(1);
    view.unmount();
  });

  it('attach/replay adds each replayed user entry exactly once', async () => {
    const controller = new ReplayController();
    const view = renderSticky(controller);
    await wait(90);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let fed = feedInto(model, view.frames, 0);
    await controller.attachSession('sess-replayed');
    await wait(120);
    fed = feedInto(model, view.frames, fed);
    const all = stripAnsi(model.allText());
    expect(all.split('REPLAY_USER_MARK').length - 1).toBe(1);
    expect(controller.getState().transcript.filter((entry) => entry.kind === 'user')).toHaveLength(1);
    view.unmount();
  });

  it('dedupes duplicate transcript ids at the reducer/frame boundary', async () => {
    const controller = new StreamingController();
    const user: TranscriptEntry = { id: 'same-id', kind: 'user', text: 'DEDUPE_MARK' };
    controller.setState({
      transcript: [user, { id: 'same-id', kind: 'user', text: 'DEDUPE_MARK' }],
    });
    const view = renderSticky(controller);
    await wait(100);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    feedInto(model, view.frames, 0);
    expect(stripAnsi(model.allText()).split('DEDUPE_MARK').length - 1).toBe(1);
    view.unmount();
  });
});
