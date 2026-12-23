import React from 'react';
import { promises as nodeFs } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { SessionRecord } from '../src/core/types.js';
import type { SessionStore } from '../src/core/interfaces.js';
import { OrdoAgentController } from '../src/engine/agentController.js';
import { INTERRUPTED_NOTICE } from '../src/daemon/core.js';
import { CLIENT_EXIT_NOTICE } from '../src/engine/agentController.js';
import { InProcessDaemonClient, DaemonSessionController } from '../src/daemon/client.js';
import { App } from '../src/ui/app.js';
import { resolveTheme } from '../src/ui/theme.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { EncryptedFileSessionStore } from '../src/session/encryptedFileSessionStore.js';
import { NodeFileSystem } from '../src/system/nodeFs.js';
import { appendNoticeToRecord, normalizeNoticeText } from '../src/core/transcript.js';
import { FakeClock, FixedKeyProvider, ScriptedApiClient, fakeToolExecutor, makeTempDir } from './helpers/fakes.js';
import {
  Deferred,
  createDaemonHarness,
  streamingBehavior,
  waitFor,
  type DaemonHarness,
} from './helpers/daemonHarness.js';

const plain = resolveTheme({ NO_COLOR: '1' }, false);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

class NoopDispatcher implements CommandDispatcher {
  async dispatch(_invocation: SlashInvocation): Promise<CommandResult> {
    return { lines: [] };
  }
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  cleanup();
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

function makeRecord(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: 'sess-interrupted',
    cwd: '/work',
    title: 'Interrupted session',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:01:00.000Z',
    messages: [{ role: 'user', content: 'hello' }],
    usage: { promptTokens: 0, completionTokens: 0, costCredits: 0 },
    balanceCredits: 0,
    ...overrides,
  };
}

function memoryStore(initial: SessionRecord | null = null) {
  const saves: SessionRecord[] = [];
  let current = initial;
  const store: SessionStore & { saves: SessionRecord[] } = {
    saves,
    async save(record) {
      current = JSON.parse(JSON.stringify(record)) as SessionRecord;
      saves.push(current);
    },
    async load(id) {
      return current && current.id === id ? (JSON.parse(JSON.stringify(current)) as SessionRecord) : null;
    },
    async list() {
      return current
        ? [{ id: current.id, title: current.title, updatedAt: current.updatedAt, messageCount: current.messages.length }]
        : [];
    },
    async delete() {
      current = null;
    },
  };
  return store;
}

describe('interrupted notice normalization and idempotency', () => {
  it('collapses duplicate persisted notices on load and rewrites the encrypted file', async () => {
    const temp = await makeTempDir();
    cleanups.push(temp.cleanup);
    const sessionsDir = join(temp.dir, 'sessions');
    const store = new EncryptedFileSessionStore({
      sessionsDir,
      fs: new NodeFileSystem(),
      keyProvider: new FixedKeyProvider(),
    });
    await store.save(makeRecord({ notices: [INTERRUPTED_NOTICE, INTERRUPTED_NOTICE] }));
    const file = join(sessionsDir, 'sess-interrupted.enc');
    const before = await nodeFs.readFile(file);

    const loaded = await store.load('sess-interrupted');
    expect(loaded?.notices).toEqual([INTERRUPTED_NOTICE]);
    const after = await nodeFs.readFile(file);
    expect(after.equals(before)).toBe(false);
    expect((await nodeFs.readdir(sessionsDir)).filter((name) => name.includes('.tmp-'))).toEqual([]);
  });

  it('heals an old record whose duplicate system notices have no noticeKey', async () => {
    const temp = await makeTempDir();
    cleanups.push(temp.cleanup);
    const sessionsDir = join(temp.dir, 'sessions');
    const store = new EncryptedFileSessionStore({
      sessionsDir,
      fs: new NodeFileSystem(),
      keyProvider: new FixedKeyProvider(),
    });
    const record = makeRecord({
      messages: [
        { role: 'user', content: 'hello' },
        { role: 'system', content: INTERRUPTED_NOTICE },
        { role: 'system', content: `  ${normalizeNoticeText(INTERRUPTED_NOTICE)}  ` },
      ],
    });
    await store.save(record);
    const loaded = await store.load('sess-interrupted');
    expect(loaded?.messages.filter((message) => message.role === 'system')).toHaveLength(1);
    const controller = new OrdoAgentController({
      api: new ScriptedApiClient(),
      tools: fakeToolExecutor(),
      sessions: store,
      clock: new FakeClock(),
      cwd: '/work',
      approvalMode: 'noninteractive',
      record: loaded,
      generateId: () => 'sess-interrupted',
    });
    expect(
      controller.getState().transcript.filter((entry) => entry.kind === 'system' && entry.text.includes('Interrupted:')),
    ).toHaveLength(1);
  });

  it('collapses legacy duplicate notices and persists the cleaned record when a controller loads it', async () => {
    const record = makeRecord({
      notices: [INTERRUPTED_NOTICE, INTERRUPTED_NOTICE, 'Another notice'],
    });
    const store = memoryStore(record);
    const controller = new OrdoAgentController({
      api: new ScriptedApiClient(),
      tools: fakeToolExecutor(),
      sessions: store,
      clock: new FakeClock(),
      cwd: '/work',
      approvalMode: 'noninteractive',
      record,
      generateId: () => 'sess-interrupted',
    });
    await wait(10);
    const notices = controller.getState().transcript.filter((entry) => entry.kind === 'system');
    expect(notices.filter((entry) => entry.text === INTERRUPTED_NOTICE)).toHaveLength(1);
    expect(notices.find((entry) => entry.text === INTERRUPTED_NOTICE)?.noticeKey).toBeTruthy();
    expect(store.saves.length).toBeGreaterThan(0);
    expect(store.saves[store.saves.length - 1]?.notices).toEqual([INTERRUPTED_NOTICE, 'Another notice']);
  });

  it('appends one notice per interruption event and allows a later new notice only after new activity', () => {
    const record = makeRecord({ messages: [{ role: 'user', content: 'first' }] });
    expect(appendNoticeToRecord(record, INTERRUPTED_NOTICE)).toBe(true);
    expect(appendNoticeToRecord(record, INTERRUPTED_NOTICE)).toBe(false);
    expect(record.notices).toEqual([INTERRUPTED_NOTICE]);

    record.messages.push({ role: 'user', content: 'continue' });
    expect(appendNoticeToRecord(record, INTERRUPTED_NOTICE)).toBe(true);
    expect(record.notices).toEqual([INTERRUPTED_NOTICE, INTERRUPTED_NOTICE]);
    expect(appendNoticeToRecord(record, INTERRUPTED_NOTICE)).toBe(false);
  });

  it('repeated daemon stop/recovery cycles persist only one interrupted notice until new activity', async () => {
    const h: DaemonHarness = await createDaemonHarness();
    cleanups.push(h.cleanup);
    const gate = new Deferred();
    h.api.enqueue('stop cycle', streamingBehavior(['partial ', 'never'], { gate: gate.promise, splitAt: 1 }));
    const client = new InProcessDaemonClient(h.core);
    cleanups.push(() => client.close());
    const controller = await DaemonSessionController.createAndAttach(client, { cwd: h.dir });
    cleanups.push(() => controller.dispose());
    const id = controller.attachedSessionId;
    await controller.submit('stop cycle');
    await waitFor(() => controller.getState().transcript.some((entry) => entry.text.includes('partial ')));
    await h.core.flushMeta();
    gate.resolve();

    const first = await h.core.shutdown();
    expect(first.interrupted.map((session) => session.id)).toContain(id);
    const recordAfterStop = await h.sessions.load(id);
    expect(
      recordAfterStop?.notices?.filter((notice) => normalizeNoticeText(notice) === normalizeNoticeText(INTERRUPTED_NOTICE)),
    ).toHaveLength(1);

    const recovered1 = await h.makeCore();
    cleanups.push(async () => {
      await recovered1.shutdown().catch(() => undefined);
      await recovered1.flushMeta().catch(() => undefined);
    });
    expect(
      recovered1.recoveredInterruptedSessions.map((session) => session.id),
    ).toContain(id);
    const recordAfterRecover1 = await h.sessions.load(id);
    expect(recordAfterRecover1?.notices).toEqual([INTERRUPTED_NOTICE]);

    const recovered2 = await h.makeCore();
    cleanups.push(async () => {
      await recovered2.shutdown().catch(() => undefined);
      await recovered2.flushMeta().catch(() => undefined);
    });
    const recordAfterRecover2 = await h.sessions.load(id);
    expect(recordAfterRecover2?.notices).toEqual([INTERRUPTED_NOTICE]);

    const replayClient = new InProcessDaemonClient(recovered2);
    cleanups.push(() => replayClient.close());
    const replayed = await DaemonSessionController.attach(replayClient, id, { cwd: h.dir });
    cleanups.push(() => replayed.dispose());
    expect(
      replayed
        .getState()
        .transcript.filter((entry) => entry.kind === 'system' && entry.text === INTERRUPTED_NOTICE),
    ).toHaveLength(1);
  });

  it('re-interrupting after a new message adds a new notice once, not an adjacent duplicate', () => {
    const record = makeRecord({ messages: [{ role: 'user', content: 'first turn' }] });
    expect(appendNoticeToRecord(record, CLIENT_EXIT_NOTICE)).toBe(true);
    expect(appendNoticeToRecord(record, CLIENT_EXIT_NOTICE)).toBe(false);
    record.messages.push({ role: 'user', content: 'second turn' });
    expect(appendNoticeToRecord(record, CLIENT_EXIT_NOTICE)).toBe(true);
    expect(appendNoticeToRecord(record, CLIENT_EXIT_NOTICE)).toBe(false);
    expect(record.notices).toEqual([CLIENT_EXIT_NOTICE, CLIENT_EXIT_NOTICE]);
    expect(record.noticeAnchors).toEqual([1, 2]);
  });

  it('attach and replay frames render the interrupted notice exactly once', async () => {
    const h: DaemonHarness = await createDaemonHarness();
    cleanups.push(h.cleanup);
    await h.sessions.save(
      makeRecord({
        id: 'legacy-duplicate',
        notices: [INTERRUPTED_NOTICE, INTERRUPTED_NOTICE],
      }),
    );
    const client = new InProcessDaemonClient(h.core);
    cleanups.push(() => client.close());
    const controller = await DaemonSessionController.attach(client, 'legacy-duplicate', { cwd: h.dir });
    cleanups.push(() => controller.dispose());
    expect(
      controller.getState().transcript.filter((entry) => entry.text === INTERRUPTED_NOTICE),
    ).toHaveLength(1);

    const view = render(
      <App
        controller={controller}
        dispatcher={new NoopDispatcher()}
        version="0.12.4"
        theme={plain}
        mode="fullscreen"
        size={{ columns: 200, rows: 30 }}
        animateBanner={false}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(120);
    const frame = stripAnsi(view.lastFrame() ?? '');
    expect(occurrences(frame, 'Interrupted: the OrdoDev daemon stopped')).toBe(1);
    view.unmount();

    const replayClient = new InProcessDaemonClient(h.core);
    cleanups.push(() => replayClient.close());
    const replayed = await DaemonSessionController.attach(replayClient, 'legacy-duplicate', { cwd: h.dir });
    cleanups.push(() => replayed.dispose());
    const replayView = render(
      <App
        controller={replayed}
        dispatcher={new NoopDispatcher()}
        version="0.12.4"
        theme={plain}
        mode="fullscreen"
        size={{ columns: 200, rows: 30 }}
        animateBanner={false}
        history={createMemoryHistoryStore()}
      />,
    );
    await wait(120);
    const replayFrame = stripAnsi(replayView.lastFrame() ?? '');
    expect(occurrences(replayFrame, 'Interrupted: the OrdoDev daemon stopped')).toBe(1);
    replayView.unmount();
  });
});
