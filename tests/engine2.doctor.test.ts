import { describe, expect, it } from 'vitest';
import { buildDoctorReport, formatDoctorReport } from '../src/cli/doctor.js';
import type { CliServices } from '../src/cli/context.js';

function services(): CliServices {
  return {
    version: '0.17.1',
    paths: { home: '/tmp/ordodev-doctor-test', credentialsFile: '/tmp/ordodev-doctor-test/credentials.json' },
    config: { apiBase: 'https://example.invalid', tlsPins: [] },
    credentials: {
      async getToken() {
        return null;
      },
      async setToken() {},
      async deleteToken() {},
      async getDeviceCredentials() {
        return null;
      },
    },
  } as unknown as CliServices;
}

describe('doctor renderer report', () => {
  it('prints the active renderer engine for v1 and v2', async () => {
    const v1 = await buildDoctorReport(services(), {
      env: { TERM: 'xterm-256color' },
      fetchImpl: async () => new Response('{}', { status: 200 }),
      timeoutMs: 20,
    });
    expect(v1.checks.find((check) => check.name === 'renderer')?.detail).toBe('v1');
    expect(formatDoctorReport(v1, { version: '0.17.1' }).join('\n')).toContain('renderer: v1');

    const v2 = await buildDoctorReport(services(), {
      env: { TERM: 'xterm-256color', ORDODEV_RENDERER: 'v2' },
      fetchImpl: async () => new Response('{}', { status: 200 }),
      timeoutMs: 20,
    });
    expect(v2.checks.find((check) => check.name === 'renderer')?.detail).toBe('v2');
    expect(formatDoctorReport(v2, { version: '0.17.1' }).join('\n')).toContain('renderer: v2');
  });
});
