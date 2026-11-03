import { afterAll, describe, expect, it } from 'vitest';
import type { UiEvent } from '../src/app/shared/ipc.js';
import { MeetingPosition } from '../src/core/meeting/position.js';
import { LivePreview } from '../src/core/preview/live.js';
import { createProject } from '../src/core/project/scaffold.js';
import { AppChannel } from '../src/service/app-channel.js';
import { tmp } from './helpers.js';

const site = { kind: 'site', page: 'index.html' } as const;
const deck = { kind: 'site', page: 'pitch.slides.md' } as const;
const text = { kind: 'text', title: 'Pricing', body: '' } as const;

describe('the meeting position (one owner of the stage)', () => {
  it('numbers every move, and keeps the segment when the host shows something loose', () => {
    const p = new MeetingPosition();
    expect(p.get().gen).toBe(0);
    const a = p.move({ kind: 'show', item: site, segment: 'opening' }, 'app');
    expect(a).toMatchObject({ gen: 1, segment: 'opening', page: 'index.html', by: 'app' });
    const b = p.move({ kind: 'show', item: text }, 'host');
    expect(b).toMatchObject({ gen: 2, segment: 'opening', item: text });
    expect(b?.page).toBeUndefined();
    expect(p.current(1)).toBe(false);
    expect(p.current(2)).toBe(true);
  });

  it('refuses host moves while the person has the floor, never the person', () => {
    const p = new MeetingPosition();
    let floor = true;
    p.setGuard(() => !floor);
    expect(p.move({ kind: 'show', item: text }, 'host')).toBeNull();
    expect(p.get().gen).toBe(0);
    expect(p.move({ kind: 'show', item: site, segment: 'a' }, 'person')?.gen).toBe(1);
    floor = false;
    expect(p.move({ kind: 'show', item: text }, 'host')?.gen).toBe(2);
  });

  it('a slide move is a move: it needs a site up, and the same slide is not a change', () => {
    const p = new MeetingPosition();
    expect(p.move({ kind: 'slide', n: 2, total: 5 }, 'person')).toBeNull();
    p.move({ kind: 'show', item: deck, segment: 'pitch' }, 'host');
    expect(p.move({ kind: 'slide', n: 2, total: 5 }, 'person')).toMatchObject({
      gen: 2,
      segment: 'pitch',
      slide: { n: 2, total: 5 },
    });
    expect(p.move({ kind: 'slide', n: 2, total: 5 }, 'person')).toBeNull();
    expect(p.move({ kind: 'slide', n: 9, total: 5 }, 'person')).toBeNull();
    // A new item starts without a slide.
    expect(p.move({ kind: 'show', item: deck }, 'host')?.slide).toBeUndefined();
  });

  it('follows a link inside the work, and tells the host where the person went', () => {
    const p = new MeetingPosition();
    p.move({ kind: 'show', item: { ...site, selector: '.hero' } }, 'host');
    expect(p.move({ kind: 'page', page: 'index.html' }, 'person')).toBeNull();
    expect(p.move({ kind: 'page', page: 'menu.html' }, 'person')).toMatchObject({
      page: 'menu.html',
      item: { kind: 'site', selector: '.hero' },
    });
    expect(JSON.parse(p.describe())).toMatchObject({ page_now: 'menu.html', selector: '.hero' });
    // Opening a piece of work over a slide or overview puts the site up.
    p.move({ kind: 'show', item: text }, 'host');
    expect(p.move({ kind: 'page', page: 'plan.md' }, 'person')?.item).toEqual({
      kind: 'site',
      page: 'plan.md',
    });
  });

  it('tells listeners about each applied move, in order', () => {
    const p = new MeetingPosition();
    const seen: number[] = [];
    const off = p.onChange((at) => seen.push(at.gen));
    p.move({ kind: 'show', item: text }, 'host');
    p.move({ kind: 'slide', n: 1, total: 2 }, 'person'); // refused: not a site
    p.move({ kind: 'show', item: site }, 'person');
    off();
    p.move({ kind: 'show', item: text }, 'host');
    expect(seen).toEqual([1, 2]);
  });
});

describe('the app channel follows the position', async () => {
  const store = await createProject('position', tmp());
  const preview = new LivePreview(store.dir);
  afterAll(() => preview.stop());
  const plan = [
    { id: 'opening', title: 'Opening', stage: site },
    { id: 'pitch', title: 'The pitch', stage: deck },
  ];

  it("shares the session's position, and the person's move holds the host's back", async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined);
    const p = new MeetingPosition();
    ch.follow(p);
    ch.setPlan(plan);
    ch.presence('thinking');
    ch.go({ how: 'jump', to: 'pitch' });
    expect(p.get()).toMatchObject({ segment: 'pitch', by: 'person' });
    // The cut-off reply's stage change is refused until the person's move reaches the host.
    expect(p.move({ kind: 'show', item: text }, 'host')).toBeNull();
    await ch.nextTurn();
    expect(p.move({ kind: 'show', item: text }, 'host')).not.toBeNull();
  });

  it('a slide move updates the position and goes out as a stage event', async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined);
    const p = new MeetingPosition();
    ch.follow(p);
    ch.setPlan(plan);
    ch.go({ how: 'jump', to: 'pitch' });
    await new Promise((r) => setTimeout(r, 30));
    ch.go({ how: 'slide', slide: { n: 3, total: 6 } });
    expect(p.get().slide).toEqual({ n: 3, total: 6 });
    const last = events.filter((e) => e.type === 'stage').at(-1);
    expect(last).toMatchObject({
      type: 'stage',
      segment: 'pitch',
      gen: p.get().gen,
      slide: { n: 3, total: 6 },
    });
    expect((last as { url?: string }).url).toMatch(/pitch\.slides\.md$/);
  });

  it('a page followed inside the work moves the position without cutting Claude off', () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined);
    const p = new MeetingPosition();
    ch.follow(p);
    p.move({ kind: 'show', item: site }, 'host');
    ch.presence('speaking');
    ch.showingPage('menu.html');
    expect(p.get().page).toBe('menu.html');
    expect(events.filter((e) => e.type === 'note')).toEqual([]);
  });

  it('takes a typed message once, even when it is retried', async () => {
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, undefined);
    ch.userTurn('Make it green', undefined, 'r1');
    ch.userTurn('Make it green', undefined, 'r1');
    const echoes = events.filter((e) => e.type === 'you');
    // Echoed both times (so the window can mark it sent), taken once.
    expect(echoes).toEqual([
      { type: 'you', text: 'Make it green', id: 'r1' },
      { type: 'you', text: 'Make it green', id: 'r1' },
    ]);
    expect((await ch.nextTurn())?.text).toBe('Make it green');
    ch.userTurn('Something else', undefined, 'r2');
    expect((await ch.nextTurn())?.text).toBe('Something else');
  });

  it('refuses a typed message after the meeting ended, so the window can say so', () => {
    const ch = new AppChannel(() => undefined, preview, undefined);
    ch.leave();
    expect(() => ch.userTurn('Hello?', undefined, 'r3')).toThrow(/ended/);
  });
});
