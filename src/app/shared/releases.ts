/**
 * Where a newer build is (B10, decided 2026-11-22): builds live on GitHub releases, and
 * Settings › About's "Check for a newer version" opens the latest one in the browser. The site's
 * Download button (`web/index.html`) gets the app from the same release, so they move together (B53).
 * Sparkle, an updater inside the app, comes later.
 */
export const RELEASES_URL = 'https://github.com/joinintheloop/intheloop/releases/latest';
