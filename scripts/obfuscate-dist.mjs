#!/usr/bin/env node
/** Minify (terser) + obfuscate (javascript-obfuscator) the final dist/ bundles. */

import { createHash } from 'node:crypto';
import { chmodSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { minify } from 'terser';
import JavaScriptObfuscator from 'javascript-obfuscator';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');

function collect(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...collect(full));
    else files.push(full);
  }
  return files;
}

const SHEBANG = '#!/usr/bin/env node';

function stripShebang(code) {
  if (!code.startsWith('#!')) return { shebang: '', body: code };
  const newline = code.indexOf('\n');
  if (newline === -1) return { shebang: code, body: '' };
  return { shebang: code.slice(0, newline), body: code.slice(newline + 1) };
}

async function main() {
  const opentuiDir = join(dist, 'opentui') + sep;
  const files = collect(dist)
    .filter((file) => /\.(?:js|mjs|cjs)$/.test(file))
    .filter((file) => !file.startsWith(opentuiDir))
    .sort();
  if (files.length === 0) throw new Error('No dist bundles found to obfuscate.');

  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file.slice(dist.length).replace(/\\/g, '/'));
    hash.update(readFileSync(file));
  }
  const buildHash = hash.digest('hex').slice(0, 16);

  for (const file of files) {
    let code = readFileSync(file, 'utf8');
    if (code.includes('__ORDODEV_BUILD_HASH__')) {
      code = code.split('__ORDODEV_BUILD_HASH__').join(buildHash);
    }
    const { shebang, body } = stripShebang(code);
    const minified = await minify(body, {
      module: true,
      ecma: 2022,
      compress: { passes: 2, drop_debugger: true },
      mangle: true,
      format: { comments: false },
    });
    if (!minified.code) throw new Error(`terser produced no output for ${file}`);
    const obfuscated = JavaScriptObfuscator.obfuscate(minified.code, {
      compact: true,
      controlFlowFlattening: true,
      controlFlowFlatteningThreshold: 0.1,
      deadCodeInjection: true,
      deadCodeInjectionThreshold: 0.02,
      debugProtection: false,
      disableConsoleOutput: false,
      identifierNamesGenerator: 'hexadecimal',
      identifiersPrefix: '_',
      log: false,
      numbersToExpressions: false,
      renameGlobals: false,
      selfDefending: true,
      simplify: true,
      sourceMap: false,
      splitStrings: false,
      stringArray: true,
      stringArrayCaching: true,
      stringArrayEncoding: ['base64'],
      stringArrayIndexShift: true,
      stringArrayRotate: true,
      stringArrayShuffle: true,
      stringArrayThreshold: 1,
      stringArrayWrappersChainedCalls: false,
      stringArrayWrappersCount: 1,
      stringArrayWrappersParametersMaxCount: 2,
      stringArrayWrappersType: 'variable',
      transformObjectKeys: false,
      unicodeEscapeSequence: false,
      target: 'node',
      seed: 20261223,
    });
    const output = shebang ? `${shebang || SHEBANG}\n${obfuscated.getObfuscatedCode()}` : obfuscated.getObfuscatedCode();
    writeFileSync(file, output, 'utf8');
  }
  const mainFile = join(dist, 'main.js');
  try {
    chmodSync(mainFile, 0o755);
  } catch {
    // Best effort on filesystems without POSIX modes.
  }
  console.log(`dist/ obfuscated (${files.length} bundle${files.length === 1 ? '' : 's'}, build hash ${buildHash}).`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
