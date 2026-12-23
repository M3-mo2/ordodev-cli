import { performance } from 'node:perf_hooks';
import React from 'react';
import { render, cleanup } from 'ink-testing-library';
import { App } from '../../src/ui/app.tsx';
import { resolveTheme } from '../../src/ui/theme.ts';
import { createMemoryHistoryStore } from '../../src/cli/history.ts';
import { makeTranscript, parseArgs, roundStats, stats } from './lib.mjs';

const args = parseArgs();
const mode = args.mode ?? 'fullscreen';
const deltas = Number.parseInt(args.deltas ?? '100', 10);
const { entries: base } = makeTranscript(1000, 500 * 1024);
const listeners = new Set();
let state = {
  status: 'idle',
  sessionId: 'react-session',
  cwd: '/repo/ordodev',
  model: 'mock-model',
  balanceCents: 1234,
  promptTokens: 10,
  completionTokens: 5,
  lastPromptTokens: 10,
  lastCompletionTokens: 5,
  contextWindow: 128000,
  transcript: base,
  pendingApproval: null,
  error: null,
  activity: null,
  loading: false,
};
const controller = {
  getState: () => state,
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  async submit() {},
  approve() {},
  interrupt() {},
  async newSession() {},
  quit() {},
};
const dispatcher = { async dispatch() { return { lines: [] }; } };
const commits = [];
const durations = [];
const profiler = React.createElement(
  React.Profiler,
  {
    id: 'app',
    onRender: (_id, phase, actualDuration) => {
      commits.push(phase);
      durations.push(actualDuration);
    },
  },
  React.createElement(App, {
    controller,
    dispatcher,
    version: '0.11.1',
    theme: resolveTheme({ COLORTERM: 'truecolor' }, true),
    mode,
    history: createMemoryHistoryStore(),
    size: { columns: 100, rows: 30 },
  }),
);
const view = render(profiler);
await new Promise((resolve) => setTimeout(resolve, 50));
commits.length = 0;
durations.length = 0;
const liveEntries = [{ id: 'live', kind: 'assistant', text: '' }];
state = { ...state, status: 'streaming', transcript: [...base, liveEntries[0]] };
for (const listener of listeners) listener(state);
const wall = [];
for (let index = 0; index < deltas; index += 1) {
  const started = performance.now();
  const live = { id: 'live', kind: 'assistant', text: 'token '.repeat(index + 1).slice(0, 5000) };
  state = { ...state, status: 'streaming', transcript: [...base, live] };
  for (const listener of listeners) listener(state);
  wall.push(performance.now() - started);
}
await new Promise((resolve) => setTimeout(resolve, 80));
cleanup();
const result = {
  mode,
  deltas,
  commits: commits.length,
  actualDurationMs: roundStats(stats(durations)),
  wallPerDeltaMs: roundStats(stats(wall)),
};
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
