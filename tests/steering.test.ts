import { afterEach, describe, expect, it } from 'vitest';
import type { SessionRecord, TranscriptEntry } from '../src/core/types.js';
import type { SessionStore, ToolExecutor } from '../src/core/interfaces.js';
import { OrdoAgentController } from '../src/engine/agentController.js';
import { DaemonSessionController } from '../src/daemon/client.js';
import {
  ControllableApi,
  Deferred,
  createDaemonHarness,
  streamingBehavior,
  toolCallBehavior,
  waitFor,
  type DaemonHarness,
} from './helpers/daemonHarness.js';
import { FakeClock, fakeToolExecutor } from './helpers/fakes.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

function memoryStore(): SessionStore & { record: SessionRecord | null } {
  const store: SessionStore & { record: SessionRecord | null } = {
    record: null,
    async save(record) {
      store.record = JSON.parse(JSON.stringify(record)) as SessionRecord;
    },
    async load(id) {
      return store.record && store.record.id === id ? (JSON.parse(JSON.stringify(store.record)) as SessionRecord) : null;
    },
    async list() {
      return store.record ? [{ id: store.record.id, title: store.record.title, updatedAt: store.record.updatedAt, messageCount: store.record.messages.length }] : [];
    },
    async delete() {
      store.record = null;
    },
  };
  return store;
}

function makeLocal(api: ControllableApi, tools: ToolExecutor = fakeToolExecutor()) {
  const sessions = memoryStore();
  const controller = new OrdoAgentController({
    api,
    tools,
    sessions,
    clock: new FakeClock(),
    cwd: '/work',
    approvalMode: 'noninteractive',
    yolo: true,
    generateId: () => 'sess-local',
  });
  return { controller, sessions };
}

function users(transcript: readonly TranscriptEntry[]): string[] {
  return transcript.filter((entry) => entry.kind === 'user').map((entry) => entry.text);
}

describe('mid-turn steering (controller + turn loop)', () => {
  it('steers while streaming: aborts the in-flight round and the next call sees the new user message in the same turn', async () => {
    const api = new ControllableApi();
    const gate = new Deferred();
    api.enqueue('first', streamingBehavior(['part-1 ', 'part-2'], { gate: gate.promise, splitAt: 1 }));
    api.enqueue('steer now', streamingBehavior(['answer after steer']));
    const { controller, sessions } = makeLocal(api);

    const turn = controller.submit('first');
    await waitFor(() =>
      controller.getState().transcript.some((entry) => entry.kind === 'assistant' && entry.text.includes('part-1')),
    );
    await controller.submit('steer now');
    // Entry appears immediately, once, before the model call for the steer happens.
    expect(users(controller.getState().transcript)).toEqual(['first', 'steer now']);
    await turn;

    expect(controller.getState().status).toBe('idle');
    expect(api.chatRequests).toHaveLength(2);
    const second = api.chatRequests[1]!;
    expect(second.messages.filter((message) => message.role === 'user').map((message) => message.content)).toEqual([
      'first',
      'steer now',
    ]);
    expect(second.messages.at(-1)).toEqual({ role: 'user', content: 'steer now' });
    expect(second.messages.some((message) => message.role === 'assistant' && message.content.includes('part-1'))).toBe(true);
    expect(users(controller.getState().transcript)).toEqual(['first', 'steer now']);
    const assistantText = controller
      .getState()
      .transcript.filter((entry) => entry.kind === 'assistant')
      .map((entry) => entry.text)
      .join('');
    expect(assistantText).toContain('part-1');
    expect(assistantText).toContain('answer after steer');
    expect(sessions.record!.messages.filter((message) => message.role === 'user').map((message) => message.content)).toEqual([
      'first',
      'steer now',
    ]);
  });

  it('steers while a tool is executing: tool result and user message share the next request with intact tool_call pairing', async () => {
    const toolGate = new Deferred();
    const api = new ControllableApi();
    api.enqueue(
      'use tool',
      toolCallBehavior([{ id: 'call-1', name: 'run_command', arguments: { command: 'echo hi' } }]),
    );
    api.enqueue('steer during tool', streamingBehavior(['finished after tool+steer']));
    const tools = fakeToolExecutor({
      permissionOf: () => 'exec',
      execute: async () => {
        await toolGate.promise;
        return { ok: true, content: 'ok: tool result' };
      },
    });
    const { controller, sessions } = makeLocal(api, tools);
    const turn = controller.submit('use tool');
    await waitFor(() =>
      controller.getState().transcript.some((entry) => entry.kind === 'tool' && entry.tool?.status === 'running'),
    );
    await controller.submit('steer during tool');
    expect(users(controller.getState().transcript)).toEqual(['use tool', 'steer during tool']);
    expect(api.chatRequests).toHaveLength(1);
    toolGate.resolve();
    await turn;

    expect(api.chatRequests).toHaveLength(2);
    const second = api.chatRequests[1]!;
    const assistant = second.messages.find((message) => message.role === 'assistant' && message.tool_calls?.some((call) => call.id === 'call-1'));
    const toolResult = second.messages.find((message) => message.role === 'tool' && message.tool_call_id === 'call-1');
    expect(assistant).toBeTruthy();
    expect(toolResult).toEqual({
      role: 'tool',
      tool_call_id: 'call-1',
      tool_name: 'run_command',
      content: 'ok: tool result',
    });
    const lastUser = second.messages.at(-1);
    expect(lastUser).toEqual({ role: 'user', content: 'steer during tool' });
    expect(second.messages.indexOf(toolResult!)).toBeLessThan(second.messages.indexOf(lastUser!));
    expect(second.messages.indexOf(assistant!)).toBeLessThan(second.messages.indexOf(toolResult!));
    expect(users(controller.getState().transcript)).toEqual(['use tool', 'steer during tool']);
    expect(sessions.record!.messages.filter((message) => message.role === 'tool')).toHaveLength(1);
  });

  it('delivers multiple steers in order exactly once', async () => {
    const api = new ControllableApi();
    const gate = new Deferred();
    api.enqueue('start', streamingBehavior(['start-1 ', 'start-2'], { gate: gate.promise, splitAt: 1 }));
    api.enqueue('one', streamingBehavior(['one-1 ', 'one-2'], { gate: new Deferred().promise, splitAt: 1 }));
    api.enqueue('two', streamingBehavior(['final answer']));
    const { controller } = makeLocal(api);
    const turn = controller.submit('start');
    await waitFor(() =>
      controller.getState().transcript.some((entry) => entry.kind === 'assistant' && entry.text.includes('start-1')),
    );
    await controller.submit('one');
    await waitFor(() => api.chatRequests.length === 2);
    await controller.submit('two');
    await turn;

    expect(api.chatRequests).toHaveLength(3);
    expect(
      api.chatRequests.map((request) =>
        request.messages.filter((message) => message.role === 'user').map((message) => message.content),
      ),
    ).toEqual([
      ['start'],
      ['start', 'one'],
      ['start', 'one', 'two'],
    ]);
    expect(users(controller.getState().transcript)).toEqual(['start', 'one', 'two']);
    expect(
      controller
        .getState()
        .transcript.filter((entry) => entry.kind === 'assistant')
        .map((entry) => entry.text)
        .join(''),
    ).toContain('final answer');
  });

  it('survives interrupt/cancel while steering without duplicating or losing the user entry', async () => {
    const api = new ControllableApi();
    const never = new Deferred();
    api.enqueue('cancel start', streamingBehavior(['cancel-1 ', 'cancel-2'], { gate: never.promise, splitAt: 1 }));
    const { controller } = makeLocal(api);
    const turn = controller.submit('cancel start');
    await waitFor(() =>
      controller.getState().transcript.some((entry) => entry.kind === 'assistant' && entry.text.includes('cancel-1')),
    );
    await controller.submit('cancel steer');
    controller.interrupt();
    await turn;
    const state = controller.getState();
    expect(state.status).toBe('idle');
    expect(users(state.transcript)).toEqual(['cancel start', 'cancel steer']);
    expect(state.transcript.filter((entry) => entry.kind === 'user' && entry.text === 'cancel steer')).toHaveLength(1);
    expect(state.transcript.at(-1)).toMatchObject({ kind: 'system', text: 'Interrupted.' });
  });

  it('steer() returns false when idle and submit() starts a normal turn then steers only while active', async () => {
    const api = new ControllableApi();
    api.enqueue('hello', streamingBehavior(['hi']));
    const { controller } = makeLocal(api);
    expect(controller.steer('ignored')).toBe(false);
    expect(controller.getState().transcript).toEqual([]);
    await controller.submit('hello');
    expect(api.chatRequests).toHaveLength(1);
    expect(users(controller.getState().transcript)).toEqual(['hello']);
  });
});

describe('daemon steering path', () => {
  async function harness(): Promise<DaemonHarness> {
    const h = await createDaemonHarness();
    cleanups.push(h.cleanup);
    return h;
  }

  it('daemon send while running steers into the same turn and replay keeps one entry in order', async () => {
    const h = await harness();
    const gate = new Deferred();
    h.api.enqueue('first daemon', streamingBehavior(['d-1 ', 'd-2'], { gate: gate.promise, splitAt: 1 }));
    h.api.enqueue('daemon steer', streamingBehavior(['steered answer']));
    const controller = await DaemonSessionController.createAndAttach(h.client, { cwd: h.dir });
    cleanups.push(() => controller.dispose());
    await controller.submit('first daemon');
    await waitFor(() =>
      controller.getState().transcript.some((entry) => entry.text.includes('d-1')),
    );
    await controller.submit('daemon steer');
    await waitFor(() =>
      controller.getState().status === 'idle' &&
      controller.getState().transcript.some((entry) => entry.text.includes('steered answer')),
    );
    expect(users(controller.getState().transcript)).toEqual(['first daemon', 'daemon steer']);
    expect(h.api.chatRequests).toHaveLength(2);
    expect(
      h.api.chatRequests[1]!.messages.filter((message) => message.role === 'user').map((message) => message.content),
    ).toEqual(['first daemon', 'daemon steer']);

    const attached = await DaemonSessionController.attach(h.client, controller.attachedSessionId, { cwd: h.dir });
    cleanups.push(() => attached.dispose());
    expect(users(attached.getState().transcript)).toEqual(['first daemon', 'daemon steer']);
    expect(attached.getState().transcript.filter((entry) => entry.kind === 'user' && entry.text === 'daemon steer')).toHaveLength(1);
  });

  it('explicit hold (Tab) still queues until the current turn ends', async () => {
    const h = await harness();
    const gate = new Deferred();
    h.api.enqueue('held-current', streamingBehavior(['c-1 ', 'c-2'], { gate: gate.promise, splitAt: 1 }));
    h.api.enqueue('held-next', streamingBehavior(['next answer']));
    const controller = await DaemonSessionController.createAndAttach(h.client, { cwd: h.dir });
    cleanups.push(() => controller.dispose());
    await controller.submit('held-current');
    await waitFor(() =>
      controller.getState().transcript.some((entry) => entry.text.includes('c-1')),
    );
    const result = await h.client.request<{ queued: boolean; steered?: boolean }>('send', {
      sessionId: controller.attachedSessionId,
      text: 'held-next',
      hold: true,
    });
    expect(result.queued).toBe(true);
    expect(h.api.chatRequests).toHaveLength(1);
    gate.resolve();
    await waitFor(() =>
      controller.getState().status === 'idle' &&
      controller.getState().transcript.some((entry) => entry.text.includes('next answer')),
    );
    expect(h.api.chatRequests).toHaveLength(2);
    expect(h.api.chatRequests[0]!.messages.some((message) => message.content === 'held-next')).toBe(false);
    expect(users(controller.getState().transcript)).toEqual(['held-current', 'held-next']);
  });
});
