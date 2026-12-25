/** Shared "3D" mascot art and gentle idle poses for OpenTUI launch/welcome screens. */

import type { StyledLine, StyledSegment } from './entryLines.js';
import { roleColor, type Theme } from './theme.js';
import { splitGraphemes } from './width.js';

export type MascotVariant = 'full' | 'compact' | 'none';
export type MascotEyePose = 'center' | 'left' | 'right' | 'blink';

export interface MascotPose {
  eyes: MascotEyePose;
  bob: boolean;
  mouth: 'rest' | 'soft';
}

export interface MascotOptions {
  theme: Theme;
  variant?: MascotVariant;
  tick?: number;
  width?: number;
  height?: number;
}

interface MascotRow {
  text: string;
  kind: 'shell' | 'face' | 'empty';
}

const FULL_WIDTH = 19;
const FULL_HEIGHT = 9;
const COMPACT_WIDTH = 11;
const COMPACT_HEIGHT = 4;

const FULL_UNICODE_EYES: Record<MascotEyePose, string> = {
  center: '  ◉   ◉  ',
  left: ' ◉   ◉   ',
  right: '   ◉   ◉ ',
  blink: '  ▔   ▔  ',
};

const COMPACT_UNICODE_EYES: Record<MascotEyePose, string> = {
  center: ' ◉ ◉ ',
  left: '◉ ◉  ',
  right: '  ◉ ◉',
  blink: ' ▔ ▔ ',
};

const FULL_ASCII_EYES: Record<MascotEyePose, string> = {
  center: '  o   o  ',
  left: ' o   o   ',
  right: '   o   o ',
  blink: '  -   -  ',
};

const COMPACT_ASCII_EYES: Record<MascotEyePose, string> = {
  center: ' o o ',
  left: 'o o  ',
  right: '  o o',
  blink: ' - - ',
};

const POSE_CYCLE = 18;

/** Deterministic, low-frequency idle pose (~3 Hz tick -> 6 s cycle). */
export function mascotPose(tick: number): MascotPose {
  const t = ((Math.floor(tick) % POSE_CYCLE) + POSE_CYCLE) % POSE_CYCLE;
  let eyes: MascotEyePose;
  if (t === 10) eyes = 'blink';
  else if (t === 3 || t === 4 || t === 13 || t === 14) eyes = 'left';
  else if (t === 6 || t === 7 || t === 15 || t === 16) eyes = 'right';
  else eyes = 'center';
  return {
    eyes,
    bob: Math.floor(t / 6) % 2 === 1,
    mouth: t >= 12 && t <= 16 ? 'soft' : 'rest',
  };
}

export function shouldAnimateMascot(theme: Theme, env: NodeJS.ProcessEnv = process.env): boolean {
  const noColor = env.NO_COLOR !== undefined && env.NO_COLOR !== '';
  const asciiEnv = env.ORDODEV_ASCII === '1' || env.ORDODEV_ASCII === 'true';
  return (
    theme.color &&
    !theme.ascii &&
    !noColor &&
    !asciiEnv &&
    env.ORDODEV_NO_ANIMATION !== '1'
  );
}

export function mascotVariantFor(width: number, height: number): MascotVariant {
  if (width >= 52 && height >= 17) return 'full';
  if (width >= 28 && height >= 14) return 'compact';
  return 'none';
}

export function mascotWidth(variant: MascotVariant): number {
  if (variant === 'full') return FULL_WIDTH;
  if (variant === 'compact') return COMPACT_WIDTH;
  return 0;
}

export function mascotHeight(variant: MascotVariant): number {
  if (variant === 'full') return FULL_HEIGHT;
  if (variant === 'compact') return COMPACT_HEIGHT;
  return 0;
}

function fullBody(poses: {
  unicode: boolean;
  eyes: string;
  mouth: string;
}): MascotRow[] {
  if (poses.unicode) {
    return [
      { text: '      ▄▄▄▄▄▄▄      ', kind: 'shell' },
      { text: '   ▄▄█████████▄▄   ', kind: 'shell' },
      { text: ' ▄██▓▓▓▓▓▓▓▓▓▓▓██▄ ', kind: 'shell' },
      { text: `███▓▛${'▀'.repeat(9)}▜▓███`, kind: 'face' },
      { text: `███▓▌${poses.eyes}▐▓███`, kind: 'face' },
      { text: `███▓▌${poses.mouth}▐▓███`, kind: 'face' },
      { text: `███▓▙${'▄'.repeat(9)}▟▓███`, kind: 'face' },
      { text: '   ▀▀█████████▀▀   ', kind: 'shell' },
    ];
  }
  return [
    { text: '     .-------.     ', kind: 'shell' },
    { text: '   .###########.   ', kind: 'shell' },
    { text: ' ##%%%%%%%%%%%%%## ', kind: 'shell' },
    { text: '###%+---------+%###', kind: 'face' },
    { text: `###%|${poses.eyes}|%###`, kind: 'face' },
    { text: `###%|${poses.mouth}|%###`, kind: 'face' },
    { text: '###%+---------+%###', kind: 'face' },
    { text: "   '###########'   ", kind: 'shell' },
  ];
}

function compactBody(poses: {
  unicode: boolean;
  eyes: string;
  mouth: string;
}): MascotRow[] {
  if (poses.unicode) {
    return [
      { text: '   ▄▄▄▄▄   ', kind: 'shell' },
      { text: ` █▛${'▀'.repeat(5)}▜█ `, kind: 'face' },
      { text: ` █▌${poses.eyes}▐█ `, kind: 'face' },
      { text: '   ▀▀▀▀▀   ', kind: 'shell' },
    ];
  }
  return [
    { text: '   .---.   ', kind: 'shell' },
    { text: ' #+-----+# ', kind: 'face' },
    { text: ` #|${poses.eyes}|# `, kind: 'face' },
    { text: "   '---'   ", kind: 'shell' },
  ];
}

function mascotRows(options: MascotOptions): MascotRow[] {
  const variant = options.variant ?? mascotVariantFor(options.width ?? 80, options.height ?? 24);
  if (variant === 'none') return [];
  const ascii = options.theme.ascii;
  const pose = mascotPose(options.tick ?? 0);
  const unicode = !ascii;
  const eyes =
    variant === 'full'
      ? (unicode ? FULL_UNICODE_EYES : FULL_ASCII_EYES)[pose.eyes]
      : (unicode ? COMPACT_UNICODE_EYES : COMPACT_ASCII_EYES)[pose.eyes];
  const mouth =
    variant === 'full'
      ? pose.mouth === 'soft'
        ? '   ▄▄▄   '
        : '   ▁▁▁   '
      : ' ___ ';
  if (variant === 'full') {
    const body = fullBody({ unicode, eyes, mouth: unicode ? mouth : '   ___   ' });
    if (pose.bob) {
      return [
        { text: ' '.repeat(FULL_WIDTH), kind: 'empty' },
        ...body,
      ];
    }
    return [...body, { text: ' '.repeat(FULL_WIDTH), kind: 'empty' }];
  }
  return compactBody({ unicode, eyes, mouth: unicode ? mouth : ' ___ ' });
}

function pushSegment(
  segments: StyledSegment[],
  text: string,
  style: Omit<StyledSegment, 'text'>,
): void {
  if (text === '') return;
  const previous = segments[segments.length - 1];
  if (
    previous &&
    previous.color === style.color &&
    previous.dim === style.dim &&
    previous.bold === style.bold
  ) {
    previous.text += text;
    return;
  }
  segments.push({ text, ...style });
}

function cellStyle(
  glyph: string,
  kind: MascotRow['kind'],
  theme: Theme,
): Omit<StyledSegment, 'text'> {
  const accent = roleColor(theme, 'accent');
  const accentAlt = roleColor(theme, 'accentAlt');
  const muted = roleColor(theme, 'muted');
  const description = roleColor(theme, 'description');
  if (theme.ascii) {
    if (kind === 'shell') {
      if (glyph === '#') return accent ? { color: accent } : {};
      if (glyph === '%') return muted ? { color: muted, dim: true } : { dim: true };
      if (glyph === '.' || glyph === "'") return accentAlt ? { color: accentAlt } : {};
      return {};
    }
    if (kind === 'face') {
      if (glyph === 'o') return accentAlt ? { color: accentAlt, bold: true } : { bold: true };
      if (glyph === '_') return muted ? { color: muted } : {};
      if (glyph === '#' || glyph === '%') return accent ? { color: accent } : {};
      return accentAlt ? { color: accentAlt } : {};
    }
    return {};
  }
  if (kind === 'shell') {
    if (glyph === '█' || glyph === '▄' || glyph === '▀') return accent ? { color: accent } : {};
    if (glyph === '▓') return muted ? { color: muted } : {};
    if (glyph === '░') return description ? { color: description, dim: true } : { dim: true };
    return {};
  }
  if (kind === 'face') {
    if (glyph === '█') return accent ? { color: accent } : {};
    if (glyph === '▓') return muted ? { color: muted } : {};
    if (glyph === '◉' || glyph === '▔') {
      return accentAlt ? { color: accentAlt, bold: true } : { bold: true };
    }
    if (glyph === '▁') return muted ? { color: muted } : {};
    if (glyph === '▛' || glyph === '▜' || glyph === '▙' || glyph === '▟' || glyph === '▌' || glyph === '▐' || glyph === '▀' || glyph === '▄') {
      return accentAlt ? { color: accentAlt } : {};
    }
    return {};
  }
  return {};
}

function rowToStyledLine(row: MascotRow, theme: Theme): StyledLine {
  const text = row.text.replace(/^ +| +$/g, '');
  if (row.kind === 'empty' || text === '') {
    return { segments: [{ text: '' }] };
  }
  const segments: StyledSegment[] = [];
  for (const glyph of splitGraphemes(text)) {
    pushSegment(segments, glyph, cellStyle(glyph, row.kind, theme));
  }
  return { segments: segments.length > 0 ? segments : [{ text }] };
}

export function renderMascotLines(options: MascotOptions): StyledLine[] {
  return mascotRows(options).map((row) => rowToStyledLine(row, options.theme));
}
