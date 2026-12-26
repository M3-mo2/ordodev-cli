/** Pure responsive layout for the first-run welcome / sign-in screen. */

import type { StyledLine, StyledSegment } from './entryLines.js';
import { renderLogoLines } from './logo.js';
import { mascotVariantFor, renderMascotLines, type MascotLook } from './mascot.js';
import { roleColor, type Theme } from './theme.js';
import { layoutStyledRuns, type TextStyle } from './textLayout.js';
import { displayWidth, splitGraphemes, graphemeWidth } from './width.js';

export interface WelcomeSegment extends StyledSegment {
  href?: string;
}

export interface WelcomeLine {
  segments: WelcomeSegment[];
}

export type WelcomeReason = 'first-run' | 'refresh';

export interface WelcomeFlowView {
  phase: 'requesting' | 'waiting' | 'retrying';
  verificationUrl?: string;
  deviceCode?: string;
  message?: string;
  renewals?: number;
}

export interface WelcomeViewInput {
  width: number;
  height: number;
  theme: Theme;
  flow: WelcomeFlowView;
  reason?: WelcomeReason;
  elapsedMs?: number;
  spinnerTick?: number;
  /** Optional reveal frame; when provided it replaces the static wordmark. */
  logoLines?: readonly StyledLine[];
  /** Idle mascot animation tick (~3 Hz); static when omitted. */
  mascotTick?: number;
  /** Cursor-derived look override for the mascot. */
  mascotLook?: MascotLook | null;
  /** Set false to force the static resting pose. */
  mascotAnimate?: boolean;
}

export const WELCOME_SUBTITLE = 'Sign in to Ordo to start — it takes a tap.';
export const WELCOME_SUBTITLE_ASCII = 'Sign in to Ordo to start - it takes a tap.';
export const WELCOME_REFRESH_LINE = 'Your sign-in needs a refresh — sign in again to continue.';
export const WELCOME_REFRESH_LINE_ASCII = 'Your sign-in needs a refresh - sign in again to continue.';
export const WELCOME_HINT =
  'Open the link in Telegram and press Start — this window will continue by itself.';
export const WELCOME_HINT_ASCII =
  'Open the link in Telegram and press Start - this window will continue by itself.';
export const WELCOME_COMPACT_HINT = 'Open in Telegram and press Start — this continues by itself.';
export const WELCOME_COMPACT_HINT_ASCII =
  'Open in Telegram and press Start - this continues by itself.';
export const WELCOME_ALT = 'Or use `ordo login` in another terminal.';
export const WELCOME_WAITING = 'Waiting for you to approve in Telegram…';
export const WELCOME_WAITING_ASCII = 'Waiting for you to approve in Telegram...';
export const WELCOME_WAITING_COMPACT = 'Waiting…';
export const WELCOME_WAITING_COMPACT_ASCII = 'Waiting...';
export const WELCOME_RETRY = 'Connection problem — retrying…';
export const WELCOME_RETRY_ASCII = 'Connection problem - retrying...';
export const WELCOME_REQUESTING = 'Requesting a sign-in link…';
export const WELCOME_REQUESTING_ASCII = 'Requesting a sign-in link...';
export const WELCOME_REFRESHING = 'Refreshing sign-in link…';
export const WELCOME_REFRESHING_ASCII = 'Refreshing sign-in link...';
export const WELCOME_CANCELLED = 'Cancelled. Run `ordo` again whenever you are ready to sign in.';
export const WELCOME_SUCCESS_FALLBACK = 'Signed in';

function segment(text: string, style: Omit<WelcomeSegment, 'text'> = {}): WelcomeSegment {
  return { text, ...style };
}

function line(segments: WelcomeSegment[]): WelcomeLine {
  return { segments: segments.length > 0 ? segments : [segment('')] };
}

export function welcomeLineText(lineValue: WelcomeLine): string {
  return lineValue.segments.map((seg) => seg.text).join('');
}

export function welcomeLineWidth(lineValue: WelcomeLine): number {
  return lineValue.segments.reduce((sum, seg) => sum + displayWidth(seg.text), 0);
}

export function formatWelcomeText(lines: readonly WelcomeLine[]): string {
  return lines.map(welcomeLineText).join('\n');
}

function fromStyled(lines: readonly StyledLine[]): WelcomeLine[] {
  return lines.map((item) => ({
    segments: item.segments.map((seg) => ({ ...seg })),
  }));
}

function toRunStyle(seg: WelcomeSegment): TextStyle {
  return {
    ...(seg.color !== undefined ? { color: seg.color } : {}),
    ...(seg.href !== undefined ? { href: seg.href } : {}),
    ...(seg.bg !== undefined ? { bg: seg.bg } : {}),
    ...(seg.dim !== undefined ? { dim: seg.dim } : {}),
    ...(seg.bold !== undefined ? { bold: seg.bold } : {}),
    ...(seg.italic !== undefined ? { italic: seg.italic } : {}),
    ...(seg.inverse !== undefined ? { inverse: seg.inverse } : {}),
  };
}

/**
 * Shape (bidi reorder + Arabic shaping) and wrap content lines. Alignment
 * padding is never included here; callers add it structurally afterwards.
 */
function shapeSegments(
  segments: readonly WelcomeSegment[],
  width: number,
  options: { align?: 'auto' | 'left' | 'right' | 'center' | 'none'; continuationIndent?: number } = {},
): WelcomeLine[] {
  const runs = segments.map((seg) => ({ text: seg.text, style: toRunStyle(seg) }));
  const layout = layoutStyledRuns(runs, Math.max(1, Math.floor(width)), {
    align: options.align ?? 'auto',
    ...(options.continuationIndent !== undefined
      ? { continuationIndent: options.continuationIndent }
      : {}),
  });
  return layout.lines.map((graphemes) =>
    line(
      graphemes.map((grapheme) => ({
        ...grapheme.style,
        text: grapheme.text,
      })),
    ),
  );
}

/** Structural alignment padding: applied after shaping/wrapping, never shaped. */
export function centerWelcomeLine(value: WelcomeLine, width: number): WelcomeLine {
  const limit = Math.max(1, Math.floor(width));
  const used = welcomeLineWidth(value);
  if (used >= limit) return value;
  const pad = Math.floor((limit - used) / 2);
  if (pad <= 0) return value;
  return line([segment(' '.repeat(pad)), ...value.segments]);
}

function splitUrlChunks(url: string, width: number): string[] {
  if (width <= 0) return [url];
  if (displayWidth(url) <= width) return [url];
  const chunks: string[] = [];
  let current = '';
  let used = 0;
  for (const grapheme of splitGraphemes(url)) {
    const w = Math.max(1, graphemeWidth(grapheme));
    if (current !== '' && used + w > width) {
      chunks.push(current);
      current = '';
      used = 0;
    }
    current += grapheme;
    used += w;
  }
  if (current !== '') chunks.push(current);
  return chunks;
}

function boxRow(
  segments: WelcomeSegment[],
  innerWidth: number,
  theme: Theme,
  borderColor: string | undefined,
): WelcomeLine {
  const box = theme.glyphs.box;
  const used = segments.reduce((sum, seg) => sum + displayWidth(seg.text), 0);
  const pad = Math.max(0, innerWidth - used);
  const borderStyle = borderColor ? { color: borderColor } : {};
  return line([
    segment(box.vertical, borderStyle),
    segment(' '),
    ...segments,
    segment(' '.repeat(pad)),
    segment(' '),
    segment(box.vertical, borderStyle),
  ]);
}

function topBorder(
  title: string,
  panelWidth: number,
  theme: Theme,
  borderColor: string | undefined,
): WelcomeLine {
  const box = theme.glyphs.box;
  const style = borderColor ? { color: borderColor } : {};
  const maxTitle = Math.max(0, panelWidth - 5);
  const shown = displayWidth(title) > maxTitle ? title.slice(0, maxTitle) : title;
  const label = ` ${shown} `;
  const remaining = Math.max(0, panelWidth - 2 - displayWidth(label) - 1);
  return line([
    segment(box.topLeft, style),
    segment(box.horizontal, style),
    segment(label, { ...style, bold: true }),
    segment(box.horizontal.repeat(remaining), style),
    segment(box.topRight, style),
  ]);
}

function bottomBorder(panelWidth: number, theme: Theme, borderColor: string | undefined): WelcomeLine {
  const box = theme.glyphs.box;
  const style = borderColor ? { color: borderColor } : {};
  return line([
    segment(box.bottomLeft, style),
    segment(box.horizontal.repeat(Math.max(0, panelWidth - 2)), style),
    segment(box.bottomRight, style),
  ]);
}

interface CardGroups {
  hint: WelcomeLine[];
  link: WelcomeLine[];
  status: WelcomeLine[];
  alt: WelcomeLine[];
  code: WelcomeLine[];
  blank: WelcomeLine[];
}

function buildCardGroups(
  input: WelcomeViewInput,
  innerWidth: number,
  compact: boolean,
  theme: Theme,
): CardGroups {
  const ascii = theme.ascii;
  const flow = input.flow;
  const accent = roleColor(theme, 'accent');
  const warning = roleColor(theme, 'warning');
  const success = roleColor(theme, 'success') ?? accent;
  const dimColor = roleColor(theme, 'description') ?? roleColor(theme, 'muted');
  const dimStyle = { dim: true, ...(dimColor ? { color: dimColor } : {}) };

  const link: WelcomeLine[] = [];
  if (flow.verificationUrl) {
    for (const chunk of splitUrlChunks(flow.verificationUrl, innerWidth)) {
      link.push(
        ...shapeSegments(
          [
            segment(chunk, {
              bold: true,
              ...(accent ? { color: accent } : {}),
              href: flow.verificationUrl,
            }),
          ],
          innerWidth,
          { align: 'auto' },
        ),
      );
    }
  }

  const elapsedSec = Math.max(0, Math.floor((input.elapsedMs ?? 0) / 1000));
  const tick = input.spinnerTick ?? Math.floor((input.elapsedMs ?? 0) / 100);
  const frames = theme.glyphs.spinner;
  const spinner =
    frames[((Math.floor(tick) % frames.length) + frames.length) % frames.length] ?? (ascii ? '|' : '⠋');
  let statusText: string;
  let statusColor = success;
  if (flow.phase === 'retrying') {
    const retryText = ascii ? WELCOME_RETRY_ASCII : WELCOME_RETRY;
    const withElapsed = `${retryText} (${elapsedSec}s)`;
    statusText = !compact && displayWidth(withElapsed) + 2 <= innerWidth ? withElapsed : retryText;
    statusColor = warning ?? accent;
  } else if (flow.phase === 'requesting') {
    const base = flow.message
      ? flow.message
      : (flow.renewals ?? 0) > 0
        ? ascii
          ? WELCOME_REFRESHING_ASCII
          : WELCOME_REFRESHING
        : ascii
          ? WELCOME_REQUESTING_ASCII
          : WELCOME_REQUESTING;
    statusText =
      compact && displayWidth(base) + 2 > innerWidth
        ? ascii
          ? 'Requesting...'
          : 'Requesting…'
        : base;
  } else {
    const full = ascii ? WELCOME_WAITING_ASCII : WELCOME_WAITING;
    const short = ascii ? WELCOME_WAITING_COMPACT_ASCII : WELCOME_WAITING_COMPACT;
    const withElapsed = `${full} (${elapsedSec}s)`;
    const shortElapsed = `${short} (${elapsedSec}s)`;
    if (displayWidth(withElapsed) + 2 <= innerWidth) statusText = withElapsed;
    else if (displayWidth(shortElapsed) + 2 <= innerWidth) statusText = shortElapsed;
    else statusText = short;
  }
  const status = shapeSegments(
    [
      segment(`${spinner} `, {
        bold: true,
        ...(statusColor ? { color: statusColor } : {}),
      }),
      segment(statusText, statusColor ? { color: statusColor } : {}),
    ],
    innerWidth,
    { align: 'auto', continuationIndent: 2 },
  );

  const hintText = compact
    ? ascii
      ? WELCOME_COMPACT_HINT_ASCII
      : WELCOME_COMPACT_HINT
    : ascii
      ? WELCOME_HINT_ASCII
      : WELCOME_HINT;
  const hint = shapeSegments([segment(hintText, dimStyle)], innerWidth, { align: 'auto' });

  const alt = shapeSegments([segment(WELCOME_ALT, dimStyle)], innerWidth, { align: 'auto' });

  const code: WelcomeLine[] = flow.deviceCode
    ? shapeSegments([segment(`Device code: ${flow.deviceCode}`, dimStyle)], innerWidth, {
        align: 'auto',
      })
    : [];

  return { hint, link, status, alt, code, blank: [line([])] };
}

export function buildWelcomeScreen(input: WelcomeViewInput): WelcomeLine[] {
  const width = Math.max(1, Math.floor(input.width || 80));
  const height = Math.max(1, Math.floor(input.height || 24));
  const theme = input.theme;
  const ascii = theme.ascii;
  const compact = width < 60 || height < 14;
  const contentWidth = Math.max(1, width - 2);
  const reason = input.reason ?? 'first-run';

  const baseVariant = mascotVariantFor(width, height);
  const mascotVariant =
    baseVariant === 'full' && height <= 24
      ? width >= 32 && height >= 16
        ? 'compact'
        : 'none'
      : baseVariant;
  const mascotSource = renderMascotLines({
    theme,
    variant: mascotVariant,
    tick: input.mascotTick ?? 0,
    look: input.mascotLook ?? null,
    animate: input.mascotAnimate !== false,
  });
  const mascotLines = mascotSource.map((item) =>
    centerWelcomeLine(
      line(item.segments.map((seg) => ({ ...seg }))),
      width,
    ),
  );

  const logoSource: readonly StyledLine[] = input.logoLines ?? renderLogoLines(width, theme);
  const logoLines = fromStyled(logoSource)
    .flatMap((item) => shapeSegments(item.segments, width, { align: 'none' }))
    .map((item) => centerWelcomeLine(item, width));

  const subtitleGroups: WelcomeSegment[][] = [];
  if (reason === 'refresh') {
    const text = ascii ? WELCOME_REFRESH_LINE_ASCII : WELCOME_REFRESH_LINE;
    const warning = roleColor(theme, 'warning');
    subtitleGroups.push([segment(text, { bold: true, ...(warning ? { color: warning } : {}) })]);
  } else {
    const text = ascii ? WELCOME_SUBTITLE_ASCII : WELCOME_SUBTITLE;
    const accentAlt = roleColor(theme, 'accentAlt') ?? roleColor(theme, 'accent');
    subtitleGroups.push([segment(text, { bold: true, ...(accentAlt ? { color: accentAlt } : {}) })]);
  }
  const subtitleLines = subtitleGroups
    .flatMap((segments) => shapeSegments(segments, contentWidth, { align: 'none' }))
    .map((item) => centerWelcomeLine(item, width));
  const forcedSubtitle = reason === 'refresh' ? subtitleLines : [];
  const optionalSubtitle = reason === 'refresh' ? [] : subtitleLines;

  const panelWidth = Math.max(4, Math.min(contentWidth, compact ? contentWidth : 88));
  const bordered = panelWidth >= 8;
  const innerWidth = Math.max(1, panelWidth - 4);
  const borderColor = roleColor(theme, 'border');
  const groups = buildCardGroups(input, bordered ? innerWidth : contentWidth, compact, theme);

  const row = (content: WelcomeLine): WelcomeLine => {
    const raw = bordered
      ? boxRow(content.segments, innerWidth, theme, borderColor)
      : content;
    return centerWelcomeLine(raw, width);
  };

  const topRow = bordered
    ? [centerWelcomeLine(topBorder('Sign in to OrdoDev', panelWidth, theme, borderColor), width)]
    : [];
  const bottomRow = bordered
    ? [centerWelcomeLine(bottomBorder(panelWidth, theme, borderColor), width)]
    : [];

  const linkRows = groups.link.map(row);
  const statusRows = groups.status.map(row);
  const hintRows = groups.hint.map(row);
  const altRows = groups.alt.map(row);
  const codeRows = groups.code.map(row);
  const blankRows = groups.blank.map(row);

  const coreCount =
    mascotLines.length +
    logoLines.length +
    forcedSubtitle.length +
    topRow.length +
    linkRows.length +
    statusRows.length +
    bottomRow.length;
  let room = Math.max(0, height - coreCount);

  const result: WelcomeLine[] = [...mascotLines, ...logoLines, ...forcedSubtitle];

  if (optionalSubtitle.length > 0) {
    const take = Math.min(optionalSubtitle.length, room);
    result.push(...optionalSubtitle.slice(0, take));
    room -= take;
  }

  if (bordered) result.push(...topRow);

  const hintTake = Math.min(hintRows.length, room);
  const hintChosen = hintRows.slice(0, hintTake);
  room -= hintTake;
  const altTake = Math.min(altRows.length, room);
  const altChosen = altRows.slice(0, altTake);
  room -= altTake;
  const codeTake = Math.min(codeRows.length, room);
  const codeChosen = codeRows.slice(0, codeTake);
  room -= codeTake;
  let blankChosen: WelcomeLine[] = [];
  if (room > 0) {
    blankChosen = blankRows.slice(0, Math.min(blankRows.length, room, codeChosen.length > 0 ? 1 : 0));
    room -= blankChosen.length;
  }

  result.push(...hintChosen, ...linkRows, ...statusRows, ...altChosen, ...codeChosen, ...blankChosen);
  if (bordered) result.push(...bottomRow);

  let finalLines = result.length > height ? result.slice(0, height) : result;
  // Guarantee the link is never dropped when height forces trimming.
  if (input.flow.verificationUrl && linkRows.length > 0) {
    const text = formatWelcomeText(finalLines);
    const firstChunk = input.flow.verificationUrl.slice(
      0,
      Math.min(6, input.flow.verificationUrl.length),
    );
    if (!text.includes(firstChunk)) {
      const minimum = [...logoLines.slice(0, 1), ...forcedSubtitle, ...linkRows, ...statusRows];
      finalLines = minimum.slice(0, height);
    }
  }
  if (finalLines.length === 0) finalLines = [centerWelcomeLine(line([segment('')]), width)];

  return finalLines.map((item) => {
    const used = welcomeLineWidth(item);
    if (used <= width) return item;
    const segments: WelcomeSegment[] = [];
    let remaining = 0;
    for (const seg of item.segments) {
      let text = '';
      for (const grapheme of splitGraphemes(seg.text)) {
        const w = Math.max(1, graphemeWidth(grapheme));
        if (remaining + w > width) break;
        text += grapheme;
        remaining += w;
      }
      if (text !== '') segments.push({ ...seg, text });
    }
    return line(segments);
  });
}
