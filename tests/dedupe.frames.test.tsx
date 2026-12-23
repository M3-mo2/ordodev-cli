import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { SessionRecord, TranscriptEntry } from '../src/core/types.js';
import type { SessionStore } from '../src/core/interfaces.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { OrdoAgentController } from '../src/engine/agentController.js';
import { DaemonClient, InProcessDaemonClient, DaemonSessionController } from '../src/daemon/client.js';
import { DaemonServer } from '../src/daemon/server.js';
import { App } from '../src/ui/app.js';
import { resolveTheme } from '../src/ui/theme.js';
import { FakeClock, fakeToolExecutor } from './helpers/fakes.js';
import {
  ControllableApi,
  Deferred,
  createDaemonHarness,
  streamingBehavior,
  waitFor,
  type DaemonHarness,
} from './helpers/daemonHarness.js';
import { TerminalModel } from './helpers/terminalModel.js';

const plain = resolveTheme({ NO_COLOR: '1' }, false);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');

class Disp implements CommandDispatcher {
  async dispatch(_invocation: SlashInvocation): Promise<CommandResult> {
    return { lines: [] };
  }
}

function memoryStore(): SessionStore & { last: SessionRecord | null } {
  const store: SessionStore & { last: SessionRecord | null } = {
    last: null,
    async save(record) {
      store.last = JSON.parse(JSON.stringify(record)) as SessionRecord;
    },
    async load(id) {
      return store.last && store.last.id === id ? (JSON.parse(JSON.stringify(store.last)) as SessionRecord) : null;
    },
    async list() {
      return store.last
        ? [
            {
              id: store.last.id,
              title: store.last.title,
              updatedAt: store.last.updatedAt,
              messageCount: store.last.messages.length,
            },
          ]
        : [];
    },
    async delete() {
      store.last = null;
    },
  };
  return store;
}

function renderSticky(controller: Parameters<typeof App>[0]['controller']) {
  return render(
    <App
      controller={controller}
      dispatcher={new Disp()}
      version="0.12.3"
      theme={plain}
      mode="inline"
      sticky
      size={{ columns: 80, rows: 24 }}
      animateBanner={false}
      history={createMemoryHistoryStore()}
    />,
  );
}

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function feed(view: { frames: readonly string[] }, model: TerminalModel, from: number): number {
  for (let index = from; index < view.frames.length; index += 1) {
    model.write(view.frames[index]!);
  }
  return view.frames.length;
}

function feedChecked(
  view: { frames: readonly string[] },
  model: TerminalModel,
  from: number,
  needle: string,
  accept: (count: number) => boolean,
  label: string,
): number {
  let next = from;
  for (let index = from; index < view.frames.length; index += 1) {
    const frame = view.frames[index]!;
    model.write(frame);
    const count = occurrences(stripAnsi(model.allText()), needle);
    if (!accept(count)) {
      throw new Error(`${label}: frame ${index} rendered ${count} copies of ${needle}; raw=${JSON.stringify(frame.slice(0,200))}; screenTail=${JSON.stringify(stripAnsi(model.allText()).split('\n').slice(-8))}`);
    }
    next = index + 1;
  }
  return next;
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  cleanup();
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

describe('frame-level transcript dedupe (exactly once)', () => {
  it('local inline sticky: one user row in every frame from submit through streaming to finalize', async () => {
    const api = new ControllableApi();
    const gate = new Deferred();
    api.enqueue('HY_MARKER', streamingBehavior(['reply-1 ', 'reply-2'], { gate: gate.promise, splitAt: 1 }));
    const controller = new OrdoAgentController({
      api,
      tools: fakeToolExecutor(),
      sessions: memoryStore(),
      clock: new FakeClock(),
      cwd: '/work',
      approvalMode: 'noninteractive',
      yolo: true,
      generateId: () => 'sess-local-frame',
    });
    const view = renderSticky(controller);
    await wait(80);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let fed = feed(view, model, 0);

    view.stdin.write('HY_MARKER');
    await wait(40);
    fed = feed(view, model, fed);
    const beforeEnter = view.frames.length;
    fed = beforeEnter;
    view.stdin.write('\r');
    await wait(80);
    fed = feedChecked(view, model, fed, '› HY_MARKER', (count) => count === 1, 'after submit');

    await waitFor(() => controller.getState().transcript.some((entry) => entry.text.includes('reply-1')));
    fed = feedChecked(view, model, fed, '› HY_MARKER', (count) => count === 1, 'while streaming');

    gate.resolve();
    await waitFor(() => controller.getState().status === 'idle');
    await wait(120);
    fed = feedChecked(view, model, fed, '› HY_MARKER', (count) => count === 1, 'after finalize');
    expect(controller.getState().transcript.filter((entry) => entry.kind === 'user')).toHaveLength(1);
    expect(occurrences(stripAnsi(model.allText()), '› HY_MARKER')).toBe(1);
    expect(occurrences(stripAnsi(model.allText()), 'reply-1')).toBe(1);
    expect(occurrences(stripAnsi(model.allText()), 'reply-2')).toBe(1);
    view.unmount();
  });

  it('local inline sticky: steered and queued user messages render exactly once', async () => {
    const api = new ControllableApi();
    const firstGate = new Deferred();
    const holdGate = new Deferred();
    api.enqueue('FIRST_MARK', streamingBehavior(['first-1 ', 'first-2'], { gate: firstGate.promise, splitAt: 1 }));
    api.enqueue('STEER_MARK', streamingBehavior(['steered reply']));
    api.enqueue('HOLD_MARK', streamingBehavior(['hold-1 ', 'hold-2'], { gate: holdGate.promise, splitAt: 0 }));
    api.enqueue('QUEUE_MARK', streamingBehavior(['queued reply']));
    const controller = new OrdoAgentController({
      api,
      tools: fakeToolExecutor(),
      sessions: memoryStore(),
      clock: new FakeClock(),
      cwd: '/work',
      approvalMode: 'noninteractive',
      yolo: true,
      generateId: () => 'sess-local-steer',
    });
    const view = renderSticky(controller);
    await wait(80);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let fed = feed(view, model, 0);

    view.stdin.write('FIRST_MARK');
    await wait(30);
    fed = feed(view, model, fed);
    view.stdin.write('\r');
    await wait(60);
    await waitFor(() => controller.getState().transcript.some((entry) => entry.text.includes('first-1')));
    fed = feedChecked(view, model, fed, '› FIRST_MARK', (count) => count === 1, 'first submit');

    view.stdin.write('STEER_MARK');
    await wait(30);
    fed = feed(view, model, fed);
    view.stdin.write('\r');
    await wait(80);
    fed = feedChecked(view, model, fed, '› STEER_MARK', (count) => count === 1, 'steer submit');
    await waitFor(() =>
      controller.getState().status === 'idle' &&
      controller.getState().transcript.some((entry) => entry.text.includes('steered reply')),
    );
    fed = feedChecked(view, model, fed, '› STEER_MARK', (count) => count === 1, 'steer finalize');

    view.stdin.write('HOLD_MARK');
    await wait(30);
    fed = feed(view, model, fed);
    view.stdin.write('\r');
    await wait(80);
    await waitFor(() => controller.getState().status === 'streaming');
    fed = feedChecked(view, model, fed, '› HOLD_MARK', (count) => count === 1, 'hold submit');

    view.stdin.write('QUEUE_MARK');
    await wait(30);
    fed = feed(view, model, fed);
    view.stdin.write('\t');
    await wait(150);
    for (let index = fed; index < view.frames.length; index += 1) {
      model.write(view.frames[index]!);
      expect(occurrences(stripAnsi(model.allText()), '› QUEUE_MARK')).toBeLessThanOrEqual(1);
    }
    fed = view.frames.length;
    expect(occurrences(stripAnsi(model.allText()), '› QUEUE_MARK')).toBe(0);
    expect(stripAnsi(model.allText())).toContain('QUEUE_MARK');

    holdGate.resolve();
    await waitFor(() =>
      controller.getState().transcript.some((entry) => entry.text.includes('queued reply')) &&
      controller.getState().status === 'idle',
    );
    await wait(100);
    for (let index = fed; index < view.frames.length; index += 1) {
      model.write(view.frames[index]!);
      expect(occurrences(stripAnsi(model.allText()), '› QUEUE_MARK')).toBeLessThanOrEqual(1);
    }
    const finalText = stripAnsi(model.allText());
    expect(occurrences(finalText, '› STEER_MARK')).toBe(1);
    expect(occurrences(finalText, '› HOLD_MARK')).toBe(1);
    expect(occurrences(finalText, '› QUEUE_MARK')).toBe(1);
    expect(controller.getState().transcript.filter((entry) => entry.kind === 'user')).toHaveLength(4);
    firstGate.resolve();
    view.unmount();
  });

  it('daemon path: one user row in every frame through streaming, finalize, and attach/replay', async () => {
    const h: DaemonHarness = await createDaemonHarness();
    cleanups.push(h.cleanup);
    const client = new InProcessDaemonClient(h.core);
    cleanups.push(() => client.close());
    const gate = new Deferred();
    h.api.enqueue('DAEMON_MARK', streamingBehavior(['d-1 ', 'd-2'], { gate: gate.promise, splitAt: 1 }));
    const controller = await DaemonSessionController.createAndAttach(client, { cwd: h.dir });
    cleanups.push(() => controller.dispose());
    const view = renderSticky(controller);
    await wait(100);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let fed = feed(view, model, 0);

    view.stdin.write('DAEMON_MARK');
    await wait(40);
    fed = feed(view, model, fed);
    const beforeEnter = view.frames.length;
    fed = beforeEnter;
    view.stdin.write('\r');
    await wait(120);
    fed = feedChecked(view, model, fed, '› DAEMON_MARK', (count) => count === 1, 'daemon submit');

    await waitFor(() => controller.getState().transcript.some((entry) => entry.text.includes('d-1')));
    fed = feedChecked(view, model, fed, '› DAEMON_MARK', (count) => count === 1, 'daemon streaming');

    gate.resolve();
    await waitFor(
      () =>
        controller.getState().status === 'idle' &&
        controller.getState().transcript.some((entry) => entry.text.includes('d-2')),
    );
    await wait(120);
    fed = feedChecked(view, model, fed, '› DAEMON_MARK', (count) => count === 1, 'daemon finalize');
    expect(occurrences(stripAnsi(model.allText()), '› DAEMON_MARK')).toBe(1);
    expect(occurrences(stripAnsi(model.allText()), 'd-1')).toBe(1);
    expect(occurrences(stripAnsi(model.allText()), 'd-2')).toBe(1);
    view.unmount();

    const replayClient = new InProcessDaemonClient(h.core);
    cleanups.push(() => replayClient.close());
    const replayed = await DaemonSessionController.attach(replayClient, controller.attachedSessionId, {
      cwd: h.dir,
    });
    cleanups.push(() => replayed.dispose());
    const replayView = renderSticky(replayed);
    await wait(120);
    const replayModel = new TerminalModel({ columns: 80, rows: 24 });
    let replayFed = feedChecked(replayView, replayModel, 0, '› DAEMON_MARK', (count) => count <= 1, 'daemon replay');
    await wait(60);
    feedChecked(replayView, replayModel, replayFed, '› DAEMON_MARK', (count) => count === 1, 'daemon replay settled');
    expect(replayed.getState().transcript.filter((entry) => entry.kind === 'user')).toHaveLength(1);
    expect(stripAnsi(replayModel.allText()).split('DAEMON_MARK').length - 1).toBe(1);
    replayView.unmount();
  });


  it('real daemon socket: separate entry/status events never draw the user row twice in any frame', async () => {
    const h: DaemonHarness = await createDaemonHarness();
    cleanups.push(h.cleanup);
    const server = await DaemonServer.start(h.core);
    cleanups.push(async () => {
      await server.close();
    });
    const client = await DaemonClient.connect(h.daemonPaths.socketPath, { autoReconnect: false });
    cleanups.push(() => client.close());
    const gate = new Deferred();
    h.api.enqueue('SOCKET_MARK', streamingBehavior(['s-1 ', 's-2'], { gate: gate.promise, splitAt: 1 }));
    const controller = await DaemonSessionController.createAndAttach(client, { cwd: h.dir });
    cleanups.push(() => controller.dispose());
    const view = renderSticky(controller);
    await wait(120);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let fed = feed(view, model, 0);
    view.stdin.write('SOCKET_MARK');
    await wait(40);
    fed = feed(view, model, fed);
    view.stdin.write('\r');
    await wait(200);
    fed = feedChecked(view, model, fed, '› SOCKET_MARK', (count) => count === 1, 'socket submit');
    await waitFor(() => controller.getState().transcript.some((entry) => entry.text.includes('s-1')));
    fed = feedChecked(view, model, fed, '› SOCKET_MARK', (count) => count === 1, 'socket streaming');
    gate.resolve();
    await waitFor(
      () =>
        controller.getState().status === 'idle' &&
        controller.getState().transcript.some((entry) => entry.text.includes('s-2')),
    );
    await wait(150);
    feedChecked(view, model, fed, '› SOCKET_MARK', (count) => count === 1, 'socket finalize');
    expect(occurrences(stripAnsi(model.allText()), '› SOCKET_MARK')).toBe(1);
    view.unmount();
  });

  it('daemon /new and session switch replay each transcript once without duplicates', async () => {
    const h: DaemonHarness = await createDaemonHarness();
    cleanups.push(h.cleanup);
    const client = new InProcessDaemonClient(h.core);
    cleanups.push(() => client.close());
    h.api.enqueue('OLD_MARK', streamingBehavior(['old reply']));
    h.api.enqueue('NEW_MARK', streamingBehavior(['new reply']));
    h.api.enqueue('SWITCH_MARK', streamingBehavior(['switch reply']));
    const controller = await DaemonSessionController.createAndAttach(client, { cwd: h.dir });
    cleanups.push(() => controller.dispose());
    class SwitchDispatcher implements CommandDispatcher {
      effect: CommandResult['effect'] | undefined;
      async dispatch(_invocation: SlashInvocation): Promise<CommandResult> {
        return this.effect ? { lines: [], effect: this.effect } : { lines: [] };
      }
    }
    const dispatcher = new SwitchDispatcher();
    const view = render(
      <App
        controller={controller}
        dispatcher={dispatcher}
        version="0.12.3"
        theme={plain}
        mode="inline"
        sticky
        size={{ columns: 80, rows: 24 }}
        animateBanner={false}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(100);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let fed = feed(view, model, 0);

    view.stdin.write('OLD_MARK');
    await wait(30);
    fed = feed(view, model, fed);
    view.stdin.write('\r');
    await wait(120);
    await waitFor(() =>
      controller.getState().status === 'idle' &&
      controller.getState().transcript.some((entry) => entry.text.includes('old reply')),
    );
    fed = feedChecked(view, model, fed, '› OLD_MARK', (count) => count === 1, 'old session');

    dispatcher.effect = { type: 'new' };
    view.stdin.write('/new');
    await wait(30);
    fed = feed(view, model, fed);
    view.stdin.write('\r');
    await wait(150);
    await waitFor(() => controller.getState().sessionId !== '' && controller.getState().transcript.length === 0);
    await waitFor(() => view.frames.some((frame) => frame.includes('\x1b[3J')));
    fed = feed(view, model, fed);

    view.stdin.write('NEW_MARK');
    await wait(30);
    fed = feed(view, model, fed);
    view.stdin.write('\r');
    await wait(120);
    await waitFor(() =>
      controller.getState().status === 'idle' &&
      controller.getState().transcript.some((entry) => entry.text.includes('new reply')),
    );
    fed = feedChecked(view, model, fed, '› NEW_MARK', (count) => count === 1, 'new session');
    expect(stripAnsi(model.allText())).not.toContain('OLD_MARK');

    const second = await h.client.request<{ id: string }>('create', { cwd: h.dir });
    await h.client.request('send', { sessionId: second.id, text: 'SWITCH_MARK' });
    await h.core.waitForIdle(second.id);
    dispatcher.effect = { type: 'attach', sessionId: second.id };
    view.stdin.write('/resume second');
    await wait(30);
    fed = feed(view, model, fed);
    view.stdin.write('\r');
    await wait(180);
    await waitFor(
      () =>
        controller.attachedSessionId === second.id &&
        controller.getState().transcript.some((entry) => entry.text.includes('switch reply')),
    );
    let clearIndex = -1;
    await waitFor(() => {
      for (let index = fed; index < view.frames.length; index += 1) {
        if (view.frames[index]!.includes('\x1b[3J')) clearIndex = index;
      }
      return clearIndex !== -1;
    });
    for (let index = fed; index <= clearIndex; index += 1) {
      model.write(view.frames[index]!);
    }
    fed = clearIndex + 1;
    await waitFor(() => view.frames.slice(fed).some((frame) => stripAnsi(frame).includes('› SWITCH_MARK')));
    fed = feedChecked(view, model, fed, '› SWITCH_MARK', (count) => count <= 1, 'session switch');
    expect(occurrences(stripAnsi(model.allText()), '› SWITCH_MARK')).toBe(1);
    expect(stripAnsi(model.allText())).not.toContain('NEW_MARK');
    view.unmount();
  });

  it('local full-screen: send -> streaming -> finalize keeps one user row', async () => {
    const api = new ControllableApi();
    const gate = new Deferred();
    api.enqueue('FS_MARK', streamingBehavior(['fs-1 ', 'fs-2'], { gate: gate.promise, splitAt: 1 }));
    const controller = new OrdoAgentController({
      api,
      tools: fakeToolExecutor(),
      sessions: memoryStore(),
      clock: new FakeClock(),
      cwd: '/work',
      approvalMode: 'noninteractive',
      yolo: true,
      generateId: () => 'sess-local-fs',
    });
    const view = render(
      <App
        controller={controller}
        dispatcher={new Disp()}
        version="0.12.3"
        theme={plain}
        mode="fullscreen"
        size={{ columns: 80, rows: 24 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(100);
    view.stdin.write('FS_MARK');
    await wait(30);
    view.stdin.write('\r');
    await wait(80);
    expect(occurrences(stripAnsi(view.lastFrame() ?? ''), '› FS_MARK')).toBe(1);
    await waitFor(() => controller.getState().transcript.some((entry) => entry.text.includes('fs-1')));
    expect(occurrences(stripAnsi(view.lastFrame() ?? ''), '› FS_MARK')).toBe(1);
    gate.resolve();
    await waitFor(() => controller.getState().status === 'idle');
    await wait(100);
    expect(occurrences(stripAnsi(view.lastFrame() ?? ''), '› FS_MARK')).toBe(1);
    expect(controller.getState().transcript.filter((entry) => entry.kind === 'user')).toHaveLength(1);
    view.unmount();
  });

  it('retains exactly one optimistic entry when its canonical echo uses a different id', async () => {
    const controller = new (class {
      state = {
        status: 'idle' as const,
        sessionId: 'sess-dedupe-echo',
        cwd: '/work',
        model: 'mock-model',
        balanceCredits: null,
        costCredits: 0,
        promptTokens: 0,
        completionTokens: 0,
        lastPromptTokens: 0,
        lastCompletionTokens: 0,
        contextWindow: null,
        transcript: [] as TranscriptEntry[],
        pendingApproval: null,
        error: null,
      };
      listeners = new Set<(state: unknown) => void>();
      submitted: Array<{ text: string; clientMessageId?: string }> = [];
      async submit(text: string, options?: { clientMessageId?: string }) {
        this.submitted.push({ text, ...(options?.clientMessageId ? { clientMessageId: options.clientMessageId } : {}) });
        const entry: TranscriptEntry = {
          id: 'canonical-user-99',
          kind: 'user',
          text,
          ...(options?.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
        };
        this.state = { ...this.state, transcript: [...this.state.transcript, entry] };
        for (const listener of this.listeners) listener(this.state);
      }
      approve() {}
      interrupt() {}
      async newSession() {}
      quit() {}
      getState() {
        return this.state;
      }
      subscribe(listener: (state: unknown) => void) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      }
    })();
    const view = renderSticky(controller as unknown as Parameters<typeof App>[0]['controller']);
    await wait(80);
    const model = new TerminalModel({ columns: 80, rows: 24 });
    let fed = feed(view, model, 0);
    view.stdin.write('ECHO_MARK');
    await wait(30);
    fed = feed(view, model, fed);
    view.stdin.write('\r');
    await wait(120);
    fed = feedChecked(view, model, fed, '› ECHO_MARK', (count) => count === 1, 'optimistic echo');
    expect(occurrences(stripAnsi(model.allText()), '› ECHO_MARK')).toBe(1);
    expect(controller.submitted).toHaveLength(1);
    expect(controller.submitted[0]!.clientMessageId).toBeTruthy();
    view.unmount();
  });
});
