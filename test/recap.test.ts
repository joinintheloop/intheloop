import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { closeBrowser } from '../src/core/builder/screenshot.js';
import {
  firstSentence,
  gatherRecap,
  makeRecap,
  markSvg,
  recapFileName,
  recapHtml,
  splitDecision,
} from '../src/core/meeting/recap.js';
import { commit, head } from '../src/core/project/git.js';
import { createProject } from '../src/core/project/scaffold.js';
import { tmp } from './helpers.js';

afterAll(() => closeBrowser());

/**
 * Meeting A, a build round after it, then meeting B: what B decided and asked for, and a page it
 * changed live. B is the one the card is about.
 */
async function twoMeetings(name: string) {
  const store = await createProject(name, tmp());
  store.write('site/index.html', '<h1>Crumb</h1>');
  await commit(store.dir, 'First page', { 'InLoop-Run': 'run_a0' }, ['site']);
  const a = (await head(store.dir))!;
  store.upsertMeeting({ id: 'mtg_a', mode: 'live', status: 'held', agenda: [], base_commit: a });
  store.write('notes.txt', 'meeting a');
  await commit(store.dir, 'Meeting A', { 'InLoop-Meeting': 'mtg_a', 'InLoop-Run': 'run_host' });
  store.write('site/index.html', '<h1 style="font-size:80px;color:#2f6f62">Crumb Bakery</h1>');
  await commit(
    store.dir,
    'Make the bakery name bigger and green. I assumed the green from the sign; say if not.',
    { 'InLoop-Run': 'run_b' },
    ['site'],
  );
  store.write('site/menu.html', '<h1>Menu</h1>');
  await commit(store.dir, 'Add a menu page', { 'InLoop-Run': 'run_b' }, ['site']);
  const b = (await head(store.dir))!;
  store.upsertMeeting({
    id: 'mtg_b',
    mode: 'live',
    status: 'held',
    agenda: [],
    base_commit: b,
    // Midday UTC: the 11th on any Mac's clock (the card uses the local day).
    started_at: '2026-11-11T12:00:00.000Z',
  });
  store.addDecision({
    question: 'How far should I go before checking in?',
    choice: 'day: A day’s work',
    via: 'click',
    meetingId: 'mtg_b',
  });
  store.addDecision({
    question: 'Old one',
    choice: 'Not this meeting',
    via: 'click',
    meetingId: 'mtg_a',
  });
  store.addFeedback({ text: 'Put the opening hours on the home page.', meetingId: 'mtg_b' });
  // Built already by the time the picture is saved: not "next".
  const built = store.addFeedback({ text: 'Make the logo smaller.', meetingId: 'mtg_b' });
  store.setFeedbackStatus(built.id, 'done');
  return store;
}

describe('the recap card (B31)', () => {
  it('takes what changed, what was decided and what is next from this meeting only', async () => {
    const store = await twoMeetings('recap1');
    const r = await gatherRecap(store);
    expect(r.meetingId).toBe('mtg_b');
    expect(r.date).toBe('2026-11-11');
    expect(r.changed.map((c) => c.text)).toEqual([
      'Make the bakery name bigger and green.',
      'Add a menu page',
    ]);
    expect(r.decided).toEqual([
      { question: 'How far should I go before checking in?', text: 'A day’s work' },
    ]);
    expect(r.next.map((n) => n.text)).toEqual(['Put the opening hours on the home page.']);
    // The page the first change touched, from just before it, to now.
    expect(r.shot?.page).toBe('index.html');
    expect(r.shot?.before).toMatch(/^[0-9a-f]{40}\^$/);
    expect(r.shot?.after).toBe('HEAD');
  });

  it('a first meeting has no round before it: no changes, the page as it is now', async () => {
    const store = await createProject('recap2', tmp());
    const a = (await head(store.dir))!;
    store.upsertMeeting({ id: 'mtg_a', mode: 'live', status: 'held', agenda: [], base_commit: a });
    const r = await gatherRecap(store);
    expect(r.changed).toEqual([]);
    expect(r.shot?.before).toBe(a);
  });

  it('a page that did not change is not a before and after, and alone is nothing to share', async () => {
    const store = await createProject('recap5', tmp());
    const a = (await head(store.dir))!;
    store.upsertMeeting({ id: 'mtg_a', mode: 'live', status: 'held', agenda: [], base_commit: a });
    store.write('notes.txt', 'meeting a');
    await commit(store.dir, 'Meeting A', { 'InLoop-Meeting': 'mtg_a', 'InLoop-Run': 'run_host' });
    expect(await makeRecap(store)).toEqual({ empty: true });
  });

  it('says plainly when there is no meeting yet', async () => {
    const store = await createProject('recap3', tmp());
    await expect(gatherRecap(store)).rejects.toThrow(/No meeting/);
  });

  it('shortens builder subjects to their first sentence, and cuts at a word', () => {
    expect(firstSentence('Add launch pieces. Calls made: red.')).toBe('Add launch pieces.');
    const long = firstSentence(`${'word '.repeat(60)}end`, 40);
    expect(long.length).toBeLessThanOrEqual(40);
    expect(long.endsWith('word…')).toBe(true);
    expect(splitDecision('Plain choice')).toEqual({ text: 'Plain choice' });
    expect(firstSentence('Use warmer colours, e.g. the sign’s green. Then more.')).toBe(
      'Use warmer colours, e.g. the sign’s green.',
    );
    // Only a clicked option's id is dropped; a said choice is kept as said.
    expect(splitDecision('Q? → A: Warm green', 'click').text).toBe('Warm green');
    expect(splitDecision('Q? → yes: but smaller', 'voice').text).toBe('yes: but smaller');
  });

  it('escapes what the project wrote, and carries the mark', () => {
    const html = recapHtml(
      {
        meetingId: 'mtg_x',
        title: '<script>alert(1)</script>',
        date: '2026-11-11',
        changed: [{ text: 'a & b' }],
        decided: [],
        next: [],
      },
      {},
    );
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('a &amp; b');
    expect(html).toContain('aria-label="In the Loop"');
    expect(html).toContain('11 November 2026');
    // The mark's colours are the brand's (brand/open-o/mark.svg).
    const brand = readFileSync(join(__dirname, '../brand/open-o/mark.svg'), 'utf8');
    for (const c of brand.match(/#[0-9a-f]{6}/g)!) expect(markSvg(64)).toContain(c);
  });

  it('names the saved file after the project and day, safely', () => {
    expect(
      recapFileName({
        meetingId: 'm',
        title: 'Crumb / Bakery: v2',
        date: '2026-11-11',
        changed: [],
        decided: [],
        next: [],
      }),
    ).toBe('Crumb Bakery v2 recap 11 November 2026.png');
  });

  it('renders the card as a picture, with the before and after', async () => {
    const store = await twoMeetings('recap4');
    const out = await makeRecap(store);
    if (!('path' in out)) throw new Error('expected a picture');
    expect(existsSync(out.path)).toBe(true);
    expect(out.path).toContain(join('.inloop', 'recaps', 'mtg_b.png'));
    const png = readFileSync(out.path);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(1280);
    expect(out.name).toBe('recap4 recap 11 November 2026.png');
  });
});
