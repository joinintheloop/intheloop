import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Live tests call the real model; they only run with INLOOP_LIVE=1.
    testTimeout: 20_000,
    // Closing headless Chromium in afterAll took over 10 s when the Mac was busy (load 40-80 with
    // other sessions' builds), which failed whole files whose tests had passed.
    hookTimeout: 30_000,
  },
});
