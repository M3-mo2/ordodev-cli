/** Colour and glyph theming with NO_COLOR / ORDODEV_ASCII fallbacks. */

export interface Glyphs {
  user: string;
  assistant: string;
  toolRunning: string;
  toolDone: string;
  toolError: string;
  toolDenied: string;
  toolAwaiting: string;
  thinking: string;
  bullet: string;
  ellipsis: string;
  spinner: readonly string[];
}

export interface Theme {
  color: boolean;
  ascii: boolean;
  glyphs: Glyphs;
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
  };
}

export function getGlyphs(ascii: boolean): Glyphs {
  if (ascii) {
    return {
      user: '>',
      assistant: '*',
      toolRunning: '-',
      toolDone: '+',
      toolError: 'x',
      toolDenied: '-',
      toolAwaiting: '?',
      thinking: '~',
      bullet: '-',
      ellipsis: '...',
      spinner: ['|', '/', '-', '\\'],
    };
  }
  return {
    user: '❯',
    assistant: '⏺',
    toolRunning: '⏺',
    toolDone: '✓',
    toolError: '✗',
    toolDenied: '⊘',
    toolAwaiting: '?',
    thinking: '✻',
    bullet: '•',
    ellipsis: '…',
    spinner: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
  };
}

export function colorName(theme: Theme, name: string | undefined): string | undefined {
  return theme.color ? name : undefined;
}
