import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, afterEach } from 'vitest';
import type { CliIO, CliServices } from '../src/cli/context.js';
import { runCli } from '../src/cli/program.js';
import { resolveConfig } from '../src/config/config.js';
import { resolveDaemonPaths, resolvePaths } from '../src/config/paths.js';
import { DaemonSessionController } from '../src/daemon/client.js';
import { DaemonCore } from '../src/daemon/core.js';
import {
  cleanupStaleSocket,
  daemonSpawnArgs,
  daemonSpawnOptions,
  ensureDaemon,
  isProcessAlive,
} from '../src/daemon/lifecycle.js';
import {
  DaemonRpcError,
  JsonLineDecoder,
  encodeMessage,
  type HelloResult,
  type LiveSessionSummary,
  type SubscribeResult,
} from '../src/daemon/protocol.js';
import { DaemonServer } from '../src/daemon/server.js';
import { DaemonClient } from '../src/daemon/client.js';
import { OrdoAgentController } from '../src/engine/agentController.js';
import { resolvePaths as _resolvePaths } from '../src/config/paths.js';
import { MemoryCredentialStore } from './helpers/fakes.js';
import {
  Deferred,
  createDaemonHarness,
  rawSubscribe,
  streamingBehavior,
  toolCallBehavior,
  waitFor,
  type DaemonHarness,
} from './helpers/daemonHarness.js';

void _resolvePaths;

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

async function harness(options?: Parameters<typeof createDaemonHarness>[0]): Promise<DaemonHarness> {
  const h = await createDaemonHarness(options);
  cleanups.push(h.cleanup);
  return h;
}

async function createSession(
  client: DaemonHarness['client'],
  cwd: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const result = await client.request<{ id: string }>('create', { cwd, ...extra });
  return result.id;
}

async function getSummary(
  client: DaemonHarness['client'],
  id: string,
): Promise<LiveSessionSummary | undefined> {
  const result = await client.request<{ sessions: LiveSessionSummary[] }>('list');
  return result.sessions.find((session) => session.id === id);
}

describe('daemon IPC protocol', () => {
  it('round-trips newline-delimited JSON across split chunks', () => {
    const decoder = new JsonLineDecoder();
    const payload =
      encodeMessage({ id: '1', method: 'hello', params: { version: '0.9.0' } }) +
      encodeMessage({ id: '2', method: 'ping' });
    const split = Math.floor(payload.length / 2);
    const first = decoder.feed(payload.slice(0, split));
    const second = decoder.feed(payload.slice(split));
    expect(first.length + second.length).toBe(2);
    expect([...first, ...second]).toEqual([
      { id: '1', method: 'hello', params: { version: '0.9.0' } },
      { id: '2', method: 'ping' },
    ]);
  });

  it('serves RPC requests and structured errors over a real local socket', async () => {
    const h = await harness();
    const server = await DaemonServer.start(h.core);
    cleanups.push(async () => {
      await server.close();
    });
    const client = await DaemonClient.connect(h.daemonPaths.socketPath, { autoReconnect: false });
    cleanups.push(async () => client.close());
    const hello = await client.request<HelloResult>('hello', { version: '0.9.0' });
    expect(hello.version).toBe('0.9.0');
    expect(hello.protocol).toBe(1);
    expect(hello.maxSessions).toBe(8);
    const ping = await client.request<{ pong: boolean }>('ping');
    expect(ping.pong).toBe(true);
    await expect(client.request('nope')).rejects.toMatchObject({ code: 'unknown_method' });
    const pidFile = await fsp.readFile(h.daemonPaths.pidFile, 'utf8');
    const versionFile = await fsp.readFile(h.daemonPaths.versionFile, 'utf8');
    expect(pidFile.trim()).toBe(String(process.pid));
    expect(versionFile.trim()).toBe('0.9.0');
  });

  it('builds Windows named-pipe paths and detached spawn options with mocked platform', () => {
    const paths = resolvePaths({ home: '/home/test/.ordodev', apiBase: undefined, token: undefined, debug: false });
    const win = resolveDaemonPaths({ home: '/home/test/.ordodev', apiBase: undefined, token: undefined, debug: false }, paths, 'win32');
    expect(win.socketPath).toMatch(/^\\\\\.\\pipe\\ordodev-/);
    expect(daemonSpawnOptions('win32')).toMatchObject({
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
    expect(daemonSpawnArgs('/app/dist/main.js', 'win32')).toEqual([
      '/app/dist/main.js',
      'daemon',
      'run',
      '--foreground',
    ]);
    expect(daemonSpawnArgs('/app/src/main.ts', 'linux')).toContain('--experimental-strip-types');
  });

  it('uses the XDG_RUNTIME_DIR socket on POSIX and falls back to ~/.ordodev/daemon.sock', () => {
    const appPaths = resolvePaths({ home: '/home/test/.ordodev', apiBase: undefined, token: undefined, debug: false });
    const previous = process.env.XDG_RUNTIME_DIR;
    try {
      delete process.env.XDG_RUNTIME_DIR;
      const fallback = resolveDaemonPaths(
        { home: '/home/test/.ordodev', apiBase: undefined, token: undefined, debug: false },
        appPaths,
        'linux',
      );
      expect(fallback.socketPath).toBe(join('/home/test/.ordodev', 'daemon.sock'));
      process.env.XDG_RUNTIME_DIR = '/run/user/1234';
      const xdg = resolveDaemonPaths(
        { home: '/home/test/.ordodev', apiBase: undefined, token: undefined, debug: false },
        appPaths,
        'linux',
      );
      expect(xdg.socketPath).toBe(join('/run/user/1234', `ordodev-${process.getuid?.() ?? 'user'}.sock`));
    } finally {
      if (previous === undefined) delete process.env.XDG_RUNTIME_DIR;
      else process.env.XDG_RUNTIME_DIR = previous;
    }
  });
});

describe('daemon concurrent sessions', () => {
  it('runs two sessions concurrently, keeps outputs isolated, and cancels one without affecting the other', async () => {
    const h = await harness();
    const gateA = new Deferred();
    const gateB = new Deferred();
    h.api.enqueue('alpha', streamingBehavior(['alpha-1 ', 'alpha-2 ', 'alpha-3'], { gate: gateA.promise, splitAt: 1 }));
    h.api.enqueue('beta', streamingBehavior(['beta-1 ', 'beta-2 ', 'beta-3'], { gate: gateB.promise, splitAt: 1 }));

    const idA = await createSession(h.client, h.dir);
    const idB = await createSession(h.client, h.dir);
    const rawA = await rawSubscribe(h.client, idA);
    const rawB = await rawSubscribe(h.client, idB);
    cleanups.push(async () => {
      await rawA.unsubscribe();
      await rawB.unsubscribe();
    });
    const ctrlA = await DaemonSessionController.attach(h.client, idA, { cwd: h.dir });
    const ctrlB = await DaemonSessionController.attach(h.client, idB, { cwd: h.dir });

    await Promise.all([ctrlA.submit('alpha'), ctrlB.submit('beta')]);
    await waitFor(() => {
      const a = ctrlA.getState();
      const b = ctrlB.getState();
      return (
        a.status === 'streaming' &&
        b.status === 'streaming' &&
        a.transcript.some((entry) => entry.text.includes('alpha-1')) &&
        b.transcript.some((entry) => entry.text.includes('beta-1'))
      );
    });
    expect(await getSummary(h.client, idA)).toMatchObject({ state: 'running' });
    expect(await getSummary(h.client, idB)).toMatchObject({ state: 'running' });

    ctrlA.interrupt();
    await waitFor(() => ctrlA.getState().status === 'idle');
    expect(ctrlA.getState().transcript.at(-1)).toMatchObject({ kind: 'system', text: 'Interrupted.' });
    expect(ctrlB.getState().status).toBe('streaming');

    gateB.resolve();
    await waitFor(() => ctrlB.getState().status === 'idle');
    const betaText = ctrlB.getState().transcript.filter((e) => e.kind === 'assistant').map((e) => e.text).join('');
    expect(betaText).toBe('beta-1 beta-2 beta-3');
    expect(betaText).not.toContain('alpha');
    expect(ctrlA.getState().transcript.some((e) => e.text.includes('beta'))).toBe(false);

    const eventText = (events: typeof rawA.events) =>
      events
        .map((event) => {
          if (event.type === 'delta') return event.text;
          if (event.type === 'entry' || event.type === 'entry-update') {
            return event.entry.kind === 'assistant' ? event.entry.text : '';
          }
          return '';
        })
        .join('');
    expect(eventText(rawA.events)).toContain('alpha-1');
    expect(eventText(rawA.events)).not.toContain('beta');
    expect(eventText(rawB.events)).toContain('beta-1');
    expect(eventText(rawB.events)).not.toContain('alpha');
  });

  it('steers a send into the active session turn and runs tool commands without blocking another session', async () => {
    const toolGate = new Deferred();
    const h = await harness({
      toolExecute: async (call) => {
        if (call.name === 'run_command') {
          await toolGate.promise;
          return { ok: true, content: 'ok: done' };
        }
        return { ok: true, content: `ok: ${call.name}` };
      },
    });
    const idSlow = await createSession(h.client, h.dir, { yolo: true });
    const idFast = await createSession(h.client, h.dir);
    h.api.enqueue(
      'slow command',
      toolCallBehavior([{ id: 'c1', name: 'run_command', arguments: { command: 'sleep 10' } }]),
      streamingBehavior(['slow done']),
    );
    h.api.enqueue('fast prompt', streamingBehavior(['fast reply']));
    h.api.enqueue('queued prompt', streamingBehavior(['queued reply']));

    const slow = await DaemonSessionController.attach(h.client, idSlow, { cwd: h.dir });
    const fast = await DaemonSessionController.attach(h.client, idFast, { cwd: h.dir });
    await slow.submit('slow command');
    await waitFor(() =>
      slow.getState().transcript.some((entry) => entry.kind === 'tool' && entry.tool?.status === 'running'),
    );
    expect((await getSummary(h.client, idSlow))?.state).toBe('running');

    await fast.submit('fast prompt');
    await waitFor(() => fast.getState().status === 'idle');
    expect(fast.getState().transcript.some((entry) => entry.text.includes('fast reply'))).toBe(true);
    expect((await getSummary(h.client, idSlow))?.state).toBe('running');

    const queuedResult = await h.client.request<{ queued: boolean; steered?: boolean }>('send', {
      sessionId: idSlow,
      text: 'queued prompt',
    });
    expect(queuedResult).toMatchObject({ queued: false, steered: true });
    toolGate.resolve();
    await waitFor(() => slow.getState().status === 'idle' && slow.getState().transcript.some((e) => e.text.includes('queued reply')));
    expect(slow.getState().transcript.some((entry) => entry.kind === 'tool' && entry.tool?.status === 'done')).toBe(true);
    expect(slow.getState().transcript.some((entry) => entry.text.includes('queued reply'))).toBe(true);
  });
});

describe('/new while a session is running', () => {
  it('keeps the old session advancing in the daemon and gives the new session a fresh id/transcript/status', async () => {
    const h = await harness();
    const gate = new Deferred();
    h.api.enqueue('old work', streamingBehavior(['old-1 ', 'old-2 ', 'old-3'], { gate: gate.promise, splitAt: 2 }));
    const controller = await DaemonSessionController.createAndAttach(h.client, { cwd: h.dir });
    const oldId = controller.attachedSessionId;
    const raw = await rawSubscribe(h.client, oldId);
    cleanups.push(async () => raw.unsubscribe());

    await controller.submit('old work');
    await waitFor(() =>
      controller.getState().transcript.some((entry) => entry.text.includes('old-1 old-2')),
    );
    const switchSeq = raw.latestSeq();

    await controller.newSession();
    const newId = controller.attachedSessionId;
    expect(newId).not.toBe(oldId);
    expect(controller.getState()).toMatchObject({
      status: 'idle',
      sessionId: newId,
      transcript: [],
    });
    expect((await getSummary(h.client, oldId))?.state).toBe('running');
    expect((await getSummary(h.client, newId))?.state).toBe('idle');

    gate.resolve();
    await waitFor(() => raw.events.some((event) => event.type === 'delta' && event.text.includes('old-3')));
    const postSwitch = raw.events.filter((event) => event.seq > switchSeq);
    expect(postSwitch.length).toBeGreaterThan(0);
    expect(postSwitch.some((event) => event.type === 'delta' && event.text.includes('old-3'))).toBe(true);
    await h.core.waitForIdle(oldId);

    const oldAgain = await DaemonSessionController.attach(h.client, oldId, { cwd: h.dir });
    const oldText = oldAgain
      .getState()
      .transcript.filter((entry) => entry.kind === 'assistant')
      .map((entry) => entry.text)
      .join('');
    expect(oldText).toBe('old-1 old-2 old-3');
    expect(oldAgain.getState().status).toBe('idle');
    expect(controller.getState().transcript).toEqual([]);
  });
});

describe('detach, replay and reconnect', () => {
  it('finishes a turn after the client closes and replays from seq 0 or mid-seq on a new client', async () => {
    const h = await harness();
    const gate = new Deferred();
    h.api.enqueue('long turn', streamingBehavior(['a', 'b', 'c', 'd'], { gate: gate.promise, splitAt: 2 }));

    const c1 = new (await import('../src/daemon/client.js')).InProcessDaemonClient(h.core);
    const id = await createSession(c1, h.dir);
    const raw1 = await rawSubscribe(c1, id);
    await c1.request('send', { sessionId: id, text: 'long turn' });
    await waitFor(() => raw1.events.some((event) => event.type === 'delta' && event.text.includes('b')));
    c1.close();
    expect((await getSummary(h.client, id))?.state).toBe('running');

    gate.resolve();
    await h.core.waitForIdle(id);
    expect((await getSummary(h.client, id))?.state).toBe('idle');

    const c2 = new (await import('../src/daemon/client.js')).InProcessDaemonClient(h.core);
    cleanups.push(async () => c2.close());
    const replay = await rawSubscribe(c2, id, 0);
    cleanups.push(async () => replay.unsubscribe());
    expect(replay.events.length).toBeGreaterThan(4);
    expect(replay.events.map((event) => event.seq)).toEqual(
      replay.events.map((_event, index) => index + 1),
    );
    const replayedText = replay.events
      .map((event) => {
        if (event.type === 'delta') return event.text;
        if (event.type === 'entry' && event.entry.kind === 'assistant') return event.entry.text;
        return '';
      })
      .join('');
    expect(replayedText).toContain('abcd');
    const attached = await DaemonSessionController.attach(c2, id, { cwd: h.dir });
    const assistant = attached
      .getState()
      .transcript.filter((entry) => entry.kind === 'assistant')
      .map((entry) => entry.text)
      .join('');
    expect(assistant).toBe('abcd');

    const gate2 = new Deferred();
    h.api.enqueue('live turn', streamingBehavior(['x', 'y', 'z'], { gate: gate2.promise, splitAt: 1 }));
    await attached.submit('live turn');
    await waitFor(() =>
      attached.getState().transcript.some((entry) => entry.text.includes('x')),
    );
    const current = await c2.request<{ latestSeq: number }>('get', { sessionId: id });
    const mid = await rawSubscribe(c2, id, current.latestSeq);
    cleanups.push(async () => mid.unsubscribe());
    expect(mid.events.length).toBeLessThanOrEqual(1);
    gate2.resolve();
    await waitFor(() => attached.getState().status === 'idle');
    await waitFor(() => {
      const text = mid.events
        .filter((event): event is Extract<typeof event, { type: 'delta' }> => event.type === 'delta')
        .map((event) => event.text)
        .join('');
      return text.endsWith('z');
    });
    expect(mid.events.every((event) => event.seq > current.latestSeq)).toBe(true);
    expect(mid.events.some((event) => event.type === 'snapshot')).toBe(false);
    const midText = mid.events
      .filter((event): event is Extract<typeof event, { type: 'delta' }> => event.type === 'delta')
      .map((event) => event.text)
      .join('');
    expect(midText).toBe('yz');
  });
});

describe('approval sessions', () => {
  it('attaches to a waiting_approval session with pendingApproval and unblocks it on approval', async () => {
    const h = await harness();
    h.api.enqueue(
      'write please',
      toolCallBehavior([{ id: 'w1', name: 'write_file', arguments: { path: 'a.txt' } }]),
      streamingBehavior(['Wrote it.']),
    );
    const idWaiting = await createSession(h.client, h.dir);
    const idViewed = await createSession(h.client, h.dir);
    await h.client.request('send', { sessionId: idWaiting, text: 'write please' });
    await waitFor(async () => (await getSummary(h.client, idWaiting))?.state === 'waiting_approval');
    const summary = await getSummary(h.client, idWaiting);
    expect(summary?.pendingApproval?.tool).toBe('write_file');

    const viewer = await DaemonSessionController.attach(h.client, idViewed, { cwd: h.dir });
    await viewer.attachSession(idWaiting);
    expect(viewer.getState().status).toBe('awaiting_approval');
    expect(viewer.getState().pendingApproval).toMatchObject({ tool: 'write_file', target: 'a.txt' });

    viewer.approve(viewer.getState().pendingApproval!.id, 'once');
    await waitFor(() => viewer.getState().status === 'idle');
    expect(viewer.getState().pendingApproval).toBeNull();
    expect(viewer.getState().transcript.some((entry) => entry.kind === 'tool' && entry.tool?.status === 'done')).toBe(true);
    expect(viewer.getState().transcript.some((entry) => entry.text.includes('Wrote it.'))).toBe(true);
    expect((await getSummary(h.client, idWaiting))?.pendingApproval).toBeUndefined();
  });
});

describe('daemon lifecycle and recovery', () => {
  it('lazy-starts exactly one daemon when two clients race', async () => {
    const h = await harness();
    let server: DaemonServer | undefined;
    let spawns = 0;
    const opts = {
      socketPath: h.daemonPaths.socketPath,
      lockFile: h.daemonPaths.lockFile,
      clientVersion: '0.9.0',
      timeoutMs: 3000,
      pollMs: 15,
      spawnDaemon: () => {
        spawns += 1;
        setTimeout(() => {
          void DaemonServer.start(h.core).then((started) => {
            server = started;
          });
        }, 40);
      },
    };
    const [c1, c2] = await Promise.all([ensureDaemon(opts), ensureDaemon(opts)]);
    cleanups.push(async () => {
      c1.close();
      c2.close();
      await server?.close();
    });
    const h1 = await c1.request<HelloResult>('hello', { version: '0.9.0' });
    const h2 = await c2.request<HelloResult>('hello', { version: '0.9.0' });
    expect(spawns).toBe(1);
    expect(h1.instanceId).toBe(h2.instanceId);
    expect(h1.pid).toBe(h2.pid);
    await expect(fsp.access(h.daemonPaths.lockFile)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('cleans stale socket/lock files and fails clearly when the daemon cannot start', async () => {
    const h = await harness();
    const stalePath = join(h.dir, 'stale-standalone.sock');
    await fsp.writeFile(stalePath, 'dead');
    expect(await cleanupStaleSocket(stalePath, 'linux')).toBe(true);
    expect(await cleanupStaleSocket(join(h.dir, 'missing.sock'), 'linux')).toBe(false);
    expect(await cleanupStaleSocket(h.daemonPaths.socketPath, 'win32')).toBe(false);

    await fsp.writeFile(h.daemonPaths.socketPath, 'stale-socket');
    await fsp.writeFile(
      h.daemonPaths.lockFile,
      JSON.stringify({ pid: 999999, token: 'dead', createdAt: new Date().toISOString() }),
    );
    let server: DaemonServer | undefined;
    const client = await ensureDaemon({
      socketPath: h.daemonPaths.socketPath,
      lockFile: h.daemonPaths.lockFile,
      clientVersion: '0.9.0',
      timeoutMs: 2000,
      pollMs: 15,
      spawnDaemon: () => {
        void DaemonServer.start(h.core).then((started) => {
          server = started;
        });
      },
    });
    cleanups.push(async () => {
      client.close();
      await server?.close();
    });
    const hello = await client.request<HelloResult>('hello');
    expect(hello.version).toBe('0.9.0');
    expect(await cleanupStaleSocket(h.daemonPaths.socketPath, 'linux')).toBe(false);

    const unreachable = await ensureDaemon({
      socketPath: join(h.dir, 'missing.sock'),
      lockFile: join(h.dir, 'missing.lock'),
      clientVersion: '0.9.0',
      timeoutMs: 120,
      pollMs: 20,
      spawnDaemon: () => undefined,
    }).catch((error: unknown) => error);
    expect(unreachable).toBeInstanceOf(DaemonRpcError);
    expect((unreachable as DaemonRpcError).code).toBe('daemon_unreachable');
    expect((unreachable as DaemonRpcError).message).toContain('ordo daemon');
  });

  it('refuses version mismatch while active sessions run and restarts an idle daemon', async () => {
    const old = await harness({ version: '0.8.0' });
    const oldServer = await DaemonServer.start(old.core);
    let newServer: DaemonServer | undefined;
    cleanups.push(async () => {
      await oldServer.close();
      await newServer?.close();
    });
    const gate = new Deferred();
    old.api.enqueue('hold', streamingBehavior(['hold-1', 'hold-2'], { gate: gate.promise, splitAt: 0 }));
    const admin = await DaemonClient.connect(old.daemonPaths.socketPath, { autoReconnect: false });
    cleanups.push(async () => {
      admin.close();
      gate.resolve();
    });
    const created = await admin.request<{ id: string }>('create', { cwd: old.dir });
    await admin.request('send', { sessionId: created.id, text: 'hold' });
    await waitFor(async () => {
      const list = await admin.request<{ sessions: LiveSessionSummary[] }>('list');
      return list.sessions.find((session) => session.id === created.id)?.state === 'running';
    });
    const baseOpts = {
      socketPath: old.daemonPaths.socketPath,
      lockFile: old.daemonPaths.lockFile,
      timeoutMs: 3000,
      pollMs: 15,
      spawnDaemon: () => undefined,
    };
    await expect(
      ensureDaemon({ ...baseOpts, clientVersion: '0.9.0' }),
    ).rejects.toMatchObject({ code: 'version_mismatch' });
    const message = await ensureDaemon({ ...baseOpts, clientVersion: '0.9.0' }).catch(
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    expect(message).toContain('active session');
    expect(message).toContain('ordo daemon restart');
    // The old daemon is still alive and serving its running session.
    const stillThere = await admin.request<{ sessions: LiveSessionSummary[] }>('list');
    expect(stillThere.sessions.some((session) => session.id === created.id && session.state === 'running')).toBe(true);

    gate.resolve();
    await old.core.waitForIdle(created.id);
    await admin.request('delete', { sessionId: created.id });
    admin.close();
    const mismatchedIdle = await ensureDaemon({
      ...baseOpts,
      clientVersion: '0.9.0',
      spawnDaemon: () => {
        void (async () => {
          const core = await old.makeCore({ version: '0.9.0' });
          newServer = await DaemonServer.start(core);
        })();
      },
    });
    cleanups.push(async () => mismatchedIdle.close());
    const hello = await mismatchedIdle.request<HelloResult>('hello');
    expect(hello.version).toBe('0.9.0');
  });

  it('marks sessions interrupted after a crash and lets a new message resume them', async () => {
    const h = await harness();
    const gate = new Deferred();
    h.api.enqueue('crash mid turn', streamingBehavior(['partial ', 'never'], { gate: gate.promise, splitAt: 1 }));
    const id = await createSession(h.client, h.dir);
    await h.client.request('send', { sessionId: id, text: 'crash mid turn' });
    await waitFor(async () => (await getSummary(h.client, id))?.state === 'running');
    await h.core.flushMeta();
    const metaBefore = JSON.parse(await fsp.readFile(h.daemonPaths.stateFile, 'utf8')) as {
      sessions: Record<string, { state: string }>;
    };
    expect(metaBefore.sessions[id]?.state).toBe('running');

    const recoveredCore = await h.makeCore();
    expect(recoveredCore.recoveredInterruptedSessions.map((session) => session.id)).toContain(id);
    const client2 = new (await import('../src/daemon/client.js')).InProcessDaemonClient(recoveredCore);
    cleanups.push(async () => {
      client2.close();
      gate.resolve();
      await recoveredCore.shutdown().catch(() => undefined);
      await recoveredCore.flushMeta().catch(() => undefined);
      await h.core.shutdown().catch(() => undefined);
      await h.core.flushMeta().catch(() => undefined);
    });
    h.api.enqueue('continue', streamingBehavior(['resumed']));
    const controller = await DaemonSessionController.attach(client2, id, { cwd: h.dir });
    expect(controller.getState().transcript.some((entry) => entry.kind === 'system' && /Interrupted/i.test(entry.text))).toBe(true);
    expect(controller.getState().status).toBe('idle');
    await controller.submit('continue');
    await waitFor(() => controller.getState().status === 'idle' && controller.getState().transcript.some((e) => e.text.includes('resumed')));
    expect(controller.getState().transcript.some((entry) => entry.text === 'resumed')).toBe(true);

    const sessionFiles = await fsp.readdir(h.paths.sessionsDir);
    expect(sessionFiles.filter((name) => name.includes('.tmp-'))).toEqual([]);
    const stored = await h.sessions.load(id);
    expect(stored?.messages.some((message) => message.role === 'assistant' && message.content === 'resumed')).toBe(true);
  });

  it('refuses the 9th live session with a clear message and allows create after delete', async () => {
    const h = await harness({ maxSessions: 8 });
    const ids: string[] = [];
    for (let index = 0; index < 8; index += 1) {
      ids.push(await createSession(h.client, h.dir));
    }
    await expect(createSession(h.client, h.dir)).rejects.toMatchObject({
      code: 'session_limit',
      message: expect.stringContaining('Session limit reached (8/8'),
    });
    await expect(createSession(h.client, h.dir)).rejects.toMatchObject({
      message: expect.stringContaining('ORDODEV_MAX_SESSIONS'),
    });
    await h.client.request('delete', { sessionId: ids[0]! });
    const replacement = await createSession(h.client, h.dir);
    expect(replacement).toBeTruthy();
  });
});

describe('daemon CLI commands', () => {
  async function makeCliServices(h: DaemonHarness): Promise<{ services: CliServices; out: () => string; err: () => string }> {
    const ioState = { out: '', err: '' };
    const io: CliIO = {
      outLine: (text) => {
        ioState.out += `${text}\n`;
      },
      errLine: (text) => {
        ioState.err += `${text}\n`;
      },
      writeOut: (text) => {
        ioState.out += text;
      },
      writeErr: (text) => {
        ioState.err += text;
      },
    };
    const env = { home: h.home, apiBase: undefined, token: undefined, debug: false };
    const config = await resolveConfig(env, h.paths);
    const credentials = new MemoryCredentialStore('test-token');
    const tools = h.tools;
    const api = () =>
      ({
        startDeviceAuth: async () => {
          throw new Error('unused');
        },
        pollDeviceToken: async () => ({ status: 'pending' as const }),
        me: async () => h.api.meResponse,
        logout: async () => undefined,
        chat: async () => undefined,
      });
    const services: CliServices = {
      version: '0.9.0',
      paths: h.paths,
      cwd: h.dir,
      debug: false,
      config,
      io,
      credentials,
      api,
      sessions: h.sessions,
      clock: h.clock,
      makeController: (options) =>
        new OrdoAgentController({
          api: h.api,
          tools,
          sessions: h.sessions,
          clock: h.clock,
          cwd: options.cwd,
          approvalMode: options.approvalMode,
          yolo: options.yolo,
          autoApprove: options.autoApprove,
          record: options.record ?? null,
        }),
      getConfig: async () => undefined,
      setConfig: async () => undefined,
      listConfig: async () => ({}),
      useDaemon: true,
      spawnDaemon: () => undefined,
    };
    return { services, out: () => ioState.out, err: () => ioState.err };
  }

  it('lists sessions/status from the daemon, attaches, and stops cleanly', async () => {
    const h = await harness();
    const server = await DaemonServer.start(h.core);
    let stopped = false;
    cleanups.push(async () => {
      if (!stopped) await server.close();
    });
    const id = await createSession(h.client, h.dir);
    await h.client.request('rename', { sessionId: id, title: 'Daemon listed' });
    const cli = await makeCliServices(h);
    const previousSocket = process.env.ORDODEV_DAEMON_SOCKET;
    process.env.ORDODEV_DAEMON_SOCKET = h.daemonPaths.socketPath;
    cleanups.push(async () => {
      if (previousSocket === undefined) delete process.env.ORDODEV_DAEMON_SOCKET;
      else process.env.ORDODEV_DAEMON_SOCKET = previousSocket;
    });

    const listCode = await runCli(['sessions'], cli.services);
    expect(listCode).toBe(0);
    expect(cli.out()).toContain(id);
    expect(cli.out()).toContain('Daemon listed');
    expect(cli.out()).toContain('idle');

    const statusCode = await runCli(['daemon', 'status'], cli.services);
    expect(statusCode).toBe(0);
    expect(cli.out()).toContain('OrdoDev daemon running');
    expect(cli.out()).toContain('0.9.0');

    const attachCode = await runCli(['attach', id], cli.services);
    expect(attachCode).toBe(0);
    expect(cli.err()).toContain('Interactive mode requires a terminal');
    expect(
      (await h.client.request<{ summary: LiveSessionSummary }>('get', { sessionId: id })).summary.live,
    ).toBe(true);

    const stopCode = await runCli(['daemon', 'stop'], cli.services);
    stopped = true;
    expect(stopCode).toBe(0);
    expect(cli.out()).toContain('Stopped OrdoDev daemon');
    const statusAfter = await runCli(['daemon', 'status'], cli.services);
    expect(statusAfter).toBe(0);
    expect(cli.out()).toContain('not running');
  });

  it('auto-starts the daemon on demand for ordo sessions (lazy spawn)', async () => {
    const h = await harness();
    let server: DaemonServer | undefined;
    let spawns = 0;
    const cli = await makeCliServices(h);
    cli.services.spawnDaemon = () => {
      spawns += 1;
      setTimeout(() => {
        void DaemonServer.start(h.core).then((started) => {
          server = started;
        });
      }, 30);
    };
    const previousSocket = process.env.ORDODEV_DAEMON_SOCKET;
    process.env.ORDODEV_DAEMON_SOCKET = h.daemonPaths.socketPath;
    cleanups.push(async () => {
      if (previousSocket === undefined) delete process.env.ORDODEV_DAEMON_SOCKET;
      else process.env.ORDODEV_DAEMON_SOCKET = previousSocket;
      await server?.close();
    });
    const code = await runCli(['sessions'], cli.services);
    expect(code).toBe(0);
    expect(spawns).toBe(1);
    expect(cli.out()).toContain('No saved sessions.');
  });

  it('handles pid liveness helpers consistently', () => {
    expect(isProcessAlive(process.pid)).toBe(true);
    expect(isProcessAlive(999999)).toBe(false);
  });
});
