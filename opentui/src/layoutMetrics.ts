import type { InputState } from '../../src/ui/inputModel.js';
import { layoutComposer } from '../../src/ui/composer.js';
import { MAX_INPUT_ROWS } from '../../src/ui/layout.js';
import type { Theme } from '../../src/ui/theme.js';
import { role } from './theme.js';

export const OPEN_PROMPT_GLYPH = '❯';
export const ASCII_PROMPT_GLYPH = '>';
export const CARET_RESERVE = 1;
export const MAX_PALETTE_ROWS = 8;
export const MAX_MENTION_ROWS = 8;

export function promptPrefixFor(theme: Pick<Theme, 'ascii'>): string {
  return `${theme.ascii ? ASCII_PROMPT_GLYPH : OPEN_PROMPT_GLYPH}  `;
}

export function caretGlyphFor(theme: Pick<Theme, 'ascii'>): string {
  return theme.ascii ? '|' : '▏';
}

export function inputBarInnerWidth(width: number): number {
  const promptWidth = 3;
  const bordered = width >= 40;
  return Math.max(4, width - (bordered ? 2 : 0) - promptWidth);
}

export function inputBarHeight(
  width: number,
  input: InputState,
  expandedPastes = false,
): number {
  const bordered = width >= 40;
  const innerWidth = inputBarInnerWidth(width);
  if (input.text === '') return (bordered ? 2 : 0) + 1;
  const layout = layoutComposer(input, Math.max(1, innerWidth - CARET_RESERVE), {
    maxRows: MAX_INPUT_ROWS,
  });
  let rows = Math.max(1, layout.visibleEnd - layout.visibleStart);
  if (layout.hiddenAbove > 0 || layout.hiddenBelow > 0) rows += 1;
  if (input.notice) rows += 1;
  if (expandedPastes && (input.pastes?.length ?? 0) > 0) rows += 1;
  return rows + (bordered ? 2 : 0);
}

export function paletteOverlayHeight(count: number, maxRows = MAX_PALETTE_ROWS): number {
  const rows = count === 0 ? 1 : Math.min(count, Math.max(1, Math.min(maxRows, MAX_PALETTE_ROWS)));
  return rows + 2;
}

export function mentionOverlayHeight(count: number, maxRows = MAX_MENTION_ROWS): number {
  const rows = count === 0 ? 1 : Math.min(count, Math.max(1, Math.min(maxRows, MAX_MENTION_ROWS)));
  return rows + 2;
}

export interface PaletteTone {
  neutral: string | undefined;
  accent: string | undefined;
  selectionBg: string | undefined;
  border: string | undefined;
}

export function paletteTone(theme: Theme): PaletteTone {
  return {
    neutral: role(theme, 'foreground') ?? role(theme, 'inputText'),
    accent: role(theme, 'accent'),
    selectionBg: role(theme, 'blockBg'),
    border: role(theme, 'border'),
  };
}
