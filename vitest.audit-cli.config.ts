import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/audit-cli/**/*.audit.ts'],
    testTimeout: 20000,
  },
});
