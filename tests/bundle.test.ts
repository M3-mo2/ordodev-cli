import { execFileSync } from 'node:child_process';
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

describe('bundle has server-owned tool definitions', () => {
  it('contains no tool descriptions or JSON schemas in src/ or dist/', () => {
    expect(hitsIn(join(root, 'src'))).toEqual([]);
    const dist = join(root, 'dist');
    execFileSync(process.execPath, [join(root, 'node_modules/tsup/dist/cli-default.js')], {
      cwd: root,
      stdio: 'pipe',
    });
    expect(existsSync(join(dist, 'main.js'))).toBe(true);
    const mainBundle = readFileSync(join(dist, 'main.js'), 'utf8');
    expect(mainBundle).not.toContain('from "ink"');
    expect(mainBundle).not.toContain('from "react');
    expect(collect(dist).some((file) => file.endsWith('.js') && readFileSync(file, 'utf8').includes('from "ink"'))).toBe(true);
    expect(hitsIn(dist)).toEqual([]);
    expect(() =>
      execFileSync(process.execPath, [join(root, 'scripts/check-dist.mjs')], {
        cwd: root,
        stdio: 'pipe',
      }),
    ).not.toThrow();
  });
});
