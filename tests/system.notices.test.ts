import { afterEach, describe, expect, it } from 'vitest';
import type { SessionRecord } from '../src/core/types.js';
import type { SessionStore } from '../src/core/interfaces.js';
import { OrdoAgentController } from '../src/engine/agentController.js';
import { INTERRUPTED_NOTICE } from '../src/daemon/core.js';
import { InProcessDaemonClient, DaemonSessionController } from '../src/daemon/client.js';
import type { LiveSessionSummary } from '../src/daemon/protocol.js';
import { FakeClock, ScriptedApiClient, fakeToolExecutor } from './helpers/fakes.js';
import {
  Deferred,
  createDaemonHarness,
  streamingBehavior,
  waitFor,
  type DaemonHarness,
} from './helpers/daemonHarness.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

function emptyStore(): SessionStore {
  return {
    async save() {},
    async load() {
      return null;
    },
    async list() {
      return [];
    },
    async delete() {},
  };
}

describe('system notice dedupe', () => {
  it('dedupes repeated record notices by stable notice key in one controller', () => {
    const now = new Date('2026-01-01T00:00:00.000Z').toISOString();
    const record: SessionRecord = {
      id: 'sess-notice',
      cwd: '/work',
      title: 'Notice test',
      createdAt: now,
      updatedAt: now,
      messages: [],
      usage: { promptTokens: 0, completionTokens: 0, costCredits: 0 },
      balanceCredits: 0,
      notices: [INTERRUPTED_NOTICE, INTERRUPTED_NOTICE, 'Another notice'],
    };
    const controller = new OrdoAgentController({
      api: new ScriptedApiClient(),
      tools: fakeToolExecutor(),
      sessions: emptyStore(),
      clock: new FakeClock(),
      cwd: '/work',
      approvalMode: 'noninteractive',
      record,
      generateId: () => 'sess-notice',
    });
    const notices = controller.getState().transcript.filter((entry) => entry.kind === 'system');
    expect(notices.filter((entry) => entry.text === INTERRUPTED_NOTICE)).toHaveLength(1);
    expect(notices.filter((entry) => entry.text === INTERRUPTED_NOTICE)[0]?.noticeKey).toBeTruthy();
    expect(notices.filter((entry) => entry.text === 'Another notice')).toHaveLength(1);
  });

  it('daemon stop mid-turn records one interrupted notice across recovery, reattach and replay', async () => {
    const h: DaemonHarness = await createDaemonHarness();
    cleanups.push(h.cleanup);
    const gate = new Deferred();
    h.api.enqueue('crash mid turn', streamingBehavior(['partial ', 'never'], { gate: gate.promise, splitAt: 1 }));
    const created = await h.client.request<{ id: string }>('create', { cwd: h.dir });
    const id = created.id;
    await h.client.request('send', { sessionId: id, text: 'crash mid turn' });
    await waitFor(async () => {
      const list = await h.client.request<{ sessions: LiveSessionSummary[] }>('list');
      return list.sessions.find((session) => session.id === id)?.state === 'running';
    });
    await h.core.flushMeta();

    const recoveredCore = await h.makeCore();
    cleanups.push(async () => {
      gate.resolve();
      await recoveredCore.shutdown().catch(() => undefined);
      await recoveredCore.flushMeta().catch(() => undefined);
    });
    const client1 = new InProcessDaemonClient(recoveredCore);
    cleanups.push(() => client1.close());
    const controller = await DaemonSessionController.attach(client1, id, { cwd: h.dir });
    cleanups.push(() => controller.dispose());
    const countInterrupted = () =>
      controller
        .getState()
        .transcript.filter((entry) => entry.kind === 'system' && entry.text === INTERRUPTED_NOTICE).length;
    expect(countInterrupted()).toBe(1);
    expect(controller.getState().transcript.filter((entry) => entry.noticeKey !== undefined)).toHaveLength(1);

    await controller.attachSession(id);
    expect(countInterrupted()).toBe(1);

    const client2 = new InProcessDaemonClient(recoveredCore);
    cleanups.push(() => client2.close());
    const replayed = await DaemonSessionController.attach(client2, id, { cwd: h.dir });
    cleanups.push(() => replayed.dispose());
    expect(
      replayed
        .getState()
        .transcript.filter((entry) => entry.kind === 'system' && entry.text === INTERRUPTED_NOTICE),
    ).toHaveLength(1);
  });
});
