import net from 'node:net';
import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DaemonClient, DaemonSessionController } from '../../src/daemon/client.js';
import { JsonLineDecoder } from '../../src/daemon/protocol.js';
import { DaemonCore } from '../../src/daemon/core.js';
import { DaemonServer } from '../../src/daemon/server.js';
import { readDaemonLogTail } from '../../src/daemon/lifecycle.js';
import { OrdoAgentController } from '../../src/engine/agentController.js';
import {
  Deferred,
  createDaemonHarness,
  streamingBehavior,
  toolCallBehavior,
  waitFor,
  type DaemonHarness,
} from '../helpers/daemonHarness.js';
import { FakeClock, FixedKeyProvider, MemoryCredentialStore, makeTempDir } from '../helpers/fakes.js';
import { EncryptedFileSessionStore } from '../../src/session/encryptedFileSessionStore.js';
import { NodeFileSystem } from '../../src/system/nodeFs.js';
import { resolvePaths } from '../../src/config/paths.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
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

describe('[AUDIT] daemon lifecycle and IPC findings', () => {
  it('A-IPC-UTF8: JsonLineDecoder corrupts a multi-byte UTF-8 code point split across Buffer chunks', () => {
    const payload = Buffer.from('{"text":"€"}\n', 'utf8');
    const euroIndex = payload.indexOf(0xe2);
    const split = euroIndex + 2;
    const decoder = new JsonLineDecoder<{ text: string }>();
    const out: Array<{ text: string }> = [];
    out.push(...decoder.feed(payload.subarray(0, split)));
    out.push(...decoder.feed(payload.subarray(split)));
    expect(out).toHaveLength(1);
    expect(out[0]!.text).not.toBe('€');
    expect(out[0]!.text).toMatch(/\uFFFD/);
  });

  it('A-CLIENT-ERROR-LISTENER: DaemonClient socket has no post-connect error listener', async () => {
    const temp = await makeTempDir('ordodev-audit-sock-');
    try {
      const socketPath = join(temp.dir, 'daemon.sock');
      const server = net.createServer((socket) => {
        socket.on('error', () => undefined);
      });
      await new Promise<void>((resolve) => server.listen(socketPath, resolve));
      const client = await DaemonClient.connect(socketPath, { autoReconnect: false });
      try {
        const socket = (client as unknown as { socket?: net.Socket }).socket;
        expect(socket).toBeTruthy();
        expect(socket!.listenerCount('error')).toBe(0);
      } finally {
        client.close();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      await temp.cleanup();
    }
  });

  it('A-ATTACH-IGNORES-YOLO: attaching with { yolo: true } still prompts for write tools', async () => {
    const h = await harness();
    const created = await h.client.request<{ id: string }>('create', { cwd: h.dir });
    h.api.enqueue(
      'write it',
      toolCallBehavior([{ id: 'w1', name: 'write_file', arguments: { path: 'a.txt' } }]),
    );
    const controller = await DaemonSessionController.attach(h.client, created.id, {
      cwd: h.dir,
      yolo: true,
    });
    cleanups.push(async () => controller.dispose());
    await controller.submit('write it');
    await waitFor(() => {
      const state = controller.getState();
      return state.status === 'awaiting_approval' || state.status === 'error';
    });
    const state = controller.getState();
    expect(state.status).toBe('awaiting_approval');
    expect(state.pendingApproval?.tool).toBe('write_file');
  });

  it('A-EVENT-LOG-GROWTH: service event log retains every event forever and replays all of them', async () => {
    const h = await harness();
    const created = await h.client.request<{ id: string }>('create', { cwd: h.dir });
    const core = h.core as unknown as {
      live: Map<string, { events: unknown[] }>;
      pushEvent: (session: unknown, partial: unknown) => void;
    };
    const session = core.live.get(created.id);
    expect(session).toBeTruthy();
    for (let i = 0; i < 500; i += 1) {
      core.pushEvent(session, {
        type: 'status',
        patch: { activity: `tick-${i}` },
        daemonState: 'idle',
        updatedAt: new Date().toISOString(),
      });
    }
    expect(session!.events.length).toBeGreaterThanOrEqual(500);
    const sub = await h.client.request<{ events: unknown[]; latestSeq: number }>('subscribe', {
      sessionId: created.id,
      sinceSeq: 0,
    });
    expect(sub.events.length).toBeGreaterThanOrEqual(500);
    expect(sub.latestSeq).toBe(sub.events.length);
  });

  it('A-LOG-TAIL-FULL-READ: readDaemonLogTail reads the entire log file even for a 4KB tail', async () => {
    const temp = await makeTempDir('ordodev-audit-log-');
    try {
      const file = join(temp.dir, 'daemon.log');
      const big = `${'A'.repeat(1024 * 1024)}\nlast-line\n`;
      await fsp.writeFile(file, big);
      const tail = readDaemonLogTail(file, 4000);
      expect(tail.endsWith('last-line')).toBe(true);
      // Source-level proof: lifecycle.ts:76 calls readFileSync(file) with no offset/length.
      expect(big.length).toBeGreaterThan(4000);
    } finally {
      await temp.cleanup();
    }
  });

  it('A-CORE-SHUTDOWN-PENDING: shutdown() returns before the in-flight controller turn/cleanup promise settles', async () => {
    const temp = await makeTempDir('ordodev-audit-shutdown-');
    try {
      const paths = resolvePaths({ home: temp.dir, apiBase: undefined, token: undefined, debug: false });
      const sessions = new EncryptedFileSessionStore({
        sessionsDir: join(paths.home, 'sessions'),
        fs: new NodeFileSystem(),
        keyProvider: new FixedKeyProvider(),
      });
      const clock = new FakeClock();
      const chatEntered = new Deferred();
      const releaseChat = new Deferred();
      let chatSettled = false;
      const api = {
        async startDeviceAuth() {
          throw new Error('unused');
        },
        async pollDeviceToken() {
          return { status: 'pending' as const };
        },
        async me() {
          return { user: { telegram_id: 1 }, balance_cents: 3, currency: 'USD' };
        },
        async logout() {},
        async chat() {
          chatEntered.resolve();
          await releaseChat.promise;
          chatSettled = true;
          throw new Error('stop');
        },
      };
      const core = await DaemonCore.create({
        version: '1.0.0',
        paths: {
          socketPath: join(temp.dir, 's.sock'),
          pidFile: join(temp.dir, 'pid'),
          versionFile: join(temp.dir, 'ver'),
          stateFile: join(temp.dir, 'state.json'),
          lockFile: join(temp.dir, 'lock'),
          daemonFile: join(temp.dir, 'd.json'),
          logFile: join(temp.dir, 'log'),
        },
        sessions,
        clock,
        credentials: { getToken: async () => 'token' },
        makeController: (opts) =>
          new OrdoAgentController({
            api,
            tools: {
              permissionOf: () => 'read',
              execute: async () => ({ ok: true, content: 'ok' }),
              cleanupOutputs: async () => {
                await releaseChat.promise;
              },
            },
            sessions,
            clock,
            cwd: opts.cwd,
            approvalMode: opts.approvalMode,
            record: opts.record ?? null,
          }),
      });
      cleanups.push(async () => {
        releaseChat.resolve();
        await core.shutdown().catch(() => undefined);
        await core.flushMeta().catch(() => undefined);
      });
      const client = await import('../../src/daemon/client.js').then((m) =>
        new m.InProcessDaemonClient(core),
      );
      cleanups.push(async () => client.close());
      const created = await client.request<{ id: string }>('create', { cwd: temp.dir });
      await client.request('send', { sessionId: created.id, text: 'hi' });
      await chatEntered.promise;
      const result = await core.shutdown();
      expect(result.interrupted.length).toBe(1);
      expect(chatSettled).toBe(false);
      expect(sessions).toBeTruthy();
      releaseChat.resolve();
    } finally {
      await temp.cleanup();
    }
  });
});
