/**
 * Modern pixel/block-art robot mascot for the OpenTUI launch and sign-in
 * screens. The idea of a robot whose gaze follows the mouse cursor is inspired
 * by Cline's tracked robot (Apache-2.0); the art, frames, palette mapping and
 * animation cycle here are original to OrdoDev.
 */

import type { StyledLine, StyledSegment } from './entryLines.js';
import { roleColor, type Theme } from './theme.js';
import { splitGraphemes } from './width.js';

export type MascotVariant = 'full' | 'compact' | 'none';
export type MascotLook =
  | 'up-left'
  | 'up'
  | 'up-right'
  | 'left'
  | 'center'
  | 'right'
  | 'down-left'
  | 'down'
  | 'down-right';

export interface MascotPose {
  look: MascotLook;
  blink: boolean;
  bob: boolean;
}

export interface MascotCursor {
  x: number;
  y: number;
}

export interface MascotOptions {
  theme: Theme;
  variant?: MascotVariant;
  tick?: number;
  /** Cursor-derived look override; omitted/null falls back to idle scanning. */
  look?: MascotLook | null;
  /** When false, render the static resting pose (ORDODEV_NO_ANIMATION). */
  animate?: boolean;
  width?: number;
  height?: number;
}

type CellKind = 'shell' | 'rim' | 'shade' | 'visor' | 'eye' | 'blink' | 'empty';

interface Cell {
  ch: string;
  kind: CellKind;
}

interface VariantSpec {
  width: number;
  height: number;
  rows: string[];
  eyeWidth: number;
  eyeRows: number;
  leftEyeCol: number;
  rightEyeCol: number;
  eyeRow: number;
  dxSteps: readonly [number, number, number];
  dySteps: readonly [number, number, number];
  blinkRow: number;
}

const FULL_ROWS = [
  '     ▄▄            ▄▄     ',
  '    ▐██▌          ▐██▌    ',
  '     ▀▀▌  ▄▄▄▄▄▄  ▐▀▀     ',
  '   ▄▄████████████████▄▄   ',
  ' ▄██████████████████████▄ ',
  ' ███▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓███ ',
  ' ██▓▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓██ ',
  ' ██▓▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓██ ',
  ' ██▓▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓██ ',
  ' ██▓▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▓██ ',
  ' ▀██████████████████████▀ ',
];

const COMPACT_ROWS = [
  '    ▄▄      ▄▄    ',
  '   ▐██▄▄▄▄▄▄██▌   ',
  '   ██▓▒▒▒▒▒▒▓██   ',
  '   ██▓▒▒▒▒▒▒▓██   ',
  '   ██▓▒▒▒▒▒▒▓██   ',
  '    ▀████████▀    ',
];

const FULL_SPEC: VariantSpec = {
  width: 26,
  height: 11,
  rows: FULL_ROWS,
  eyeWidth: 2,
  eyeRows: 2,
  leftEyeCol: 8,
  rightEyeCol: 16,
  eyeRow: 7,
  dxSteps: [-2, 0, 2],
  dySteps: [-1, 0, 1],
  blinkRow: 8,
};

const COMPACT_SPEC: VariantSpec = {
  width: 18,
  height: 6,
  rows: COMPACT_ROWS,
  eyeWidth: 1,
  eyeRows: 1,
  leftEyeCol: 7,
  rightEyeCol: 10,
  eyeRow: 3,
  dxSteps: [-1, 0, 1],
  dySteps: [-1, 0, 1],
  blinkRow: 3,
};

const POSE_CYCLE = 18;
const BLINK_TICK = 10;

const ASCII_GLYPHS: Record<string, string> = {
  '█': '#',
  '▓': '%',
  '▒': '+',
  '░': ':',
  '▄': '.',
  '▀': "'",
  '▌': '|',
  '▐': '|',
  '▛': '/',
  '▜': '\\',
  '▙': '\\',
  '▟': '/',
};

/** Deterministic, low-frequency idle scanning + blink (~3 Hz tick -> 6 s loop). */
export function mascotPose(tick: number, lookOverride?: MascotLook | null): MascotPose {
  const t = ((Math.floor(tick) % POSE_CYCLE) + POSE_CYCLE) % POSE_CYCLE;
  const blink = t === BLINK_TICK;
  let look: MascotLook;
  if (lookOverride) {
    look = lookOverride;
  } else if (t === 2 || t === 3) {
    look = 'left';
  } else if (t === 6 || t === 7) {
    look = 'right';
  } else if (t === 13 || t === 14) {
    look = 'up';
  } else if (t === 15 || t === 16) {
    look = 'down';
  } else {
    look = 'center';
  }
  return {
    look,
    blink,
    bob: Math.floor(t / 6) % 2 === 1,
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
  if (width >= 70 && height >= 24) return 'full';
  if (width >= 32 && height >= 16) return 'compact';
  return 'none';
}

export function mascotWidth(variant: MascotVariant): number {
  if (variant === 'full') return FULL_SPEC.width;
  if (variant === 'compact') return COMPACT_SPEC.width;
  return 0;
}

export function mascotHeight(variant: MascotVariant): number {
  if (variant === 'full') return FULL_SPEC.height;
  if (variant === 'compact') return COMPACT_SPEC.height;
  return 0;
}

export function mascotLookFromDelta(
  dx: number,
  dy: number,
  deadZoneX = 3,
  deadZoneY = 2,
): MascotLook {
  const horizontal = dx < -deadZoneX ? -1 : dx > deadZoneX ? 1 : 0;
  const vertical = dy < -deadZoneY ? -1 : dy > deadZoneY ? 1 : 0;
  if (vertical === 0) {
    if (horizontal === 0) return 'center';
    return horizontal < 0 ? 'left' : 'right';
  }
  if (vertical < 0) {
    if (horizontal < 0) return 'up-left';
    if (horizontal > 0) return 'up-right';
    return 'up';
  }
  if (horizontal < 0) return 'down-left';
  if (horizontal > 0) return 'down-right';
  return 'down';
}

export function mascotLookFromCursor(
  cursor: MascotCursor | null | undefined,
  center: MascotCursor,
  options: { deadZoneX?: number; deadZoneY?: number } = {},
): MascotLook | null {
  if (!cursor) return null;
  return mascotLookFromDelta(
    cursor.x - center.x,
    cursor.y - center.y,
    options.deadZoneX ?? 3,
    options.deadZoneY ?? 2,
  );
}

function specFor(variant: MascotVariant): VariantSpec | null {
  if (variant === 'full') return FULL_SPEC;
  if (variant === 'compact') return COMPACT_SPEC;
  return null;
}

function baseKind(ch: string): CellKind {
  if (ch === '█') return 'shell';
  if (ch === '▓') return 'shade';
  if (ch === '▒' || ch === '░') return 'visor';
  if (ch === ' ') return 'empty';
  return 'rim';
}

function lookSteps(look: MascotLook): { x: number; y: number } {
  let x = 0;
  let y = 0;
  if (look.includes('left')) x = -1;
  else if (look.includes('right')) x = 1;
  if (look.startsWith('up')) y = -1;
  else if (look.startsWith('down')) y = 1;
  return { x, y };
}

function buildGrid(spec: VariantSpec, theme: Theme, pose: MascotPose): Cell[][] {
  const grid: Cell[][] = [];
  const ascii = theme.ascii;
  for (const row of spec.rows) {
    const cells: Cell[] = [];
    for (const grapheme of splitGraphemes(row)) {
      const mapped = ascii ? ASCII_GLYPHS[grapheme] ?? grapheme : grapheme;
      cells.push({ ch: mapped, kind: baseKind(grapheme) });
    }
    while (cells.length < spec.width) cells.push({ ch: ' ', kind: 'empty' });
    grid.push(cells.slice(0, spec.width));
  }
  while (grid.length < spec.height) {
    grid.push(Array.from({ length: spec.width }, () => ({ ch: ' ', kind: 'empty' as CellKind })));
  }

  const steps = lookSteps(pose.look);
  const dx = spec.dxSteps[steps.x + 1] ?? 0;
  const dy = spec.dySteps[steps.y + 1] ?? 0;
  const eyeGlyph = ascii ? 'o' : '█';
  const blinkGlyph = ascii ? '-' : '▄';

  const paintEye = (col: number, row: number): void => {
    if (row < 0 || row >= spec.height) return;
    const target = grid[row];
    if (!target) return;
    for (let offset = 0; offset < spec.eyeWidth; offset += 1) {
      const x = col + offset;
      if (x < 0 || x >= spec.width) continue;
      target[x] = { ch: eyeGlyph, kind: 'eye' };
    }
  };

  if (pose.blink) {
    const blinkY = spec.blinkRow;
    for (let offset = 0; offset < spec.eyeWidth; offset += 1) {
      for (const baseCol of [spec.leftEyeCol, spec.rightEyeCol]) {
        const x = baseCol + dx + offset;
        if (x < 0 || x >= spec.width) continue;
        const target = grid[blinkY];
        if (target) target[x] = { ch: blinkGlyph, kind: 'blink' };
      }
    }
  } else {
    for (const baseCol of [spec.leftEyeCol, spec.rightEyeCol]) {
      for (let rowOffset = 0; rowOffset < spec.eyeRows; rowOffset += 1) {
        paintEye(baseCol + dx, spec.eyeRow + dy + rowOffset);
      }
    }
  }
  return grid;
}

function cellStyle(
  kind: CellKind,
  theme: Theme,
): Omit<StyledSegment, 'text'> {
  const accent = roleColor(theme, 'accent');
  const accentAlt = roleColor(theme, 'accentAlt');
  const muted = roleColor(theme, 'muted');
  const description = roleColor(theme, 'description');
  switch (kind) {
    case 'shell':
      return accent ? { color: accent } : {};
    case 'rim':
      return accentAlt ? { color: accentAlt } : {};
    case 'shade':
      return muted ? { color: muted } : { dim: true };
    case 'visor':
      return description ? { color: description, dim: true } : { dim: true };
    case 'eye':
      return accentAlt ? { color: accentAlt, bold: true } : { bold: true };
    case 'blink':
      return muted ? { color: muted } : { dim: true };
    default:
      return {};
  }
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

export function renderMascotLines(options: MascotOptions): StyledLine[] {
  const variant = options.variant ?? mascotVariantFor(options.width ?? 80, options.height ?? 24);
  const spec = specFor(variant);
  if (!spec) return [];
  const theme = options.theme;
  const pose =
    options.animate === false
      ? { look: 'center' as MascotLook, blink: false, bob: false }
      : mascotPose(options.tick ?? 0, options.look ?? null);
  const grid = buildGrid(spec, theme, pose);
  return grid.map((cells) => {
    let start = 0;
    let end = cells.length;
    while (start < end && cells[start]?.ch === ' ') start += 1;
    while (end > start && cells[end - 1]?.ch === ' ') end -= 1;
    const segments: StyledSegment[] = [];
    for (const cell of cells.slice(start, end)) {
      pushSegment(segments, cell.ch, cellStyle(cell.kind, theme));
    }
    return { segments: segments.length > 0 ? segments : [{ text: '' }] };
  });
}
