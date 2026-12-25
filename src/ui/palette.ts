/** Cline-inspired design tokens mapped onto OrdoDev's theme roles (dark/light). */

export type ColorScheme = 'dark' | 'light';

export interface UiPalette {
  accent: string;
  accentAlt: string;
  plan: string;
  success: string;
  error: string;
  warning: string;
  muted: string;
  description: string;
  foreground: string;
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
  assistant: string;
  diffAdd: string;
  diffDel: string;
  diffAddBg: string;
  diffDelBg: string;
  codeKeyword: string;
  codeString: string;
  codeComment: string;
  codeNumber: string;
  codePunct: string;
  codeFunction: string;
  codeOperator: string;
  codeType: string;
  codeInline: string;
  gradientStart: string;
  gradientEnd: string;
}

export const CLINE_DARK_PALETTE: UiPalette = {
  accent: '#79b8ff',
  accentAlt: '#d7a0e3',
  plan: '#ffea7f',
  success: '#99e89b',
  error: '#ee939b',
  warning: '#ffea7f',
  muted: '#5c6370',
  description: '#abb2bf',
  foreground: '#abb2bf',
  border: '#3e4451',
  tableBorder: '#abb2bf',
  composerBorder: '#5c6370',
  selectionBg: '#2f5f98',
  selectionFg: '#f8fafc',
  user: '#79b8ff',
  userBg: '#202a3a',
  blockBg: '#202a3a',
  codeBg: '#171c26',
  codeBorder: '#3e4451',
  tool: '#79b8ff',
  assistant: '#c8ccd4',
  diffAdd: '#99e89b',
  diffDel: '#ee939b',
  diffAddBg: '#16301f',
  diffDelBg: '#3a1c22',
  codeKeyword: '#d7a0e3',
  codeString: '#99e89b',
  codeComment: '#5c6370',
  codeNumber: '#f0ad7f',
  codePunct: '#9bbbdd',
  codeFunction: '#79b8ff',
  codeOperator: '#9bbbdd',
  codeType: '#dfca7d',
  codeInline: '#9bbbdd',
  gradientStart: '#79b8ff',
  gradientEnd: '#d7a0e3',
};

export const CLINE_LIGHT_PALETTE: UiPalette = {
  accent: '#0969da',
  accentAlt: '#8250df',
  plan: '#9a6700',
  success: '#1a7f37',
  error: '#cf222e',
  warning: '#9a6700',
  muted: '#6e7781',
  description: '#57606a',
  foreground: '#1f2328',
  border: '#d0d7de',
  tableBorder: '#57606a',
  composerBorder: '#8c959f',
  selectionBg: '#0969da',
  selectionFg: '#ffffff',
  user: '#0969da',
  userBg: '#eaeef2',
  blockBg: '#eaeef2',
  codeBg: '#f6f8fa',
  codeBorder: '#d0d7de',
  tool: '#0969da',
  assistant: '#1f2328',
  diffAdd: '#1a7f37',
  diffDel: '#cf222e',
  diffAddBg: '#dafbe1',
  diffDelBg: '#ffebe9',
  codeKeyword: '#8250df',
  codeString: '#1a7f37',
  codeComment: '#6e7781',
  codeNumber: '#953800',
  codePunct: '#57606a',
  codeFunction: '#0969da',
  codeOperator: '#57606a',
  codeType: '#9a6700',
  codeInline: '#57606a',
  gradientStart: '#0969da',
  gradientEnd: '#8250df',
};

export function detectColorScheme(env: NodeJS.ProcessEnv = process.env): ColorScheme {
  const explicit = (env.ORDODEV_SCHEME ?? '').trim().toLowerCase();
  if (explicit === 'light') return 'light';
  if (explicit === 'dark') return 'dark';
  if (env.ORDODEV_LIGHT === '1' || env.ORDODEV_LIGHT === 'true') return 'light';
  if (env.ORDODEV_DARK === '1' || env.ORDODEV_DARK === 'true') return 'dark';
  const fgbg = (env.COLORFGBG ?? '').trim();
  if (fgbg !== '') {
    const parts = fgbg.split(';');
    const bg = Number.parseInt(parts[parts.length - 1] ?? '', 10);
    if (Number.isFinite(bg) && bg >= 7) return 'light';
  }
  return 'dark';
}

export function resolvePalette(scheme: ColorScheme = 'dark'): UiPalette {
  return scheme === 'light' ? CLINE_LIGHT_PALETTE : CLINE_DARK_PALETTE;
}

