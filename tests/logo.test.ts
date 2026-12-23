import { describe, expect, it } from 'vitest';
import {
  BIG_LOGO_HEIGHT,
  BIG_LOGO_WIDTH,
  WIDE_LOGO_MIN_WIDTH,
  bigLogoRows,
  compactLogoText,
  logoDimensions,
  logoRows,
  logoVariant,
  renderLogoLines,
} from '../src/ui/logo.js';
import { formatBannerLines, formatBannerText } from '../src/ui/banner.js';
import { resolveTheme } from '../src/ui/theme.js';
import { displayWidth } from '../src/ui/width.js';
import { styledLineText } from '../src/ui/entryLines.js';

const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);
const plain = resolveTheme({ NO_COLOR: '1' }, true);
const ascii = resolveTheme({ ORDODEV_ASCII: '1', COLORTERM: 'truecolor' }, true);

describe('OrdoDev logo art', () => {
  it('renders a five-row legible block wordmark that fits 80 columns', () => {
    const rows = bigLogoRows();
    expect(rows).toHaveLength(BIG_LOGO_HEIGHT);
    expect(rows).toHaveLength(5);
    const widths = rows.map((row) => displayWidth(row));
    expect(Math.max(...widths)).toBe(BIG_LOGO_WIDTH);
    expect(Math.max(...widths)).toBeLessThanOrEqual(80);
    expect(rows.some((row) => row.includes('█'))).toBe(true);
    expect(rows.join('')).toContain('█');
  });

  it('falls back to ASCII-only art with # and + characters', () => {
    const rows = bigLogoRows(true);
    expect(rows).toHaveLength(5);
    expect(rows.join('')).toMatch(/^[# ]+$/);
    expect(rows.join('')).not.toContain('█');
    const themeRows = renderLogoLines(120, ascii).map(styledLineText);
    expect(themeRows.join('\n')).not.toMatch(/[█╭╮╰╯│─•]/);
    expect(themeRows.join('')).toMatch(/[#+]/);
  });

  it('uses a compact single-line variant below 80 columns', () => {
    expect(logoVariant(WIDE_LOGO_MIN_WIDTH)).toBe('wide');
    expect(logoVariant(79)).toBe('compact');
    expect(logoVariant(40)).toBe('compact');
    const narrow = logoRows(60);
    expect(narrow).toHaveLength(1);
    expect(narrow[0]).toContain('OrdoDev');
    expect(displayWidth(narrow[0]!)).toBeLessThanOrEqual(60);
    const dims = logoDimensions(100);
    expect(dims).toEqual({ rows: 5, width: BIG_LOGO_WIDTH, variant: 'wide' });
    expect(logoDimensions(50).variant).toBe('compact');
    expect(compactLogoText(true)).toContain('+');
  });

  it('applies a horizontal truecolor gradient and drops colour under NO_COLOR', () => {
    const styled = renderLogoLines(100, vivid);
    expect(styled).toHaveLength(5);
    const colors = new Set<string>();
    for (const line of styled) {
      for (const segment of line.segments) {
        if (segment.color) colors.add(segment.color);
      }
    }
    expect(colors.size).toBeGreaterThan(8);
    for (const color of colors) expect(color).toMatch(/^#[0-9a-f]{6}$/);
    expect([...colors][0]).not.toBe([...colors][colors.size - 1]);

    const noColor = renderLogoLines(100, plain);
    for (const line of noColor) {
      for (const segment of line.segments) expect(segment.color).toBeUndefined();
    }
  });
});

describe('startup banner', () => {
  const base = {
    version: '0.4.0',
    model: 'mock-model',
    cwd: '/work/project',
    sessionId: 'sess-1234567890',
    balanceCents: 36,
    theme: vivid,
  };

  it('shows the big wordmark and a bordered welcome panel on wide terminals', () => {
    const lines = formatBannerLines({ ...base, width: 100 });
    const text = lines.map(styledLineText).join('\n');
    expect(text).toContain('█████');
    expect(text).toContain('OrdoDev 0.4.0');
    expect(text).toContain('Welcome to OrdoDev');
    expect(text).toContain('model mock-model');
    expect(text).toContain('session sess-123');
    expect(text).toContain('/work/project');
    expect(text).toContain('$0.36');
    expect(text).toContain('╭');
    expect(text).toContain('╰');
    expect(text.split('OrdoDev 0.4.0')).toHaveLength(2);
  });

  it('uses the compact wordmark and stays within narrow widths', () => {
    const text = formatBannerLines({ ...base, width: 60, theme: plain }).map(styledLineText).join('\n');
    expect(text).not.toContain('█████');
    expect(text).toContain('OrdoDev');
    expect(text).toContain('Welcome to OrdoDev');
    for (const line of text.split('\n')) {
      expect(displayWidth(line)).toBeLessThanOrEqual(60);
    }
  });

  it('renders ASCII-only banner when ORDODEV_ASCII is set', () => {
    const text = formatBannerText({ ...base, width: 100, theme: ascii });
    expect(text).not.toMatch(/[█╭╮╰╯│─•—…]/);
    expect(text).toContain('#');
    expect(text).toContain('+');
    expect(text).toContain('Welcome to OrdoDev');
  });
});
