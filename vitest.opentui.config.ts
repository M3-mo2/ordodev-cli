import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/opentui/**/*.test.ts', 'tests/opentui.*.test.ts'],
    testTimeout: 120000,
    hookTimeout: 120000,
  },
});
