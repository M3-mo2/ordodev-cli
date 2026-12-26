import { describe, expect, it } from 'vitest';
import { parseAutoApproveFlag, resolveConfig, setConfigValue } from '../src/config/config.js';
import { resolvePaths } from '../src/config/paths.js';
import { findCommand, matchCommands } from '../src/cli/slashCommands.js';
import { CliCommandDispatcher } from '../src/cli/commands/dispatcher.js';
import type { CliServices } from '../src/cli/context.js';
import { makeTempDir } from './helpers/fakes.js';

function makeDispatcher(config: Record<string, string>) {
  const services = {
    version: '0.20.2',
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
    io: { outLine: () => undefined, errLine: () => undefined, writeOut: () => undefined, writeErr: () => undefined },
    credentials: {},
    api: () => ({}),
    sessions: {},
    clock: { now: () => new Date(), sleep: async () => undefined },
    makeController: () => {
      throw new Error('unused');
    },
    getConfig: async (key: string) => config[key],
    setConfig: async (key: string, value: string) => {
      config[key] = value;
    },
    listConfig: async () => ({ ...config }),
  } as unknown as CliServices;
  return { dispatcher: new CliCommandDispatcher({ services }), config };
}

describe('auto-approve setting', () => {
  it('registers /auto in the palette and parses on/off flags', () => {
    const spec = findCommand('auto');
    expect(spec).toBeDefined();
    expect(spec?.args).toBe('[on|off]');
    expect(spec?.description).toContain('Auto-approve');
    expect(matchCommands('/au').map((command) => command.name)).toContain('auto');
    expect(parseAutoApproveFlag('on')).toBe(true);
    expect(parseAutoApproveFlag('1')).toBe(true);
    expect(parseAutoApproveFlag('off')).toBe(false);
    expect(parseAutoApproveFlag('nonsense')).toBeUndefined();
  });

  it('persists autoApprove in config and honors env precedence across restarts', async () => {
    const temp = await makeTempDir('ordodev-auto-');
    try {
      const env = { home: temp.dir, apiBase: undefined, token: undefined, debug: false };
      const paths = resolvePaths(env);
      expect((await resolveConfig(env, paths)).autoApprove).toBe(false);
      await setConfigValue(paths, 'autoApprove', 'on');
      const restarted = await resolveConfig(env, paths);
      expect(restarted.autoApprove).toBe(true);
      expect((await resolveConfig({ ...env, autoApprove: false }, paths)).autoApprove).toBe(false);
      await setConfigValue(paths, 'autoApprove', 'off');
      expect((await resolveConfig(env, paths)).autoApprove).toBe(false);
    } finally {
      await temp.cleanup();
    }
  });

  it('toggles via /auto, persists, and returns an auto-approve effect', async () => {
    const { dispatcher, config } = makeDispatcher({});
    const on = await dispatcher.dispatch({ name: 'auto', args: ['on'], argText: 'on', raw: '/auto on' });
    expect(on.lines).toEqual(['Auto-approve on']);
    expect(on.effect).toEqual({ type: 'auto-approve', enabled: true });
    expect(config.autoApprove).toBe('on');

    const off = await dispatcher.dispatch({ name: 'auto', args: [], argText: '', raw: '/auto' });
    expect(off.lines).toEqual(['Auto-approve off']);
    expect(off.effect).toEqual({ type: 'auto-approve', enabled: false });
    expect(config.autoApprove).toBe('off');

    const toggled = await dispatcher.dispatch({ name: 'auto', args: [], argText: '', raw: '/auto' });
    expect(toggled.effect).toEqual({ type: 'auto-approve', enabled: true });

    const bad = await dispatcher.dispatch({ name: 'auto', args: ['maybe'], argText: 'maybe', raw: '/auto maybe' });
    expect(bad.error).toBe(true);
    expect(bad.lines[0]).toContain('Usage: /auto');
  });
});
