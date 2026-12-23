import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import { App } from '../src/ui/app.js';
import { SessionPicker } from '../src/ui/components/SessionPicker.js';
import { resolveTheme } from '../src/ui/theme.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import type { SessionSummary } from '../src/core/types.js';
import { DaemonSessionController } from '../src/daemon/client.js';
import type { LiveSessionSummary } from '../src/daemon/protocol.js';
import {
  Deferred,
  createDaemonHarness,
  streamingBehavior,
  toolCallBehavior,
  waitFor,
  type DaemonHarness,
} from './helpers/daemonHarness.js';

const theme = resolveTheme({}, false);

class StaticDispatcher implements CommandDispatcher {
  result: CommandResult = { lines: [] };
  async dispatch(_invocation: SlashInvocation): Promise<CommandResult> {
    return this.result;
  }
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  cleanup();
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function harness(): Promise<DaemonHarness> {
  const h = await createDaemonHarness();
  cleanups.push(h.cleanup);
  return h;
}

function wait(ms = 30): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('daemon TUI smoke tests', () => {
  it('shows running-session count and another session approval indicator in the status bar', async () => {
    const h = await harness();
    const runGate = new Deferred();
    h.api.enqueue('background run', streamingBehavior(['run-1 ', 'run-2'], { gate: runGate.promise, splitAt: 1 }));
    h.api.enqueue(
      'background approval',
      toolCallBehavior([{ id: 'w1', name: 'write_file', arguments: { path: 'x.txt' } }]),
    );
    const viewed = await DaemonSessionController.createAndAttach(h.client, { cwd: h.dir });
    cleanups.push(async () => viewed.dispose());
    const runningId = (await h.client.request<{ id: string }>('create', { cwd: h.dir })).id;
    const approvalId = (await h.client.request<{ id: string }>('create', { cwd: h.dir })).id;
    await h.client.request('send', { sessionId: runningId, text: 'background run' });
    await waitFor(() => viewed.getState().status === 'idle');
    await waitFor(async () => {
      const list = await h.client.request<{ sessions: LiveSessionSummary[] }>('list');
      return list.sessions.find((session) => session.id === runningId)?.state === 'running';
    });
    await h.client.request('send', { sessionId: approvalId, text: 'background approval' });
    await waitFor(async () => {
      const list = await h.client.request<{ sessions: LiveSessionSummary[] }>('list');
      return list.sessions.find((session) => session.id === approvalId)?.state === 'waiting_approval';
    });

    const view = render(
      <App
        controller={viewed}
        dispatcher={new StaticDispatcher()}
        version="0.9.0"
        theme={theme}
        size={{ columns: 110, rows: 30 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await waitFor(() => (view.lastFrame() ?? '').includes('running'));
    await wait(60);
    let frame = view.lastFrame() ?? '';
    expect(frame).toContain('● 1 running');
    expect(frame).toContain('needs approval');
    expect(frame).toContain('Ctrl+Q detach');
    expect(frame).not.toContain('deepseek');

    await h.client.request('cancel', { sessionId: approvalId });
    runGate.resolve();
    await h.core.waitForIdle(runningId);
    await h.core.waitForIdle(approvalId);
    view.unmount();
  });

  it('shows live per-row states in the sessions picker and keeps the open picker live', async () => {
    const staticView = render(
      <SessionPicker
        sessions={[
          {
            id: 'sess-run',
            title: 'Running task',
            updatedAt: '2026-01-01T00:00:00.000Z',
            messageCount: 3,
            state: 'running',
          },
          {
            id: 'sess-idle',
            title: 'Idle task',
            updatedAt: '2026-01-01T00:00:00.000Z',
            messageCount: 1,
            state: 'idle',
          },
          {
            id: 'sess-approval',
            title: 'Approval task',
            updatedAt: '2026-01-01T00:00:00.000Z',
            messageCount: 2,
            state: 'waiting_approval',
          },
        ]}
        selectedIndex={0}
        width={90}
        theme={theme}
        now={new Date('2026-01-02T00:00:00.000Z')}
      />,
    );
    const componentFrame = staticView.lastFrame() ?? '';
    expect(componentFrame).toContain('sess-run');
    expect(componentFrame).toContain('running');
    expect(componentFrame).toContain('sess-idle');
    expect(componentFrame).toContain('idle');
    expect(componentFrame).toContain('sess-approval');
    expect(componentFrame).toContain('needs approval');
    staticView.unmount();

    const h = await harness();
    const gate = new Deferred();
    h.api.enqueue('bg picker', streamingBehavior(['p1 ', 'p2'], { gate: gate.promise, splitAt: 1 }));
    const viewed = await DaemonSessionController.createAndAttach(h.client, { cwd: h.dir });
    cleanups.push(async () => viewed.dispose());
    const bgId = (await h.client.request<{ id: string }>('create', { cwd: h.dir })).id;
    await h.client.request('send', { sessionId: bgId, text: 'bg picker' });
    await waitFor(async () => {
      const list = await h.client.request<{ sessions: LiveSessionSummary[] }>('list');
      return list.sessions.find((session) => session.id === bgId)?.state === 'running';
    });
    await h.client.request('rename', { sessionId: bgId, title: 'Background picker task' });
    const dispatcher = new StaticDispatcher();
    const live = await viewed.listSessions();
    dispatcher.result = {
      lines: [],
      effect: { type: 'show-sessions', sessions: live as SessionSummary[] },
    };
    const view = render(
      <App
        controller={viewed}
        dispatcher={dispatcher}
        version="0.9.0"
        theme={theme}
        size={{ columns: 100, rows: 30 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await waitFor(() => (view.lastFrame() ?? '').includes('running'));
    view.stdin.write('/sessions');
    await wait();
    view.stdin.write('\r');
    await waitFor(() => (view.lastFrame() ?? '').includes('Background picker task'));
    let pickerFrame = view.lastFrame() ?? '';
    expect(pickerFrame).toContain('Sessions');
    expect(pickerFrame).toContain(bgId);
    const runningRow = pickerFrame.split('\n').find((line) => line.includes('Background picker task')) ?? '';
    expect(runningRow).toContain('running');

    gate.resolve();
    await h.core.waitForIdle(bgId);
    await waitFor(() => {
      const frame = view.lastFrame() ?? '';
      const row = frame.split('\n').find((line) => line.includes('Background picker task')) ?? '';
      return row.includes('idle');
    });
    pickerFrame = view.lastFrame() ?? '';
    expect(pickerFrame).toContain('Background picker task');
    const updatedRow = pickerFrame.split('\n').find((line) => line.includes('Background picker task')) ?? '';
    expect(updatedRow).toContain('idle');
    expect(updatedRow).not.toContain('running');
    view.unmount();
  });

  it('Ctrl+Q detaches without stopping the daemon session and a later attach sees the finished result', async () => {
    const h = await harness();
    const gate = new Deferred();
    h.api.enqueue('detach me', streamingBehavior(['one-', 'two-', 'three'], { gate: gate.promise, splitAt: 1 }));
    const controller = await DaemonSessionController.createAndAttach(h.client, { cwd: h.dir });
    const id = controller.attachedSessionId;
    await controller.submit('detach me');
    await waitFor(() => controller.getState().transcript.some((entry) => entry.text.includes('one-')));
    const view = render(
      <App
        controller={controller}
        dispatcher={new StaticDispatcher()}
        version="0.9.0"
        theme={theme}
        size={{ columns: 100, rows: 24 }}
        history={createMemoryHistoryStore()}
      />,
    );
    await waitFor(() => (view.lastFrame() ?? '').includes('one-'));
    view.stdin.write('\x11');
    await wait(50);
    expect(controller.getState().status).toBe('exited');
    const stillRunning = await h.client.request<{ sessions: LiveSessionSummary[] }>('list');
    expect(stillRunning.sessions.find((session) => session.id === id)?.state).toBe('running');

    gate.resolve();
    await h.core.waitForIdle(id);
    const after = await h.client.request<{ sessions: LiveSessionSummary[] }>('list');
    expect(after.sessions.find((session) => session.id === id)?.state).toBe('idle');

    const reattached = await DaemonSessionController.attach(h.client, id, { cwd: h.dir });
    cleanups.push(async () => reattached.dispose());
    const text = reattached
      .getState()
      .transcript.filter((entry) => entry.kind === 'assistant')
      .map((entry) => entry.text)
      .join('');
    expect(text).toBe('one-two-three');
    view.unmount();
  });
});
