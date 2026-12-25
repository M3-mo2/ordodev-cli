import { describe, expect, it } from 'vitest';
import {
  ASCII_LOGO_HEIGHT,
  BANNER_REVEAL_FRAMES,
  BIG_LOGO_HEIGHT,
  BIG_LOGO_WIDTH,
  WIDE_LOGO_MIN_WIDTH,
  bigLogoRows,
  compactLogoText,
  logoDimensions,
  logoRevealFrames,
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
  it('renders a figlet ANSI Shadow wordmark that fits 80 columns', () => {
    const rows = bigLogoRows();
    expect(rows).toHaveLength(BIG_LOGO_HEIGHT);
    expect(rows).toHaveLength(6);
    const widths = rows.map((row) => displayWidth(row));
    expect(Math.max(...widths)).toBe(BIG_LOGO_WIDTH);
    expect(Math.max(...widths)).toBeLessThanOrEqual(80);
    expect(rows.some((row) => row.includes('█'))).toBe(true);
    expect(rows.join('')).toContain('██');
    expect(rows.join('')).toContain('╗');
  });

  it('falls back to ASCII-only figlet art with ORDODEV_ASCII', () => {
    const rows = bigLogoRows(true);
    expect(rows).toHaveLength(ASCII_LOGO_HEIGHT);
    const joined = rows.join('\n');
    expect(joined).toMatch(/^[\x20-\x7e\n]+$/);
    expect(joined).not.toMatch(/[█╗╔╝╚═║╭╮╰╯│─•]/);
    const themeRows = renderLogoLines(120, ascii).map(styledLineText);
    expect(themeRows.join('\n')).not.toMatch(/[█╭╮╰╯│─•]/);
    expect(themeRows.join('')).toMatch(/[_/\\|]/);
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
    expect(dims).toEqual({ rows: BIG_LOGO_HEIGHT, width: BIG_LOGO_WIDTH, variant: 'wide' });
    expect(logoDimensions(50).variant).toBe('compact');
    expect(compactLogoText(true)).toContain('+');
  });

  it('applies a horizontal truecolor gradient and drops colour under NO_COLOR', () => {
    const styled = renderLogoLines(100, vivid);
    expect(styled).toHaveLength(BIG_LOGO_HEIGHT);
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

  it('produces pure, finite reveal frames ending on the static banner art', () => {
    const frames = logoRevealFrames(100, vivid, BANNER_REVEAL_FRAMES);
    expect(frames).toHaveLength(BANNER_REVEAL_FRAMES);
    expect(frames.length).toBeLessThanOrEqual(16);
    const staticLines = renderLogoLines(100, vivid);
    for (const frame of frames) {
      expect(frame).toHaveLength(BIG_LOGO_HEIGHT);
      expect(frame.map((line) => styledLineText(line))).toEqual(
        staticLines.map((line) => styledLineText(line)),
      );
    }
    expect(frames[frames.length - 1]).toEqual(staticLines);
    expect(logoRevealFrames(100, vivid, BANNER_REVEAL_FRAMES)).toEqual(frames);
    for (const frame of logoRevealFrames(100, plain, BANNER_REVEAL_FRAMES)) {
      for (const line of frame) {
        for (const segment of line.segments) expect(segment.color).toBeUndefined();
      }
    }
  });
});

describe('startup banner', () => {
  const base = {
    version: '0.5.0',
    model: 'deepseek-v4.1-flash',
    cwd: '/work/project',
    sessionId: 'sess-1234567890',
    balanceCredits: 12,
    theme: vivid,
  };

  it('shows the compact brand header and a centered welcome panel on wide terminals', () => {
    const lines = formatBannerLines({ ...base, width: 100 });
    const text = lines.map(styledLineText).join('\n');
    expect(text).toContain('▰  OrdoDev  ▰');
    expect(text).not.toContain('██████╗');
    expect(text).toContain('OrdoDev 0.5.0 · Ordo');
    expect(text).not.toContain('deepseek');
    expect(text).toContain('Welcome to OrdoDev');
    expect(text).toContain('model Ordo');
    expect(text).toContain('session sess-123');
    expect(text).toContain('/work/project');
    expect(text).toContain('12.00 cr');
    expect(text).toContain('╭');
    expect(text).toContain('╰');
    expect(text.split('OrdoDev 0.5.0')).toHaveLength(2);
    // Centered max-width column inside the wide terminal.
    const top = lines.find((line) => styledLineText(line).includes('╭─ Welcome'))!;
    expect(displayWidth(styledLineText(top).trim())).toBeLessThanOrEqual(88);
    expect(styledLineText(top).startsWith(' ')).toBe(true);
  });

  it('uses the compact wordmark and stays within narrow widths', () => {
    const text = formatBannerLines({ ...base, width: 60, theme: plain }).map(styledLineText).join('\n');
    expect(text).not.toContain('██████╗');
    expect(text).toContain('OrdoDev');
    expect(text).toContain('Welcome to OrdoDev');
    for (const line of text.split('\n')) {
      expect(displayWidth(line)).toBeLessThanOrEqual(60);
    }
  });

  it('renders ASCII-only banner when ORDODEV_ASCII is set', () => {
    const text = formatBannerText({ ...base, width: 100, theme: ascii });
    expect(text).not.toMatch(/[█╭╮╰╯│─•—…]/);
    expect(text).toMatch(/[_/\\|]/);
    expect(text).toContain('Welcome to OrdoDev');
    expect(text).not.toContain('deepseek');
  });
});
