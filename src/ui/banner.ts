/** Big OrdoDev startup banner + bordered welcome panel (printed once, scrolls away inline). */

import { formatBalanceCredits } from '../core/credits.js';
import { displayModel } from '../core/modelLabel.js';
import { renderBrandLine } from './logo.js';
import { shortenCwd } from './spinner.js';
import { wrapStyledSegments, type StyledLine, type StyledSegment } from './entryLines.js';
import { roleColor, type Theme } from './theme.js';
import { displayWidth, truncateDisplay, truncateMiddleDisplay } from './width.js';
import { HOME_VIEW_MAX_WIDTH } from './layout.js';

export interface BannerInput {
  version: string;
  model: string;
  cwd: string;
  sessionId: string;
  balanceCredits?: number | null;
  width: number;
  theme: Theme;
  /** Set false to omit the figlet wordmark (full-screen header uses the tagline + panel only). */
  logo?: boolean;
}

function segment(text: string, style: Omit<StyledSegment, 'text'> = {}): StyledSegment {
  return { text, ...style };
}

function lineFromSegments(segments: StyledSegment[]): StyledLine {
  return { segments };
}

function borderLine(text: string, width: number, theme: Theme): StyledLine {
  const color = roleColor(theme, 'border');
  return lineFromSegments([segment(text, { color })]);
}

function panelTop(title: string, width: number, theme: Theme): StyledLine {
  const box = theme.glyphs.box;
  const label = ` ${title} `;
  const remaining = Math.max(0, width - 2 - displayWidth(label) - 1);
  const text = `${box.topLeft}${box.horizontal}${label}${box.horizontal.repeat(remaining)}${box.topRight}`;
  return borderLine(text, width, theme);
}

function panelBottom(width: number, theme: Theme): StyledLine {
  const box = theme.glyphs.box;
  return borderLine(
    `${box.bottomLeft}${box.horizontal.repeat(Math.max(0, width - 2))}${box.bottomRight}`,
    width,
    theme,
  );
}

function panelContent(
  segments: StyledSegment[],
  innerWidth: number,
  theme: Theme,
): StyledLine[] {
  const box = theme.glyphs.box;
  const borderColor = roleColor(theme, 'border');
  const plain = segments.map((seg) => seg.text).join('');
  let content: StyledSegment[];
  if (displayWidth(plain) <= innerWidth) {
    const pad = innerWidth - displayWidth(plain);
    content = [...segments, segment(' '.repeat(Math.max(0, pad)))];
  } else {
    content = [segment(truncateDisplay(plain, innerWidth, theme.glyphs.ellipsis), { dim: true })];
  }
  return [
    lineFromSegments([
      segment(box.vertical, { color: borderColor }),
      segment(' '),
      ...content,
      segment(' '),
      segment(box.vertical, { color: borderColor }),
    ]),
  ];
}

export function formatBannerLines(input: BannerInput): StyledLine[] {
  const theme = input.theme;
  const glyphs = theme.glyphs;
  const fullWidth = Math.max(8, Math.floor(input.width));
  const available = Math.max(8, fullWidth - 2);
  const maxWidth = Math.min(available, HOME_VIEW_MAX_WIDTH);
  const padLeft = Math.max(0, Math.floor((available - maxWidth) / 2));
  const center = (lineValue: StyledLine): StyledLine =>
    padLeft > 0
      ? lineFromSegments([segment(' '.repeat(padLeft)), ...lineValue.segments])
      : lineValue;
  const model = displayModel(input.model);
  const shortSession = input.sessionId.slice(0, 8) || (theme.ascii ? '-' : '—');
  const sep = theme.ascii ? ' | ' : ' · ';
  const balance = formatBalanceCredits(input.balanceCredits ?? null, theme.ascii);

  const lines: StyledLine[] = [];
  if (input.logo !== false) {
    const brand = renderBrandLine(maxWidth, theme);
    lines.push(center(brand));
  }

  const tagline = wrapStyledSegments(
    [
      segment('OrdoDev ', { bold: true, color: roleColor(theme, 'accent') }),
      segment(input.version, { bold: true, color: roleColor(theme, 'accentAlt') }),
      segment(`${sep}${model}`, { dim: true }),
    ],
    maxWidth,
  );
  lines.push(...tagline.map(center));

  if (maxWidth < 24) {
    const meta = `${shortSession}${sep}${balance}`;
    const narrowLines = wrapStyledSegments(
      [segment(`${shortenCwd(input.cwd, maxWidth)}${sep}${meta}`, { dim: true })],
      maxWidth,
    );
    lines.push(...narrowLines.map(center));
    return lines;
  }

  const panelWidth = maxWidth;
  const innerWidth = Math.max(4, panelWidth - 4);
  const title = panelWidth >= 26 ? 'Welcome to OrdoDev' : 'OrdoDev';
  lines.push(center(panelTop(title, panelWidth, theme)));

  const welcome = panelContent(
    [
      segment('Welcome to ', { bold: true }),
      segment('OrdoDev', { bold: true, color: roleColor(theme, 'accent') }),
      segment(theme.ascii ? ' - your terminal agent for Ordo' : ' — your terminal agent for Ordo', { dim: true }),
    ],
    innerWidth,
    theme,
  );
  lines.push(...welcome.map(center));

  const tips = [
    `${theme.ascii ? '/' : '›'} commands${sep}? shortcuts${sep}Ctrl+Q quit`,
  ];
  for (const tip of tips) {
    const tipLines = wrapStyledSegments(
      [segment(glyphs.bullet + ' ', { color: roleColor(theme, 'accentAlt') }), segment(tip, { dim: true })],
      innerWidth,
      { continuationIndent: displayWidth(glyphs.bullet + ' ') },
    );
    for (const wrappedLine of tipLines) {
      lines.push(...panelContent(wrappedLine.segments, innerWidth, theme).map(center));
    }
  }

  const shortCwd = shortenCwd(input.cwd, Math.max(10, innerWidth - 4));
  const meta = `model ${model}${sep}session ${shortSession}${sep}balance ${balance}`;
  for (const wrappedLine of wrapStyledSegments([segment(meta, { dim: true })], innerWidth)) {
    lines.push(...panelContent(wrappedLine.segments, innerWidth, theme).map(center));
  }
  for (const wrappedLine of wrapStyledSegments([segment(`cwd ${shortCwd}`, { dim: true })], innerWidth)) {
    lines.push(...panelContent(wrappedLine.segments, innerWidth, theme).map(center));
  }

  lines.push(center(panelBottom(panelWidth, theme)));
  return lines;
}

export function formatBannerText(input: BannerInput): string {
  return formatBannerLines(input)
    .map((line) => line.segments.map((segment) => segment.text).join(''))
    .join('\n');
}

export function truncateBannerCwd(cwd: string, width: number, ellipsis: string): string {
  return displayWidth(cwd) <= width ? cwd : truncateMiddleDisplay(cwd, width, ellipsis);
}
