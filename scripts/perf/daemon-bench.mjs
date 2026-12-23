import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import { createDaemonHarness, toolCallBehavior, waitFor } from '../../tests/helpers/daemonHarness.ts';
import { DaemonServer } from '../../src/daemon/server.ts';
import { DaemonClient, DaemonSessionController } from '../../src/daemon/client.ts';
import { DaemonCore } from '../../src/daemon/core.ts';
import { resolveDaemonPaths, resolvePaths } from '../../src/config/paths.ts';
import { EncryptedFileSessionStore } from '../../src/session/encryptedFileSessionStore.ts';
import { NodeFileSystem } from '../../src/system/nodeFs.ts';
import { FixedKeyProvider, FakeClock, makeTempDir } from '../../tests/helpers/fakes.ts';
import { encodeMessage, JsonLineDecoder } from '../../src/daemon/protocol.ts';
import { parseArgs, roundStats, stats } from './lib.mjs';

const args = parseArgs();
const deltas = Number.parseInt(args.deltas ?? '1200', 10);
const width = Number.parseInt(args.width ?? '100', 10);
const result = { node: process.version, platform: process.platform };

function makeEntryText(index, isAssistant) {
  const unit = isAssistant ? 'assistant markdown paragraph words ' : 'user prompt context words ';
  const body = unit.repeat(16).slice(0, 480);
  return isAssistant
    ? `## Answer ${index}\n\n${body}\n\n- item one\n- item two`
    : `question ${index}: ${body}`;
}

function makeRecord(id, messageCount = 1000) {
  const messages = [];
  for (let index = 0; index < messageCount; index += 1) {
    const isAssistant = index % 2 === 1;
    messages.push({ role: isAssistant ? 'assistant' : 'user', content: makeEntryText(index, isAssistant) });
  }
  return {
    id,
    cwd: '/repo/ordodev',
    title: 'Big session',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    messages,
    usage: { promptTokens: 100, completionTokens: 50, costCents: 1 },
  };
}

function makeEntries(count = 1000) {
  return Array.from({ length: count }, (_, index) => {
    const isAssistant = index % 2 === 1;
    return {
      id: `${isAssistant ? 'a' : 'u'}${index}`,
      kind: isAssistant ? 'assistant' : 'user',
      text: makeEntryText(index, isAssistant),
    };
  });
}

class FakeController {
  constructor(transcript, status = 'idle') {
    this.listeners = new Set();
    this.state = {
      status,
      sessionId: 'fake',
      cwd: '/repo/ordodev',
      model: 'mock',
      balanceCents: null,
      promptTokens: 0,
      completionTokens: 0,
      lastPromptTokens: 0,
      lastCompletionTokens: 0,
      contextWindow: null,
      transcript,
      pendingApproval: null,
      error: null,
    };
  }
  getState() {
    return this.state;
  }
  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(next) {
    this.state = next;
    for (const listener of this.listeners) listener(next);
  }
  async submit() {}
  approve() {}
  interrupt() {}
  async newSession() {}
  quit() {}
}

async function fakeCoreBench() {
  const temp = await makeTempDir('ordodev-perf-core-');
  const env = { home: temp.dir };
  const paths = resolvePaths(env);
  const daemonPaths = resolveDaemonPaths({ ...env, daemonSocket: join(temp.dir, 'daemon.sock') }, paths, 'linux');
  const fs = new NodeFileSystem();
  const sessions = new EncryptedFileSessionStore({
    sessionsDir: paths.sessionsDir,
    fs,
    keyProvider: new FixedKeyProvider(),
  });
  const controllers = new Map();
  let controllerIndex = 0;
  const core = await DaemonCore.create({
    version: '0.11.1',
    paths: daemonPaths,
    sessions,
    clock: new FakeClock(),
    credentials: { getToken: async () => 'token' },
    maxSessions: 8,
    makeController: () => {
      controllerIndex += 1;
      const controller = new FakeController(makeEntries(1000), 'idle');
      controllers.set(`controller-${controllerIndex}`, controller);
      return controller;
    },
  });

  const createResult = await core.handle({ id: 'c1', method: 'create', params: { cwd: temp.dir } });
  const sessionId = createResult.id;
  const controller = controllers.get('controller-1');
  const baseEntries = makeEntries(1000);
  let liveText = '';
  const updateTimes = [];
  let liveEntry = { id: 'live', kind: 'assistant', text: '' };
  const started = performance.now();
  for (let index = 0; index < deltas; index += 1) {
    liveText += 'token ';
    liveEntry = { id: 'live', kind: 'assistant', text: liveText };
    const transcript = [...baseEntries, liveEntry];
    const updateStart = performance.now();
    controller.emit({
      ...controller.getState(),
      status: index === 0 ? 'streaming' : 'streaming',
      transcript,
    });
    updateTimes.push(performance.now() - updateStart);
  }
  const totalMs = performance.now() - started;
  const subscribeResult = await core.handle({
    id: 's1',
    method: 'subscribe',
    params: { sessionId, sinceSeq: 0 },
  });
  const replayBytes = JSON.stringify(subscribeResult.events).length;
  const eventCount = subscribeResult.events.length;
  const snapshotBytes = JSON.stringify(subscribeResult.events[0] ?? null).length;
  const deltaEvents = subscribeResult.events.filter((event) => event.type === 'delta');
  const deltaBytes = deltaEvents.slice(1).map((event) => encodeMessage({
    type: 'event',
    subscriptionId: 's',
    sessionId,
    event,
  }).length);
  const deltaStats = stats(deltaBytes);

  result.daemonCoreStream = {
    deltas,
    entries: 1000,
    totalMs,
    updateMs: roundStats(stats(updateTimes)),
    eventLogEvents: eventCount,
    replayBytes,
    snapshotBytes,
    deltaEventBytes: {
      p50: deltaStats.p50,
      p95: deltaStats.p95,
      p99: deltaStats.p99,
      max: deltaStats.max,
    },
    memoryRssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    memoryHeapMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
  };

  const sixDeltas = Math.max(1, Math.round(deltas / 6));
  const sessionIds = [sessionId];
  for (let index = 0; index < 5; index += 1) {
    const created = await core.handle({ id: `c${index + 2}`, method: 'create', params: { cwd: temp.dir } });
    sessionIds.push(created.id);
  }
  const sixControllers = [...controllers.values()];
  const sixStarted = performance.now();
  for (let index = 0; index < sixDeltas; index += 1) {
    for (const current of sixControllers) {
      const text = (current.getState().transcript.at(-1)?.text ?? '') + 'x';
      const transcript = [...baseEntries, { id: 'live', kind: 'assistant', text }];
      current.emit({ ...current.getState(), status: 'streaming', transcript });
    }
  }
  result.daemonCoreSixSessions = {
    sessions: sixControllers.length,
    updatesPerSession: sixDeltas,
    totalUpdates: sixDeltas * sixControllers.length,
    totalMs: performance.now() - sixStarted,
    msPerUpdate:
      (performance.now() - sixStarted) / Math.max(1, sixDeltas * sixControllers.length),
  };

  await core.shutdown();
  await core.flushMeta().catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await temp.cleanup();
}

async function realSocketBench() {
  const harness = await createDaemonHarness();
  let server;
  let client;
  try {
    server = await DaemonServer.start(harness.core);
    const record = makeRecord('big-session', 1000);
    await harness.sessions.save(record);
    const saveTimes = [];
    for (let run = 0; run < 5; run += 1) {
      const started = performance.now();
      await harness.sessions.save(record);
      saveTimes.push(performance.now() - started);
    }
    const loadTimes = [];
    for (let run = 0; run < 5; run += 1) {
      const started = performance.now();
      await harness.sessions.load(record.id);
      loadTimes.push(performance.now() - started);
    }
    const listTimes = [];
    for (let run = 0; run < 5; run += 1) {
      const started = performance.now();
      await harness.sessions.list();
      listTimes.push(performance.now() - started);
    }

    client = await DaemonClient.connect(harness.daemonPaths.socketPath, { autoReconnect: false });
    const pingTimes = [];
    for (let run = 0; run < 200; run += 1) {
      const started = performance.now();
      await client.request('ping');
      pingTimes.push(performance.now() - started);
    }
    const listRtt = [];
    for (let run = 0; run < 10; run += 1) {
      const started = performance.now();
      await client.request('list');
      listRtt.push(performance.now() - started);
    }

    const subscribeStarted = performance.now();
    const subscribed = await client.request('subscribe', { sessionId: record.id, sinceSeq: 0 });
    const subscribeMs = performance.now() - subscribeStarted;
    const subscribeBytes = JSON.stringify(subscribed.events).length;

    const attachTimes = [];
    for (let run = 0; run < 5; run += 1) {
      const attachStarted = performance.now();
      const attached = await DaemonSessionController.attach(client, record.id, { cwd: harness.dir });
      attachTimes.push(performance.now() - attachStarted);
      const attachedState = attached.getState();
      result.attachTranscript = attachedState.transcript.length;
      attached.detach();
      attached.dispose();
    }

    const decoderChunks = [];
    const payload = encodeMessage(subscribed);
    const decoder = new JsonLineDecoder();
    for (let offset = 0; offset < payload.length; offset += 64 * 1024) {
      const chunk = payload.slice(offset, offset + 64 * 1024);
      const started = performance.now();
      decoder.feed(chunk);
      decoderChunks.push(performance.now() - started);
    }
    const decoderOneShot = new JsonLineDecoder();
    const oneShotStarted = performance.now();
    decoderOneShot.feed(payload);
    const oneShotMs = performance.now() - oneShotStarted;

    const newSession = await client.request('create', { cwd: harness.dir });
    const controller = await DaemonSessionController.attach(client, newSession.id, { cwd: harness.dir });
    harness.api.enqueue(
      'run tool',
      toolCallBehavior([{ id: 'call-1', name: 'write_file', arguments: { path: 'x.txt', content: 'hello' } }]),
    );
    const sendStarted = performance.now();
    await client.request('send', { sessionId: newSession.id, text: 'run tool' });
    const sendMs = performance.now() - sendStarted;
    await waitFor(() => controller.getState().pendingApproval !== null, 3000);
    const approveStarted = performance.now();
    await client.request('approve', {
      sessionId: newSession.id,
      callId: controller.getState().pendingApproval.id,
      decision: 'once',
    });
    const approveMs = performance.now() - approveStarted;
    controller.detach();
    controller.dispose();

    const replayEvents = subscribed.events;
    const replayStarted = performance.now();
    const replayClient = new DaemonSessionController(client, { cwd: harness.dir });
    const replayMs = performance.now() - replayStarted;
    replayClient.dispose();

    result.ipc = {
      pingRttMs: roundStats(stats(pingTimes)),
      listRttMs: roundStats(stats(listRtt)),
      subscribeMs,
      subscribeEvents: replayEvents.length,
      subscribeBytes,
      attachMs: roundStats(stats(attachTimes)),
      decoderChunkedMs: roundStats(stats(decoderChunks)),
      decoderOneShotMs: oneShotMs,
      decoderPayloadBytes: payload.length,
      sendRttMs: sendMs,
      approveRttMs: approveMs,
      replayConstructMs: replayMs,
    };
    result.sessionStore = {
      saveMs: roundStats(stats(saveTimes)),
      loadMs: roundStats(stats(loadTimes)),
      listMs: roundStats(stats(listTimes)),
    };
  } finally {
    client?.close();
    if (server) await server.close().catch(() => undefined);
    await harness.cleanup().catch(() => undefined);
  }
}

await fakeCoreBench();
await realSocketBench();
if (args.json) {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(args.json, `${JSON.stringify(result, null, 2)}\n`);
}
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
