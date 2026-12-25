import { resolveTheme, type Theme } from '../../src/ui/theme.js';

export function createTheme(): Theme {
  return resolveTheme(process.env, true);
}

export function role(theme: Theme, name: keyof Theme['roles']): string | undefined {
  if (!theme.color) return undefined;
  const value = theme.roles[name];
  if (value === undefined) return undefined;
  return value;
}

export function hexRole(theme: Theme, name: keyof Theme['roles']): string {
  return theme.roles[name] ?? '#000000';
}
