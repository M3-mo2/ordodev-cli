import { performance } from 'node:perf_hooks';

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .filter((arg) => arg.startsWith('--'))
    .map((arg) => {
      const [key, value] = arg.slice(2).split('=');
      return [key, value ?? true];
    }),
);
const mode = args.mode ?? 'fullscreen';
const entries = Number.parseInt(args.entries ?? '0', 10);
const width = Number.parseInt(args.width ?? '100', 10);
const rows = Number.parseInt(args.rows ?? '30', 10);
const t0 = performance.now();

const [{ default: React }, { render, cleanup }, { App }, { resolveTheme }, { createMemoryHistoryStore }] =
  await Promise.all([
    import('react'),
    import('ink-testing-library'),
    import('../../src/ui/app.tsx'),
    import('../../src/ui/theme.ts'),
    import('../../src/cli/history.ts'),
  ]);
const tImports = performance.now();

const transcript = Array.from({ length: entries }, (_, index) => ({
  id: `entry-${index}`,
  kind: index % 2 === 0 ? 'user' : 'assistant',
  text:
    index % 2 === 0
      ? `question ${index} with some text`
      : `## Answer ${index}\n\n${'assistant answer words '.repeat(12)}\n\n- item one\n- item two`,
}));
const controller = {
  state: {
    status: 'idle',
    sessionId: 'session-startup',
    cwd: '/repo/ordodev',
    model: 'mock-model',
    balanceCents: 1234,
    promptTokens: 10,
    completionTokens: 5,
    lastPromptTokens: 10,
    lastCompletionTokens: 5,
    contextWindow: 128000,
    transcript,
    pendingApproval: null,
    error: null,
  },
  getState() {
    return this.state;
  },
  subscribe() {
    return () => undefined;
  },
  async submit() {},
  approve() {},
  interrupt() {},
  async newSession() {},
  quit() {},
};
const dispatcher = { async dispatch() { return { lines: [] }; } };
const theme = resolveTheme({ COLORTERM: 'truecolor' }, true);
const view = render(
  React.createElement(App, {
    controller,
    dispatcher,
    version: '0.11.1',
    theme,
    mode,
    history: createMemoryHistoryStore(),
    size: { columns: width, rows },
  }),
);
let frame = '';
const deadline = Date.now() + 5000;
while (Date.now() < deadline) {
  frame = view.lastFrame() ?? '';
  if (frame.length > 0) break;
  await new Promise((resolve) => setTimeout(resolve, 1));
}
const tFirstFrame = performance.now();
if (mode === 'inline') {
  await new Promise((resolve) => setTimeout(resolve, 1));
}
cleanup();
const result = {
  mode,
  entries,
  importMs: tImports - t0,
  firstFrameMs: tFirstFrame - tImports,
  totalMs: tFirstFrame - t0,
  frameChars: frame.length,
};
process.stdout.write(`${JSON.stringify(result)}\n`);
