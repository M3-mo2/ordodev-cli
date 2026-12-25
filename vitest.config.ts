import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx}'],
    exclude: ['tests/opentui/**', 'node_modules/**'],
    testTimeout: 20000,
  },
});
