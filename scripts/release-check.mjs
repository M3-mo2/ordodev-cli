#!/usr/bin/env node
/** Pre-release sanity checks: versions match, dist is built and distribution-safe. */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDirectory } from './check-dist.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));

function fail(message) {
  console.error(`release-check: ${message}`);
  process.exitCode = 1;
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const versionSource = readFileSync(join(root, 'src', 'version.ts'), 'utf8');
const match = /export\s+const\s+VERSION\s*=\s*['"]([^'"]+)['"]/.exec(versionSource);
const sourceVersion = match?.[1] ?? null;

if (!match) {
  fail('could not read VERSION from src/version.ts');
} else if (sourceVersion !== pkg.version) {
  fail(`package.json version ${pkg.version} does not match src/version.ts ${sourceVersion}`);
}

for (const field of ['homepage', 'bugs', 'repository']) {
  if (field in pkg) {
    console.warn(`release-check: note: package.json contains "${field}" (no public repo links expected)`);
  }
}

const distMain = join(root, 'dist', 'main.js');
if (!existsSync(distMain) || statSync(distMain).size === 0) {
  fail('dist/main.js is missing or empty — run `npm run build` first');
} else {
  const hits = checkDirectory(join(root, 'dist'));
  if (hits.length > 0) {
    for (const hit of hits) console.error(`  ${hit}`);
    fail('dist/ failed distribution checks');
  } else {
    console.log('release-check: dist/ built and distribution checks passed');
  }
}

if (args.has('--tests-passed')) {
  console.log('release-check: tests passed marker acknowledged');
} else {
  console.log('release-check: note: run `npm test` before publishing (tests marker optional, use --tests-passed)');
}

if (process.exitCode && process.exitCode !== 0) process.exit(process.exitCode);
console.log(`release-check: OrdoDev ${pkg.version} ready to publish`);
