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
      'usage',
      'logout',
      'quit',
    ]) {
      expect(names).toContain(required);
    }
    expect(names).not.toContain('cost');
    expect(names).not.toContain('config');
    expect(names).not.toContain('context');
    expect(findCommand('useage')?.name).toBe('usage');
    expect(findCommand('config')).toBeUndefined();
    expect(findCommand('cost')).toBeUndefined();
    expect(matchCommands('/cost')).toEqual([]);
    expect(matchCommands('/config')).toEqual([]);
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
    const parsed = parseSlash('/usage all');
    expect(parsed).toMatchObject({
      name: 'usage',
      args: ['all'],
      argText: 'all',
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
    expect(findCommand('context')).toBeUndefined();
    expect(matchCommands('/con')).toEqual([]);
    expect(matchCommands('/us').map((c) => c.name)).toEqual(['usage']);
    expect(matchCommands('/se').map((c) => c.name)).toEqual(['sessions']);
    expect(matchCommands('/ex').map((c) => c.name)).toEqual(['quit']);
    expect(matchCommands('/zzzz')).toEqual([]);
    expect(matchCommands('not-a-command')).toEqual([]);
    expect(matchCommands('/').every((c) => c.description.length > 0)).toBe(true);
  });
});
