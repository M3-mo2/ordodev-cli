/** Compact one-time startup banner (Codex-style, dim, scrolls away in inline mode). */

import { shortenCwd } from './spinner.js';
import type { StyledLine } from './entryLines.js';
import type { Theme } from './theme.js';
import { displayWidth, truncateMiddleDisplay, wrapText } from './width.js';

export interface BannerInput {
  version: string;
  model: string;
  cwd: string;
  sessionId: string;
  balanceCents: number | null;
  width: number;
  theme: Theme;
}

export function formatBannerLines(input: BannerInput): StyledLine[] {
  const model = input.model || 'auto';
  const shortSession = input.sessionId.slice(0, 8) || '—';
  const maxWidth = Math.max(12, Math.floor(input.width));
  const cwd =
    displayWidth(input.cwd) <= Math.max(16, Math.floor(maxWidth * 0.45))
      ? input.cwd
      : truncateMiddleDisplay(input.cwd, Math.max(12, Math.floor(maxWidth * 0.45)), input.theme.glyphs.ellipsis);
  const shortCwd = shortenCwd(cwd, Math.max(12, Math.floor(maxWidth * 0.4)));
  const separator = input.theme.ascii ? ' | ' : ' · ';
  const balanceText = input.balanceCents === null ? '' : `${separator}$${(input.balanceCents / 100).toFixed(2)}`;
  const first = `OrdoDev ${input.version}${separator}${model}`;
  const second = `${input.theme.ascii ? shortCwd.replace(/…/g, '...') : shortCwd}${separator}session ${shortSession}${balanceText}`;
  const lines = [...wrapText(first, maxWidth), ...wrapText(second, maxWidth)];
  return lines.map((text) => ({
    segments: [{ text, dim: true }],
  }));
}

export function formatBannerText(input: BannerInput): string {
  return formatBannerLines(input)
    .map((line) => line.segments.map((segment) => segment.text).join(''))
    .join('\n');
}
