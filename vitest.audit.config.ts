import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/audit/**/*.audit.{ts,tsx}'],
    testTimeout: 20000,
  },
});
