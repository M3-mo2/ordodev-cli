import { describe, expect, it } from 'vitest';
import {
  SLASH_COMMANDS,
  commandUsage,
  findCommand,
  matchCommands,
  parseSlash,
  splitArgs,
} from '../src/cli/slashCommands.js';

describe('slash command registry', () => {
  it('contains the required commands with descriptions', () => {
    const names = SLASH_COMMANDS.map((command) => command.name);
    for (const required of [
      'help',
      'sessions',
      'new',
      'resume',
      'clear',
      'whoami',
      'logout',
      'config',
      'quit',
    ]) {
      expect(names).toContain(required);
    }
    for (const command of SLASH_COMMANDS) {
      expect(command.description.length).toBeGreaterThan(0);
    }
    expect(findCommand('exit')?.name).toBe('quit');
    expect(findCommand('logo')).toBeUndefined();
    expect(findCommand('banner')).toBeUndefined();
    expect(matchCommands('/logo')).toEqual([]);
    expect(matchCommands('/banner')).toEqual([]);
    expect(commandUsage(findCommand('resume')!)).toBe('/resume [id]');
    expect(findCommand('model')).toBeUndefined();
    expect(matchCommands('/mod')).toEqual([]);
  });

  it('parses names, arguments, quotes and rejects non-slash input', () => {
    expect(parseSlash('hello')).toBeNull();
    expect(parseSlash('/')).toBeNull();
    const parsed = parseSlash('/config set apiBase "http://localhost:8080"');
    expect(parsed).toMatchObject({
      name: 'config',
      args: ['set', 'apiBase', 'http://localhost:8080'],
      argText: 'set apiBase "http://localhost:8080"',
    });
    expect(parseSlash('  /resume abc-123 ')).toMatchObject({
      name: 'resume',
      args: ['abc-123'],
    });
    expect(splitArgs("one 'two three' four\\ five")).toEqual(['one', 'two three', 'four five']);
  });

  it('matches palette prefixes and aliases, returning all for bare slash', () => {
    expect(matchCommands('/')).toHaveLength(SLASH_COMMANDS.length);
    expect(matchCommands('/').some((command) => command.name === 'model')).toBe(false);
    expect(matchCommands('/model')).toEqual([]);
    expect(matchCommands('/con').map((c) => c.name)).toEqual(['config']);
    expect(matchCommands('/se').map((c) => c.name)).toEqual(['sessions']);
    expect(matchCommands('/ex').map((c) => c.name)).toEqual(['quit']);
    expect(matchCommands('/zzzz')).toEqual([]);
    expect(matchCommands('not-a-command')).toEqual([]);
    expect(matchCommands('/').every((c) => c.description.length > 0)).toBe(true);
  });
});
