import { performance } from 'node:perf_hooks';
import { SseParser } from '../../src/core/sse.ts';
import { HttpApiClient } from '../../src/server/httpApiClient.ts';
import { OrdoAgentController } from '../../src/engine/agentController.ts';
import { NetworkError } from '../../src/core/errors.ts';
import { parseArgs, roundStats, stats } from './lib.mjs';

const args = parseArgs();
const eventCount = Number.parseInt(args.events ?? '4000', 10);
const result = { node: process.version, platform: process.platform };

function makeSseStream(count) {
  const parts = [];
  for (let index = 0; index < count; index += 1) {
    if (index === 0) parts.push('event: started\ndata: {"type":"started","model":"m","context_window":128000}\n\n');
    else parts.push(`event: delta\ndata: {"type":"delta","text":"tok${index} "}\n\n`);
  }
  parts.push('event: done\ndata: {"type":"done","finish_reason":"stop"}\n\n');
  return parts.join('');
}

const streamText = makeSseStream(eventCount);
result.sse = { events: eventCount + 2, bytes: streamText.length };
{
  const parser = new SseParser();
  const started = performance.now();
  const events = parser.feed(streamText);
  const ms = performance.now() - started;
  result.sse.oneShotMs = ms;
  result.sse.oneShotEvents = events.length;
  result.sse.usPerEvent = (ms * 1000) / Math.max(1, events.length);
}
{
  const parser = new SseParser();
  const started = performance.now();
  let total = 0;
  for (let offset = 0; offset < streamText.length; offset += 8192) {
    total += parser.feed(streamText.slice(offset, offset + 8192)).length;
  }
  const ms = performance.now() - started;
  result.sse.chunk8kMs = ms;
  result.sse.chunk8kEvents = total;
}
{
  const lines = streamText.split(/(?<=\n)/);
  const parser = new SseParser();
  const started = performance.now();
  let total = 0;
  for (const line of lines) total += parser.feed(line).length;
  const ms = performance.now() - started;
  result.sse.lineByLineMs = ms;
  result.sse.lineByLineEvents = total;
}

async function httpStreamBench() {
  const encoder = new TextEncoder();
  const chunkSize = 8192;
  const chunks = [];
  for (let offset = 0; offset < streamText.length; offset += chunkSize) {
    chunks.push(encoder.encode(streamText.slice(offset, offset + chunkSize)));
  }
  const fetchImpl = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      }),
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    );
  const client = new HttpApiClient({ baseUrl: 'http://127.0.0.1:1', token: 't', fetchImpl });
  let eventHandlers = 0;
  const started = performance.now();
  await client.chat(
    { session_id: 's', cwd: '/repo', messages: [] },
    {
      onEvent: () => {
        eventHandlers += 1;
      },
    },
  );
  const ms = performance.now() - started;
  result.httpChat = { events: eventHandlers, ms, chunks: chunks.length, usPerEvent: (ms * 1000) / eventHandlers };
}

await httpStreamBench();

class MemorySessionStore {
  constructor() {
    this.records = new Map();
    this.saveCalls = 0;
    this.savedBytes = 0;
  }
  async load(id) {
    return this.records.get(id) ?? null;
  }
  async save(record) {
    this.saveCalls += 1;
    this.savedBytes += JSON.stringify(record).length;
    this.records.set(record.id, record);
  }
  async delete(id) {
    this.records.delete(id);
  }
}

class DeltaApi {
  constructor(deltas, handlerTimings) {
    this.deltas = deltas;
    this.handlerTimings = handlerTimings;
  }
  async startDeviceAuth() {
    throw new Error('unused');
  }
  async pollDeviceToken() {
    return { status: 'pending' };
  }
  async me() {
    return { user: { telegram_id: 1 }, balance_cents: 1, currency: 'USD' };
  }
  async logout() {}
  async chat(request, handlers) {
    handlers.onEvent({ type: 'started', session_id: request.session_id, model: 'm', context_window: 128000 });
    const now = Date.now;
    let fakeNow = 1_000_000;
    Date.now = () => fakeNow;
    try {
      for (let index = 0; index < this.deltas; index += 1) {
        fakeNow += 50;
        const started = performance.now();
        handlers.onEvent({ type: 'delta', text: 'tok ' });
        this.handlerTimings.push(performance.now() - started);
      }
      const started = performance.now();
      handlers.onEvent({ type: 'usage', prompt_tokens: 10, completion_tokens: 10, cost_cents: 1, balance_cents: 1 });
      handlers.onEvent({ type: 'done', finish_reason: 'stop' });
      this.finalMs = performance.now() - started;
    } finally {
      Date.now = now;
    }
  }
}

const fakeTools = {
  permissionOf: () => 'read',
  async execute(call) {
    return { ok: true, content: `ok:${call.name}` };
  },
};

async function controllerDeltaBench() {
  const store = new MemorySessionStore();
  const messages = [];
  for (let index = 0; index < 1000; index += 1) {
    messages.push({
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `message ${index} ${'content '.repeat(40)}`,
    });
  }
  store.records.set('big', {
    id: 'big',
    cwd: '/repo',
    title: 'Big',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    messages,
    usage: { promptTokens: 0, completionTokens: 0, costCents: 0 },
  });
  const deltaCount = Number.parseInt(args.deltas ?? String(eventCount), 10);
  const timings = [];
  const api = new DeltaApi(deltaCount, timings);
  const controller = new OrdoAgentController({
    api,
    tools: fakeTools,
    sessions: store,
    clock: { now: () => new Date(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
    cwd: '/repo',
    approvalMode: 'noninteractive',
    record: store.records.get('big'),
  });
  let notifications = 0;
  const listenerDurations = [];
  controller.subscribe(() => {
    const started = performance.now();
    notifications += 1;
    listenerDurations.push(performance.now() - started);
  });
  const started = performance.now();
  await controller.submit('hello');
  const totalMs = performance.now() - started;
  result.controllerStream = {
    deltas: deltaCount,
    initialTranscriptEntries: 1000,
    notifications,
    totalMs,
    perDeltaMs: roundStats(stats(timings)),
    finalSaveMs: api.finalMs,
    saveCalls: store.saveCalls,
    savedBytes: store.savedBytes,
    listenerMs: roundStats(stats(listenerDurations)),
  };
}

class FailingApi {
  async startDeviceAuth() {
    throw new Error('unused');
  }
  async pollDeviceToken() {
    return { status: 'pending' };
  }
  async me() {
    return { user: { telegram_id: 1 }, balance_cents: 1, currency: 'USD' };
  }
  async logout() {}
  async chat() {
    throw new NetworkError('network down');
  }
}

async function retryBench() {
  const store = new MemorySessionStore();
  const controller = new OrdoAgentController({
    api: new FailingApi(),
    tools: fakeTools,
    sessions: store,
    clock: { now: () => new Date(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
    cwd: '/repo',
    approvalMode: 'noninteractive',
  });
  const tickDelays = [];
  let lastTick = performance.now();
  const interval = setInterval(() => {
    const now = performance.now();
    tickDelays.push(now - lastTick);
    lastTick = now;
  }, 10);
  const submitPromise = controller.submit('hello');
  await new Promise((resolve) => setTimeout(resolve, 120));
  const abortStarted = performance.now();
  controller.interrupt();
  await submitPromise;
  const abortMs = performance.now() - abortStarted;
  clearInterval(interval);
  result.retryBackoff = {
    timerTickCount: tickDelays.length,
    timerTickMaxGapMs: tickDelays.length > 0 ? Math.max(...tickDelays) : 0,
    abortLatencyMs: abortMs,
  };
}

async function abortStreamBench() {
  const api = {
    async startDeviceAuth() {
      throw new Error('unused');
    },
    async pollDeviceToken() {
      return { status: 'pending' };
    },
    async me() {
      return { user: { telegram_id: 1 }, balance_cents: 1, currency: 'USD' };
    },
    async logout() {},
    async chat(_request, handlers, signal) {
      handlers.onEvent({ type: 'started', session_id: 's', model: 'm', context_window: 128000 });
      await new Promise((resolve) => setTimeout(resolve, 20));
      for (let index = 0; index < 100; index += 1) {
        if (signal?.aborted) {
          const error = new Error('Aborted');
          error.name = 'AbortError';
          throw error;
        }
        handlers.onEvent({ type: 'delta', text: 'x' });
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      handlers.onEvent({ type: 'done', finish_reason: 'stop' });
    },
  };
  const controller = new OrdoAgentController({
    api,
    tools: fakeTools,
    sessions: new MemorySessionStore(),
    clock: { now: () => new Date(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
    cwd: '/repo',
    approvalMode: 'noninteractive',
  });
  const submitPromise = controller.submit('hello');
  await new Promise((resolve) => setTimeout(resolve, 45));
  const started = performance.now();
  controller.interrupt();
  await submitPromise;
  result.abortStream = { abortLatencyMs: performance.now() - started, status: controller.getState().status };
}

await controllerDeltaBench();
await retryBench();
await abortStreamBench();

if (args.json) {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(args.json, `${JSON.stringify(result, null, 2)}\n`);
}
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
