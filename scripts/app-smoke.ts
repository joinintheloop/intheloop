/// <reference lib="dom" />
/**
 * Drives the real Electron app end to end with Playwright: lobby → new project → meeting, with a
 * fake microphone (a WAV file) to test always-listening, typed turns, and the stage. Saves
 * screenshots. Spends tokens (a short host meeting).
 *
 *   npx electron-vite build && npx tsx scripts/app-smoke.ts <fake-mic.wav> <out-dir>
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright';

const [wav, outDir = 'scratch/appshots'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const electronPath = createRequire(import.meta.url)('electron') as unknown as string;

const app = await _electron.launch({
  executablePath: electronPath,
  args: [resolve('out/main/index.js')],
  env: {
    ...process.env,
    INLOOP_HOME: resolve(process.env.INLOOP_HOME ?? 'scratch/apphome'),
    ...(wav && { INLOOP_FAKE_MIC: resolve(wav) }),
  },
});
const page = await app.firstWindow();
await page.setViewportSize({ width: 1440, height: 900 });
const shot = (name: string) => page.screenshot({ path: join(outDir, `${name}.png`) });
const log: string[] = [];
page.on('console', (m) => log.push(`[${m.type()}] ${m.text()}`));

await page.waitForSelector('.lobby');
await shot('1-lobby');

const name = `smoke-${Date.now().toString(36)}`;
await page.fill('#new-name', name);
await page.click('text=Start first meeting');
// Every meeting starts on the pre-join device check.
await page.waitForSelector('.prejoin');
await shot('1b-prejoin');
await page.click('button.join');
await page.waitForSelector('.room');
await page.waitForSelector('.line.host', { state: 'attached', timeout: 90_000 });
await shot('2-opening');

// Always-listening: the fake mic says the brief; wait for it to arrive as the person's turn.
const heard = await page
  .waitForSelector('.line.you', { state: 'attached', timeout: 60_000 })
  .then((el) => el.textContent())
  .catch(() => null);
console.log(`voice turn: ${heard ?? '(none heard)'}`);
await page
  .waitForFunction(() => document.querySelectorAll('.line.host').length >= 2, null, {
    timeout: 90_000,
  })
  .catch(() => undefined);
await shot('3-after-voice');

// A typed turn.
await page.fill(
  '.type input',
  'Warm and old-fashioned. Hours are Wednesday to Sunday, 7am to 2pm.',
);
await page.press('.type input', 'Enter');
await page
  .waitForFunction(() => document.querySelectorAll('.line.host').length >= 3, null, {
    timeout: 90_000,
  })
  .catch(() => undefined);
await shot('4-after-typed');

// A decision card: ask for options, click one, and expect the app to record it.
await page.fill(
  '.type input',
  'Give me two options for the header style, A or B, and let me pick one.',
);
await page.press('.type input', 'Enter');
const option = await page.waitForSelector('.ask .option', { timeout: 90_000 }).catch(() => null);
if (option) {
  await shot('5-decision');
  await option.click();
  const decided = await page
    .waitForSelector('.ask.decided', { timeout: 15_000 })
    .then((el) => el.textContent())
    .catch(() => null);
  console.log(`decision card: ${decided ?? 'clicked, but no decision recorded (FAIL)'}`);
  await shot('6-decided');
} else {
  console.log('decision card: host did not offer one this run');
}

// The trace viewer opens over the meeting and follows the run as it's written.
await page.keyboard.press('Meta+Shift+D');
const live = await page
  .waitForSelector('.trace .run-live', { timeout: 10_000 })
  .then(() => true)
  .catch(() => false);
console.log(`trace viewer mid-meeting: ${live ? 'showing the live run' : 'no live run (FAIL)'}`);
await page.waitForTimeout(400); // let the panel finish fading in
await shot('6b-trace-live');
await page.keyboard.press('Escape');
if (!(await page.isVisible('.room')))
  console.log('meeting room gone after closing the trace (FAIL)');

const transcript = await page.$$eval('.line', (els) =>
  els.map((e) => `${e.className.replace('line ', '')}: ${e.textContent}`),
);
console.log(transcript.join('\n'));
console.log(`phase: ${await page.textContent('.rail li.now').catch(() => '?')}`);
console.log(`presence: ${await page.textContent('.presence-label')}`);
console.log(log.filter((l) => l.startsWith('[error]')).join('\n') || 'no console errors');
await page.click('text=Leave meeting');
await page.waitForTimeout(3000);
await shot('7-left');
await app.close();
