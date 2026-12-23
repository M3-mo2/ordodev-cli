import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readEnv } from '../src/config/env.js';
import type { Permission, SessionRecord } from '../src/core/types.js';
import { OrdoAgentController } from '../src/engine/agentController.js';
import { runTurn } from '../src/engine/turnLoop.js';
import { SessionApprover } from '../src/engine/approval.js';
import { EncryptedFileSessionStore } from '../src/session/encryptedFileSessionStore.js';
import { NodeFileSystem } from '../src/system/nodeFs.js';
import { formatBalance, formatUsageSummary } from '../src/ui/spinner.js';
import {
  FakeClock,
  FixedKeyProvider,
  ScriptedApiClient,
  fakeToolExecutor,
  makeTempDir,
} from './helpers/fakes.js';

function approver(): SessionApprover {
  return new SessionApprover({ mode: 'noninteractive', autoApprove: ['read', 'write', 'exec'] });
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('unlimited tool rounds', () => {
  it('completes 45 consecutive tool rounds with the default unlimited cap', async () => {
    const api = new ScriptedApiClient();
    const total = 45;
    for (let index = 0; index < total; index += 1) {
      api.enqueueChat({
        events: [
          {
            type: 'tool_calls',
            calls: [{ id: `c${index}`, name: 'read_file', arguments: { path: `f${index}.txt` } }],
          },
          { type: 'done', finish_reason: 'tool_calls' },
        ],
      });
    }
    api.enqueueChat({
      events: [
        { type: 'delta', text: 'finished' },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    const messages: Array<{ role: 'user' | 'assistant' | 'tool'; content: string }> = [
      { role: 'user', content: 'many rounds' },
    ];
    await runTurn({
      api,
      tools: fakeToolExecutor({ permissionOf: () => 'read' }),
      approver: approver(),
      messages,
      sessionId: 's',
      cwd: '/tmp',
    });
    expect(api.chatRequests).toHaveLength(total + 1);
    expect(messages.filter((message) => message.role === 'tool')).toHaveLength(total);
    expect(messages[messages.length - 1]).toEqual({ role: 'assistant', content: 'finished' });
  });

  it('still honours an explicit maxToolRounds override and reads ORDODEV_MAX_TOOL_ROUNDS', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        { type: 'tool_calls', calls: [{ id: 'c1', name: 'read_file', arguments: { path: 'a' } }] },
        { type: 'done', finish_reason: 'tool_calls' },
      ],
    });
    await expect(
      runTurn({
        api,
        tools: fakeToolExecutor(),
        approver: approver(),
        messages: [{ role: 'user', content: 'x' }],
        sessionId: 's',
        cwd: '/tmp',
        maxToolRounds: 1,
      }),
    ).rejects.toMatchObject({ code: 'too_many_rounds' });

    const previous = process.env.ORDODEV_MAX_TOOL_ROUNDS;
    try {
      process.env.ORDODEV_MAX_TOOL_ROUNDS = '7';
      expect(readEnv().maxToolRounds).toBe(7);
      process.env.ORDODEV_MAX_TOOL_ROUNDS = '0';
      expect(readEnv().maxToolRounds).toBe(0);
      delete process.env.ORDODEV_MAX_TOOL_ROUNDS;
      expect(readEnv().maxToolRounds).toBe(0);
    } finally {
      if (previous === undefined) delete process.env.ORDODEV_MAX_TOOL_ROUNDS;
      else process.env.ORDODEV_MAX_TOOL_ROUNDS = previous;
    }
  });
});

describe('session hydration and /new persistence', () => {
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

  function makeController(
    api: ScriptedApiClient,
    tools = fakeToolExecutor(),
    record: SessionRecord | null = null,
    generateId?: () => string,
  ) {
    return new OrdoAgentController({
      api,
      tools,
      sessions,
      clock,
      cwd: dir,
      approvalMode: 'noninteractive',
      record,
      generateId,
    });
  }

  it('hydrates cumulative tokens, last prompt/context and balance from a stored session', async () => {
    const record: SessionRecord = {
      id: 'stored-hydrate',
      cwd: dir,
      title: 'Stored session',
      createdAt: clock.now().toISOString(),
      updatedAt: clock.now().toISOString(),
      messages: [
        { role: 'user', content: 'old' },
        { role: 'assistant', content: 'old reply' },
      ],
      usage: { promptTokens: 1234, completionTokens: 500, costCredits: 3 },
      lastPromptTokens: 800,
      lastCompletionTokens: 200,
      contextWindow: 8000,
      balanceCredits: 1400,
    };
    await sessions.save(record);
    const loaded = await sessions.load('stored-hydrate');
    const controller = makeController(new ScriptedApiClient(), fakeToolExecutor(), loaded);
    const state = controller.getState();
    expect(state.promptTokens).toBe(1234);
    expect(state.completionTokens).toBe(500);
    expect(state.lastPromptTokens).toBe(800);
    expect(state.contextWindow).toBe(8000);
    expect(state.balanceCredits).toBe(1400);
    expect(formatUsageSummary(state)).toBe('800 / 8k ctx · 10% used');
    expect(formatBalance(state.balanceCredits)).toBe('1400.00 cr');
    const reloaded = await sessions.load('stored-hydrate');
    expect(reloaded!.lastPromptTokens).toBe(800);
    expect(reloaded!.contextWindow).toBe(8000);
    expect(reloaded!.balanceCredits).toBe(1400);
  });

  it('persists lastPromptTokens/contextWindow/balanceCredits when saving a turn', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        { type: 'started', session_id: 'persist-1', model: 'mock-model', context_window: 1000 },
        { type: 'delta', text: 'ok' },
        { type: 'usage', prompt_tokens: 500, completion_tokens: 100, cost_cents: 2, balance_cents: 1234 },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    const controller = makeController(api, fakeToolExecutor(), null, () => 'persist-1');
    await controller.submit('hello');
    const saved = await sessions.load('persist-1');
    expect(saved).not.toBeNull();
    expect(saved!.lastPromptTokens).toBe(500);
    expect(saved!.lastCompletionTokens).toBe(100);
    expect(saved!.contextWindow).toBe(1000);
    expect(saved!.balanceCredits).toBeCloseTo(1234 / 3, 6);
    expect(saved!.usage.costCredits).toBeCloseTo(2 / 3, 6);
  });

  it('fetches a fresh balance from /me when a resumed session has no stored balance', async () => {
    const api = new ScriptedApiClient();
    api.meResponse = { ...api.meResponse, balance_cents: 777 };
    const record: SessionRecord = {
      id: 'no-balance',
      cwd: dir,
      title: 'No balance stored',
      createdAt: clock.now().toISOString(),
      updatedAt: clock.now().toISOString(),
      messages: [{ role: 'user', content: 'hi' }],
      usage: { promptTokens: 10, completionTokens: 2, costCredits: 0 },
    };
    const controller = makeController(api, fakeToolExecutor(), record);
    await waitFor(() => controller.getState().balanceCredits === 777 / 3);
    expect(controller.getState().balanceCredits).toBe(777 / 3);
  });

  it('/new resets state and keeps the previous session file on disk', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        { type: 'started', session_id: 'old-session', model: 'mock-model', context_window: 4000 },
        { type: 'delta', text: 'old answer' },
        { type: 'usage', prompt_tokens: 120, completion_tokens: 30, balance_cents: 999 },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    const ids = ['old-session', 'new-session'];
    const cleanupOutputs = vi.fn(async () => undefined);
    const tools = fakeToolExecutor({ cleanupOutputs });
    const controller = makeController(api, tools, null, () => ids.shift()!);
    await controller.submit('old question');
    expect((await sessions.load('old-session'))?.messages.length).toBe(2);

    await controller.newSession();
    const state = controller.getState();
    expect(state.sessionId).toBe('new-session');
    expect(state.transcript).toEqual([]);
    expect(state.promptTokens).toBe(0);
    expect(state.completionTokens).toBe(0);
    expect(state.lastPromptTokens).toBe(0);
    expect(state.contextWindow).toBeNull();
    expect(state.balanceCredits).toBeNull();
    expect(state.costCredits).toBe(0);
    expect(cleanupOutputs).toHaveBeenCalled();

    const old = await sessions.load('old-session');
    expect(old).not.toBeNull();
    expect(old!.messages).toEqual([
      { role: 'user', content: 'old question' },
      { role: 'assistant', content: 'old answer' },
    ]);
    controller.quit();
  });
});
