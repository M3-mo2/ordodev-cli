import { describe, expect, it } from 'vitest';
import type { ApiClient, SessionStore } from '../src/core/interfaces.js';
import type { AgentState, ChatRequest, ChatStreamHandlers, MeResponse } from '../src/core/types.js';
import {
  formatApproxUsd,
  formatDualBalance,
} from '../src/core/credits.js';
import { CliCommandDispatcher } from '../src/cli/commands/dispatcher.js';
import { contextHandler } from '../src/cli/commands/handlers.js';
import { SLASH_COMMANDS, parseSlash } from '../src/cli/slashCommands.js';
import type { CliIO, CliServices } from '../src/cli/context.js';
import { OrdoAgentController } from '../src/engine/agentController.js';
import {
  contextLayoutMetrics,
  formatContextLines,
  renderContextLines,
  resolveContextReport,
} from '../src/ui/contextView.js';
import { renderEntryLines, styledLineText } from '../src/ui/entryLines.js';
import { resolveTheme } from '../src/ui/theme.js';
import { displayWidth } from '../src/ui/width.js';
import {
  FakeClock,
  MemoryCredentialStore,
  ScriptedApiClient,
  fakeToolExecutor,
} from './helpers/fakes.js';

const plain = resolveTheme({ NO_COLOR: '1' }, true);
const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);

function makeIO(): CliIO {
  return {
    outLine: () => undefined,
    errLine: () => undefined,
    writeOut: () => undefined,
    writeErr: () => undefined,
  };
}

function memorySessions(): SessionStore {
  return {
    async list() {
      return [];
    },
    async load() {
      return null;
    },
    async save() {
      return undefined;
    },
  };
}

function makeServices(api: ApiClient, token: string | null = 'tok'): CliServices {
  const credentials = new MemoryCredentialStore(token);
  return {
    version: '0.16.0',
    paths: {
      home: '/tmp',
      configFile: '/tmp/config.json',
      credentialsFile: '/tmp/credentials.json',
      sessionsDir: '/tmp/sessions',
      deviceKeyFile: '/tmp/device.key',
      historyFile: '/tmp/history.json',
    },
    cwd: '/work',
    debug: false,
    config: {
      apiBase: 'https://ordodev.php-hosting.workers.dev',
      tokenOverride: null,
      debug: false,
      theme: 'vivid',
      raw: {},
    },
    io: makeIO(),
    credentials,
    api: () => api,
    sessions: memorySessions(),
    clock: new FakeClock(),
    makeController: () => {
      throw new Error('unused');
    },
    getConfig: async () => undefined,
    setConfig: async () => undefined,
    listConfig: async () => ({ apiBase: 'https://ordodev.php-hosting.workers.dev', theme: 'vivid' }),
    terminal: {
      env: {},
      stdout: { columns: 80 } as unknown as NodeJS.WriteStream,
    },
  } as unknown as CliServices;
}

function makeApi(options: { balance?: number; fail?: Error } = {}): ApiClient {
  return {
    async startDeviceAuth() {
      throw new Error('unused');
    },
    async pollDeviceToken() {
      return { status: 'pending' };
    },
    async me(): Promise<MeResponse> {
      if (options.fail) throw options.fail;
      return {
        user: { telegram_id: 1, username: 'tester' },
        balance_credits: options.balance ?? 443.90311,
        currency: 'USD',
      };
    },
    async logout() {},
    async chat(_request: ChatRequest, _handlers: ChatStreamHandlers) {},
  };
}

async function dispatch(dispatcher: CliCommandDispatcher, line: string) {
  const parsed = parseSlash(line);
  if (!parsed) throw new Error(`not slash: ${line}`);
  return dispatcher.dispatch({
    name: parsed.name,
    args: parsed.args,
    argText: parsed.argText,
    raw: parsed.raw,
  });
}

const contextState: AgentState = {
  status: 'idle',
  sessionId: 'sess-1',
  cwd: '/work',
  model: 'claude-3-5-sonnet',
  balanceCredits: 443.90311,
  costCredits: 0.0123,
  promptTokens: 1200,
  completionTokens: 340,
  lastPromptTokens: 34600,
  lastCompletionTokens: 100,
  contextWindow: 400000,
  context: {
    window: 400000,
    systemPrompt: 4000,
    tools: 2000,
    messages: 28600,
    total: 34600,
  },
  transcript: [],
  pendingApproval: null,
  error: null,
};

describe('/usage balance card', () => {
  it('formats dual USD + exact credits', () => {
    expect(formatDualBalance(443.90311)).toBe('$13.32 (443.90311 كريدت)');
    expect(formatApproxUsd(0.0123)).toBe('≈$0.00');
  });

  it('renders fresh balance plus session usage for /usage and /useage alias', async () => {
    const dispatcher = new CliCommandDispatcher({
      services: makeServices(makeApi()),
      getState: () => ({
        ...contextState,
        costCredits: 0.0123,
        promptTokens: 1200,
        completionTokens: 340,
      }),
    });
    const result = await dispatch(dispatcher, '/usage');
    expect(result.error).toBeFalsy();
    const text = result.lines.join('\n');
    expect(text).toContain('$13.32 (443.90311 كريدت)');
    expect(text).toContain('1200 in / 340 out tokens');
    expect(text).toContain('0.0123 cr');
    expect(text).toContain('≈$');

    const alias = await dispatch(dispatcher, '/useage');
    expect(alias.lines.join('\n')).toBe(text);
  });

  it('handles offline/error gracefully without leaking the API base', async () => {
    const dispatcher = new CliCommandDispatcher({
      services: makeServices(
        makeApi({ fail: new Error('fetch failed https://ordodev.php-hosting.workers.dev/dev/v1/me') }),
      ),
      getState: () => ({
        ...contextState,
        costCredits: 0.0123,
        promptTokens: 1200,
        completionTokens: 340,
      }),
    });
    const result = await dispatch(dispatcher, '/usage');
    expect(result.error).toBe(true);
    const text = result.lines.join('\n');
    expect(text).toContain('Balance unavailable');
    expect(text).toContain('1200 in / 340 out tokens');
    expect(text).not.toMatch(/apiBase|workers\.dev|prg1\.zerops\.app/i);
  });
});

describe('/context grid and breakdown', () => {
  it('consumes a streamed context frame defensively', async () => {
    const api = new ScriptedApiClient();
    api.enqueueChat({
      events: [
        {
          type: 'started',
          session_id: 'sess-ctx',
          model: 'claude-3-5-sonnet',
          context_window: 400000,
        },
        {
          type: 'context',
          window: 400000,
          system_prompt: 4000,
          tools: 2000,
          messages: 28600,
          total: 34600,
        },
        { type: 'delta', text: 'ok' },
        { type: 'usage', prompt_tokens: 34600, completion_tokens: 100 },
        { type: 'done', finish_reason: 'stop' },
      ],
    });
    const controller = new OrdoAgentController({
      api,
      tools: fakeToolExecutor(),
      sessions: memorySessions(),
      clock: new FakeClock(),
      cwd: '/work',
      approvalMode: 'noninteractive',
      generateId: () => 'sess-ctx',
    });
    await controller.submit('hello');
    expect(controller.getState().context).toEqual({
      window: 400000,
      systemPrompt: 4000,
      tools: 2000,
      messages: 28600,
      total: 34600,
    });
    controller.quit();
  });

  it('renders a 10x10 grid, exact percentages, compact categories and no model name', async () => {
    const dispatcher = new CliCommandDispatcher({
      services: makeServices(makeApi()),
      getState: () => contextState,
    });
    const result = await dispatch(dispatcher, '/context');
    expect(result.error).toBeFalsy();
    expect(result.context?.estimated).toBe(false);
    const lines = result.lines;
    const gridLines = lines.filter((line) => /^[⛁⛀⛶]{10}/.test(line));
    expect(gridLines).toHaveLength(10);
    for (const line of gridLines) {
      expect(displayWidth(line.slice(0, 10))).toBe(10);
    }
    const joined = lines.join('\n');
    expect(joined).toContain('34.6k / 400k tokens (9%)');
    expect(joined).toContain('Estimated tokens by category');
    for (const label of ['System prompt', 'Tools', 'Messages', 'Free space']) {
      expect(joined).toContain(label);
    }
    expect(joined).not.toMatch(/claude|deepseek|gpt|gemini|model/i);
    expect(result.context!.categories.map((category) => category.percent).reduce((a, b) => a + b, 0)).toBe(100);
    const full = gridLines.join('').match(/⛁/g)?.length ?? 0;
    const partial = gridLines.join('').match(/⛀/g)?.length ?? 0;
    expect(full).toBe(8);
    expect(partial).toBe(1);
    expect(gridLines.join('').match(/⛶/g)?.length ?? 0).toBe(91);
  });

  it('supports /context all with exact counts and window/total detail', async () => {
    const dispatcher = new CliCommandDispatcher({
      services: makeServices(makeApi()),
      getState: () => contextState,
    });
    const result = await dispatch(dispatcher, '/context all');
    expect(result.contextAll).toBe(true);
    const joined = result.lines.join('\n');
    expect(joined).toContain('Window');
    expect(joined).toContain('Total');
    expect(joined).toContain('400000');
    expect(joined).toContain('34600');
    expect(joined).toContain('4000');
    expect(joined).toContain('28600');
    expect(joined).toContain('365400');
    expect(joined).not.toMatch(/claude|deepseek|gpt|gemini|model/i);
  });

  it('falls back to lastPromptTokens/contextWindow with estimated categories when the frame is absent', async () => {
    const state: AgentState = {
      ...contextState,
      model: 'mock-model',
      context: null,
      lastPromptTokens: 5000,
      contextWindow: 100000,
      transcript: [
        { id: 'u1', kind: 'user', text: 'hello' },
        { id: 'a1', kind: 'assistant', text: 'hi there' },
        { id: 't1', kind: 'tool', text: 'read_file', tool: { name: 'read_file', arguments: {}, status: 'done' } },
      ],
    };
    const report = resolveContextReport(state);
    expect(report?.estimated).toBe(true);
    expect(report?.total).toBe(5000);
    expect(report?.window).toBe(100000);
    expect(report?.categories.reduce((sum, item) => sum + item.percent, 0)).toBe(100);
    expect(report?.categories.find((item) => item.key === 'tools')?.tokens).toBe(48);
    const lines = formatContextLines(report!, { width: 80 });
    const joined = lines.join('\n');
    expect(joined).toContain('5k / 100k tokens (5%)');
    expect(joined).toContain('System prompt');
    expect(joined).not.toContain('mock-model');
  });

  it('shows a short no-data note when nothing is available', async () => {
    const state: AgentState = {
      ...contextState,
      model: 'claude-3-5-sonnet',
      context: null,
      lastPromptTokens: 0,
      contextWindow: null,
      transcript: [],
    };
    expect(resolveContextReport(state)).toBeNull();
    const dispatcher = new CliCommandDispatcher({
      services: makeServices(makeApi()),
      getState: () => state,
    });
    const result = await dispatch(dispatcher, '/context');
    expect(result.error).toBeFalsy();
    expect(result.context).toBeUndefined();
    expect(result.lines.join('\n')).toContain('No context data yet');
    expect(result.lines.join('\n')).not.toMatch(/claude|model/i);
  });

  it('uses a compact single-column grid at 40 columns without breaking layout', () => {
    const report = resolveContextReport(contextState)!;
    const metrics = contextLayoutMetrics(40);
    expect(metrics.compact).toBe(true);
    expect(metrics.innerWidth).toBeLessThanOrEqual(36);
    const lines = formatContextLines(report, { width: 40 });
    expect(lines.filter((line) => /^[⛁⛀⛶]{10}/.test(line.trimStart()))).toHaveLength(4);
    for (const line of lines) expect(displayWidth(line)).toBeLessThanOrEqual(40);
    const rendered = renderContextLines(report, 40, plain);
    expect(rendered.length).toBeLessThanOrEqual(20);
    const renderedText = rendered.map(styledLineText);
    expect(renderedText.join('\n')).toContain('34.6k / 400k tokens (9%)');
    for (const line of renderedText) expect(displayWidth(line)).toBeLessThanOrEqual(40);
  });

  it('is theme-coloured, centered and RTL/LTR safe at 80 and 40 columns in an RTL locale', () => {
    const report = resolveContextReport(contextState)!;
    const wide = renderContextLines(report, 80, vivid);
    expect(wide.some((line) => line.segments.some((segment) => segment.color))).toBe(true);
    for (const line of wide) {
      const text = styledLineText(line);
      const leading = text.length - text.replace(/^ +/, '').length;
      const right = 80 - displayWidth(text);
      expect(Math.abs(leading - right)).toBeLessThanOrEqual(1);
      expect(displayWidth(text)).toBeLessThanOrEqual(80);
    }

    const ltr = renderEntryLines(
      { id: 'ctx-ltr', kind: 'context', text: '', contextReport: report },
      40,
      plain,
    ).map(styledLineText);
    const previous = {
      LANG: process.env.LANG,
      ORDODEV_BIDI: process.env.ORDODEV_BIDI,
      ORDODEV_SHAPING: process.env.ORDODEV_SHAPING,
    };
    process.env.LANG = 'ar_EG.UTF-8';
    process.env.ORDODEV_BIDI = 'on';
    process.env.ORDODEV_SHAPING = 'on';
    try {
      const rtlEnv = renderEntryLines(
        { id: 'ctx-rtl', kind: 'context', text: '', contextReport: report },
        40,
        plain,
      ).map(styledLineText);
      expect(rtlEnv.join('\n')).toContain('34.6k / 400k tokens (9%)');
      expect(rtlEnv.join('\n')).toContain('System prompt');
      expect(rtlEnv.filter((line) => /^│ [⛁⛀⛶]{10}/.test(line)).length).toBe(4);
      for (const line of rtlEnv) expect(displayWidth(line)).toBeLessThanOrEqual(40);
      expect(rtlEnv).toEqual(ltr);
    } finally {
      for (const key of ['LANG', 'ORDODEV_BIDI', 'ORDODEV_SHAPING'] as const) {
        const value = previous[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('handler can be called directly with no state', () => {
    const result = contextHandler(undefined, []);
    expect(result.ok).toBe(true);
    expect(result.out.join('\n')).toContain('No context data');
  });
});

describe('slash command URL leakage audit', () => {
  it('never prints apiBase or server hostnames from any slash command', async () => {
    const lines: string[] = [];
    for (const spec of SLASH_COMMANDS) {
      const dispatcher = new CliCommandDispatcher({
        services: makeServices(makeApi(), 'tok'),
        getState: () => contextState,
      });
      const arg = spec.name === 'logout' ? ' --yes' : '';
      const result = await dispatch(dispatcher, `/${spec.name}${arg}`);
      lines.push(...result.lines);
      if (spec.aliases) {
        for (const alias of spec.aliases) {
          const aliasResult = await dispatch(dispatcher, `/${alias}`);
          lines.push(...aliasResult.lines);
        }
      }
    }
    const output = lines.join('\n');
    expect(output).not.toMatch(/apiBase/i);
    expect(output).not.toContain('workers.dev');
    expect(output).not.toContain('prg1.zerops.app');
    expect(output).not.toContain('ordodev.php-hosting');
  });
});
