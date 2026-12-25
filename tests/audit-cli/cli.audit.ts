import { describe, expect, it } from 'vitest';
import type { CliServices } from '../../src/cli/context.js';
import type { AgentController, AgentState } from '../../src/core/types.js';
import type { ApiClient } from '../../src/core/interfaces.js';
import { runCli } from '../../src/cli/program.js';
import { compareVersions, isNewerVersion } from '../../src/cli/updateNotice.js';
import { createMemoryHistoryStore } from '../../src/cli/history.js';
import { getConfigValue, loadStoredConfig, resolveConfig, setConfigValue } from '../../src/config/config.js';
import { resolvePaths } from '../../src/config/paths.js';
import { readEnv } from '../../src/config/env.js';
import { makeTempDir } from '../helpers/fakes.js';

function idleController(): AgentController {
  const state: AgentState = {
    status: 'idle',
    sessionId: 's',
    cwd: '/tmp',
    model: '',
    balanceCredits: 1,
    costCredits: 0,
    promptTokens: 0,
    completionTokens: 0,
    lastPromptTokens: 0,
    lastCompletionTokens: 0,
    contextWindow: null,
    transcript: [],
    pendingApproval: null,
    error: null,
  };
  return {
    getState: () => state,
    subscribe: () => () => undefined,
    submit: async () => undefined,
    approve: () => undefined,
    interrupt: () => undefined,
    newSession: async () => undefined,
    quit: () => undefined,
  };
}

describe('[AUDIT] CLI surface findings', () => {
  it('A-NONTYY-EXIT: interactive `ordo` in a non-TTY prints an error but exits 0', async () => {
    const temp = await makeTempDir('ordodev-audit-nontty-');
    try {
      const api: ApiClient = {
        async startDeviceAuth() {
          throw new Error('unused');
        },
        async pollDeviceToken() {
          return { status: 'pending' };
        },
        async me() {
          return { user: { telegram_id: 1, username: 'u' }, balance_cents: 3, currency: 'USD' };
        },
        async logout() {},
        async chat() {},
      };
      let out = '';
      let err = '';
      const services = {
        version: '0.17.1',
        paths: { home: temp.dir },
        cwd: temp.dir,
        debug: false,
        config: { apiBase: 'http://localhost', theme: 'vivid', debug: false, tokenOverride: null, raw: {} },
        io: {
          outLine: (text: string) => {
            out += `${text}\n`;
          },
          errLine: (text: string) => {
            err += `${text}\n`;
          },
          writeOut: (text: string) => {
            out += text;
          },
          writeErr: (text: string) => {
            err += text;
          },
        },
        credentials: {
          async getToken() {
            return 'token';
          },
          async getDeviceCredentials() {
            return { deviceId: 'd', deviceSecret: 's' };
          },
          async setToken() {},
          async deleteToken() {},
        },
        api: () => api,
        sessions: {
          async list() {
            return [];
          },
          async load() {
            return null;
          },
          async save() {},
          async delete() {},
        },
        clock: { now: () => new Date(), sleep: async () => undefined },
        makeController: () => idleController(),
        getConfig: async () => undefined,
        setConfig: async () => undefined,
        listConfig: async () => ({}),
        history: createMemoryHistoryStore(),
        terminal: { isTTY: false, env: {} },
        useDaemon: false,
      } as unknown as CliServices;
      const code = await runCli([], services);
      expect(code).toBe(0);
      expect(err).toContain('Interactive mode requires a terminal');
      expect(out).toBe('');
    } finally {
      await temp.cleanup();
    }
  });

  it('A-SEMVER-PRERELEASE: prerelease comparison is lexical, not numeric (alpha.10 < alpha.2)', () => {
    expect(compareVersions('1.0.0-alpha.10', '1.0.0-alpha.2')).toBe(-1);
    expect(isNewerVersion('1.0.0-alpha.10', '1.0.0-alpha.2')).toBe(false);
    expect(isNewerVersion('1.0.0-alpha.2', '1.0.0-alpha.10')).toBe(true);
  });

  it('A-CONFIG-THEME: setting an invalid theme reports the raw value but resolves/gets a different one', async () => {
    const temp = await makeTempDir('ordodev-audit-theme-');
    try {
      const paths = resolvePaths({ home: temp.dir, apiBase: undefined, token: undefined, debug: false });
      await setConfigValue(paths, 'theme', 'dark');
      const env = { ...readEnv(), home: temp.dir, apiBase: undefined, token: undefined, debug: false };
      const config = await resolveConfig(env, paths);
      const raw = await loadStoredConfig(paths);
      expect(raw.theme).toBe('dark');
      expect(config.theme).toBe('vivid');
      expect(getConfigValue(config, 'theme')).toBe('vivid');
    } finally {
      await temp.cleanup();
    }
  });
});
