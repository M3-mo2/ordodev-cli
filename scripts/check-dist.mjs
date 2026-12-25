#!/usr/bin/env node
/** Asserts the built bundle has no tool schemas, sourcemaps or source paths. */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');

export const BANNED_TOOL_TEXT = [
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

function collect(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...collect(full));
    else files.push(full);
  }
  return files;
}

export function checkDirectory(dir) {
  if (!existsSync(dir)) {
    throw new Error(`Directory does not exist: ${dir}`);
  }
  const hits = [];
  for (const file of collect(dir)) {
    if (file.endsWith('.map')) {
      hits.push(`${file}: sourcemap is forbidden in the published bundle`);
      continue;
    }
    if (!/\.(js|mjs|cjs|json|txt)$/.test(file)) continue;
    const text = readFileSync(file, 'utf8');
    for (const banned of BANNED_TOOL_TEXT) {
      if (text.includes(banned)) hits.push(`${file}: ${banned}`);
    }
    if (text.includes('sourceMappingURL')) hits.push(`${file}: sourceMappingURL`);
    if (!file.startsWith(join(dir, 'opentui') + sep) && text.includes('src/')) {
      hits.push(`${file}: src/ source path`);
    }
  }
  return hits;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const hits = checkDirectory(dist);
  if (hits.length > 0) {
    console.error('Client bundle failed distribution checks:');
    for (const hit of hits) console.error(`  ${hit}`);
    process.exit(1);
  }
  console.log('dist/ check passed: no tool descriptions/schemas, sourcemaps or src/ paths found.');
}
