import { describe, expect, it } from 'vitest';
import { resolveTheme } from '../src/ui/theme.js';
import { displayWidth } from '../src/ui/width.js';
import {
  caretGlyphFor,
  inputBarHeight,
  inputBarInnerWidth,
  mentionOverlayHeight,
  paletteOverlayHeight,
  paletteTone,
  promptPrefixFor,
} from '../opentui/src/layoutMetrics.js';

const unicode = resolveTheme({ COLORTERM: 'truecolor', ORDODEV_SCHEME: 'dark' }, true);
const ascii = resolveTheme({ ORDODEV_ASCII: '1' }, true);

describe('OpenTUI layout polish helpers (idle footer, prompt, caret, palette)', () => {
  it('uses a bold-accent ❯ prompt prefix with stable spacing and ASCII fallback', () => {
    expect(promptPrefixFor(unicode)).toBe('❯  ');
    expect(displayWidth(promptPrefixFor(unicode))).toBe(3);
    expect(promptPrefixFor(ascii)).toBe('>  ');
    expect(displayWidth(promptPrefixFor(ascii))).toBe(3);
    expect(caretGlyphFor(unicode)).toBe('▏');
    expect(caretGlyphFor(ascii)).toBe('|');
    expect(displayWidth(caretGlyphFor(unicode))).toBe(1);
  });

  it('reserves one caret cell in the composer width and estimates input height', () => {
    expect(inputBarInnerWidth(80)).toBe(75);
    expect(inputBarInnerWidth(40)).toBe(35);
    expect(inputBarInnerWidth(39)).toBe(36);
    expect(inputBarHeight(80, { text: '', cursor: 0 })).toBe(3);
    expect(inputBarHeight(39, { text: '', cursor: 0 })).toBe(1);
    const single = { text: 'hello', cursor: 5 };
    const multiline = { text: 'one\ntwo', cursor: 7 };
    expect(inputBarHeight(80, single)).toBe(3);
    expect(inputBarHeight(80, multiline)).toBe(4);
  });

  it('caps palette and mention popups to ~8 rows and supports responsive maxRows', () => {
    expect(paletteOverlayHeight(0)).toBe(3);
    expect(paletteOverlayHeight(8)).toBe(10);
    expect(paletteOverlayHeight(12)).toBe(10);
    expect(paletteOverlayHeight(8, 4)).toBe(6);
    expect(mentionOverlayHeight(0)).toBe(3);
    expect(mentionOverlayHeight(10)).toBe(10);
    expect(mentionOverlayHeight(10, 3)).toBe(5);
  });

  it('keeps palette body neutral and reserves accent blue for the selected row', () => {
    const tone = paletteTone(unicode);
    expect(tone.neutral).toBe('#f0f0f0');
    expect(tone.accent).toBe('#79b8ff');
    expect(tone.selectionBg).toBe('#1e201e');
    expect(tone.border).toBe('#5c6370');
    expect(tone.neutral).not.toBe(tone.accent);
    expect(tone.border).not.toBe(tone.accent);
    expect(tone.selectionBg).not.toBe(tone.accent);
  });
});
