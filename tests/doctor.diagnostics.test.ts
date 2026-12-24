import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildDoctorReport, doctorHandler, formatDoctorReport } from '../src/cli/doctor.js';
import type { CliServices } from '../src/cli/context.js';
import { resolvePaths } from '../src/config/paths.js';
import { makeTempDir } from './helpers/fakes.js';

function makeServices(home: string, options: {
  token?: string | null;
  deviceSecret?: string | null;
  apiBase?: string;
  throwCredentials?: boolean;
}): CliServices {
  const paths = resolvePaths({ home, apiBase: undefined, token: undefined, debug: false });
  return {
    version: '0.17.0',
    paths,
    config: { apiBase: options.apiBase ?? 'https://secret-api-host.example', tlsPins: [] },
    credentials: {
      async getToken() {
        if (options.throwCredentials) throw new Error('cannot decrypt credentials');
        return options.token ?? null;
      },
      async setToken() {},
      async deleteToken() {},
      async getDeviceCredentials() {
        if (options.throwCredentials) throw new Error('cannot decrypt credentials');
        if (!options.token || options.deviceSecret === null) return null;
        return { deviceId: 'device-abc', deviceSecret: options.deviceSecret ?? 'device-secret-super-value' };
      },
    },
  } as unknown as CliServices;
}

describe('ordo doctor diagnostics', () => {
  let dir: string;
  let cleanup: () => Promise<void>;

  beforeEach(async () => {
    const temp = await makeTempDir('ordodev-doctor-');
    dir = temp.dir;
    cleanup = temp.cleanup;
  });

  afterEach(async () => {
    await cleanup();
  });

  it('prints an OK/WARN/FAIL checklist with reachable network and never leaks secrets or hostnames', async () => {
    const home = join(dir, 'home');
    await fsp.mkdir(home, { recursive: true, mode: 0o700 });
    await fsp.chmod(home, 0o700);
    await fsp.mkdir(join(home, 'logs'), { recursive: true, mode: 0o700 });
    const logFile = join(home, 'logs', 'error-2026-01-01T00-00-00-000Z.log');
    await fsp.writeFile(logFile, 'sanitized\n');
    const token = 'tok-doctor-super-secret-987654';
    const secret = 'device-secret-super-value-123456';
    const apiBase = 'https://secret-api-host.example';
    const services = makeServices(home, { token, deviceSecret: secret, apiBase });
    const fetchCalls: string[] = [];
    const result = await doctorHandler(services, {
      fetchImpl: async (url) => {
        fetchCalls.push(url);
        return new Response('{}', { status: 200 });
      },
      timeoutMs: 100,
    });
    const text = result.out.join('\n');
    expect(result.ok).toBe(true);
    expect(fetchCalls).toEqual([apiBase]);
    expect(text).toMatch(/\[OK\]/);
    expect(text).toContain('node:');
    expect(text).toContain('platform:');
    expect(text).toContain('config dir:');
    expect(text).toContain('credentials:');
    expect(text).toContain('daemon:');
    expect(text).toContain('terminal:');
    expect(text).toContain('network: reachable');
    expect(text).toContain('error log:');
    expect(text).toContain(logFile);
    expect(text).toContain('Verdict:');
    expect(text).not.toContain(token);
    expect(text).not.toContain(secret);
    expect(text).not.toContain('secret-api-host.example');
    expect(text).not.toContain(apiBase);
    expect(text).not.toContain('Authorization');
  });

  it('reports unreachable network as a warning (still exit 0) and never prints the URL', async () => {
    const home = join(dir, 'home-missing');
    const services = makeServices(home, {
      token: null,
      apiBase: 'https://another-secret-host.example',
    });
    const report = await buildDoctorReport(services, {
      fetchImpl: async () => {
        throw new Error('offline');
      },
      timeoutMs: 50,
    });
    const network = report.checks.find((check) => check.name === 'network');
    expect(network).toMatchObject({ status: 'WARN', detail: 'unreachable' });
    expect(report.ok).toBe(true);
    const configDir = report.checks.find((check) => check.name === 'config dir');
    expect(configDir?.status).toBe('WARN');
    const text = formatDoctorReport(report, { version: '0.17.0' }).join('\n');
    expect(text).not.toContain('another-secret-host.example');
    expect(text).not.toContain('unreachable:');
  });

  it('marks a credentials failure as FAIL with a non-zero result and redacts error details', async () => {
    const home = join(dir, 'home-fail');
    await fsp.mkdir(home, { recursive: true, mode: 0o700 });
    const services = makeServices(home, {
      token: null,
      throwCredentials: true,
    });
    const result = await doctorHandler(services, {
      fetchImpl: async () => new Response('{}', { status: 200 }),
      timeoutMs: 50,
      report: true,
    });
    const text = result.out.join('\n');
    expect(result.ok).toBe(false);
    expect(text).toContain('[FAIL] credentials:');
    expect(text).toContain('Verdict: FAIL');
    expect(text).toContain('Report:');
    expect(text).toContain('secrets: never printed');
    expect(text).not.toContain('https://');
  });
});
