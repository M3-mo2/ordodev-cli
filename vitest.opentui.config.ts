import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/opentui/**/*.test.ts', 'tests/opentui.*.test.ts'],
    testTimeout: 180000,
    hookTimeout: 180000,
  },
});
