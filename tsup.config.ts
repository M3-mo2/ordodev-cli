import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/main.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node20',
  outDir: 'dist',
  clean: true,
  sourcemap: false,
  splitting: true,
  external: ['@opentui/core'],
  banner: {
    js: '#!/usr/bin/env node',
  },
});
