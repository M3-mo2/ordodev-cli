/** Colour and glyph theming with NO_COLOR / ORDODEV_ASCII fallbacks. */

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
}

export interface ThemeRoles {
  user: string;
  assistant: string;
  tool: string;
  error: string;
  warning: string;
  success: string;
  accent: string;
  muted: string;
}

export interface Theme {
  color: boolean;
  ascii: boolean;
  glyphs: Glyphs;
  roles: ThemeRoles;
}

export function resolveTheme(
  env: NodeJS.ProcessEnv = process.env,
  isTTY: boolean = Boolean(process.stdout.isTTY),
): Theme {
  const noColor = env.NO_COLOR !== undefined && env.NO_COLOR !== '';
  const ascii = env.ORDODEV_ASCII === '1' || env.ORDODEV_ASCII === 'true';
  return {
    color: isTTY && !noColor,
    ascii,
    glyphs: getGlyphs(ascii),
    roles: getRoles(),
  };
}

export function getRoles(): ThemeRoles {
  return {
    user: 'cyan',
    assistant: 'cyan',
    tool: 'cyan',
    error: 'red',
    warning: 'yellow',
    success: 'green',
    accent: 'cyan',
    muted: 'gray',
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
  };
}

export function colorName(theme: Theme, name: string | undefined): string | undefined {
  return theme.color ? name : undefined;
}

export function roleColor(theme: Theme, role: keyof ThemeRoles): string | undefined {
  return colorName(theme, theme.roles[role]);
}
