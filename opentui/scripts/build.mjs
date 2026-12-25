import { build } from 'esbuild';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = process.argv[2] ?? 'src/demo.tsx';
const outfile = process.argv[3] ?? 'dist-opentui/demo.mjs';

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

await build({
  entryPoints: [path.join(root, entry)],
  outfile: path.join(root, outfile),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node26',
  packages: 'external',
  jsx: 'automatic',
  jsxImportSource: '@opentui/react',
  sourcemap: false,
  logLevel: 'info',
  plugins: [tsExtensionPlugin],
});
