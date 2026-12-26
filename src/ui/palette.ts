/** Cline-inspired design tokens and OKLAB adaptive surfaces (dark/light). */

export type ColorScheme = 'dark' | 'light';
export type TerminalTheme = 'dark' | 'light';

export interface UiPalette {
  accent: string;
  accentAlt: string;
  plan: string;
  success: string;
  error: string;
  warning: string;
  muted: string;
  description: string;
  foreground: string | undefined;
  border: string;
  tableBorder: string;
  composerBorder: string;
  selectionBg: string;
  selectionFg: string;
  user: string;
  userBg: string;
  blockBg: string;
  codeBg: string;
  codeBorder: string;
  tool: string;
  assistant: string | undefined;
  diffAdd: string;
  diffDel: string;
  diffAddBg: string;
  diffDelBg: string;
  diffAddSign: string;
  diffDelSign: string;
  diffLineNumber: string;
  codeKeyword: string;
  codeString: string;
  codeComment: string;
  codeNumber: string;
  codePunct: string;
  codeFunction: string;
  codeOperator: string;
  codeType: string;
  codeVariable: string;
  codeProperty: string;
  codeConstant: string;
  codeTag: string;
  codeAttribute: string;
  codeInline: string;
  markdownItalic: string;
  markdownMuted: string;
  gradientStart: string;
  gradientEnd: string;
}

export const palette = {
  act: '#79b8ff',
  plan: '#ffea7f',
  selection: '#79b8ff',
  error: 'red',
  success: '#99e89b',
  muted: 'gray',
  textOnSelection: 'black',
} as const;

export const themePalette = {
  dark: {
    act: palette.act,
    plan: palette.plan,
    success: palette.success,
  },
  light: {
    act: '#0f72cb',
    plan: '#867100',
    success: '#116329',
  },
} as const;

export const diffPalettes = {
  dark: {
    addedBg: '#1a4d1a',
    removedBg: '#4d1a1a',
    addedSign: '#99e89b',
    removedSign: '#ef4444',
    lineNumber: '#888888',
  },
  light: {
    addedBg: '#e6ffed',
    removedBg: '#ffebe9',
    addedSign: '#116329',
    removedSign: '#b42318',
    lineNumber: '#57606a',
  },
} as const;

export const baseSyntaxColors = {
  dark: {
    keyword: '#d7a0e3',
    operator: '#9bbbdd',
    type: '#dfca7d',
    functionName: '#79b8ff',
    variable: '#ee939b',
    string: '#99e89b',
    number: '#f0ad7f',
    comment: '#5c6370',
    punctuation: '#abb2bf',
    property: '#ee939b',
    constant: '#f0ad7f',
    tag: '#ee939b',
    attribute: '#f0ad7f',
    escape: '#9bbbdd',
    markdownCode: '#99e89b',
    markdownMuted: '#808080',
    markdownItalic: '#dfca7d',
  },
  light: {
    keyword: '#cf222e',
    operator: '#0550ae',
    type: '#953800',
    functionName: '#8250df',
    variable: '#953800',
    string: '#0a3069',
    number: '#0550ae',
    comment: '#6e7781',
    punctuation: '#57606a',
    property: '#0550ae',
    constant: '#0550ae',
    tag: '#116329',
    attribute: '#0550ae',
    escape: '#0550ae',
    markdownCode: '#116329',
    markdownMuted: '#6e7781',
    markdownItalic: '#8250df',
    markdownDefault: '#1a1a1a',
  },
} as const;

export const CLINE_DARK_PALETTE: UiPalette = {
  accent: themePalette.dark.act,
  accentAlt: baseSyntaxColors.dark.keyword,
  plan: themePalette.dark.plan,
  success: themePalette.dark.success,
  error: palette.error,
  warning: themePalette.dark.plan,
  muted: palette.muted,
  description: palette.muted,
  foreground: undefined,
  border: '#5c6370',
  tableBorder: '#abb2bf',
  composerBorder: '#636363',
  selectionBg: palette.selection,
  selectionFg: palette.textOnSelection,
  user: themePalette.dark.act,
  userBg: '#1e201e',
  blockBg: '#1e201e',
  codeBg: '#1a1a1a',
  codeBorder: '#3e4451',
  tool: themePalette.dark.act,
  assistant: undefined,
  diffAdd: diffPalettes.dark.addedSign,
  diffDel: diffPalettes.dark.removedSign,
  diffAddBg: diffPalettes.dark.addedBg,
  diffDelBg: diffPalettes.dark.removedBg,
  diffAddSign: diffPalettes.dark.addedSign,
  diffDelSign: diffPalettes.dark.removedSign,
  diffLineNumber: diffPalettes.dark.lineNumber,
  codeKeyword: baseSyntaxColors.dark.keyword,
  codeString: baseSyntaxColors.dark.string,
  codeComment: baseSyntaxColors.dark.comment,
  codeNumber: baseSyntaxColors.dark.number,
  codePunct: baseSyntaxColors.dark.punctuation,
  codeFunction: baseSyntaxColors.dark.functionName,
  codeOperator: baseSyntaxColors.dark.operator,
  codeType: baseSyntaxColors.dark.type,
  codeVariable: baseSyntaxColors.dark.variable,
  codeProperty: baseSyntaxColors.dark.property,
  codeConstant: baseSyntaxColors.dark.constant,
  codeTag: baseSyntaxColors.dark.tag,
  codeAttribute: baseSyntaxColors.dark.attribute,
  codeInline: baseSyntaxColors.dark.markdownCode,
  markdownItalic: baseSyntaxColors.dark.markdownItalic,
  markdownMuted: baseSyntaxColors.dark.markdownMuted,
  gradientStart: themePalette.dark.act,
  gradientEnd: baseSyntaxColors.dark.keyword,
};

export const CLINE_LIGHT_PALETTE: UiPalette = {
  accent: themePalette.light.act,
  accentAlt: baseSyntaxColors.light.functionName,
  plan: themePalette.light.plan,
  success: themePalette.light.success,
  error: '#b42318',
  warning: themePalette.light.plan,
  muted: palette.muted,
  description: palette.muted,
  foreground: '#1a1a1a',
  border: '#d0d7de',
  tableBorder: '#57606a',
  composerBorder: '#636363',
  selectionBg: palette.selection,
  selectionFg: palette.textOnSelection,
  user: themePalette.light.act,
  userBg: '#b0b2af',
  blockBg: '#b0b2af',
  codeBg: '#f6f8fa',
  codeBorder: '#d0d7de',
  tool: themePalette.light.act,
  assistant: '#1a1a1a',
  diffAdd: diffPalettes.light.addedSign,
  diffDel: diffPalettes.light.removedSign,
  diffAddBg: diffPalettes.light.addedBg,
  diffDelBg: diffPalettes.light.removedBg,
  diffAddSign: diffPalettes.light.addedSign,
  diffDelSign: diffPalettes.light.removedSign,
  diffLineNumber: diffPalettes.light.lineNumber,
  codeKeyword: baseSyntaxColors.light.keyword,
  codeString: baseSyntaxColors.light.string,
  codeComment: baseSyntaxColors.light.comment,
  codeNumber: baseSyntaxColors.light.number,
  codePunct: baseSyntaxColors.light.punctuation,
  codeFunction: baseSyntaxColors.light.functionName,
  codeOperator: baseSyntaxColors.light.operator,
  codeType: baseSyntaxColors.light.type,
  codeVariable: baseSyntaxColors.light.variable,
  codeProperty: baseSyntaxColors.light.property,
  codeConstant: baseSyntaxColors.light.constant,
  codeTag: baseSyntaxColors.light.tag,
  codeAttribute: baseSyntaxColors.light.attribute,
  codeInline: baseSyntaxColors.light.markdownCode,
  markdownItalic: baseSyntaxColors.light.markdownItalic,
  markdownMuted: baseSyntaxColors.light.markdownMuted,
  gradientStart: themePalette.light.act,
  gradientEnd: baseSyntaxColors.light.functionName,
};

export const BASE_LIFT = 0.24;
export const LIFT_DAMPING = 3;
export const CHROMA_NUDGE = 0.003;
export const LIGHT_THEME_THRESHOLD = 0.5;
export const RULE_BASE_LIFT = 0.5;
export const DIALOG_SURFACE_LIFT = 0.16;

const HEX6_RE = /^#[0-9a-fA-F]{6}$/;

function normalizeHex(color: string | null | undefined): string | null {
  if (!color) return null;
  if (HEX6_RE.test(color)) return color;
  if (/^#[0-9a-fA-F]{3}$/.test(color)) {
    return `#${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}`;
  }
  return null;
}

const ANSI_16_COLORS: readonly string[] = [
  '#000000',
  '#cd0000',
  '#00cd00',
  '#cdcd00',
  '#0000ee',
  '#cd00cd',
  '#00cdcd',
  '#e5e5e5',
  '#7f7f7f',
  '#ff0000',
  '#00ff00',
  '#ffff00',
  '#5c5cff',
  '#ff00ff',
  '#00ffff',
  '#ffffff',
];

export function resolveTerminalBackground(env: NodeJS.ProcessEnv = process.env): string {
  const override = normalizeHex((env.ORDODEV_BG ?? '').trim());
  if (override) return override.toLowerCase();
  const fgbg = (env.COLORFGBG ?? '').trim();
  if (fgbg !== '') {
    const parts = fgbg.split(';');
    const bg = Number.parseInt(parts[parts.length - 1] ?? '', 10);
    if (Number.isFinite(bg) && bg >= 0 && bg < ANSI_16_COLORS.length) {
      return ANSI_16_COLORS[bg]!;
    }
  }
  return '#000000';
}

export function isLightTheme(terminalBg: string | null): boolean {
  const hex = normalizeHex(terminalBg);
  if (!hex) return false;
  return hexToOklab(hex).L > LIGHT_THEME_THRESHOLD;
}

export function getTerminalTheme(
  terminalBg: string | null,
  terminalFg?: string | null,
): TerminalTheme {
  const bg = normalizeHex(terminalBg);
  if (bg) return hexToOklab(bg).L > LIGHT_THEME_THRESHOLD ? 'light' : 'dark';
  const fg = normalizeHex(terminalFg ?? null);
  if (fg) return hexToOklab(fg).L <= LIGHT_THEME_THRESHOLD ? 'light' : 'dark';
  return 'dark';
}

export function getDefaultForeground(terminalBg: string | null): string | undefined {
  if (!terminalBg) return undefined;
  return isLightTheme(terminalBg) ? '#1a1a1a' : undefined;
}

function liftedFromTerminalBg(
  terminalBg: string | null,
  baseLift: number,
  nudgeA: number,
  nudgeB: number,
): string {
  const hex = normalizeHex(terminalBg) ?? '#000000';
  const base = hexToOklab(hex);
  const light = base.L > LIGHT_THEME_THRESHOLD;
  const lift = baseLift / (1 + (light ? 1 - base.L : base.L) * LIFT_DAMPING);
  return oklabToHex(base.L + (light ? -lift : lift), base.a + nudgeA, base.b + nudgeB);
}

export function getModeInputBackground(mode: string, terminalBg: string | null): string {
  const warm = mode === 'plan';
  return liftedFromTerminalBg(
    terminalBg,
    BASE_LIFT,
    warm ? CHROMA_NUDGE : -CHROMA_NUDGE,
    CHROMA_NUDGE,
  );
}

export function getInputRuleColor(terminalBg: string | null): string {
  return liftedFromTerminalBg(terminalBg, RULE_BASE_LIFT, 0, 0);
}

export function getUserMessageBackground(terminalBg: string | null): string {
  return liftedFromTerminalBg(terminalBg, BASE_LIFT, -CHROMA_NUDGE, CHROMA_NUDGE);
}

export function getDialogSurfaceBackground(terminalBg: string | null): string {
  return liftedFromTerminalBg(terminalBg, DIALOG_SURFACE_LIFT, 0, 0);
}

export function getModeInputForeground(mode: string, terminalBg: string | null): string {
  void mode;
  return isLightTheme(terminalBg) ? '#1a1a1a' : '#f0f0f0';
}

export function getModeInputPlaceholder(mode: string, terminalBg: string | null): string {
  void mode;
  return isLightTheme(terminalBg) ? '#777777' : '#888888';
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(c: number): number {
  const v = c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
  return Math.max(0, Math.min(1, v));
}

export function hexToOklab(hex: string): { L: number; a: number; b: number } {
  const r = srgbToLinear(Number.parseInt(hex.slice(1, 3), 16) / 255);
  const g = srgbToLinear(Number.parseInt(hex.slice(3, 5), 16) / 255);
  const b = srgbToLinear(Number.parseInt(hex.slice(5, 7), 16) / 255);
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    L: 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    a: 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    b: 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  };
}

export function oklabToHex(L: number, a: number, b: number): string {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  const r = linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
  const g = linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
  const bl = linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
  const toHex = (v: number) => Math.round(v * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(bl)}`;
}

export function detectColorScheme(env: NodeJS.ProcessEnv = process.env): ColorScheme {
  const explicit = (env.ORDODEV_SCHEME ?? '').trim().toLowerCase();
  if (explicit === 'light') return 'light';
  if (explicit === 'dark') return 'dark';
  if (env.ORDODEV_LIGHT === '1' || env.ORDODEV_LIGHT === 'true') return 'light';
  if (env.ORDODEV_DARK === '1' || env.ORDODEV_DARK === 'true') return 'dark';
  return getTerminalTheme(resolveTerminalBackground(env)) === 'light' ? 'light' : 'dark';
}

export function resolvePalette(scheme: ColorScheme = 'dark'): UiPalette {
  return scheme === 'light' ? CLINE_LIGHT_PALETTE : CLINE_DARK_PALETTE;
}
