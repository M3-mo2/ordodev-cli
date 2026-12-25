import { describe, expect, it } from 'vitest';
import type { ApiClient, SessionStore } from '../src/core/interfaces.js';
import type { AgentState, ChatRequest, ChatStreamHandlers, MeResponse } from '../src/core/types.js';
import {
  formatApproxUsd,
  formatDualBalance,
} from '../src/core/credits.js';
import { CliCommandDispatcher } from '../src/cli/commands/dispatcher.js';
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

