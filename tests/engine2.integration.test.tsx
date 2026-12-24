import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AgentController,
  AgentState,
  ApprovalDecision,
  ApprovalRequest,
  SessionSummary,
  TranscriptEntry,
} from '../src/core/types.js';
import type { CommandDispatcher, CommandResult, SlashInvocation } from '../src/cli/commands/types.js';
import { createMemoryHistoryStore } from '../src/cli/history.js';
import { runInkApp } from '../src/ui/render.js';
import { App } from '../src/ui/app.js';
import { ensureYoga } from '../src/ui2/layout.js';
import { FakeTerminal, parseScreen, parseScreenText } from './helpers/fakeTerminal.js';

const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForScreen(
  stdout: FakeTerminal,
  columns: number,
  rows: number,
  predicate: (text: string) => boolean,
  timeoutMs = 3000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let text = '';
  do {
    text = parseScreen(stdout.rawWrites, columns, rows).join('\n');
    if (predicate(text)) return text;
    await wait(20);
  } while (Date.now() < deadline);
  return text;
}

function normalizeFrame(text: string): string {
  return text
    .replace(/[\u2800-\u28ff]/g, '⠋')
    .replace(/(Waiting for approval|Working|Thinking)[.…]*/g, '$1…')
    .replace(/\d+s/g, '0s');
}
const plainEnv = (renderer: 'v1' | 'v2', extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  TERM: 'xterm-256color',
  COLORTERM: 'truecolor',
  ORDODEV_STICKY: '1',
  ORDODEV_NO_ANIMATION: '1',
  ORDODEV_SYNC_OUTPUT: '0',
  ORDODEV_RENDERER: renderer,
  ...extra,
});

function baseState(overrides: Partial<AgentState> = {}): AgentState {
  return {
    status: 'idle',
    sessionId: 'sess-integration-12345678',
    cwd: '/work/project',
    model: 'Ordo',
    balanceCredits: 12,
    costCredits: 0,
    promptTokens: 0,
    completionTokens: 0,
    lastPromptTokens: 0,
    lastCompletionTokens: 0,
    contextWindow: null,
    transcript: [],
    pendingApproval: null,
    error: null,
    ...overrides,
  };
}

class IntegrationController implements AgentController {
  state: AgentState = baseState();
  listeners = new Set<(state: AgentState) => void>();
  submitted: string[] = [];
  approvals: Array<{ id: string; decision: ApprovalDecision }> = [];
  interrupted = 0;
  quitCalls = 0;
  async submit(text: string): Promise<void> {
    this.submitted.push(text);
  }
  approve(id: string, decision: ApprovalDecision): void {
    this.approvals.push({ id, decision });
    this.setState({ pendingApproval: null, status: 'streaming' });
  }
  interrupt(): void {
    this.interrupted += 1;
  }
  async newSession(): Promise<void> {}
  quit(): void {
    this.quitCalls += 1;
  }
  getState(): AgentState {
    return this.state;
  }
  subscribe(listener: (state: AgentState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  setState(patch: Partial<AgentState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }
}

class IntegrationDispatcher implements CommandDispatcher {
  calls: SlashInvocation[] = [];
  results = new Map<string, CommandResult>();
  async dispatch(invocation: SlashInvocation): Promise<CommandResult> {
    this.calls.push(invocation);
    return this.results.get(invocation.name) ?? { lines: [] };
  }
}

async function startApp(
  controller: AgentController,
  dispatcher: CommandDispatcher,
  renderer: 'v1' | 'v2',
  size: { columns: number; rows: number },
  extraEnv: NodeJS.ProcessEnv = {},
) {
  const stdout = new FakeTerminal({ columns: size.columns, rows: size.rows, isTTY: true });
  const stdin = new FakeTerminal({ columns: size.columns, rows: size.rows, isTTY: true });
  const outcome = runInkApp(controller, {
    version: '0.17.1',
    dispatcher,
    history: createMemoryHistoryStore(),
    env: plainEnv(renderer, extraEnv),
    stdout: stdout as unknown as NodeJS.WriteStream,
    stdin: stdin as unknown as NodeJS.ReadStream,
  });
  return { stdout, stdin, outcome };
}

async function stopApp(stdin: FakeTerminal, outcome: Promise<unknown>) {
  stdin.emit('data', '\x11');
  const result = await Promise.race([outcome, wait(1500).then(() => null)]);
  expect(result).toEqual({ type: 'quit' });
}

afterEach(() => {
  delete process.env.ORDODEV_REASONING_ROWS;
});

describe('engine2 end-to-end App integration (ORDODEV_RENDERER=v2)', () => {
  it('matches v1 frames for welcome, transcript, /context, /usage, approval, palette, transcript scroll and resize', async () => {
    await ensureYoga();
    const scenes: Array<{
      name: string;
      setup: (controller: IntegrationController, dispatcher: IntegrationDispatcher) => void;
      action?: (stdin: FakeTerminal) => Promise<void> | void;
      marker: (text: string) => boolean;
      before?: (text: string) => boolean;
      sizes?: Array<{ columns: number; rows: number }>;
    }> = [
      {
        name: 'welcome',
        setup: () => undefined,
        marker: (text) => text.includes('Ask OrdoDev to do anything'),
        sizes: [
          { columns: 80, rows: 24 },
          { columns: 40, rows: 20 },
          { columns: 120, rows: 40 },
        ],
      },
      {
        name: 'transcript+composer+status',
        marker: (text) => text.includes('Explain the build please') && text.includes('bold'),
        setup: (controller) => {
          controller.setState({
            transcript: [
              { id: 'u1', kind: 'user', text: 'Explain the build please' },
              { id: 'a1', kind: 'assistant', text: 'Here is a **bold** answer with `code`.\n\n- one\n- two' },
              { id: 't1', kind: 'tool', text: 'run_command', tool: { name: 'run_command', arguments: { command: 'npm test' }, status: 'done', result: 'ok: all good' } },
            ],
            promptTokens: 1200,
            completionTokens: 300,
            lastPromptTokens: 1500,
            lastCompletionTokens: 300,
            contextWindow: 8000,
          });
        },
      },
      {
        name: 'context-command',
        setup: (controller, dispatcher) => {
          controller.setState({
            transcript: [{ id: 'u1', kind: 'user', text: 'hi' }],
            promptTokens: 1200,
            contextWindow: 8000,
            context: { window: 8000, systemPrompt: 300, tools: 200, messages: 700, total: 1200 },
          });
          dispatcher.results.set('context', {
            lines: ['Context window: 1.2k / 8k tokens'],
            context: {
              window: 8000,
              total: 1200,
              usedPercent: 15,
              estimated: false,
              categories: [
                { key: 'system', label: 'System prompt', tokens: 300, percent: 25 },
                { key: 'tools', label: 'Tools', tokens: 200, percent: 17 },
                { key: 'messages', label: 'Messages', tokens: 700, percent: 58 },
                { key: 'free', label: 'Free', tokens: 6800, percent: 85 },
              ],
            },
          });
        },
        marker: (text) => text.includes('System prompt') || text.includes('Context'),
        before: (text) => text.includes('hi'),
        action: async (stdin) => {
          stdin.emit('data', '/context');
          await wait(20);
          stdin.emit('data', '\r');
        },
      },
      {
        name: 'usage-command',
        setup: (controller, dispatcher) => {
          controller.setState({
            transcript: [{ id: 'u1', kind: 'user', text: 'hi' }],
            costCredits: 0.0123,
            promptTokens: 1200,
            completionTokens: 340,
          });
          dispatcher.results.set('usage', {
            lines: ['$13.32 (443.90311 كريدت)', '1200 in / 340 out tokens', '0.0123 cr'],
          });
        },
        marker: (text) => text.includes('340 out tokens') || text.includes('1200 in'),
        before: (text) => text.includes('hi'),
        action: async (stdin) => {
          stdin.emit('data', '/usage');
          await wait(20);
          stdin.emit('data', '\r');
        },
      },
      {
        name: 'approval-panel',
        marker: (text) => text.includes('Would you like to run'),
        setup: (controller) => {
          const request: ApprovalRequest = {
            id: 'approval-1',
            tool: 'run_command',
            permission: 'exec',
            target: 'npm test',
            arguments: { command: 'npm test' },
          };
          controller.setState({
            status: 'awaiting_approval',
            transcript: [{ id: 'u1', kind: 'user', text: 'run tests' }],
            pendingApproval: request,
          });
        },
      },
      {
        name: 'command-palette',
        marker: (text) => text.includes('/help') || text.includes('Show'),
        before: (text) => text.includes('palette'),
        setup: (controller) => {
          controller.setState({ transcript: [{ id: 'u1', kind: 'user', text: 'palette' }] });
        },
        action: async (stdin) => {
          stdin.emit('data', '/he');
        },
      },
      {
        name: 'transcript-scroll',
        marker: (text) => text.includes('T R A N S C R I P T'),
        before: (text) => text.includes('scrollable line'),
        setup: (controller) => {
          controller.setState({
            transcript: Array.from({ length: 12 }, (_, index) => ({
              id: `e-${index}`,
              kind: index % 2 === 0 ? 'user' : 'assistant',
              text: `scrollable line ${index}`,
            })) as TranscriptEntry[],
          });
        },
        action: async (stdin) => {
          stdin.emit('data', '\x14');
        },
      },
    ];

    for (const scene of scenes) {
      const sizes = scene.sizes ?? [{ columns: 80, rows: 24 }];
      for (const size of sizes) {
        const runScene = async (renderer: 'v1' | 'v2') => {
          const controller = new IntegrationController();
          const dispatcher = new IntegrationDispatcher();
          scene.setup(controller, dispatcher);
          const { stdout, stdin, outcome } = await startApp(controller, dispatcher, renderer, size);
          await waitForScreen(stdout, size.columns, size.rows, scene.before ?? scene.marker);
          await wait(80);
          await scene.action?.(stdin);
          const screenText = await waitForScreen(stdout, size.columns, size.rows, scene.marker);
          await wait(60);
          const finalScreen = parseScreen(stdout.rawWrites, size.columns, size.rows).join('\n');
          await stopApp(stdin, outcome);
          return finalScreen || screenText;
        };
        const v1 = normalizeFrame(await runScene('v1'));
        const v2 = normalizeFrame(await runScene('v2'));
        expect(v2, `${scene.name} ${size.columns}x${size.rows}`).toBe(v1);
      }
    }
  }, 60000);

  it('runs streaming reply + reasoning ticker, approvals, /context, /usage, resize and Ctrl+C exits under v2', async () => {
    await ensureYoga();
    const controller = new IntegrationController();
    const dispatcher = new IntegrationDispatcher();
    dispatcher.results.set('context', { lines: ['Context plain line'] });
    dispatcher.results.set('usage', { lines: ['Usage plain line'] });
    const { stdout, stdin, outcome } = await startApp(controller, dispatcher, 'v2', { columns: 80, rows: 24 });
    await wait(100);
    expect(parseScreenText(stdout.rawWrites, 80, 24)).toContain('OrdoDev 0.17.1');

    // Streaming reply with reasoning ticker.
    controller.setState({
      status: 'streaming',
      transcript: [
        { id: 'u1', kind: 'user', text: 'write a function' },
        { id: 'r1', kind: 'reasoning', text: 'reasoning line 1\nreasoning line 2' },
      ],
    });
    await wait(120);
    let screen = parseScreenText(stdout.rawWrites, 80, 24);
    expect(screen).toContain('reasoning line 2');
    expect(screen).toContain('esc to interrupt');

    // Streaming update stays in place without clears.
    const streamBefore = stdout.chunks.length;
    controller.setState({
      status: 'streaming',
      transcript: [
        { id: 'u1', kind: 'user', text: 'write a function' },
        { id: 'r1', kind: 'reasoning', text: 'reasoning line 1\nreasoning line 2\nreasoning line 3' },
      ],
    });
    await wait(100);
    const streamWrites = stdout.rowsSince(streamBefore).join('');
    expect(streamWrites).not.toContain('\x1b[2J');
    const afterStream = parseScreenText(stdout.rawWrites, 80, 24);
    expect(streamWrites).toContain('reasoning line 3');
    expect(afterStream).toContain('reasoning line 3');

    // Final assistant reply.
    controller.setState({
      status: 'streaming',
      transcript: [
        { id: 'u1', kind: 'user', text: 'write a function' },
        { id: 'r1', kind: 'reasoning', text: 'reasoning line 1\nreasoning line 2\nreasoning line 3' },
        { id: 'a1', kind: 'assistant', text: 'Here is the function:\n```ts\nexport const x = 2;\n```' },
      ],
    });
    await wait(100);
    screen = parseScreenText(stdout.rawWrites, 80, 24);
    expect(screen).toContain('Here is the function');
    expect(screen).toContain('export const x = 2;');

    // Approval panel and keyboard decision.
    controller.setState({
      status: 'awaiting_approval',
      pendingApproval: {
        id: 'appr-1',
        tool: 'run_command',
        permission: 'exec',
        target: 'npm test',
        arguments: { command: 'npm test' },
      },
    });
    await wait(100);
    screen = parseScreenText(stdout.rawWrites, 80, 24);
    expect(screen).toContain('npm test');
    expect(screen).toContain('Would you like');
    stdin.emit('data', 'y');
    await wait(60);
    expect(controller.approvals).toEqual([{ id: 'appr-1', decision: 'once' }]);
    controller.setState({ status: 'idle' });
    await wait(80);

    // Slash commands.
    stdin.emit('data', '/context');
    stdin.emit('data', '\r');
    await wait(120);
    expect(stdout.allText()).toContain('Context plain line');
    stdin.emit('data', '/usage');
    stdin.emit('data', '\r');
    await wait(120);
    expect(stdout.allText()).toContain('Usage plain line');

    // Resize preserves the screen without duplicates and in-bounds cursor.
    stdout.resize(40, 20);
    await wait(120);
    expect(stdout.allText()).toContain('Usage plain line');
    expect(stdout.emu.cursorRow).toBeGreaterThanOrEqual(0);
    expect(stdout.emu.cursorRow).toBeLessThan(20);

    // Ctrl+C while idle exits cleanly.
    stdin.emit('data', '\x03');
    const result = await Promise.race([outcome, wait(1500).then(() => null)]);
    expect(result).toEqual({ type: 'quit' });
    expect(controller.quitCalls).toBeGreaterThanOrEqual(1);
    expect(stdout.raw).toContain('Goodbye.');
  }, 30000);
});
