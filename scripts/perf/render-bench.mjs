import { performance } from 'node:perf_hooks';
import { resolveTheme } from '../../src/ui/theme.ts';
import { buildTranscriptLines } from '../../src/ui/viewport.ts';
import {
  getRenderCacheStats,
  renderEntryLines,
  resetRenderCacheStats,
} from '../../src/ui/entryLines.ts';
import {
  FramePainter,
  FrameScheduler,
  ReflowCache,
  buildFullscreenFrame,
} from '../../src/ui/fullscreen.ts';
import { createInputState } from '../../src/ui/inputModel.ts';
import { createQueue } from '../../src/ui/queue.ts';
import { createTranscriptState } from '../../src/ui/transcript.ts';
import { makeToolBatch, makeTranscript, parseArgs, roundStats, stats } from './lib.mjs';

const args = parseArgs();
const deltas = Number.parseInt(args.deltas ?? '600', 10);
const width = Number.parseInt(args.width ?? '100', 10);
const height = Number.parseInt(args.height ?? '30', 10);
const theme = resolveTheme({ COLORTERM: 'truecolor' }, true);
const transcript = makeTranscript(1000, 500 * 1024);

const log = (label) => { if (args.verbose) process.stderr.write(`[render-bench] ${label} ${Math.round(performance.now())}ms\n`); };
log('start');
const result = {
  node: process.version,
  platform: process.platform,
  synthetic: {
    entries: transcript.entries.length,
    transcriptBytes: transcript.totalBytes,
  },
};

resetRenderCacheStats();
const initialStart = performance.now();
const initialLines = buildTranscriptLines(transcript.entries, width, theme, { expanded: false });
const initialMs = performance.now() - initialStart;
log('initial done');
result.initialRender = {
  ms: initialMs,
  lines: initialLines.length,
  cache: getRenderCacheStats(),
};

function makeState(entries, status = 'streaming') {
  return {
    status,
    sessionId: 'session-perf',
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
  };
}

function frameInput(entries, cache, liveFromIndex, tick = 0, state = 'streaming') {
  return {
    state: makeState(entries, state),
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
    activityLabel: undefined,
    reasoningTimes: new Map(),
    cache,
  };
}

const baseEntries = transcript.entries;
const cache = new ReflowCache(theme);
const liveDelta = 'streaming token words here ';
let liveText = '';
let liveEntry = { id: 'live', kind: 'assistant', text: liveText };
let entries = [...baseEntries, liveEntry];
let tick = 0;
let paintedBytes = 0;
let changedRows = 0;
const frameTimes = [];
const paintTimes = [];
const totalTimes = [];

const painter = new FramePainter((data) => {
  paintedBytes += data.length;
}, theme, { syncUpdates: true });

log('before warm');
const warm = buildFullscreenFrame(frameInput(entries, cache, baseEntries.length, tick));
painter.paint(warm.lines, warm.width, warm.height, { forceFull: true });
log('warm done');
cache.resetStats();
paintedBytes = 0;
changedRows = 0;

for (let index = 0; index < deltas; index += 1) {
  liveText += liveDelta;
  liveEntry = { id: 'live', kind: 'assistant', text: liveText };
  entries = [...baseEntries, liveEntry];
  if (index % 5 === 4) tick += 1;
  const start = performance.now();
  const frame = buildFullscreenFrame(frameInput(entries, cache, baseEntries.length, tick));
  const frameMs = performance.now() - start;
  const paintStart = performance.now();
  const paint = painter.paint(frame.lines, frame.width, frame.height);
  const paintMs = performance.now() - paintStart;
  frameTimes.push(frameMs);
  paintTimes.push(paintMs);
  totalTimes.push(frameMs + paintMs);
  changedRows += paint.changedRows;
}

log('stream done');
log('stream assign');
result.stream = {
  deltas,
  simulatedSecondsAt20PerSecond: deltas / 20,
  liveMessageChars: liveText.length,
  frameMs: roundStats(stats(frameTimes)),
  paintMs: roundStats(stats(paintTimes)),
  framePlusPaintMs: roundStats(stats(totalTimes)),
  framesPerSecondAt20DeltasPerSecond: 20,
  bytesWritten: paintedBytes,
  bytesPerFrame: deltas > 0 ? paintedBytes / deltas : 0,
  changedRowsPerFrame: deltas > 0 ? changedRows / deltas : 0,
  reflowCache: cache.stats,
  reflowCacheHitRate: cache.stats.hits / Math.max(1, cache.stats.hits + cache.stats.misses),
  renderCache: getRenderCacheStats(),
};

resetRenderCacheStats();
const single50k = `## Long answer\n\n${'lorem ipsum dolor sit amet **bold** and `code`. '.repeat(1250)}`.slice(0, 50_000);
const singleTimes = [];
log('single start');
for (let run = 0; run < 5; run += 1) {
  const entry = { id: `single-${run}`, kind: 'assistant', text: single50k };
  const started = performance.now();
  renderEntryLines(entry, width, theme, { live: true });
  singleTimes.push(performance.now() - started);
}
log('single done');
result.singleMessage50k = {
  chars: single50k.length,
  ms: roundStats(stats(singleTimes)),
};

const arabicParagraph =
  'مرحبا بالعالم هذا نص عربي طويل مع npm test و`src/code.py` و @src/util.ts. ';
const arabicMessage = `## عنوان\n\n- ${arabicParagraph.repeat(90).slice(0, 2000)}\n\n| اسم | قيمة |\n| --- | --- |\n| مرحبا | 42 |`;
const arabicTimes = [];
for (let run = 0; run < 5; run += 1) {
  const entry = { id: `rtl-${run}`, kind: 'assistant', text: arabicMessage };
  const started = performance.now();
  renderEntryLines(entry, width, theme, { live: true });
  arabicTimes.push(performance.now() - started);
}
log('rtl done');
result.rtl2000Chars = {
  chars: arabicMessage.length,
  ms: roundStats(stats(arabicTimes)),
};

const toolBatch = makeToolBatch(50);
const toolTimes = [];
for (let run = 0; run < 5; run += 1) {
  const fresh = toolBatch.map((entry) => ({ ...entry, id: `${entry.id}-${run}` }));
  const started = performance.now();
  const lines = buildTranscriptLines(fresh, width, theme, { expanded: false });
  toolTimes.push(performance.now() - started);
  result.toolBatchLines = lines.length;
}
log('tool done');
result.toolBatch50 = {
  ms: roundStats(stats(toolTimes)),
  lines: result.toolBatchLines,
};

delete result.toolBatchLines;

{
  const curve = {};
  for (const chars of [1000, 5000, 15000, 50000]) {
    const timings = [];
    for (let run = 0; run < 5; run += 1) {
      const text = `## Stream\n\n${'token words with **bold** and `code`. '.repeat(2000)}`.slice(0, chars);
      const entry = { id: `curve-${chars}-${run}`, kind: 'assistant', text };
      const cache = new ReflowCache(theme);
      const started = performance.now();
      const frame = buildFullscreenFrame(frameInput([...baseEntries, entry], cache, baseEntries.length, 1));
      new FramePainter(() => {}, theme, { syncUpdates: true }).paint(frame.lines, frame.width, frame.height, { forceFull: true });
      timings.push(performance.now() - started);
    }
    curve[chars] = roundStats(stats(timings));
  }
  result.sizeCurveMs = curve;
}

{
  let now = 0;
  let nextId = 0;
  const timers = new Map();
  let paints = 0;
  const scheduler = new FrameScheduler(
    () => {
      paints += 1;
    },
    1000 / 60,
    {
      now: () => now,
      setTimeout: (fn, ms) => {
        nextId += 1;
        timers.set(nextId, { at: now + ms, fn });
        return nextId;
      },
      clearTimeout: (id) => {
        timers.delete(id);
      },
    },
  );
  for (let step = 0; step < 200; step += 1) {
    now = step * 50;
    scheduler.request();
    for (const [id, timer] of [...timers]) {
      if (timer.at <= now) {
        timers.delete(id);
        timer.fn();
      }
    }
  }
  result.schedulerSimulation = {
    deltas: 200,
    simulatedSeconds: 10,
    paints,
    framesPerSecond: paints / 10,
  };
}

if (args.json) {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(args.json, `${JSON.stringify(result, null, 2)}\n`);
}
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
