/// <reference lib="dom" />
/**
 * Drives M5 end to end in the real app: a calendar link opens the pre-join screen, joining
 * fulfils the booking, the opening shows what changed as screenshots, a change opens as a
 * before/after (or live, when the plan shows it live), and "Why this changed" opens the trace on that commit. Spends a little plan
 * usage (a short host meeting); closes the app before the between-meetings build gets going.
 *
 *   npx electron-vite build && npx tsx scripts/link-smoke.ts <project-dir> [out-dir]
 *
 * <project-dir> is copied, never changed. It needs at least two held meetings with builder
 * commits after the first (e.g. scratch/home/crumb); the copy forgets every held meeting after
 * the first, so those commits read as new.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { _electron } from 'playwright';
import { writeInvite } from '../src/core/calendar/invite.js';
import { sessionLink } from '../src/core/links.js';
import { ProjectStore } from '../src/core/project/store.js';

const [src, outDir = 'scratch/linkshots'] = process.argv.slice(2);
if (!src) throw new Error('usage: link-smoke.ts <project-dir> [out-dir]');
mkdirSync(outDir, { recursive: true });

const home = mkdtempSync(join(tmpdir(), 'inloop-link-'));
const name = basename(resolve(src));
const dir = join(home, name);
cpSync(resolve(src), dir, { recursive: true });
const sessions = JSON.parse(readFileSync(join(dir, 'sessions.json'), 'utf8'));
const held = sessions.meetings.filter((m: { status: string }) => m.status === 'held');
sessions.meetings = [held[0]];
writeFileSync(join(dir, 'sessions.json'), JSON.stringify(sessions, null, 2));
const store = new ProjectStore(dir);
const booking = {
  id: 'mtg_next_smoke01',
  mode: 'live' as const,
  status: 'scheduled' as const,
  scheduled_for: new Date(Date.now() + 20 * 60_000).toISOString(),
  agenda: ['What changed', 'Your feedback', 'Next steps'],
};
const invite = writeInvite(store, booking);
store.upsertMeeting({ ...booking, invite: invite.path, sequence: invite.sequence });

const electronPath = createRequire(import.meta.url)('electron') as unknown as string;
const app = await _electron.launch({
  executablePath: electronPath,
  args: [resolve('out/main/index.js'), sessionLink(name, booking.id)],
  env: {
    ...process.env,
    INLOOP_HOME: home,
    INLOOP_USER_DATA: join(home, '.userdata'),
    INLOOP_FAKE_MIC: '1',
  },
});
const page = await app.firstWindow();
await page.setViewportSize({ width: 1440, height: 900 });
const shot = (n: string) => page.screenshot({ path: join(outDir, `${n}.png`) });
const log: string[] = [];
page.on('console', (m) => log.push(`[${m.type()}] ${m.text()}`));
const results: string[] = [];
const check = (label: string, ok: boolean, detail = '') =>
  results.push(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? `: ${detail}` : ''}`);

// 1. Cold start from a link: the pre-join screen, never straight into a meeting.
await page.waitForSelector('.prejoin', { timeout: 15_000 });
// The project is the heading; the booking's time is the line under it.
const pre = (await page.textContent('.pj-when')) ?? '';
check('cold-start link opens pre-join', /\d:\d\d/.test(pre), pre.slice(0, 80));
check(
  'pre-join counts the changes',
  /^[1-9]\d* changes? built/.test((await page.textContent('.prejoin-work')) ?? ''),
);
await shot('1-prejoin');

// 2. A link to a meeting that already happened, delivered the way macOS delivers it.
const emit = (url: string) =>
  app.evaluate(({ app }, u) => app.emit('open-url', { preventDefault() {} }, u), url);
await emit(sessionLink(name, held[0].id));
await page.waitForSelector('text=This meeting already happened', { timeout: 10_000 });
check('held meeting link says so', true);
await shot('2-held');
await emit('inloop://session/../../etc/mtg_next_smoke01');
await page.waitForTimeout(500);
check('malformed link ignored', await page.isVisible('text=This meeting already happened'));
await emit(sessionLink(name, booking.id));
await page.waitForSelector('text=Join now');

// 3. Join: the opening overview of what changed, with screenshots.
await page.click('text=Join now');
await page.waitForSelector('.room');
const grid = await page
  .waitForSelector('.change-grid .change-shot img', { timeout: 120_000 })
  .then(() => true)
  .catch(() => false);
check('opening shows changes with screenshots', grid);
await page.waitForTimeout(800);
await shot('3-opening');

// 4. Pick a change: the host puts its before/after up, or its live page when the plan shows it
// live so the orb can point at what changed (ADR-044). Either way it can say why it changed.
await page.click('.change-grid .change');
const shown = await page
  .waitForSelector('.compare-before, .lane-chip:has-text("Why this changed")', {
    timeout: 120_000,
  })
  .then(() => true)
  .catch(() => false);
check('picking a change shows it (before/after or live)', shown);
const compare = shown && (await page.$('.compare-before')) !== null;
if (shown) {
  await page.waitForTimeout(500);
  await shot(compare ? '4-before-after' : '4-live');
}
if (compare) {
  const box = (await page.$('.compare'))!;
  const b = (await box.boundingBox())!;
  await page.mouse.move(b.x + b.width * 0.5, b.y + 200);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.8, b.y + 200, { steps: 5 });
  await page.mouse.up();
  await shot('5-dragged');
}
if (shown) {
  // 5. Why this changed: the trace opens on that commit's chain.
  await page.click('text=Why this changed');
  const whyShown = await page
    .waitForSelector('.trace .why', { timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  check('why link opens the trace on the commit', whyShown);
  await page.waitForTimeout(600);
  await shot('6-why');
  await page.keyboard.press('Escape');
}

const transcript = await page.$$eval('.msg', (els) =>
  els.map((e) => `${e.className.replace('msg ', '')}: ${e.textContent}`),
);
await page.click('text=Leave meeting');
await page.waitForSelector('.after-card', { timeout: 30_000 }).catch(() => undefined);
await app.close();

const after = JSON.parse(readFileSync(join(dir, 'sessions.json'), 'utf8')).meetings as {
  id: string;
  status: string;
  scheduled_id?: string;
}[];
check(
  'joining fulfilled the booking',
  after.some((m) => m.scheduled_id === booking.id) && !after.some((m) => m.id === booking.id),
);
console.log(transcript.join('\n'));
console.log(results.join('\n'));
console.log(log.filter((l) => l.startsWith('[error]')).join('\n') || 'no console errors');
console.log(`home: ${home}`);
