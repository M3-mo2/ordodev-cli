import React from 'react';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import type { LiveSessionSummary } from '../src/daemon/protocol.js';
import { InProcessDaemonClient, DaemonSessionController } from '../src/daemon/client.js';
import { App } from '../src/ui/app.js';
import { runInkApp } from '../src/ui/render.js';
import { resolveTheme } from '../src/ui/theme.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import {
  Deferred,
  createDaemonHarness,
  streamingBehavior,
  waitFor,
  type DaemonHarness,
} from './helpers/daemonHarness.js';

const plain = resolveTheme({ NO_COLOR: '1' }, false);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class ExitDispatcher implements CommandDispatcher {
  async dispatch(invocation: SlashInvocation): Promise<CommandResult> {
    if (invocation.name === 'quit' || invocation.name === 'exit') {
      return { lines: [], effect: { type: 'quit' } };
    }
    if (invocation.name === 'new') return { lines: [], effect: { type: 'new' } };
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

async function harness(): Promise<DaemonHarness> {
  const h = await createDaemonHarness();
  cleanups.push(h.cleanup);
  return h;
}

interface RunningSetup {
  client: InProcessDaemonClient;
  controller: DaemonSessionController;
  id: string;
  gate: Deferred;
  prompt: string;
}

async function startRunning(h: DaemonHarness, prompt: string, prefix: string): Promise<RunningSetup> {
  const gate = new Deferred();
  h.api.enqueue(prompt, streamingBehavior([`${prefix}-1 `, `${prefix}-2`], { gate: gate.promise, splitAt: 1 }));
  const client = new InProcessDaemonClient(h.core);
  cleanups.push(() => client.close());
  const controller = await DaemonSessionController.createAndAttach(client, { cwd: h.dir });
  cleanups.push(() => controller.dispose());
  const id = controller.attachedSessionId;
  await controller.submit(prompt);
  await waitFor(() => controller.getState().transcript.some((entry) => entry.text.includes(`${prefix}-1`)));
  return { client, controller, id, gate, prompt };
}

async function summaryFor(h: DaemonHarness, id: string): Promise<LiveSessionSummary | undefined> {
  const result = await h.client.request<{ sessions: LiveSessionSummary[] }>('list');
  return result.sessions.find((session) => session.id === id);
}

async function daemonRunning(h: DaemonHarness): Promise<boolean> {
  return (await h.client.request<{ running: boolean }>('status')).running;
}

function renderApp(controller: DaemonSessionController) {
  return render(
    <App
      controller={controller}
      dispatcher={new ExitDispatcher()}
      version="0.12.3"
      theme={plain}
      mode="inline"
      sticky
      size={{ columns: 100, rows: 24 }}
      animateBanner={false}
      history={createMemoryHistoryStore()}
    />,
  );
}

describe('exit stops running sessions (default)', () => {
  const paths: Array<{ name: string; exit: (view: ReturnType<typeof renderApp>) => Promise<void> }> = [
    {
      name: '/quit',
      exit: async (view) => {
        view.stdin.write('/quit');
        await wait(30);
        view.stdin.write('\r');
        await wait(50);
      },
    },
    {
      name: '/exit',
      exit: async (view) => {
        view.stdin.write('/exit');
        await wait(30);
        view.stdin.write('\r');
        await wait(50);
      },
    },
    {
      name: 'Ctrl+Q',
      exit: async (view) => {
        view.stdin.write('\x11');
        await wait(50);
      },
    },
  ];

  for (const path of paths) {
    it(`${path.name} cancels the live turn, persists an interrupted notice and stops the daemon`, async () => {
      const h = await harness();
      const running = await startRunning(h, 'active prompt', 'active');
      const view = renderApp(running.controller);
      await wait(100);
      await path.exit(view);
      await waitFor(() => running.controller.getState().status === 'exited');
      await waitFor(async () => (await daemonRunning(h)) === false);
      await waitFor(async () => (await summaryFor(h, running.id))?.state === 'idle');
      const record = await h.sessions.load(running.id);
      expect(record?.notices?.some((notice) => /Interrupted/i.test(notice))).toBe(true);
      expect(record?.messages.some((message) => message.role === 'user' && message.content === 'active prompt')).toBe(true);
      running.gate.resolve();
      view.unmount();
    });
  }

  it('Ctrl+C while idle cancels background sessions owned by the same client and stops the daemon', async () => {
    const h = await harness();
    const running = await startRunning(h, 'background prompt', 'bg');
    await running.controller.newSession();
    const newId = running.controller.attachedSessionId;
    expect(newId).not.toBe(running.id);
    expect((await summaryFor(h, running.id))?.state).toBe('running');
    expect((await summaryFor(h, newId))?.state).toBe('idle');

    const view = renderApp(running.controller);
    await wait(80);
    view.stdin.write('\x03');
    await wait(50);
    await waitFor(() => running.controller.getState().status === 'exited');
    await waitFor(async () => (await daemonRunning(h)) === false);
    await waitFor(async () => (await summaryFor(h, running.id))?.state === 'idle');
    const record = await h.sessions.load(running.id);
    expect(record?.notices?.some((notice) => /Interrupted/i.test(notice))).toBe(true);
    running.gate.resolve();
    view.unmount();
  });

  it('two clients: exiting one cancels only its own session and leaves the other client running', async () => {
    const h = await harness();
    const gateA = new Deferred();
    const gateB = new Deferred();
    h.api.enqueue('client a', streamingBehavior(['a-1 ', 'a-2'], { gate: gateA.promise, splitAt: 1 }));
    h.api.enqueue('client b', streamingBehavior(['b-1 ', 'b-2'], { gate: gateB.promise, splitAt: 1 }));
    const clientA = new InProcessDaemonClient(h.core);
    const clientB = new InProcessDaemonClient(h.core);
    cleanups.push(() => clientA.close());
    cleanups.push(() => clientB.close());
    const controllerA = await DaemonSessionController.createAndAttach(clientA, { cwd: h.dir });
    const controllerB = await DaemonSessionController.createAndAttach(clientB, { cwd: h.dir });
    cleanups.push(() => controllerA.dispose());
    cleanups.push(() => controllerB.dispose());
    const idA = controllerA.attachedSessionId;
    const idB = controllerB.attachedSessionId;
    await controllerA.submit('client a');
    await controllerB.submit('client b');
    await waitFor(
      () =>
        controllerA.getState().transcript.some((entry) => entry.text.includes('a-1')) &&
        controllerB.getState().transcript.some((entry) => entry.text.includes('b-1')),
    );

    await controllerA.quit();
    await controllerA.shutdown();
    await waitFor(async () => (await summaryFor(h, idA))?.state === 'idle');
    expect((await summaryFor(h, idB))?.state).toBe('running');
    expect(await daemonRunning(h)).toBe(true);
    const recordA = await h.sessions.load(idA);
    expect(recordA?.notices?.some((notice) => /Interrupted/i.test(notice))).toBe(true);

    gateB.resolve();
    await waitFor(
      () =>
        controllerB.getState().status === 'idle' &&
        controllerB.getState().transcript.some((entry) => entry.text.includes('b-2')),
    );
    const textB = controllerB
      .getState()
      .transcript.filter((entry) => entry.kind === 'assistant')
      .map((entry) => entry.text)
      .join('');
    expect(textB).toBe('b-1 b-2');
    gateA.resolve();
    await controllerB.quit();
    await controllerB.shutdown();
    await waitFor(async () => (await daemonRunning(h)) === false);
  });

  it('ORDODEV_KEEP_SESSIONS=1 restores the old detach behaviour (session keeps running)', async () => {
    const previous = process.env.ORDODEV_KEEP_SESSIONS;
    process.env.ORDODEV_KEEP_SESSIONS = '1';
    try {
      const h = await harness();
      const running = await startRunning(h, 'keep alive', 'keep');
      await running.controller.quit();
      await running.controller.shutdown();
      await wait(50);
      expect(running.controller.getState().status).toBe('exited');
      expect((await summaryFor(h, running.id))?.state).toBe('running');
      expect(await daemonRunning(h)).toBe(true);
      running.gate.resolve();
      await h.core.waitForIdle(running.id);
      expect((await summaryFor(h, running.id))?.state).toBe('idle');
    } finally {
      if (previous === undefined) delete process.env.ORDODEV_KEEP_SESSIONS;
      else process.env.ORDODEV_KEEP_SESSIONS = previous;
    }
  });

  it.each([['SIGTERM'], ['SIGHUP']] as const)('%s exits, stops the live turn and shuts the daemon down', async (signal) => {
    class FakeStdout extends EventEmitter {
      isTTY = true;
      columns = 80;
      rows = 24;
      chunks: string[] = [];
      write = (data: string | Uint8Array): boolean => {
        this.chunks.push(typeof data === 'string' ? data : Buffer.from(data).toString('utf8'));
        return true;
      };
    }
    class FakeStdin extends EventEmitter {
      isTTY = true;
      setEncoding(): void {}
      setRawMode(): void {}
      resume(): void {}
      pause(): void {}
      ref(): void {}
      unref(): void {}
      read = (): string | null => null;
    }
    const h = await harness();
    const running = await startRunning(h, 'signal prompt', 'sig');
    const stdout = new FakeStdout();
    const stdin = new FakeStdin();
    const promise = runInkApp(running.controller, {
      version: '0.12.3',
      dispatcher: new ExitDispatcher(),
      history: createMemoryHistoryStore(),
      env: { TERM: 'xterm-256color', ORDODEV_STICKY: '0' },
      stdout: stdout as unknown as NodeJS.WriteStream,
      stdin: stdin as unknown as NodeJS.ReadStream,
    });
    await waitFor(() => running.controller.getState().transcript.some((entry) => entry.text.includes('sig-1')));
    process.emit(signal as 'SIGTERM' | 'SIGHUP');
    const outcome = await Promise.race([promise, wait(1500).then(() => null)]);
    expect(outcome).toEqual({ type: 'quit' });
    await waitFor(async () => (await daemonRunning(h)) === false);
    await waitFor(async () => (await summaryFor(h, running.id))?.state === 'idle');
    const record = await h.sessions.load(running.id);
    expect(record?.notices?.some((notice) => /Interrupted/i.test(notice))).toBe(true);
    expect(stdout.chunks.join('')).toContain('Goodbye.');
    running.gate.resolve();
  });
});
