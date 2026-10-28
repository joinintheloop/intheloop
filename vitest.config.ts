import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Live tests call the real model; they only run with INLOOP_LIVE=1.
    testTimeout: 20_000,
  },
});
