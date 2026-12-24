/** Pure slash-command registry, parsing and palette matching (no I/O, no React). */

export interface SlashCommandSpec {
  name: string;
  aliases?: string[];
  args?: string;
  description: string;
}

export const SLASH_COMMANDS: readonly SlashCommandSpec[] = [
  { name: 'help', description: 'Show commands and keybindings' },
  { name: 'sessions', description: 'List and resume saved sessions' },
  { name: 'new', description: 'Start a fresh session (previous keeps running until exit)' },
  { name: 'resume', args: '[id]', description: 'Resume a session by id (picker if omitted)' },
  { name: 'clear', description: 'Clear the visible transcript (session continues)' },
  { name: 'whoami', aliases: ['me'], description: 'Show signed-in user and balance (credits)' },
  { name: 'usage', aliases: ['useage'], description: 'Show current balance and this session’s usage' },
  { name: 'context', args: '[all]', description: 'Show context window usage and breakdown' },
  { name: 'logout', description: 'Log out and delete stored credentials' },
  { name: 'quit', aliases: ['exit'], description: 'Quit and stop running sessions (ORDODEV_KEEP_SESSIONS=1 keeps them)' },
];

export interface ParsedSlash {
  raw: string;
  name: string;
  args: string[];
  argText: string;
}

export function findCommand(name: string): SlashCommandSpec | undefined {
  const needle = name.trim().toLowerCase();
  if (needle === '') return undefined;
  return SLASH_COMMANDS.find(
    (spec) =>
      spec.name === needle || (spec.aliases ?? []).some((alias) => alias === needle),
  );
}

/**
 * Parse a line that starts with `/`. Returns null for non-slash input or a
 * bare `/` with no command name.
 */
export function parseSlash(input: string): ParsedSlash | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) return null;
  const body = trimmed.slice(1);
  if (body.trim() === '') return null;
  const match = /^(\S+)([\s\S]*)$/.exec(body);
  if (!match) return null;
  const name = match[1]!;
  const rest = match[2] ?? '';
  return {
    raw: trimmed,
    name,
    args: splitArgs(rest),
    argText: rest.trim(),
  };
}

/** Filter the registry for the palette as the user types. */
export function matchCommands(input: string): SlashCommandSpec[] {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) return [];
  const body = trimmed.slice(1);
  const token = body.split(/\s/, 1)[0] ?? '';
  const prefix = token.toLowerCase();
  if (prefix === '') return [...SLASH_COMMANDS];
  if (prefix === 'logo' || prefix === 'banner' || prefix === 'model') return [];
  const exact: SlashCommandSpec[] = [];
  const partial: SlashCommandSpec[] = [];
  for (const spec of SLASH_COMMANDS) {
    if (spec.name === prefix) {
      exact.push(spec);
      continue;
    }
    if (spec.name.startsWith(prefix)) {
      partial.push(spec);
      continue;
    }
    if ((spec.aliases ?? []).some((alias) => alias.startsWith(prefix))) {
      partial.push(spec);
    }
  }
  return [...exact, ...partial];
}

/** Split arguments honoring single and double quotes and backslash escapes. */
export function splitArgs(text: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let started = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]!;
    if (quote) {
      if (ch === '\\' && quote === '"' && index + 1 < text.length) {
        const next = text[index + 1]!;
        if (next === '"' || next === '\\') {
          current += next;
          index += 1;
          continue;
        }
      }
      if (ch === quote) {
        quote = null;
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (started) {
        args.push(current);
        current = '';
        started = false;
      }
      continue;
    }
    if (ch === '\\' && index + 1 < text.length) {
      current += text[index + 1]!;
      index += 1;
      started = true;
      continue;
    }
    current += ch;
    started = true;
  }
  if (started) args.push(current);
  return args;
}

export function commandUsage(spec: SlashCommandSpec): string {
  return spec.args ? `/${spec.name} ${spec.args}` : `/${spec.name}`;
}
