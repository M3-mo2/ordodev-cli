#!/usr/bin/env node
/** Bundle the real OpenTUI app (React 19 + @opentui/react) into dist/opentui/app.mjs. */

import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const opentuiRoot = path.join(root, 'opentui');
const opentuiRequire = createRequire(path.join(opentuiRoot, 'package.json'));
const rootRequire = createRequire(path.join(root, 'package.json'));

function ensureOpenTuiDeps() {
  const probe = path.join(opentuiRoot, 'node_modules', '@opentui', 'react', 'package.json');
  if (existsSync(probe)) return;
  const result = spawnSync('npm', ['ci', '--prefix', opentuiRoot, '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  });
  if (result.status !== 0 || !existsSync(probe)) {
    throw new Error(
      'OpenTUI build dependencies are missing. Run `npm ci --prefix opentui --ignore-scripts` first.',
    );
  }
}

const tsExtensionPlugin = {
  name: 'ts-from-js-imports',
  setup(buildApi) {
    buildApi.onResolve({ filter: /^\.\.?\// }, (args) => {
      if (!/\.(js|jsx)$/.test(args.path)) return null;
      const base = path.resolve(path.dirname(args.importer), args.path);
      if (existsSync(base)) return { path: base };
      for (const ext of ['.ts', '.tsx']) {
        const candidate = base.replace(/\.(js|jsx)$/, ext);
        if (existsSync(candidate)) return { path: candidate };
      }
      return null;
    });
  },
};

const reactAliasPlugin = {
  name: 'react19-from-opentui',
  setup(buildApi) {
    buildApi.onResolve({ filter: /^react(?:\/.*)?$/ }, (args) => {
      try {
        return { path: opentuiRequire.resolve(args.path) };
      } catch {
        return null;
      }
    });
    buildApi.onResolve({ filter: /^@opentui\/react(?:\/.*)?$/ }, (args) => {
      try {
        return { path: opentuiRequire.resolve(args.path) };
      } catch {
        return null;
      }
    });
    buildApi.onResolve({ filter: /^@opentui\/core$/ }, () => ({
      path: '@opentui/core',
      external: true,
    }));
  },
};

ensureOpenTuiDeps();

try {
await build({
  entryPoints: [path.join(opentuiRoot, 'src', 'entry.tsx')],
  outfile: path.join(root, 'dist', 'opentui', 'app.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  charset: 'utf8',
  jsx: 'automatic',
  jsxImportSource: '@opentui/react',
  sourcemap: false,
  logLevel: 'info',
  banner: {
    js: '// OrdoDev OpenTUI app bundle (React 19 + @opentui/react bundled; @opentui/core external).',
  },
  plugins: [tsExtensionPlugin, reactAliasPlugin],
});
} catch (error) {
  console.error('CAUGHT', Object.keys(error ?? {}), error?.errors?.length, error?.message);
  for (const item of error?.errors ?? []) console.error('ITEM', JSON.stringify(item));
  throw error;
}
void rootRequire;
