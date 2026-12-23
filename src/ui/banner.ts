/** Big OrdoDev startup banner + bordered welcome panel (printed once, scrolls away inline). */

import { displayModel } from '../core/modelLabel.js';
import { bidiText } from './bidi.js';
import { renderLogoLines } from './logo.js';
import { shortenCwd } from './spinner.js';
import { wrapStyledSegments, type StyledLine, type StyledSegment } from './entryLines.js';
import { roleColor, type Theme } from './theme.js';
import { displayWidth, truncateDisplay, truncateMiddleDisplay, wrapText } from './width.js';

export interface BannerInput {
  version: string;
  model: string;
  cwd: string;
  sessionId: string;
  balanceCents: number | null;
  width: number;
  theme: Theme;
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

function wrapPanelText(text: string, innerWidth: number): string[] {
  return wrapText(text, Math.max(8, innerWidth)).map((line) =>
    bidiText(line, { direction: 'ltr' }),
  );
}

export function formatBannerLines(input: BannerInput): StyledLine[] {
  const theme = input.theme;
  const glyphs = theme.glyphs;
  const maxWidth = Math.max(16, Math.floor(input.width) - 2);
  const model = displayModel(input.model);
  const shortSession = input.sessionId.slice(0, 8) || (theme.ascii ? '-' : '—');
  const sep = theme.ascii ? ' | ' : ' · ';
  const balance =
    input.balanceCents === null ? (theme.ascii ? '-' : '—') : `$${(input.balanceCents / 100).toFixed(2)}`;

  const lines: StyledLine[] = [];
  lines.push(...renderLogoLines(Math.max(16, Math.floor(input.width)), theme));

  const tagline = wrapStyledSegments(
    [
      segment('OrdoDev ', { bold: true, color: roleColor(theme, 'accent') }),
      segment(input.version, { bold: true, color: roleColor(theme, 'accentAlt') }),
      segment(`${sep}${model}`, { dim: true }),
    ],
    maxWidth,
  );
  lines.push(...tagline);

  if (maxWidth < 24) {
    const meta = `${shortSession}${sep}${balance}`;
    for (const line of wrapText(`${shortenCwd(input.cwd, maxWidth)}${sep}${meta}`, maxWidth)) {
      lines.push(lineFromSegments([segment(line, { dim: true })]));
    }
    return lines;
  }

  const panelWidth = Math.min(maxWidth, 76);
  const innerWidth = Math.max(8, panelWidth - 4);
  const title = panelWidth >= 26 ? 'Welcome to OrdoDev' : 'OrdoDev';
  lines.push(panelTop(title, panelWidth, theme));

  const welcome = panelContent(
    [
      segment('Welcome to ', { bold: true }),
      segment('OrdoDev', { bold: true, color: roleColor(theme, 'accent') }),
      segment(theme.ascii ? ' - your terminal agent for Ordo' : ' — your terminal agent for Ordo', { dim: true }),
    ],
    innerWidth,
    theme,
  );
  lines.push(...welcome);

  const tips = [
    `type / for commands${sep}/help lists everything${sep}? for shortcuts`,
    `Esc interrupts${sep}Tab/Enter queues while running${sep}/quit exits`,
  ];
  for (const tip of tips) {
    for (const wrapped of wrapPanelText(tip, Math.max(8, innerWidth - 2))) {
      lines.push(
        ...panelContent(
          [segment(glyphs.bullet + ' ', { color: roleColor(theme, 'accentAlt') }), segment(wrapped, { dim: true })],
          innerWidth,
          theme,
        ),
      );
    }
  }

  const shortCwd = shortenCwd(input.cwd, Math.max(10, innerWidth - 4));
  const meta = `model ${model}${sep}session ${shortSession}${sep}balance ${balance}`;
  for (const wrapped of wrapPanelText(meta, innerWidth)) {
    lines.push(...panelContent([segment(wrapped, { dim: true })], innerWidth, theme));
  }
  for (const wrapped of wrapPanelText(`cwd ${shortCwd}`, innerWidth)) {
    lines.push(...panelContent([segment(wrapped, { dim: true })], innerWidth, theme));
  }

  lines.push(panelBottom(panelWidth, theme));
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
