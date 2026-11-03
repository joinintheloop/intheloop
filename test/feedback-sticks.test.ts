import { describe, expect, it } from 'vitest';
import { standingFeedback } from '../src/core/builder/builder.js';
import {
  checkFeedback,
  type FeedbackCheck,
  feedbackToCheck,
} from '../src/core/builder/builder-tools.js';
import { createProject } from '../src/core/project/scaffold.js';
import { tmp } from './helpers.js';

/**
 * Feedback that sticks (ADR-058): what the person said about v1 still binds v3, until they change
 * it. Feedback used to drop out of the builder's sight once its task was done.
 */
describe('feedback that sticks across versions', () => {
  async function threeVersions() {
    const store = await createProject('sticks', tmp(), { loop: 'website' });
    // v1: two pieces of feedback, both acted on.
    const word = store.addFeedback({ text: 'Never call us artisan.', meetingId: 'mtg_1' });
    const hero = store.addFeedback({
      text: 'Keep the headline on one line on a phone.',
      page: 'index.html',
      target: '.hero h1',
      meetingId: 'mtg_1',
    });
    const t1 = store.updatePlan(
      [{ op: 'add_task', phase: 'v1', text: 'Fix both', feedback_ids: [word.id, hero.id] }],
      'v1',
    ).added[0]!;
    store.setTaskStatus(t1, 'done');
    store.setFeedbackStatus(word.id, 'done', t1);
    store.setFeedbackStatus(hero.id, 'done', t1);
    // v2: something about another piece of work.
    const menu = store.addFeedback({ text: 'Prices in whole dollars.', page: 'menu.csv' });
    store.setFeedbackStatus(menu.id, 'done');
    return { store, word, hero, menu };
  }

  it('v3 still sees v1 feedback as standing, done or not', async () => {
    const { store, word, hero, menu } = await threeVersions();
    expect(store.standingFeedback().map((f) => f.id)).toEqual([word.id, hero.id, menu.id]);
    const context = standingFeedback(store)!;
    expect(context).toContain(`${word.id} [done`);
    expect(context).toContain('Never call us artisan.');
    expect(context).toContain(
      `${hero.id} [done, ${new Date().toISOString().slice(0, 10)}, on index.html, .hero h1]`,
    );
    // Oldest first: the later one wins where two disagree.
    expect(context.indexOf(word.id)).toBeLessThan(context.indexOf(menu.id));
  });

  it('a v3 that changes a page must check the feedback about that page and the whole work', async () => {
    const { store, word, hero, menu } = await threeVersions();
    expect(feedbackToCheck(store, ['site/index.html'])).toEqual([word.id, hero.id]);
    expect(feedbackToCheck(store, ['site/menu.csv', 'plan.md'])).toEqual([word.id, menu.id]);
    // A stylesheet or image can change any page, so every page's feedback is checked.
    expect(feedbackToCheck(store, ['site/styles.css'])).toEqual([word.id, hero.id, menu.id]);
    // A pin on one slide of a deck is about the deck file.
    const slide = store.addFeedback({ text: 'Fewer words here.', page: 'pitch.slides.md#3' });
    expect(feedbackToCheck(store, ['site/pitch.slides.md'])).toContain(slide.id);
  });

  it('records what the builder kept, and refuses unknown or out-of-order replacements', async () => {
    const { store, word, hero, menu } = await threeVersions();
    const checked = new Map<string, FeedbackCheck>();
    const r = checkFeedback(store, checked, [
      { id: word.id, status: 'kept', how: 'no "artisan" anywhere on the page' },
      { id: 'fb_nope', status: 'kept', how: 'made up' },
      { id: menu.id, status: 'replaced', how: 'newer says so', by: hero.id },
    ]);
    expect(r.ok).toEqual([`${word.id} kept`]);
    expect(r.errors.join(' ')).toMatch(/fb_nope isn't standing/);
    expect(r.errors.join(' ')).toMatch(/not later than/);
    expect([...checked.keys()]).toEqual([word.id]);
    // Still standing: the builder can't retire feedback with an earlier one.
    expect(store.standingFeedback().map((f) => f.id)).toContain(menu.id);
  });

  it('stops standing only when the person changes it', async () => {
    const { store, word, hero } = await threeVersions();
    // The person changed their mind in a later meeting: the host links the new feedback.
    const now = store.addFeedback({
      text: 'Actually a two-line headline is fine if it reads better.',
      page: 'index.html',
      replaces: [hero.id],
    });
    const ids = store.standingFeedback().map((f) => f.id);
    expect(ids).not.toContain(hero.id);
    expect(ids).toContain(now.id);
    expect(store.feedback().find((f) => f.id === hero.id)?.attrs.replaced_by).toBe(now.id);
    expect(standingFeedback(store)).not.toContain(hero.id);
    // Or the builder sees that later feedback changes earlier feedback, and says which.
    const later = store.addFeedback({ text: 'Artisan is fine now, we made peace with it.' });
    const checked = new Map<string, FeedbackCheck>();
    const r = checkFeedback(store, checked, [
      { id: word.id, status: 'replaced', how: 'the person said artisan is fine', by: later.id },
    ]);
    expect(r.errors).toEqual([]);
    expect(store.standingFeedback().map((f) => f.id)).not.toContain(word.id);
    // A dropped piece of feedback doesn't stand either.
    store.setFeedbackStatus(later.id, 'dropped');
    expect(feedbackToCheck(store, ['site/index.html'])).toEqual([now.id]);
  });

  it('caps what reaches the prompt and says how to read the rest', async () => {
    const store = await createProject('many', tmp(), { loop: 'website' });
    for (let i = 0; i < 45; i++) store.addFeedback({ text: `point ${i} ${'x'.repeat(400)}` });
    const context = standingFeedback(store)!;
    expect(context).toContain('5 older piece(s) not shown');
    expect(context).not.toContain('point 0 ');
    expect(context).toContain('point 44 ');
    expect(context.length).toBeLessThan(15_000);
  });
});
