import { describe, expect, it } from 'vitest';
import { getGlyphs, getRoles, resolveTheme } from '../src/ui/theme.js';
import { getConfigValue, resolveConfig, setConfigValue } from '../src/config/config.js';
import { resolvePaths } from '../src/config/paths.js';
import { makeTempDir } from './helpers/fakes.js';

describe('theme resolution and configuration', () => {
  it('defaults to vivid with explicit semantic roles and 256 fallback', () => {
    const theme = resolveTheme({}, true);
    expect(theme.mode).toBe('vivid');
    expect(theme.color).toBe(true);
    expect(theme.colorDepth).toBe('256');
    expect(theme.roles.accent).toMatch(/^#[0-9a-f]{6}$/);
    expect(theme.roles.gradientStart).not.toBe(theme.roles.gradientEnd);
    expect(theme.glyphs.prompt).toBe('›');
    expect(theme.glyphs.box.topLeft).toBe('╭');
    expect(theme.glyphs.contextFull).toBe('▰');
    expect(theme.glyphs.spinner).toContain('⠋');
  });

  it('supports ORDODEV_THEME, option override, minimal palette and NO_COLOR', () => {
    expect(resolveTheme({ ORDODEV_THEME: 'minimal' }, true).mode).toBe('minimal');
    expect(resolveTheme({ ORDODEV_THEME: 'minimal' }, true, { theme: 'vivid' }).mode).toBe('vivid');
    const minimal = getRoles('minimal');
    expect(minimal.accent).toBe('cyan');
    expect(minimal.gradientStart).toBe(minimal.gradientEnd);
    const truecolor = resolveTheme({ COLORTERM: 'truecolor' }, true);
    expect(truecolor.colorDepth).toBe('truecolor');
    const plain = resolveTheme({ NO_COLOR: '1' }, true);
    expect(plain.color).toBe(false);
    expect(plain.colorDepth).toBe('none');
  });

  it('provides consistent ASCII fallbacks including locale detection', () => {
    const ascii = resolveTheme({ ORDODEV_ASCII: '1' }, true);
    expect(ascii.ascii).toBe(true);
    expect(ascii.glyphs.prompt).toBe('>');
    expect(ascii.glyphs.box.topLeft).toBe('+');
    expect(ascii.glyphs.connector).toBe('\\-');
    expect(ascii.glyphs.contextFull).toBe('#');
    expect(ascii.glyphs.contextEmpty).toBe('-');
    expect(ascii.glyphs.spinner).toEqual(['|', '/', '-', '\\']);
    expect(getGlyphs(true).scrollbarThumb).toBe('#');
    expect(resolveTheme({ LANG: 'C' }, true).ascii).toBe(true);
    expect(resolveTheme({ LANG: 'en_US.UTF-8' }, true).ascii).toBe(false);
  });

  it('reads and writes the theme config key with env precedence', async () => {
    const temp = await makeTempDir('ordodev-theme-');
    try {
      const env = { home: temp.dir, apiBase: undefined, token: undefined, debug: false };
      const paths = resolvePaths(env);
      const initial = await resolveConfig(env, paths);
      expect(initial.theme).toBe('vivid');
      expect(getConfigValue(initial, 'theme')).toBe('vivid');
      await setConfigValue(paths, 'theme', 'minimal');
      const fromFile = await resolveConfig(env, paths);
      expect(fromFile.theme).toBe('minimal');
      expect(getConfigValue(fromFile, 'theme')).toBe('minimal');
      const fromEnv = await resolveConfig({ ...env, theme: 'vivid' }, paths);
      expect(fromEnv.theme).toBe('vivid');
      await setConfigValue(paths, 'theme', 'nonsense');
      expect((await resolveConfig(env, paths)).theme).toBe('vivid');
    } finally {
      await temp.cleanup();
    }
  });
});
