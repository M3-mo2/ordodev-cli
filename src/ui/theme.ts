/** Colour and glyph theming with NO_COLOR / ORDODEV_ASCII / ORDODEV_THEME fallbacks. */

import { quantizeColor, resolveColorDepth, type ColorDepth } from './gradient.js';

export type ThemeMode = 'vivid' | 'minimal';

export interface BoxGlyphs {
  topLeft: string;
  topRight: string;
  bottomLeft: string;
  bottomRight: string;
  horizontal: string;
  vertical: string;
}

export interface TableGlyphs {
  topLeft: string;
  topRight: string;
  bottomLeft: string;
  bottomRight: string;
  horizontal: string;
  vertical: string;
  topTee: string;
  bottomTee: string;
  leftTee: string;
  rightTee: string;
  cross: string;
}

export interface Glyphs {
  user: string;
  prompt: string;
  assistant: string;
  toolRunning: string;
  toolDone: string;
  toolError: string;
  toolDenied: string;
  toolAwaiting: string;
  thinking: string;
  bullet: string;
  ellipsis: string;
  queue: string;
  queueItem: string;
  editQueued: string;
  scrollUp: string;
  scrollDown: string;
  spinner: readonly string[];
  thinkingFrames: readonly string[];
  check: string;
  cross: string;
  arrow: string;
  contextFull: string;
  contextEmpty: string;
  contextLeft: string;
  contextRight: string;
  scrollbarThumb: string;
  scrollbarTrack: string;
  connector: string;
  box: BoxGlyphs;
  table: TableGlyphs;
}

export interface ThemeRoles {
  user: string;
  assistant: string;
  tool: string;
  error: string;
  warning: string;
  success: string;
  accent: string;
  accentAlt: string;
  muted: string;
  description: string;
  border: string;
  tableBorder: string;
  composerBorder: string;
  selectionBg: string;
  selectionFg: string;
  userBg: string;
  diffAdd: string;
  diffDel: string;
  diffAddBg: string;
  diffDelBg: string;
  codeKeyword: string;
  codeString: string;
  codeComment: string;
  codeNumber: string;
  codePunct: string;
  gradientStart: string;
  gradientEnd: string;
}

export interface Theme {
  color: boolean;
  colorDepth: ColorDepth;
  mode: ThemeMode;
  ascii: boolean;
  glyphs: Glyphs;
  roles: ThemeRoles;
}

export interface ResolveThemeOptions {
  theme?: ThemeMode;
}

export function resolveThemeMode(value: string | undefined): ThemeMode {
  return value?.trim().toLowerCase() === 'minimal' ? 'minimal' : 'vivid';
}

function isAsciiLocale(env: NodeJS.ProcessEnv): boolean {
  const locale = (env.LC_ALL ?? env.LC_CTYPE ?? env.LANG ?? '').trim().toLowerCase();
  if (locale === '') return false;
  if (locale.includes('utf-8') || locale.includes('utf8')) return false;
  return true;
}

export function resolveTheme(
  env: NodeJS.ProcessEnv = process.env,
  isTTY: boolean = Boolean(process.stdout.isTTY),
  options: ResolveThemeOptions = {},
): Theme {
  const noColor = env.NO_COLOR !== undefined && env.NO_COLOR !== '';
  const ascii =
    env.ORDODEV_ASCII === '1' || env.ORDODEV_ASCII === 'true' || isAsciiLocale(env);
  const color = isTTY && !noColor;
  const colorDepth = color ? resolveColorDepth(env, isTTY) : 'none';
  const mode = options.theme ?? resolveThemeMode(env.ORDODEV_THEME);
  return {
    color,
    colorDepth,
    mode,
    ascii,
    glyphs: getGlyphs(ascii),
    roles: getRoles(mode),
  };
}

export function getRoles(mode: ThemeMode = 'vivid'): ThemeRoles {
  if (mode === 'minimal') {
    return {
      user: 'cyan',
      assistant: 'cyan',
      tool: 'cyan',
      error: 'red',
      warning: 'yellow',
      success: 'green',
      accent: 'cyan',
      accentAlt: 'blue',
      muted: 'gray',
      description: 'gray',
      border: 'white',
      tableBorder: 'cyan',
      composerBorder: 'cyan',
      selectionBg: 'blue',
      selectionFg: 'white',
      userBg: '#303030',
      diffAdd: 'green',
      diffDel: 'red',
      diffAddBg: '#1a1a1a',
      diffDelBg: '#1a1a1a',
      codeKeyword: 'magenta',
      codeString: 'green',
      codeComment: 'gray',
      codeNumber: 'yellow',
      codePunct: 'gray',
      gradientStart: '#38bdf8',
      gradientEnd: '#38bdf8',
    };
  }
  return {
    user: '#67e8f9',
    assistant: '#93c5fd',
    tool: '#7dd3fc',
    error: '#f87171',
    warning: '#fbbf24',
    success: '#4ade80',
    accent: '#38bdf8',
    accentAlt: '#c084fc',
    muted: '#94a3b8',
    description: '#94a3b8',
    border: '#475569',
    tableBorder: '#e0f2fe',
    composerBorder: '#67e8f9',
    selectionBg: '#0e7490',
    selectionFg: '#f8fafc',
    userBg: '#153e52',
    diffAdd: '#86efac',
    diffDel: '#fca5a5',
    diffAddBg: '#052e16',
    diffDelBg: '#450a0a',
    codeKeyword: '#c084fc',
    codeString: '#86efac',
    codeComment: '#64748b',
    codeNumber: '#fbbf24',
    codePunct: '#94a3b8',
    gradientStart: '#22d3ee',
    gradientEnd: '#c084fc',
  };
}

export function getGlyphs(ascii: boolean): Glyphs {
  if (ascii) {
    return {
      user: '>',
      prompt: '>',
      assistant: '*',
      toolRunning: '-',
      toolDone: '+',
      toolError: 'x',
      toolDenied: '-',
      toolAwaiting: '?',
      thinking: '~',
      bullet: '-',
      ellipsis: '...',
      queue: '[queued]',
      queueItem: '->',
      editQueued: 'Shift+Left',
      scrollUp: '^',
      scrollDown: 'v',
      spinner: ['|', '/', '-', '\\'],
      thinkingFrames: ['*', '+', 'x', '+'],
      check: '+',
      cross: 'x',
      arrow: '->',
      contextFull: '#',
      contextEmpty: '-',
      contextLeft: '[',
      contextRight: ']',
      scrollbarThumb: '#',
      scrollbarTrack: '|',
      connector: '\\-',
      box: {
        topLeft: '+',
        topRight: '+',
        bottomLeft: '+',
        bottomRight: '+',
        horizontal: '-',
        vertical: '|',
      },
      table: {
        topLeft: '+',
        topRight: '+',
        bottomLeft: '+',
        bottomRight: '+',
        horizontal: '-',
        vertical: '|',
        topTee: '+',
        bottomTee: '+',
        leftTee: '+',
        rightTee: '+',
        cross: '+',
      },
    };
  }
  return {
    user: '›',
    prompt: '›',
    assistant: '•',
    toolRunning: '⏺',
    toolDone: '✓',
    toolError: '✗',
    toolDenied: '⊘',
    toolAwaiting: '?',
    thinking: '✻',
    bullet: '•',
    ellipsis: '…',
    queue: '•',
    queueItem: '↳',
    editQueued: '⇧←',
    scrollUp: '↑',
    scrollDown: '↓',
    spinner: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
    thinkingFrames: ['✻', '✽', '✢', '✳'],
    check: '✓',
    cross: '✗',
    arrow: '→',
    contextFull: '▰',
    contextEmpty: '▱',
    contextLeft: '',
    contextRight: '',
    scrollbarThumb: '█',
    scrollbarTrack: '│',
    connector: '└',
    box: {
      topLeft: '╭',
      topRight: '╮',
      bottomLeft: '╰',
      bottomRight: '╯',
      horizontal: '─',
      vertical: '│',
    },
    table: {
      topLeft: '╭',
      topRight: '╮',
      bottomLeft: '╰',
      bottomRight: '╯',
      horizontal: '─',
      vertical: '│',
      topTee: '┬',
      bottomTee: '┴',
      leftTee: '├',
      rightTee: '┤',
      cross: '┼',
    },
  };
}

export function colorName(theme: Theme, name: string | undefined): string | undefined {
  if (!theme.color || !name) return undefined;
  if (name.startsWith('#')) return quantizeColor(name, theme.colorDepth);
  return name;
}

export function roleColor(theme: Theme, role: keyof ThemeRoles): string | undefined {
  return colorName(theme, theme.roles[role]);
}

export function roleHex(theme: Theme, role: keyof ThemeRoles): string {
  return theme.roles[role];
}

export interface SelectionColors {
  foreground?: string;
  background?: string;
  bold: boolean;
  inverse: boolean;
}

export function selectionColors(theme: Theme, selected: boolean): SelectionColors {
  if (!selected) return { foreground: undefined, background: undefined, bold: false, inverse: false };
  return {
    foreground: roleColor(theme, 'selectionFg'),
    background: roleColor(theme, 'selectionBg'),
    bold: true,
    inverse: false,
  };
}
