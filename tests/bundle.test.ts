import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BANNED_TOOL_TEXT = [
  'Read a UTF-8 text file',
  'Write full content to a file',
  'Replace an exact old_string',
  'List files and directories under',
  'Search file contents with a regular expression',
  'Run a shell command in the session directory',
  'File path relative to the session working directory',
  'Regular expression to search for',
  'Shell command to execute',
  'additionalProperties',
  '"parameters"',
];

function collect(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...collect(full));
    else files.push(full);
  }
  return files;
}

function hitsIn(dir: string): string[] {
  const hits: string[] = [];
  for (const file of collect(dir)) {
    if (!/\.(ts|tsx|js|mjs|cjs|json)$/.test(file)) continue;
    const text = readFileSync(file, 'utf8');
    for (const banned of BANNED_TOOL_TEXT) {
      if (text.includes(banned)) hits.push(`${file}: ${banned}`);
    }
  }
  return hits;
}

function build(): string {
  execFileSync(process.execPath, [join(root, 'node_modules/tsup/dist/cli-default.js')], {
    cwd: root,
    stdio: 'pipe',
  });
  execFileSync(process.execPath, [join(root, 'scripts/obfuscate-dist.mjs')], {
    cwd: root,
    stdio: 'pipe',
  });
  execFileSync(process.execPath, [join(root, 'scripts/check-dist.mjs')], {
    cwd: root,
    stdio: 'pipe',
  });
  return readFileSync(join(root, 'dist', 'main.js'), 'utf8');
}

describe('bundle hardening (server-owned tools + obfuscation + publish list)', () => {
  it('contains no tool descriptions/schemas, no sourcemaps, no src paths and is obfuscated', () => {
    expect(hitsIn(join(root, 'src'))).toEqual([]);
    const mainBundle = build();
    const dist = join(root, 'dist');
    expect(existsSync(join(dist, 'main.js'))).toBe(true);
    expect(mainBundle.startsWith('#!/usr/bin/env node')).toBe(true);
    expect(mainBundle).not.toMatch(/from\s*["']ink["']/);
    expect(mainBundle).not.toMatch(/from\s*["']react/);
    const jsFiles = collect(dist).filter((file) => file.endsWith('.js'));
    expect(
      jsFiles.some(
        (file) =>
          /from\s*["']ink["']/.test(readFileSync(file, 'utf8')) &&
          /from\s*["']react/.test(readFileSync(file, 'utf8')),
      ),
    ).toBe(true);
    expect(collect(dist).filter((file) => file.endsWith('.map'))).toEqual([]);
    for (const file of jsFiles) {
      const text = readFileSync(file, 'utf8');
      expect(text).not.toContain('sourceMappingURL');
      expect(text).not.toContain('__ORDODEV_BUILD_HASH__');
      expect(text).not.toContain('src/');
      expect(text).toMatch(/_0x[0-9a-f]{4,}/);
      expect(text).toContain('#!'); // tsup banner shebang preserved
    }
    expect(hitsIn(dist)).toEqual([]);
    expect(() =>
      execFileSync(process.execPath, [join(root, 'scripts/check-dist.mjs')], {
        cwd: root,
        stdio: 'pipe',
      }),
    ).not.toThrow();
    const home = mkdtempSync(join(tmpdir(), 'ordodev-bundle-smoke-'));
    try {
      const version = execFileSync(process.execPath, [join(dist, 'main.js'), '--version'], {
        cwd: root,
        env: { ...process.env, ORDODEV_HOME: home },
        encoding: 'utf8',
      }).trim();
      const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
      expect(version).toBe(pkg.version);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 120000);

  it('npm pack --dry-run ships only dist/ plus README/LICENSE/package.json', () => {
    const output = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
      cwd: root,
      encoding: 'utf8',
    });
    // CI npm may prefix notices/ANSI progress; keep only the JSON payload.
    const cleaned = output.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
    const start = cleaned.indexOf('[');
    const parsed = JSON.parse(cleaned.slice(Math.max(0, start))) as Array<{
      files: Array<{ path: string }>;
    }>;
    const files = parsed[0]?.files.map((entry) => entry.path) ?? [];
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(
        file.startsWith('dist/') ||
          file === 'package.json' ||
          file === 'README.md' ||
          file === 'LICENSE',
        `unexpected published file: ${file}`,
      ).toBe(true);
    }
    expect(files.some((file) => file.startsWith('src/'))).toBe(false);
    expect(files.some((file) => file.startsWith('tests/'))).toBe(false);
    expect(files.some((file) => file.startsWith('docs/'))).toBe(false);
    expect(files.some((file) => file.endsWith('.map'))).toBe(false);
    expect(files.some((file) => file === 'dist/main.js')).toBe(true);
  });
});
