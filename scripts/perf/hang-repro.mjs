import { performance } from 'node:perf_hooks';
import { resolveTheme } from '../../src/ui/theme.ts';
import { ReflowCache, buildFullscreenFrame, FramePainter } from '../../src/ui/fullscreen.ts';
import { createInputState } from '../../src/ui/inputModel.ts';
import { createQueue } from '../../src/ui/queue.ts';
import { createTranscriptState } from '../../src/ui/transcript.ts';
import { DaemonSessionController } from '../../src/daemon/client.ts';
import { makeTranscript, parseArgs } from './lib.mjs';

const args = parseArgs();
const scenario = args.scenario ?? 'all';
const width = 100;
const height = 30;
const theme = resolveTheme({ COLORTERM: 'truecolor' }, true);
const { entries: baseEntries } = makeTranscript(1000, 500 * 1024);

function frameInput(entries, cache, liveFromIndex, tick = 0) {
  return {
    state: {
      status: 'streaming',
      sessionId: 'session-repro',
      cwd: '/repo/ordodev',
      model: 'mock-model',
      balanceCents: 1234,
      promptTokens: 1000,
      completionTokens: 500,
      lastPromptTokens: 100,
      lastCompletionTokens: 50,
      contextWindow: 128000,
      transcript: entries,
      pendingApproval: null,
      error: null,
      activity: null,
      loading: false,
    },
    size: { columns: width, rows: height },
    version: '0.11.1',
    theme,
    input: createInputState(),
    queue: createQueue(),
    transcriptState: createTranscriptState(),
    entries,
    liveFromIndex,
    expanded: false,
    expandedPastes: false,
    overlay: {
      pendingApproval: null,
      approvalSelection: 0,
      picker: null,
      confirmLogout: false,
      paletteOpen: false,
      paletteSelection: 0,
      mentionCandidates: [],
      mentionSelection: 0,
      mentionQuery: null,
    },
    startedAt: null,
    clockTick: tick,
    ctrlCArmed: false,
    reasoningTimes: new Map(),
    cache,
  };
}

function scheduleTimer() {
  const scheduledAt = performance.now();
  let firedAt = 0;
  const promise = new Promise((resolve) => {
    setTimeout(() => {
      firedAt = performance.now();
      resolve(firedAt);
    }, 0);
  });
  return { scheduledAt, promise, get firedAt() { return firedAt; } };
}

const result = { node: process.version, platform: process.platform, scenarios: {} };

if (scenario === 'all' || scenario === 'typing') {
  const cache = new ReflowCache(theme);
  const liveText = `## Long streaming answer\n\n${'streaming token words with **bold** and `code`. '.repeat(1200)}`.slice(0, 50_000);
  const liveEntry = { id: 'live', kind: 'assistant', text: liveText };
  const entries = [...baseEntries, liveEntry];
  const timer = scheduleTimer();
  const timeline = [];
  const frameStarted = performance.now();
  timeline.push({ at: frameStarted, event: 'frame.build.start', deltaChars: liveText.length });
  const frame = buildFullscreenFrame(frameInput(entries, cache, baseEntries.length, 1));
  const frameEnded = performance.now();
  timeline.push({ at: frameEnded, event: 'frame.build.end', ms: frameEnded - frameStarted, lines: frame.lines.length });
  const painter = new FramePainter(() => {}, theme, { syncUpdates: true });
  const paintStart = performance.now();
  painter.paint(frame.lines, frame.width, frame.height, { forceFull: true });
  const paintEnd = performance.now();
  timeline.push({ at: paintEnd, event: 'frame.paint.end', ms: paintEnd - paintStart });
  await timer.promise;
  timeline.push({ at: timer.firedAt, event: 'input.timer.fired', delayMs: timer.firedAt - frameStarted });
  result.scenarios.typingEchoStall = {
    liveChars: liveText.length,
    transcriptEntries: entries.length,
    frameBuildMs: frameEnded - frameStarted,
    paintMs: paintEnd - paintStart,
    inputEchoDelayMs: timer.firedAt - frameStarted,
    timeline: timeline.map((item) => ({ ...item, at: Math.round((item.at - frameStarted) * 1000) / 1000 })),
    activeHandles: process._getActiveHandles?.().length ?? null,
  };
}

if (scenario === 'all' || scenario === 'switch' || scenario === 'ctrl-c') {
  const snapshotEntries = baseEntries.map((entry) => ({ ...entry }));
  snapshotEntries.push({ id: 'live', kind: 'assistant', text: '' });
  const snapshotState = {
    status: 'streaming',
    sessionId: 'big-session',
    cwd: '/repo/ordodev',
    model: 'mock-model',
    balanceCents: 1234,
    promptTokens: 100,
    completionTokens: 50,
    lastPromptTokens: 10,
    lastCompletionTokens: 5,
    contextWindow: 128000,
    transcript: snapshotEntries,
    pendingApproval: null,
    error: null,
  };
  const events = [{ type: 'snapshot', seq: 1, state: snapshotState, daemonState: 'running', updatedAt: '2026-01-01T00:00:00.000Z' }];
  const deltaCount = Number.parseInt(args.deltas ?? '12000', 10);
  for (let index = 0; index < deltaCount; index += 1) {
    events.push({ type: 'delta', seq: index + 2, id: 'live', text: 'tok ' });
  }
  const snapshotBytes = Buffer.byteLength(JSON.stringify(events[0]));
  const replayBytes = Buffer.byteLength(JSON.stringify(events));
  const client = {
    async request(method, params) {
      if (method === 'watch' || method === 'unsubscribe') return { ok: true };
      if (method === 'subscribe') return { subscriptionId: 'sub-1', events, latestSeq: events.length + 1 };
      if (method === 'list') return { sessions: [] };
      return { ok: true };
    },
    onPush() { return () => undefined; },
    close() {},
  };
  const timer = scheduleTimer();
  const attachStarted = performance.now();
  const controller = await DaemonSessionController.attach(client, 'big-session', { cwd: '/repo/ordodev' });
  const attachEnded = performance.now();
  await timer.promise;
  const state = controller.getState();
  result.scenarios.switchSessionFreeze = {
    entries: state.transcript.length,
    replayEvents: events.length,
    deltaEvents: deltaCount,
    snapshotBytes,
    replayBytes,
    attachBlockMs: attachEnded - attachStarted,
    ctrlCTimerDelayMs: timer.firedAt - attachStarted,
    liveChars: state.transcript.at(-1)?.text.length ?? 0,
    timeline: [
      { at: 0, event: 'attach.start' },
      { at: Math.round((attachEnded - attachStarted) * 1000) / 1000, event: 'attach.end', ms: attachEnded - attachStarted },
      {
        at: Math.round((timer.firedAt - attachStarted) * 1000) / 1000,
        event: 'input.timer.fired',
        delayMs: timer.firedAt - attachStarted,
      },
    ],
  };
}

if (args.json) {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(args.json, `${JSON.stringify(result, null, 2)}\n`);
}
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
