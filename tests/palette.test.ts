import { describe, expect, it } from 'vitest';
import { getRoles, resolveTheme } from '../src/ui/theme.js';
import { paletteRowStyle } from '../src/ui/commandPalette.js';
import { approvalOptionStyle } from '../src/ui/components/ApprovalPanel.js';

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

const NAMED: Record<string, string> = { black: '#000000', white: '#ffffff', red: '#ff0000', gray: '#808080' };

function luminance(hex: string): number {
  const value = (NAMED[hex.toLowerCase()] ?? hex).replace('#', '');
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe('palette colour roles', () => {
  it('uses accent selection background with contrasting foreground, never inverse white', () => {
    const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);
    const selected = paletteRowStyle(vivid, true);
    expect(selected.inverse).toBe(false);
    expect(selected.bold).toBe(true);
    expect(selected.backgroundColor).toBe(vivid.roles.selectionBg);
    expect(selected.foregroundColor).toBe(vivid.roles.selectionFg);
    expect(selected.nameColor).toBe(vivid.roles.selectionFg);
    expect(selected.descriptionColor).toBe(vivid.roles.selectionFg);
    expect(selected.marker).toBe(`${vivid.glyphs.user} `);
    expect(contrast(vivid.roles.selectionFg, vivid.roles.selectionBg)).toBeGreaterThanOrEqual(4.5);
    expect(vivid.roles.selectionBg.toLowerCase()).not.toBe('#ffffff');
    expect(vivid.roles.selectionFg.toLowerCase()).not.toBe(vivid.roles.selectionBg.toLowerCase());

    const unselected = paletteRowStyle(vivid, false);
    expect(unselected.inverse).toBe(false);
    expect(unselected.backgroundColor).toBeUndefined();
    expect(unselected.dimDescription).toBe(true);
    expect(unselected.descriptionColor).toBe(vivid.roles.description);
    expect(unselected.marker).toBe('  ');
  });

  it('keeps selection colours consistent for approval rows and NO_COLOR', () => {
    const vivid = resolveTheme({ COLORTERM: 'truecolor' }, true);
    for (const decision of ['once', 'always', 'deny'] as const) {
      const selected = approvalOptionStyle(vivid, true, decision);
      expect(selected.inverse).toBe(false);
      expect(selected.backgroundColor).toBe(vivid.roles.selectionBg);
      expect(selected.labelColor).toBe(vivid.roles.selectionFg);
      expect(selected.markerColor).toBe(vivid.roles.accent);
    }
    const plain = resolveTheme({ NO_COLOR: '1' }, true);
    const selectedPlain = paletteRowStyle(plain, true);
    expect(selectedPlain.backgroundColor).toBeUndefined();
    expect(selectedPlain.foregroundColor).toBeUndefined();
    expect(selectedPlain.inverse).toBe(false);
  });

  it('defines table glyphs and consistent description roles for both themes', () => {
    const vivid = getRoles('vivid');
    const minimal = getRoles('minimal');
    expect(vivid.description).toBeTruthy();
    expect(minimal.description).toBeTruthy();
    expect(vivid.selectionFg).toBeTruthy();
    expect(minimal.selectionFg).toBeTruthy();
    const theme = resolveTheme({}, true);
    expect(theme.glyphs.table.cross).toBe('┼');
    expect(resolveTheme({ ORDODEV_ASCII: '1' }, true).glyphs.table.cross).toBe('+');
  });
});
