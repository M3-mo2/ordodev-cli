/** Config file resolution: env > config.json > defaults. */

import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { ConfigError } from '../core/errors.js';
import { readEnv, type RawEnv } from './env.js';
import { resolvePaths, type AppPaths } from './paths.js';

export const DEFAULT_API_BASE = 'https://ordodev.php-hosting.workers.dev';

export interface StoredConfig {
  apiBase?: string;
  [key: string]: unknown;
}

export type ConfigTheme = 'vivid' | 'minimal';

export interface ResolvedConfig {
  apiBase: string;
  tokenOverride: string | null;
  debug: boolean;
  theme: ConfigTheme;
  autoApprove: boolean;
  maxToolRounds?: number;
  tlsPins?: string[];
  raw: StoredConfig;
}

export function parseAutoApproveFlag(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'on', 'yes'].includes(normalized)) return true;
  if (['0', 'false', 'off', 'no'].includes(normalized)) return false;
  return undefined;
}

export function normalizeConfigTheme(value: unknown): ConfigTheme {
  return typeof value === 'string' && value.trim().toLowerCase() === 'minimal' ? 'minimal' : 'vivid';
}

export async function loadStoredConfig(paths: AppPaths): Promise<StoredConfig> {
  let text: string;
  try {
    text = await readFile(paths.configFile, 'utf8');
  } catch (error) {
    if (isNotFound(error)) return {};
    throw new ConfigError(`Cannot read config file ${paths.configFile}: ${errorMessage(error)}`);
  }
  if (text.trim() === '') return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('expected a JSON object');
    }
    return parsed as StoredConfig;
  } catch (error) {
    throw new ConfigError(`Invalid JSON in ${paths.configFile}: ${errorMessage(error)}`);
  }
}

export async function resolveConfig(env: RawEnv = readEnv(), paths: AppPaths = resolvePaths(env)): Promise<ResolvedConfig> {
  const stored = await loadStoredConfig(paths);
  const fileBase = typeof stored.apiBase === 'string' ? stored.apiBase : undefined;
  const theme = normalizeConfigTheme(env.theme ?? stored.theme);
  return {
    apiBase: stripTrailingSlash(env.apiBase ?? fileBase ?? DEFAULT_API_BASE),
    tokenOverride: env.token ?? null,
    debug: env.debug,
    theme,
    autoApprove: env.autoApprove ?? parseAutoApproveFlag(stored.autoApprove) ?? false,
    maxToolRounds: env.maxToolRounds ?? 0,
    tlsPins: env.tlsPins ?? [],
    raw: stored,
  };
}

export async function setConfigValue(paths: AppPaths, key: string, value: string): Promise<StoredConfig> {
  const stored = await loadStoredConfig(paths);
  stored[key] = value;
  await saveStoredConfig(paths, stored);
  return stored;
}

export async function saveStoredConfig(paths: AppPaths, config: StoredConfig): Promise<void> {
  await mkdir(dirname(paths.configFile), { recursive: true, mode: 0o700 });
  const temp = `${paths.configFile}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temp, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  await rename(temp, paths.configFile);
}

export function getConfigValue(config: ResolvedConfig, key: string): string | undefined {
  if (key.trim().toLowerCase() === 'apibase') return undefined;
  if (key === 'theme') return config.theme;
  if (key.trim().toLowerCase() === 'autoapprove') return config.autoApprove ? 'on' : 'off';
  const value = config.raw[key];
  return value === undefined ? undefined : typeof value === 'string' ? value : JSON.stringify(value);
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === 'ENOENT';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
