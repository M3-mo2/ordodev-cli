import { describe, expect, it } from 'vitest';
import {
  detectTuiRuntime,
  formatTuiDoctorDetail,
  nodeSupportsOpenTui,
  selectTui,
} from '../src/ui/tuiSelect.js';

const base = {
  env: {} as NodeJS.ProcessEnv,
  isTTY: true,
  nodeVersion: '26.15.1',
  nativeAvailable: true,
};

describe('OpenTUI runtime selection and fallback', () => {
  it('requires Node >= 26.4.0', () => {
    expect(nodeSupportsOpenTui('v26.4.0')).toBe(true);
    expect(nodeSupportsOpenTui('v26.15.1')).toBe(true);
    expect(nodeSupportsOpenTui('v27.0.0')).toBe(true);
    expect(nodeSupportsOpenTui('v26.3.9')).toBe(false);
    expect(nodeSupportsOpenTui('v22.20.0')).toBe(false);
    expect(nodeSupportsOpenTui('garbage')).toBe(false);
  });

  it('defaults to opentui on a capable interactive TTY', () => {
    const info = selectTui(base);
    expect(info.tui).toBe('opentui');
    expect(info.reason).toContain('default');
    expect(formatTuiDoctorDetail(info)).toContain('opentui (active)');
  });

  it('falls back to ink on old Node, missing native binary, non-TTY, CI and Termux', () => {
    expect(selectTui({ ...base, nodeVersion: '22.20.0' })).toMatchObject({ tui: 'ink' });
    expect(selectTui({ ...base, nodeVersion: '22.20.0' }).reason).toContain('26.4.0');
    expect(selectTui({ ...base, nativeAvailable: false, nativeError: 'cannot load' })).toMatchObject({
      tui: 'ink',
    });
    expect(selectTui({ ...base, nativeAvailable: false, nativeError: 'cannot load' }).reason).toContain(
      'cannot load',
    );
    expect(selectTui({ ...base, isTTY: false }).tui).toBe('ink');
    expect(selectTui({ ...base, env: { CI: 'true' } }).tui).toBe('ink');
    expect(selectTui({ ...base, env: { CI: 'false' } }).tui).toBe('opentui');
    expect(selectTui({ ...base, env: { TERMUX_VERSION: '0.118' } }).tui).toBe('ink');
    expect(selectTui({ ...base, env: { PREFIX: '/data/data/com.termux/files/usr' } }).tui).toBe('ink');
    expect(selectTui({ ...base, platform: 'android' }).tui).toBe('ink');
  });

  it('honors ORDODEV_TUI=ink and ORDODEV_TUI=opentui overrides', () => {
    expect(selectTui({ ...base, env: { ORDODEV_TUI: 'ink' } })).toMatchObject({
      tui: 'ink',
      reason: 'ORDODEV_TUI=ink',
    });
    expect(selectTui({ ...base, env: { ORDODEV_TUI: 'opentui' } })).toMatchObject({
      tui: 'opentui',
      reason: 'ORDODEV_TUI=opentui',
    });
    // Explicit opentui still cannot run without runtime support.
    expect(
      selectTui({ ...base, env: { ORDODEV_TUI: 'opentui' }, nodeVersion: '20.0.0' }).tui,
    ).toBe('ink');
    expect(
      selectTui({ ...base, env: { ORDODEV_TUI: 'opentui' }, nativeAvailable: false }).tui,
    ).toBe('ink');
  });

  it('detectTuiRuntime skips probing for explicit ink/non-TTY and catches probe errors', async () => {
    let probes = 0;
    const probeNative = async () => {
      probes += 1;
      return { available: true };
    };
    await detectTuiRuntime({ ...base, env: { ORDODEV_TUI: 'ink' }, probeNative });
    await detectTuiRuntime({ ...base, isTTY: false, probeNative });
    await detectTuiRuntime({ ...base, nodeVersion: '20.0.0', probeNative });
    expect(probes).toBe(0);
    const ok = await detectTuiRuntime({ ...base, probeNative });
    expect(ok.tui).toBe('opentui');
    expect(probes).toBe(1);
    const fail = await detectTuiRuntime({
      ...base,
      probeNative: async () => ({ available: false, error: 'missing .node' }),
    });
    expect(fail.tui).toBe('ink');
    expect(fail.reason).toContain('missing .node');
  });
});
