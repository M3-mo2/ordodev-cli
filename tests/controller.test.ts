import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionRecord } from '../src/core/types.js';
import type { ToolExecutor } from '../src/core/interfaces.js';
import { OrdoAgentController } from '../src/engine/agentController.js';
import { formatContextBar, formatUsageSummary } from '../src/ui/spinner.js';
import { EncryptedFileSessionStore } from '../src/session/encryptedFileSessionStore.js';
import { NodeFileSystem } from '../src/system/nodeFs.js';
import {
  FakeClock,
  FixedKeyProvider,
  ScriptedApiClient,
  fakeToolExecutor,
  makeTempDir,
} from './helpers/fakes.js';

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('OrdoAgentController', () => {
  let dir: string;
  let cleanup: () => Promise<void>;
  let sessions: EncryptedFileSessionStore;
  let clock: FakeClock;

  beforeEach(async () => {
    const temp = await makeTempDir();
    dir = temp.dir;
    cleanup = temp.cleanup;
    sessions = new EncryptedFileSessionStore({
      sessionsDir: join(dir, 'sessions'),
      fs: new NodeFileSystem(),
      keyProvider: new FixedKeyProvider(),
    });
    clock = new FakeClock();
  });

  afterEach(async () => {
    await cleanup();
  });

  function makeController(api: ScriptedApiClient, tools: ToolExecutor, record: SessionRecord | null = null) {
    return new OrdoAgentController({
      api,
      tools,
      sessions,
      clock,
      cwd: dir,
      approvalMode: 'interactive',
      record,
      generateId: () => 'generated-session-id',
    });
  }

  it('streams text state, tracks usage/balance and saves the session', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        { type: 'started', session_id: 'generated-session-id', model: 'mock-model' },
        { type: 'reasoning', text: 'pondering' },
        { type: 'delta', text: 'Hello ' },
        { type: 'delta', text: 'world' },
        { type: 'usage', prompt_tokens: 4, completion_tokens: 2, cost_cents: 1, balance_cents: 1234 },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    const controller = makeController(api, fakeToolExecutor());
    const states: string[] = [];
    const unsubscribe = controller.subscribe((state) => states.push(state.status));
    await controller.submit('First line\nsecond line');

    const state = controller.getState();
    expect(state.status).toBe('idle');
    expect(state.model).toBe('mock-model');
    expect(state.balanceCredits).toBe(1234 / 3);
    expect(state.costCredits).toBe(1 / 3);
    expect(state.promptTokens).toBe(4);
    expect(state.completionTokens).toBe(2);
    expect(state.transcript.map((entry) => entry.kind)).toEqual(['user', 'reasoning', 'assistant']);
    expect(state.transcript[2]!.text).toBe('Hello world');
    expect(states).toContain('streaming');
    unsubscribe();

    const saved = await sessions.load('generated-session-id');
    expect(saved).not.toBeNull();
    expect(saved!.title).toBe('First line');
    expect(saved!.messages).toEqual([
      { role: 'user', content: 'First line\nsecond line' },
      { role: 'assistant', content: 'Hello world' },
    ]);
    expect(saved!.usage).toEqual({ promptTokens: 4, completionTokens: 2, costCredits: 0.333333 });
    expect(saved!.balanceCredits).toBe(411.333333);
  });

  it('waits for approval, executes once approved and saves tool messages', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        { type: 'tool_calls', calls: [{ id: 'w1', name: 'write_file', arguments: { path: 'a.txt' } }] },
        { type: 'done', finish_reason: 'tool_calls' },
      ],
    });
    api.enqueueChat({
      events: [
        { type: 'delta', text: 'Wrote it.' },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    let executed = 0;
    const tools = fakeToolExecutor({
      permission: 'write',
      execute: async () => {
        executed += 1;
        return { ok: true, content: 'ok: wrote' };
      },
    });
    const controller = makeController(api, tools);
    const submitPromise = controller.submit('write a.txt');
    await waitFor(() => controller.getState().status === 'awaiting_approval');
    const pending = controller.getState().pendingApproval;
    expect(pending).not.toBeNull();
    expect(pending!.tool).toBe('write_file');
    expect(pending!.target).toBe('a.txt');

    controller.approve(pending!.id, 'once');
    await submitPromise;

    expect(executed).toBe(1);
    const state = controller.getState();
    expect(state.status).toBe('idle');
    const toolEntry = state.transcript.find((entry) => entry.kind === 'tool');
    expect(toolEntry?.tool?.status).toBe('done');
    expect(toolEntry?.tool?.result).toBe('ok: wrote');

    const saved = await sessions.load('generated-session-id');
    expect(saved!.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
    ]);
    expect(saved!.messages[2]).toMatchObject({ tool_call_id: 'w1', tool_name: 'write_file', content: 'ok: wrote' });
  });

  it('records denied tools as error tool results and continues the session', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        { type: 'tool_calls', calls: [{ id: 'w1', name: 'write_file', arguments: { path: 'a.txt' } }] },
        { type: 'done', finish_reason: 'tool_calls' },
      ],
    });
    api.enqueueChat({
      events: [
        { type: 'delta', text: 'Okay, I will not.' },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    let executed = 0;
    const tools = fakeToolExecutor({
      permission: 'write',
      execute: async () => {
        executed += 1;
        return { ok: true, content: 'ok: wrote' };
      },
    });
    const controller = makeController(api, tools);
    const submitPromise = controller.submit('write');
    await waitFor(() => controller.getState().status === 'awaiting_approval');
    controller.approve(controller.getState().pendingApproval!.id, 'deny');
    await submitPromise;

    expect(executed).toBe(0);
    const state = controller.getState();
    expect(state.status).toBe('idle');
    expect(state.transcript.find((entry) => entry.kind === 'tool')?.tool?.status).toBe('denied');
    const saved = await sessions.load('generated-session-id');
    expect(saved!.messages[2]!.content).toContain('error: permission denied');
    expect(saved!.messages[3]).toEqual({ role: 'assistant', content: 'Okay, I will not.' });
  });

  it('interrupt cancels a turn waiting for approval and records Interrupted', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        { type: 'tool_calls', calls: [{ id: 'w1', name: 'write_file', arguments: { path: 'a.txt' } }] },
        { type: 'done', finish_reason: 'tool_calls' },
      ],
    });
    const tools = fakeToolExecutor({ permission: 'write' });
    const controller = makeController(api, tools);
    const submitPromise = controller.submit('write');
    await waitFor(() => controller.getState().status === 'awaiting_approval');
    controller.interrupt();
    await submitPromise;
    const state = controller.getState();
    expect(state.status).toBe('idle');
    expect(state.transcript[state.transcript.length - 1]).toMatchObject({ kind: 'system', text: 'Interrupted.' });
  });

  it('tracks lastPromptTokens/contextWindow per request for the context meter, not cumulative usage', async () => {
    const api = new ScriptedApiClient();
    const prompts = [10_000, 20_000, 40_000];
    for (const prompt of prompts) {
      api.enqueueChat({
        events: [
          {
            type: 'started',
            session_id: 'generated-session-id',
            model: 'mock-model',
            context_window: 1_000_000,
          },
          { type: 'delta', text: 'ok' },
          { type: 'usage', prompt_tokens: prompt, completion_tokens: 1000 },
          { type: 'done', finish_reason: 'stop' },
        ],
      });
    }
    const controller = makeController(api, fakeToolExecutor());
    for (const prompt of prompts) await controller.submit(`turn ${prompt}`);
    const state = controller.getState();
    expect(state.promptTokens).toBe(70_000);
    expect(state.completionTokens).toBe(3_000);
    expect(state.lastPromptTokens).toBe(40_000);
    expect(state.lastCompletionTokens).toBe(1_000);
    expect(state.contextWindow).toBe(1_000_000);
    expect(formatUsageSummary(state)).toBe('40k / 1M ctx · 4% used');
    expect(formatContextBar(state)).toBe('▰▱▱▱');
  });

  it('omits context percentage/bar when started.context_window is missing or zero', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        { type: 'started', session_id: 'generated-session-id', model: 'mock-model' },
        { type: 'delta', text: 'ok' },
        { type: 'usage', prompt_tokens: 500, completion_tokens: 100 },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    const controller = makeController(api, fakeToolExecutor());
    await controller.submit('hello');
    const state = controller.getState();
    expect(state.contextWindow).toBeNull();
    expect(state.lastPromptTokens).toBe(500);
    expect(formatUsageSummary(state)).toBe('500 tok');
    expect(formatContextBar(state)).toBe('');
  });

  it('resumes a stored session into transcript and starts fresh on newSession/quit', async () => {
    const record: SessionRecord = {
      id: 'stored-1',
      cwd: dir,
      title: 'Stored',
      createdAt: clock.now().toISOString(),
      updatedAt: clock.now().toISOString(),
      messages: [
        { role: 'user', content: 'old question' },
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'c1', name: 'read_file', arguments: { path: 'a' } }],
        },
        { role: 'tool', tool_call_id: 'c1', tool_name: 'read_file', content: 'ok: 1: a' },
        { role: 'assistant', content: 'old answer' },
      ],
      usage: { promptTokens: 7, completionTokens: 3, costCredits: 0.666667 },
    };
    const controller = makeController(new ScriptedApiClient(), fakeToolExecutor(), record);
    const state = controller.getState();
    expect(state.sessionId).toBe('stored-1');
    expect(state.promptTokens).toBe(7);
    expect(state.transcript.map((entry) => entry.kind)).toEqual(['user', 'tool', 'assistant']);
    expect(state.transcript[1]!.tool?.status).toBe('done');

    await controller.newSession();
    expect(controller.getState().sessionId).toBe('generated-session-id');
    expect(controller.getState().transcript).toEqual([]);
    controller.quit();
    expect(controller.getState().status).toBe('exited');
  });
});
