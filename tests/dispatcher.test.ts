import { describe, expect, it } from 'vitest';
import type { ApiClient, CredentialStore, SessionStore } from '../src/core/interfaces.js';
import type { SessionRecord, SessionSummary } from '../src/core/types.js';
import { CliCommandDispatcher } from '../src/cli/commands/dispatcher.js';
import type { CliServices, CliIO } from '../src/cli/context.js';
import { parseSlash } from '../src/cli/slashCommands.js';
import { FakeClock, MemoryCredentialStore } from './helpers/fakes.js';

function makeIO(): CliIO & { out: string; err: string } {
  const io = {
    out: '',
    err: '',
    outLine(text: string) {
      io.out += `${text}\n`;
    },
    errLine(text: string) {
      io.err += `${text}\n`;
    },
    writeOut(text: string) {
      io.out += text;
    },
    writeErr(text: string) {
      io.err += text;
    },
  };
  return io;
}

function makeRecord(id: string, updatedAt: string): SessionRecord {
  return {
    id,
    cwd: '/work',
    title: `Title ${id}`,
    createdAt: updatedAt,
    updatedAt,
    messages: [{ role: 'user', content: 'hi' }],
    usage: { promptTokens: 0, completionTokens: 0, costCredits: 0 },
  };
}

function makeHarness(options: { token?: string | null; records?: SessionRecord[] } = {}) {
  const records = new Map<string, SessionRecord>();
  for (const record of options.records ?? []) records.set(record.id, record);
  const sessions: SessionStore = {
    async list(): Promise<SessionSummary[]> {
      return [...records.values()].map((record) => ({
        id: record.id,
        title: record.title,
        updatedAt: record.updatedAt,
        messageCount: record.messages.length,
      }));
    },
    async load(id) {
      return records.get(id) ?? null;
    },
    async save(record) {
      records.set(record.id, record);
    },
  };
  const credentials = new MemoryCredentialStore(options.token === undefined ? 'tok' : options.token);
  const config: Record<string, string> = {};
  let logoutCalled = 0;
  const api = (): ApiClient =>
    ({
      async startDeviceAuth() {
        throw new Error('unused');
      },
      async pollDeviceToken() {
        return { status: 'pending' };
      },
      async me() {
        return {
          user: { telegram_id: 7, username: 'tester', first_name: 'Test' },
          balance_credits: 49.85,
    balance_cents: 500,
          currency: 'USD',
        };
      },
      async logout() {
        logoutCalled += 1;
      },
      async chat() {
        throw new Error('unused');
      },
    }) as ApiClient;
  const io = makeIO();
  const services: CliServices = {
    version: '0.2.0',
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
    config: { apiBase: 'http://test', tokenOverride: null, debug: false, theme: 'vivid', autoApprove: false, raw: {} },
    io,
    credentials: credentials as CredentialStore,
    api,
    sessions,
    clock: new FakeClock(),
    makeController: () => {
      throw new Error('unused');
    },
    getConfig: async (key) => config[key],
    setConfig: async (key, value) => {
      config[key] = value;
    },
    listConfig: async () => ({ apiBase: 'http://test', ...config }),
  };
  const dispatcher = new CliCommandDispatcher({ services });
  return { dispatcher, services, credentials, records, getLogoutCalled: () => logoutCalled };
}

async function run(dispatcher: CliCommandDispatcher, line: string) {
  const parsed = parseSlash(line);
  if (!parsed) throw new Error(`not a slash command: ${line}`);
  return dispatcher.dispatch({
    name: parsed.name,
    args: parsed.args,
    argText: parsed.argText,
    raw: parsed.raw,
  });
}

describe('CliCommandDispatcher', () => {
  it('handles the minimum command set and maps effects', async () => {
    const record = makeRecord('sess-1', '2026-01-02T00:00:00.000Z');
    const h = makeHarness({ records: [record] });

    const help = await run(h.dispatcher, '/help');
    expect(help.lines.join('\n')).toContain('/sessions');
    expect(help.lines.join('\n')).toContain('Ctrl+O');

    const model = await run(h.dispatcher, '/model');
    expect(model.error).toBe(true);
    expect(model.lines[0]).toMatch(/unknown command/i);
    expect(model.lines[0]).not.toContain('mock-model');

    const who = await run(h.dispatcher, '/whoami');
    expect(who.lines[0]).toContain('@tester');
    expect(who.lines[0]).toContain('balance 49.85 credits');

    const sessions = await run(h.dispatcher, '/sessions');
    expect(sessions.effect?.type).toBe('show-sessions');
    if (sessions.effect?.type === 'show-sessions') {
      expect(sessions.effect.sessions[0]?.id).toBe('sess-1');
    }

    const resume = await run(h.dispatcher, '/resume sess-1');
    expect(resume.effect).toMatchObject({ type: 'resume', record: { id: 'sess-1' } });

    const missing = await run(h.dispatcher, '/resume nope');
    expect(missing.error).toBe(true);
    expect(missing.lines[0]).toContain('Session not found');

    expect((await run(h.dispatcher, '/new')).effect?.type).toBe('new');
    expect((await run(h.dispatcher, '/clear')).effect?.type).toBe('clear');
    const logo = await run(h.dispatcher, '/logo');
    expect(logo.error).toBe(true);
    expect(logo.lines[0]).toMatch(/unknown command/i);
    expect((await run(h.dispatcher, '/banner')).error).toBe(true);
    expect((await run(h.dispatcher, '/quit')).effect?.type).toBe('quit');
    expect((await run(h.dispatcher, '/exit')).effect?.type).toBe('quit');
  });

  it('removes /config and /cost, and handles logout confirmation and unknown commands', async () => {
    const h = makeHarness({ token: 'tok' });
    expect((await run(h.dispatcher, '/config')).error).toBe(true);
    expect((await run(h.dispatcher, '/config set theme dark')).error).toBe(true);
    expect((await run(h.dispatcher, '/cost')).error).toBe(true);
    const help = await run(h.dispatcher, '/help');
    expect(help.lines.join('\n')).not.toContain('/config');
    expect(help.lines.join('\n')).not.toContain('/cost');
    expect(help.lines.join('\n')).toContain('/usage');
    expect(help.lines.join('\n')).not.toContain('/context');

    const confirm = await run(h.dispatcher, '/logout');
    expect(confirm.effect?.type).toBe('confirm-logout');
    expect(h.getLogoutCalled()).toBe(0);
    expect(await h.credentials.getToken()).toBe('tok');

    const confirmed = await h.dispatcher.dispatch({
      name: 'logout',
      args: ['--yes'],
      argText: '--yes',
      raw: '/logout --yes',
    });
    expect(h.getLogoutCalled()).toBe(1);
    expect(await h.credentials.getToken()).toBeNull();
    expect(confirmed.lines.join('\n')).toContain('Logged out.');
    expect(confirmed.lines.join('\n')).toContain('ordo login');

    const unknown = await run(h.dispatcher, '/does-not-exist');
    expect(unknown.error).toBe(true);
    expect(unknown.lines[0]).toMatch(/unknown command/i);
    expect(unknown.lines[0]).toContain('/help');
  });
});
