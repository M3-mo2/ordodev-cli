import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CliIO, CliServices } from '../src/cli/context.js';
import { runCli } from '../src/cli/program.js';
import {
  getConfigValue,
  loadStoredConfig,
  resolveConfig,
  setConfigValue,
} from '../src/config/config.js';
import { resolvePaths } from '../src/config/paths.js';
import { HttpApiClient } from '../src/server/httpApiClient.js';
import { EncryptedFileSessionStore } from '../src/session/encryptedFileSessionStore.js';
import { NodeFileSystem } from '../src/system/nodeFs.js';
import { DefaultToolExecutor } from '../src/tools/toolExecutor.js';
import { OrdoAgentController } from '../src/engine/agentController.js';
import type { CredentialStore } from '../src/core/interfaces.js';
import type { SessionRecord } from '../src/core/types.js';
import type { Permission } from '../src/core/types.js';
import {
  FakeClock,
  FixedKeyProvider,
  MemoryCredentialStore,
  makeTempDir,
  nodeRuntime,
} from './helpers/fakes.js';
import { startMockServer, type RunningMockServer } from './helpers/mockServer.js';

interface CapturedIO extends CliIO {
  out: string;
  err: string;
}

function createIO(): CapturedIO {
  const io: CapturedIO = {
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

interface Harness {
  services: CliServices;
  io: CapturedIO;
  home: string;
  cwd: string;
  clock: FakeClock;
  credentials: MemoryCredentialStore;
  cleanup: () => Promise<void>;
}

async function createHarness(options: {
  baseUrl: string;
  token?: string | null;
  credentials?: CredentialStore;
}): Promise<Harness> {
  const homeTemp = await makeTempDir('ordodev-home-');
  const cwdTemp = await makeTempDir('ordodev-cwd-');
  const fs = new NodeFileSystem();
  const clock = new FakeClock();
  const paths = resolvePaths({ home: homeTemp.dir, apiBase: undefined, token: undefined, debug: false });
  await fs.mkdir(paths.home, { recursive: true, mode: 0o700 });
  const env = { home: homeTemp.dir, apiBase: undefined, token: undefined, debug: false };
  const config = await resolveConfig(env, paths);
  const credentials = options.credentials ?? new MemoryCredentialStore(options.token ?? null);
  const memoryCreds = credentials instanceof MemoryCredentialStore ? credentials : null;
  const sessions = new EncryptedFileSessionStore({
    sessionsDir: paths.sessionsDir,
    fs,
    keyProvider: new FixedKeyProvider(),
  });
  const tools = new DefaultToolExecutor(nodeRuntime());
  const io = createIO();
  const baseUrl = options.baseUrl;
  const api = (token: string | null) =>
    new HttpApiClient({
      baseUrl,
      token,
      deviceCredentials: async () =>
        credentials.getDeviceCredentials ? credentials.getDeviceCredentials() : null,
    });

  const services: CliServices = {
    version: '0.1.0',
    paths,
    cwd: cwdTemp.dir,
    debug: false,
    config: { ...config, apiBase: baseUrl },
    io,
    credentials,
    api,
    sessions,
    clock,
    makeController: (controllerOptions) =>
      new OrdoAgentController({
        api: api(controllerOptions.token),
        tools,
        sessions,
        clock,
        cwd: controllerOptions.cwd,
        approvalMode: controllerOptions.approvalMode,
        yolo: controllerOptions.yolo,
        autoApprove: controllerOptions.autoApprove as Permission[] | undefined,
        record: controllerOptions.record ?? null,
      }),
    getConfig: async (key) => getConfigValue(await resolveConfig(env, paths), key),
    setConfig: async (key, value) => {
      await setConfigValue(paths, key, value);
    },
    listConfig: async () => {
      const fresh = await resolveConfig(env, paths);
      const raw = await loadStoredConfig(paths);
      const result: Record<string, string> = { apiBase: fresh.apiBase };
      for (const [key, value] of Object.entries(raw)) {
        if (key === 'apiBase') continue;
        result[key] = typeof value === 'string' ? value : JSON.stringify(value);
      }
      return result;
    },
  };

  return {
    services,
    io,
    home: homeTemp.dir,
    cwd: cwdTemp.dir,
    clock,
    credentials: memoryCreds ?? new MemoryCredentialStore(),
    cleanup: async () => {
      await homeTemp.cleanup();
      await cwdTemp.cleanup();
    },
  };
}

describe('CLI', () => {
  let mock: RunningMockServer;

  beforeAll(async () => {
    mock = await startMockServer();
  });

  afterAll(async () => {
    await mock.stop();
  });

  it('prints --help with all commands and flags', async () => {
    const h = await createHarness({ baseUrl: mock.baseUrl });
    try {
      const code = await runCli(['--help'], h.services);
      expect(code).toBe(0);
      expect(h.io.out).toContain('Usage: ordo');
      for (const token of ['login', 'logout', 'whoami', 'sessions', 'resume', 'new', 'config', '--print', '--yolo']) {
        expect(h.io.out).toContain(token);
      }
    } finally {
      await h.cleanup();
    }
  });

  it('prints --version', async () => {
    const h = await createHarness({ baseUrl: mock.baseUrl });
    try {
      const code = await runCli(['--version'], h.services);
      expect(code).toBe(0);
      expect(h.io.out.trim()).toBe('0.1.0');
    } finally {
      await h.cleanup();
    }
  });

  it('shows a friendly first-run message without credentials', async () => {
    const h = await createHarness({ baseUrl: mock.baseUrl, token: null });
    try {
      const code = await runCli([], h.services);
      expect(code).toBe(1);
      expect(h.io.err).toContain('ordo login');
    } finally {
      await h.cleanup();
    }
  });

  it('runs login device flow against the mock server and stores the token', async () => {
    const h = await createHarness({ baseUrl: mock.baseUrl, token: null });
    try {
      const code = await runCli(['login'], h.services);
      expect(code).toBe(0);
      expect(h.io.out).toContain('https://t.me/');
      expect(h.io.out).toContain('Open the link in Telegram and press Start');
      expect(h.io.out).toContain('Device code:');
      expect(h.io.out).toContain('Logged in as @mockuser');
      expect(await h.services.credentials.getToken()).toBe('mock-token-123');

      const who = await runCli(['whoami'], h.services);
      expect(who).toBe(0);
      expect(h.io.out).toContain('@mockuser');
      expect(h.io.out).toContain('balance 49.85 credits');

      const out = await runCli(['logout'], h.services);
      expect(out).toBe(0);
      expect(h.io.out).toContain('Logged out.');
      expect(await h.services.credentials.getToken()).toBeNull();
    } finally {
      await h.cleanup();
    }
  });

  it('runs -p one-shot text chat against the mock server', async () => {
    const h = await createHarness({ baseUrl: mock.baseUrl, token: 'test-token' });
    try {
      const code = await runCli(['-p', 'hi'], h.services);
      expect(code).toBe(0);
      expect(h.io.out.trim()).toBe('Hello from the Ordo mock server!');
      expect(h.io.err).toBe('');
    } finally {
      await h.cleanup();
    }
  });

  it('runs -p tool-call round trip against the mock server', async () => {
    const h = await createHarness({ baseUrl: mock.baseUrl, token: 'test-token' });
    try {
      await nodeRuntime().fs.writeFile(join(h.cwd, 'a.txt'), 'hello');
      const code = await runCli(['-p', 'list files'], h.services);
      expect(code).toBe(0);
      expect(h.io.out).toContain('Tool result received:');
      expect(h.io.out).toContain('a.txt');
      const sessions = await h.services.sessions.list();
      expect(sessions.length).toBeGreaterThanOrEqual(1);
      const saved = await h.services.sessions.load(sessions[0]!.id);
      expect(saved!.messages.some((message) => message.role === 'tool')).toBe(true);
    } finally {
      await h.cleanup();
    }
  });

  it('reports insufficient balance from the mock server and exits 1', async () => {
    const h = await createHarness({ baseUrl: mock.baseUrl, token: 'test-token' });
    try {
      const code = await runCli(['-p', 'insufficient'], h.services);
      expect(code).toBe(1);
      expect(h.io.out).toBe('');
      expect(h.io.err).toMatch(/insufficient balance/i);
      expect(h.io.err).toMatch(/top up/i);
      expect(h.io.err).toContain('0.00 cr');
    } finally {
      await h.cleanup();
    }
  });

  it('reports 401 and 5xx errors cleanly', async () => {
    const h = await createHarness({ baseUrl: mock.baseUrl, token: 'test-token' });
    try {
      expect(await runCli(['-p', '401'], h.services)).toBe(1);
      expect(h.io.err).toMatch(/run `ordo login`/i);
      h.io.err = '';
      expect(await runCli(['-p', '500'], h.services)).toBe(1);
      expect(h.io.err).toMatch(/Mock upstream failure/);
      expect(h.io.err).not.toContain('at ');
    } finally {
      await h.cleanup();
    }
  });

  it('prints the --yolo warning in one-shot mode', async () => {
    const h = await createHarness({ baseUrl: mock.baseUrl, token: 'test-token' });
    try {
      const code = await runCli(['-p', 'hi', '--yolo'], h.services);
      expect(code).toBe(0);
      expect(h.io.err).toContain('Warning: --yolo');
      expect(h.io.out).toContain('Hello from the Ordo mock server!');
    } finally {
      await h.cleanup();
    }
  });

  it('lists saved sessions and reads/writes config', async () => {
    const h = await createHarness({ baseUrl: mock.baseUrl, token: 'test-token' });
    try {
      const record: SessionRecord = {
        id: 'cli-session-1',
        cwd: h.cwd,
        title: 'CLI test session',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
        messages: [{ role: 'user', content: 'hello' }],
        usage: { promptTokens: 0, completionTokens: 0, costCredits: 0 },
      };
      await h.services.sessions.save(record);
      const listCode = await runCli(['sessions'], h.services);
      expect(listCode).toBe(0);
      expect(h.io.out).toContain('cli-session-1');
      expect(h.io.out).toContain('CLI test session');
      expect(h.io.out).toContain('1 message');

      const setCode = await runCli(['config', 'set', 'theme', 'dark'], h.services);
      expect(setCode).toBe(0);
      expect(h.io.out).toContain('Set theme = dark');
      const getCode = await runCli(['config', 'get', 'theme'], h.services);
      expect(getCode).toBe(0);
      expect(h.io.out).toContain('dark');
      const listCode2 = await runCli(['config'], h.services);
      expect(listCode2).toBe(0);
      expect(h.io.out).not.toContain('apiBase');
      expect(h.io.out).not.toContain('workers.dev');
      h.io.out = '';
      h.io.err = '';
      const hiddenCode = await runCli(['config', 'get', 'apiBase'], h.services);
      expect(hiddenCode).toBe(1);
      expect(h.io.out + h.io.err).not.toContain('apiBase');
      expect(h.io.out + h.io.err).not.toContain('workers.dev');
      const missingCode = await runCli(['config', 'get', 'nope'], h.services);
      expect(missingCode).toBe(1);

      h.io.out = '';
      h.io.err = '';
      const doctorCode = await runCli(['doctor'], h.services);
      expect(doctorCode).toBe(0);
      expect(h.io.out + h.io.err).not.toContain('api base:');
      expect(h.io.out + h.io.err).not.toContain('apiBase');
      expect(h.io.out + h.io.err).not.toContain('workers.dev');
      expect(h.io.out + h.io.err).not.toContain('prg1.zerops.app');
    } finally {
      await h.cleanup();
    }
  });

  it('rejects unknown commands with non-zero exit and no stack trace', async () => {
    const h = await createHarness({ baseUrl: mock.baseUrl, token: 'test-token' });
    try {
      const code = await runCli(['definitely-not-a-command'], h.services);
      expect(code).not.toBe(0);
      expect(h.io.err).not.toContain('at ');
    } finally {
      await h.cleanup();
    }
  });
});
