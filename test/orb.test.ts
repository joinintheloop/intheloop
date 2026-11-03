import { describe, expect, it } from 'vitest';
import type { UiEvent } from '../src/app/shared/ipc.js';
import {
  hasStageClient,
  ORB_MIN_STAGE,
  type OrbInput,
  orbView,
  pageMessage,
} from '../src/app/shared/orb.js';
import {
  beatAfterStage,
  beatFromSpoken,
  orbPosition,
  startsSpeaking,
} from '../src/app/shared/orb-feed.js';
import {
  arcLift,
  asideSpot,
  celebrateFrames,
  frameTransform,
  helloFrames,
  homeSpot,
  hopFrames,
  leanToward,
  logoF,
  loopPath,
  ORB_MOTION,
  orbitFrames,
  orbSize,
  perchSpot,
  perim,
  spring,
  springSettle,
  toKeyframes,
  travelDuration,
  travelFrames,
} from '../src/app/shared/orb-motion.js';
import { ConfigSchema } from '../src/core/config.js';
import { turnNote } from '../src/core/meeting/navigate.js';
import { inputsKey, loadPrepared, PREPARED_FILE } from '../src/core/meeting/prepare.js';
import { checkBeats, checkDraft, type PlanDraft } from '../src/core/meeting/presenter.js';
import { ResponseVoice, speechSentences } from '../src/core/meeting/speech-stream.js';
import type { MeetingScript, StageItem } from '../src/core/meeting/stage.js';
import type { LivePreview } from '../src/core/preview/live.js';
import { commit, head } from '../src/core/project/git.js';
import { createProject } from '../src/core/project/scaffold.js';
import { anchorInventory, anchorsIn, pageKey } from '../src/core/work/anchors.js';
import { listWork } from '../src/core/work/list.js';
import { renderWork } from '../src/core/work/render.js';
import { AppChannel } from '../src/service/app-channel.js';
import { tmp } from './helpers.js';

describe('the orb on the border (#38)', () => {
  it('rests the dot at the logo spot: the middle of the upper-right corner', () => {
    const [x, y] = perim(0, 0, 200, 100, 20, logoF(200, 100, 20));
    // Centre of the corner arc (180, 20), 45° up and right, radius 20.
    expect(x).toBeCloseTo(180 + 20 * Math.SQRT1_2, 5);
    expect(y).toBeCloseTo(20 - 20 * Math.SQRT1_2, 5);
    // Square corners: the corner itself.
    expect(perim(10, 10, 50, 30, 0, logoF(50, 30, 0))).toEqual([60, 10]);
  });

  it('draws the loop out of the dot and goes once round it', () => {
    const p = loopPath(0, 0, 200, 100, 20);
    expect(p.d.startsWith(`M${Math.round((180 + 20 * Math.SQRT1_2) * 100) / 100} `)).toBe(true);
    expect(p.length).toBeCloseTo(2 * 160 + 2 * 60 + 2 * Math.PI * 20, 5);
    const frames = orbitFrames(0, 0, 200, 100, 20, 48);
    expect(frames).toHaveLength(49);
    expect(frames[0]![0]).toBeCloseTo(frames[48]![0], 5);
    expect(frames[0]![1]).toBeCloseTo(frames[48]![1], 5);
    // Every frame is on the border: inside the box, touching an edge or a corner arc.
    for (const [fx, fy] of frames) {
      expect(fx).toBeGreaterThanOrEqual(-0.01);
      expect(fx).toBeLessThanOrEqual(200.01);
      expect(fy).toBeGreaterThanOrEqual(-0.01);
      expect(fy).toBeLessThanOrEqual(100.01);
    }
  });
});

describe('the orb’s motion (#38)', () => {
  it('has one spring that overshoots once, a little, and settles inside a hop', () => {
    let peak = 0;
    let peakAt = 0;
    for (let t = 0; t <= 2; t += 0.002) {
      if (spring(t) > peak) {
        peak = spring(t);
        peakAt = t;
      }
    }
    // About 10% past rest, once: playful, not wobbly.
    expect(peak).toBeGreaterThan(1.04);
    expect(peak).toBeLessThan(1.14);
    // After that one overshoot, nothing you'd see: within 1.5% of rest.
    for (let t = peakAt + 0.15; t <= 2; t += 0.002)
      expect(Math.abs(spring(t) - 1)).toBeLessThan(0.015);
    expect(springSettle()).toBeLessThan(0.6);
    expect(spring(0)).toBe(0);
  });

  it('travels on an arc: crouch, rise above both ends, squash on landing, overshoot, rest', () => {
    const a = { x: 100, y: 300 };
    const b = { x: 500, y: 300 };
    const { duration, frames } = travelFrames(a, b, 0.8, 0.12);
    expect(duration).toBeGreaterThanOrEqual(ORB_MOTION.travelMin);
    expect(duration).toBeLessThanOrEqual(ORB_MOTION.travelMax);
    expect(frames[0]).toMatchObject({ offset: 0, x: 100, y: 300, size: 0.8 });
    expect(frames.at(-1)).toMatchObject({
      offset: 1,
      x: 500,
      y: 300,
      along: 1,
      across: 1,
      size: 0.12,
    });
    // Offsets only go forward.
    for (let i = 1; i < frames.length; i++)
      expect(frames[i]!.offset).toBeGreaterThan(frames[i - 1]!.offset);
    // Anticipation: it crouches and leans back, away from where it's going.
    expect(frames[1]!.along).toBeLessThan(1);
    expect(frames[1]!.x).toBeLessThan(a.x);
    // The arc rises above both ends (smaller y is higher), by a hop's height, not a throw.
    const top = Math.min(...frames.map((f) => f.y));
    expect(top).toBeLessThan(300 - 14);
    expect(top).toBeGreaterThan(300 - 91);
    // Stretched mid-flight, squashed on touch-down, and it keeps its area throughout.
    expect(Math.max(...frames.map((f) => f.along))).toBeGreaterThan(1.1);
    expect(frames.some((f) => f.along < 0.9 && f.offset > 0.6)).toBe(true);
    for (const f of frames) expect(f.along * f.across).toBeCloseTo(1, 1);
    // The spring carries it a little past b before it settles.
    expect(Math.max(...frames.map((f) => f.x))).toBeGreaterThan(b.x);
  });

  it('scales trips with distance, within one hop’s span', () => {
    expect(travelDuration(0)).toBe(ORB_MOTION.travelMin);
    expect(travelDuration(5000)).toBe(ORB_MOTION.travelMax);
    expect(travelDuration(400)).toBeGreaterThan(travelDuration(100));
    expect(arcLift(10)).toBe(14);
    expect(arcLift(10_000)).toBe(90);
  });

  it('hops in place and comes back exactly where it was', () => {
    const at = { x: 40, y: 50 };
    const hop = hopFrames(at, 12);
    expect(hop[0]).toMatchObject({ x: 40, y: 50, along: 1 });
    expect(hop.at(-1)).toMatchObject({ x: 40, y: 50, along: 1, across: 1 });
    expect(Math.min(...hop.map((f) => f.y))).toBe(38);
    // Celebration is the same hop, a little higher.
    expect(Math.min(...celebrateFrames(at).map((f) => f.y))).toBeLessThan(38);
    // The hello pops in from nothing and ends at full size, opaque.
    const hello = helloFrames(at, 0.8);
    expect(hello[0]).toMatchObject({ size: 0, opacity: 0 });
    expect(hello.at(-1)).toMatchObject({ x: 40, y: 50, size: 0.8, opacity: 1 });
    expect(Math.max(...hello.map((f) => f.size))).toBeGreaterThan(0.8);
  });

  it('only animates transforms and opacity', () => {
    const kf = toKeyframes(travelFrames({ x: 0, y: 0 }, { x: 300, y: 100 }).frames);
    for (const k of kf)
      for (const prop of Object.keys(k)) expect(['offset', 'transform', 'opacity']).toContain(prop);
    expect(frameTransform({ offset: 0, x: 1, y: 2, along: 1, across: 1, angle: 0, size: 1 })).toBe(
      'translate(1px,2px) scale(1)',
    );
  });

  it('sits at a confident size, at home beside the work, aside when you talk, beside a choice', () => {
    expect(orbSize(400)).toBe(56);
    expect(orbSize(2000)).toBe(88);
    const stage = { x: 0, y: 0, w: 1200, h: 700 };
    const home = homeSpot(stage, 80);
    expect(home.x).toBeGreaterThan(1000);
    expect(home.y).toBeGreaterThan(150);
    expect(home.y).toBeLessThan(350);
    expect(asideSpot(stage, 60).y).toBeGreaterThan(home.y);
    // Beside a card, never on it, and inside the stage.
    const card = { x: 400, y: 200, w: 400, h: 200 };
    const perch = perchSpot(card, stage, 60);
    const inside =
      perch.x > card.x &&
      perch.x < card.x + card.w &&
      perch.y > card.y &&
      perch.y < card.y + card.h;
    expect(inside).toBe(false);
    const edge = perchSpot({ x: 900, y: 10, w: 300, h: 100 }, stage, 60);
    expect(edge.x).toBeLessThanOrEqual(1200 - 30);
    expect(edge.y).toBeGreaterThanOrEqual(30);
    // A glance is a few pixels, never a move.
    const lean = leanToward({ x: 0, y: 0 }, { x: 300, y: 400 });
    expect(Math.hypot(lean.dx, lean.dy)).toBeCloseTo(6, 1);
  });
});

describe('when the orb shows, and what it does', () => {
  const at = (over: Partial<OrbInput> = {}): OrbInput => ({
    style: 'orb',
    reducedMotion: false,
    stageWidth: 1000,
    stageKind: 'page',
    asking: false,
    presence: 'speaking',
    voice: true,
    youTalking: false,
    beat: { at: 'price', key: 'k1', ms: 2400 },
    ...over,
  });

  it('is the default way Claude presents, unless the tile is chosen or the stage is small', () => {
    expect(ConfigSchema.parse({}).meeting.presenter).toBe('orb');
    expect(ConfigSchema.parse({ meeting: { presenter: 'classic' } }).meeting.presenter).toBe(
      'classic',
    );
    expect(orbView(at({ style: 'classic' }))).toEqual({ show: 'tile' });
    expect(orbView(at({ stageWidth: ORB_MIN_STAGE - 1 }))).toEqual({ show: 'tile' });
    expect(orbView(at()).show).toBe('orb');
    // Everywhere on the stage now: before/afters, the overview, boards and an empty stage too.
    for (const stageKind of ['before_after', 'changes', 'board', 'none'] as const)
      expect(orbView(at({ stageKind })).show).toBe('orb');
  });

  it('points at the beat and rides it with its audio', () => {
    expect(orbView(at())).toEqual({
      show: 'orb',
      scene: {
        doing: 'speak',
        voice: true,
        reduced: false,
        aim: { key: 'k1', at: 'price' },
        say: { key: 'k1', ms: 2400 },
      },
    });
    expect(pageMessage(orbView(at()))).toEqual({ on: true, aim: { key: 'k1', at: 'price' } });
    // After the speech: it holds what it pointed at, still and silent.
    const held = orbView(at({ presence: 'listening' }));
    expect(held).toMatchObject({ scene: { doing: 'speak', voice: false, aim: { at: 'price' } } });
  });

  it('thinks, steps aside when you talk or type, and rests at home for improvised words', () => {
    expect(orbView(at({ presence: 'thinking', beat: null }))).toMatchObject({
      scene: { doing: 'think' },
    });
    const listen = orbView(at({ youTalking: true }));
    expect(listen).toMatchObject({ scene: { doing: 'listen' } });
    expect(pageMessage(listen)).toEqual({ on: false });
    const blob = orbView(at({ beat: null }));
    expect(blob.show === 'orb' && blob.scene.aim).toBeFalsy();
    // Claude's highlight is drawn by the orb when nothing else is pointed at.
    expect(orbView(at({ beat: null, highlight: 'h1' }))).toMatchObject({
      scene: { aim: { key: 'highlight:h1', selector: 'h1' } },
    });
  });

  it('points at a side of a before/after, and perches on a decision card', () => {
    expect(orbView(at({ stageKind: 'before_after', beat: null }))).toMatchObject({
      scene: { local: 'after' },
    });
    expect(
      orbView(at({ stageKind: 'before_after', beat: { key: 'b', at: 'before' } })),
    ).toMatchObject({ scene: { local: 'before' } });
    expect(orbView(at({ asking: true }))).toMatchObject({ scene: { local: 'decision' } });
    expect(pageMessage(orbView(at({ asking: true })))).toEqual({ on: false });
  });

  it('passes the hop and the celebration through, and fades under reduced motion', () => {
    expect(orbView(at({ hop: 3, celebrate: 1 }))).toMatchObject({
      scene: { hop: 3, celebrate: 1 },
    });
    expect(orbView(at({ reducedMotion: true }))).toMatchObject({
      show: 'orb',
      scene: { reduced: true, aim: { at: 'price' } },
    });
  });

  it('measures only where the stage client runs, not on an image or PDF', () => {
    expect(hasStageClient('http://127.0.0.1:5/')).toBe(true);
    expect(hasStageClient('http://127.0.0.1:5/index.html')).toBe(true);
    expect(hasStageClient('http://127.0.0.1:5/pitch.slides.md#3')).toBe(true);
    expect(hasStageClient('http://127.0.0.1:5/budget.csv')).toBe(true);
    expect(hasStageClient('http://127.0.0.1:5/logo.png')).toBe(false);
    expect(hasStageClient('http://127.0.0.1:5/menu.pdf')).toBe(false);
    expect(hasStageClient(undefined)).toBe(false);
  });

  it('in chat mode lands the move when the message posts, with no ride', () => {
    const v = orbView(at({ voice: false, presence: 'thinking' }));
    expect(v).toMatchObject({ scene: { doing: 'speak', aim: { at: 'price' } } });
    expect(v.show === 'orb' && v.scene.say).toBeUndefined();
  });
});

describe('the orb’s one window onto the meeting', () => {
  const site = (url: string, selector?: string) => ({
    stage: {
      item: { kind: 'site', page: 'index.html', ...(selector && { selector }) } as StageItem,
      url,
    },
    asking: false,
    after: false,
  });

  it('says what kind of thing is on stage', () => {
    expect(orbPosition(site('http://127.0.0.1:5/index.html'))).toMatchObject({ stageKind: 'page' });
    expect(orbPosition(site('http://127.0.0.1:5/logo.png'))).toMatchObject({ stageKind: 'board' });
    expect(orbPosition(site('http://127.0.0.1:5/', '#price'))).toMatchObject({
      highlight: '#price',
    });
    expect(
      orbPosition({
        stage: { item: { kind: 'before_after', before: 'a', after: 'b' } as StageItem },
        asking: true,
        after: false,
      }),
    ).toEqual({ stageKind: 'before_after', asking: true });
    expect(orbPosition({ stage: null, asking: false, after: false })).toMatchObject({
      stageKind: 'none',
    });
    expect(
      orbPosition({ ...site('http://127.0.0.1:5/'), asking: true, after: true }),
    ).toMatchObject({ stageKind: 'none', asking: false });
  });

  it('drops a beat from the old stage when the meeting moves, keeps the arriving one', () => {
    const beat = { key: 's2/b1/4', segment: 's2', at: 'menu' };
    expect(beatAfterStage(beat, { segment: 's2' })).toBe(beat);
    expect(beatAfterStage(beat, { segment: 's3' })).toBeNull();
    expect(beatAfterStage(beat, {})).toBeNull();
    expect(beatAfterStage(null, { segment: 's2' })).toBeNull();
  });

  it('turns spoken sentences into beats, and hops when Claude starts to speak', () => {
    expect(beatFromSpoken({}, 1)).toBeNull();
    expect(
      beatFromSpoken({ beat: { segment: 's1', id: 'b2', at: 'name', move: 'line' }, ms: 900 }, 7),
    ).toEqual({
      key: 's1/b2/7',
      spot: 's1/b2',
      segment: 's1',
      at: 'name',
      move: 'line',
      ms: 900,
    });
    // The beat's second sentence points at the same spot (the orb holds), but rides again.
    const one = orbView({
      ...{
        style: 'orb' as const,
        reducedMotion: false,
        stageWidth: 1000,
        stageKind: 'page' as const,
        asking: false,
        presence: 'speaking' as const,
        voice: true,
        youTalking: false,
      },
      beat: beatFromSpoken({ beat: { segment: 's1', id: 'b2', at: 'name' } }, 7),
    });
    const two = orbView({
      ...{
        style: 'orb' as const,
        reducedMotion: false,
        stageWidth: 1000,
        stageKind: 'page' as const,
        asking: false,
        presence: 'speaking' as const,
        voice: true,
        youTalking: false,
      },
      beat: beatFromSpoken({ beat: { segment: 's1', id: 'b2', at: 'name' } }, 8),
    });
    expect(one.show === 'orb' && one.scene.aim?.key).toBe('s1/b2');
    expect(two.show === 'orb' && two.scene.aim?.key).toBe('s1/b2');
    expect(
      one.show === 'orb' && two.show === 'orb' && one.scene.say?.key !== two.scene.say?.key,
    ).toBe(true);
    expect(startsSpeaking({ beat: { first: true } }, 10)).toBe(true);
    expect(startsSpeaking({}, 300)).toBe(false);
    expect(startsSpeaking({}, 4000)).toBe(true);
  });
});

describe('anchors in the built work', () => {
  it('finds data-anchor on pages and {@name} per slide, and renders the markers away', () => {
    expect(
      anchorsIn('index.html', '<h1 data-anchor="name">Crumb</h1><a data-anchor="order">'),
    ).toEqual({ 'index.html': ['name', 'order'] });
    const deck =
      '# Pitch {@title}\n\n---\n\n## Costs {@costs}\n\n- Total $1,500 {@total}\n\nNote: say it {@nope}';
    expect(anchorsIn('pitch.slides.md', deck)).toEqual({
      'pitch.slides.md#1': ['title'],
      'pitch.slides.md#2': ['costs', 'total'],
    });
    const html = renderWork('pitch.slides.md', deck);
    expect(html).toContain('data-anchor="costs"');
    expect(html).toMatch(/<li id="s2-\d+" data-anchor="total">Total \$1,500<\/li>/);
    expect(html).not.toContain('{@');
    expect(html).toContain('<title>Pitch</title>');
  });

  it('names the stage’s page the way the inventory does', () => {
    expect(pageKey()).toBe('index.html');
    expect(pageKey('/menu.html')).toBe('menu.html');
    expect(pageKey('pitch.slides.md')).toBe('pitch.slides.md#1');
    expect(pageKey('pitch.slides.md#3')).toBe('pitch.slides.md#3');
  });

  it('reads a project’s site folder', async () => {
    const store = await createProject('anchors', tmp());
    store.write('site/index.html', '<p data-anchor="hours">Open</p>');
    store.write('site/deck.slides.md', '# A {@a}\n\n---\n\n## B {@b}');
    expect(anchorInventory(store.path('site'))).toEqual({
      'deck.slides.md#1': ['a'],
      'deck.slides.md#2': ['b'],
      'index.html': ['hours'],
    });
    // The markers aren't part of the deck's title on the Work shelf either.
    expect(listWork(store.path('site')).find((w) => w.path === 'deck.slides.md')?.title).toBe('A');
  });
});

describe('beats in the meeting plan', () => {
  const site = (page?: string): StageItem => ({ kind: 'site', ...(page && { page }) });
  const anchors = { 'index.html': ['name', 'order'], 'pitch.slides.md#2': ['total'] };

  it('accepts beats that end sentences and point at anchors on the segment’s page', () => {
    const d = {
      id: 'tour',
      beats: [
        { id: 'a', say: 'The name is bigger.', at: 'name' },
        { id: 'b', say: 'And one button. Order for pickup.', at: 'order', move: 'loop' as const },
      ],
    };
    expect(checkBeats(d, site(), anchors)).toEqual([]);
    expect(
      checkBeats(
        { id: 'deck', beats: [{ id: 't', say: 'Fifteen hundred.', at: 'total' }] },
        site('pitch.slides.md#2'),
        anchors,
      ),
    ).toEqual([]);
  });

  it('hands back what is wrong, so the planner fixes it', () => {
    const errs = checkBeats(
      {
        id: 'tour',
        script: 'Also words.',
        beats: [
          { id: 'a', say: 'The name', at: 'name' },
          { id: 'a', say: 'Look here.', at: 'menu' },
          { id: 'c', say: 'Around this.', move: 'loop' },
          { id: 'd', say: 'Nothing.', at: 'name', move: 'blob' },
        ],
      },
      site(),
      anchors,
    ).join('\n');
    expect(errs).toMatch(/not both/);
    expect(errs).toMatch(/beat a: end the beat/);
    expect(errs).toMatch(/each beat needs its own id/);
    expect(errs).toMatch(/no anchor "menu" on index.html. Anchors there: name, order/);
    expect(errs).toMatch(/`loop` points at something, so give `at`/);
    expect(errs).toMatch(/`blob` points at nothing/);
    // Anchors only exist on pages and decks; a slide on another page doesn't count.
    expect(
      checkBeats(
        { id: 'x', beats: [{ id: 'a', say: 'Hi.', at: 'name' }] },
        { kind: 'slide', title: 'T', bullets: [] },
        anchors,
      ).join(),
    ).toMatch(/only a page or deck/);
    expect(
      checkBeats(
        { id: 'x', beats: [{ id: 'a', say: 'Hi.', at: 'total' }] },
        site('pitch.slides.md'),
        anchors,
      ).join(),
    ).toMatch(/no anchor "total" on pitch.slides.md#1/);
    expect(checkBeats({ id: 'x' }, site(), anchors).join()).toMatch(/give `script`/);
  });

  it('turns beats into the segment’s words', () => {
    const base: MeetingScript = {
      meetingId: 'm',
      kind: 'regular',
      prepStatus: 'ready',
      author: 'code',
      segments: [
        { id: 'opening', title: 'Opening', say: 'x', stage: { kind: 'agenda', items: ['a'] } },
        { id: 'next', title: 'Next', say: 'x', stage: { kind: 'slide', title: 'N', bullets: [] } },
      ],
    };
    const draft: PlanDraft = {
      story: 'Show the page, then next steps.',
      segments: [
        {
          id: 'opening',
          section: 'Open',
          title: 'Opening',
          use: 'opening',
          script: 'Two things changed today.',
        },
        {
          id: 'page',
          section: 'What changed',
          title: 'The page',
          stage: site(),
          beats: [
            { id: 'name', say: 'The name is twice the size.', at: 'name' },
            { id: 'order', say: 'And there is one button to press.', at: 'order' },
          ],
        },
      ],
    };
    const r = checkDraft(base, draft, anchors);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const page = r.script.segments.find((s) => s.id === 'page')!;
    expect(page.script).toBe('The name is twice the size. And there is one button to press.');
    expect(page.beats).toHaveLength(2);
    // The same split everywhere: what the stream says ahead and what's said whole.
    expect(speechSentences(page.script!)).toEqual([
      'The name is twice the size.',
      'And there is one button to press.',
    ]);
    expect(checkDraft(base, draft, {}).ok).toBe(false);
  });

  it('drops a saved plan that does not fit the schema, rather than casting it', async () => {
    const store = await createProject('prepbad', tmp());
    store.upsertMeeting({
      id: 'mtg_a',
      mode: 'live',
      status: 'held',
      agenda: [],
      base_commit: (await head(store.dir))!,
    });
    store.write('site/index.html', '<h1 data-anchor="name">Bigger</h1>');
    await commit(store.dir, 'Bigger name', { 'InLoop-Run': 'run_b' }, ['site']);
    const plan = (segments: unknown) => ({
      head: '',
      planRevision: store.planRevision(),
      inputs: inputsKey(store),
      preparedAt: new Date().toISOString(),
      runId: 'run_p',
      script: { meetingId: 'm', kind: 'regular', prepStatus: 'ready', author: 'model', segments },
    });
    const good = [
      {
        id: 'opening',
        title: 'O',
        say: 'x',
        stage: { kind: 'site' },
        beats: [{ id: 'a', say: 'Hi.', at: 'name' }],
      },
    ];
    const write = async (segments: unknown) =>
      store.write(
        PREPARED_FILE,
        JSON.stringify({ ...plan(segments), head: await head(store.dir) }),
      );
    await write(good);
    expect((await loadPrepared(store))?.script.segments[0]?.beats?.[0]?.at).toBe('name');
    await write([{ ...good[0], beats: [{ id: 'a', say: 'Hi.', move: 'spin' }] }]);
    expect(await loadPrepared(store)).toBeUndefined();
    await write([{ id: 'opening', title: 'O', say: 'x' }]);
    expect(await loadPrepared(store)).toBeUndefined();
  });
});

describe('the orb presenting a prepared segment', () => {
  const preview = {
    start: async () => 'http://x',
    url: (p = 'index.html') => `http://x/${p}`,
  } as unknown as LivePreview;
  const beats = [
    { id: 'name', say: 'The name is bigger. You asked for it.', at: 'name' },
    { id: 'order', say: 'One button now.', at: 'order', move: 'loop' as const },
  ];
  const plan = [
    { id: 'opening', title: 'Opening', stage: { kind: 'site' } as StageItem },
    { id: 'page', title: 'The page', stage: { kind: 'site' } as StageItem, beats },
  ];
  const tts = (log: string[], ms?: number) => ({
    speak: async (t: string, _s?: AbortSignal, o?: { onStart?: (i?: { ms?: number }) => void }) => {
      o?.onStart?.(ms ? { ms } : undefined);
      log.push(t);
      await new Promise((r) => setTimeout(r, 5));
    },
  });

  it('says the beats word for word, each sentence tagged with its beat and audio length', async () => {
    const events: UiEvent[] = [];
    const said: string[] = [];
    const ch = new AppChannel(
      (e) => events.push(e),
      preview,
      tts(said, 1800),
      undefined,
      true,
      'orb',
    );
    await ch.sayBeats('page', beats);
    expect(said).toEqual(['The name is bigger.', 'You asked for it.', 'One button now.']);
    const spoken = events.filter((e) => e.type === 'spoken');
    expect(spoken.map((e) => e.type === 'spoken' && [e.beat?.id, e.beat?.first, e.ms])).toEqual([
      ['name', true, 1800],
      ['name', false, 1800],
      ['order', true, 1800],
    ]);
    expect(events).toContainEqual({ type: 'host', text: beats.map((b) => b.say).join(' ') });
  });

  it('says a section’s beats when Next puts it up, and tells the host; the tile mode leaves it to the host', async () => {
    const events: UiEvent[] = [];
    const said: string[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, tts(said), undefined, true, 'orb');
    ch.setPlan(plan);
    ch.go({ how: 'next', to: 'page' });
    const turn = await ch.nextTurn();
    expect(said).toEqual(['The name is bigger.', 'You asked for it.', 'One button now.']);
    expect(turn?.go?.said).toBe(beats.map((b) => b.say).join(' '));
    expect(turnNote(turn!)).toMatch(/saying the section's prepared words for you/);

    const classic: string[] = [];
    const ch2 = new AppChannel(() => undefined, preview, tts(classic), undefined, true, 'classic');
    ch2.setPlan(plan);
    ch2.go({ how: 'next', to: 'page' });
    const t2 = await ch2.nextTurn();
    expect(classic).toEqual([]);
    expect(t2?.go?.said).toBeUndefined();
  });

  it('drops what is left of a section when the person moves on, and late starts never show', async () => {
    const events: UiEvent[] = [];
    const said: string[] = [];
    const slow = {
      speak: async (t: string, signal?: AbortSignal, o?: { onStart?: () => void }) => {
        o?.onStart?.();
        said.push(t);
        await new Promise<void>((r) => {
          const timer = setTimeout(r, 40);
          signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            r();
          });
        });
      },
    };
    const ch = new AppChannel((e) => events.push(e), preview, slow, undefined, true, 'orb');
    ch.setPlan(plan);
    void ch.sayBeats('page', beats);
    await new Promise((r) => setTimeout(r, 10));
    ch.go({ how: 'back', to: 'opening' });
    await ch.nextTurn();
    expect(said).toEqual(['The name is bigger.']);
    expect(events.filter((e) => e.type === 'spoken')).toHaveLength(1);
  });

  it('does not present a section the host showed after the person stopped it', async () => {
    const said: string[] = [];
    const events: UiEvent[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, tts(said), undefined, true, 'orb');
    ch.hostResponse();
    expect(ch.presentsBeats).toBe(true);
    ch.stopSpeaking();
    expect(ch.presentsBeats).toBe(false);
    await ch.sayBeats('page', beats);
    expect(said).toEqual([]);
    expect(events.some((e) => e.type === 'host')).toBe(false);
    // The next reply presents again.
    ch.hostResponse();
    expect(ch.presentsBeats).toBe(true);
  });

  it('presents a deck slide the plan has a segment for when the person steps to it', async () => {
    const said: string[] = [];
    const sent: UiEvent[] = [];
    const ch = new AppChannel((e) => sent.push(e), preview, tts(said), undefined, true, 'orb');
    const deck = (n: number): StageItem => ({ kind: 'site', page: `pitch.slides.md#${n}` });
    ch.setPlan([
      {
        id: 'costs',
        title: 'Costs',
        stage: deck(2),
        beats: [{ id: 'a', say: 'It costs less.', at: 'total' }],
      },
      {
        id: 'help',
        title: 'Help',
        stage: deck(3),
        beats: [{ id: 'b', say: 'Bring a dessert.', at: 'dessert' }],
      },
    ]);
    await ch.show(deck(2), 'costs');
    ch.go({ how: 'slide', slide: { n: 3, total: 4 } });
    const turn = await ch.nextTurn();
    expect(said).toEqual(['Bring a dessert.']);
    // The window and the host both learn which section that slide is (Codex review).
    expect(sent).toContainEqual({ type: 'segment', segment: 'help' });
    expect(turn?.go?.to).toMatchObject({ id: 'help', title: 'Help' });
    expect(turnNote(turn!)).toMatch(
      /saying that slide's prepared words for you: "Bring a dessert\."/,
    );
    // A slide no segment is about: the host talks about it, as before.
    ch.go({ how: 'slide', slide: { n: 4, total: 4 } });
    const t2 = await ch.nextTurn();
    expect(t2?.go?.said).toBeUndefined();
  });

  it("steps another deck's slides without presenting the old deck's sections (preview review)", async () => {
    const said: string[] = [];
    const sent: UiEvent[] = [];
    const ch = new AppChannel((e) => sent.push(e), preview, tts(said), undefined, true, 'orb');
    ch.setPlan([
      {
        id: 'a1',
        title: 'Deck A',
        stage: { kind: 'site', page: 'a.slides.md#1' },
        beats: [{ id: 'x', say: 'Deck A begins.' }],
      },
      {
        id: 'a2',
        title: 'Deck A, slide 2',
        stage: { kind: 'site', page: 'a.slides.md#2' },
        beats: [{ id: 'y', say: 'Deck A goes on.' }],
      },
    ]);
    await ch.show({ kind: 'site', page: 'a.slides.md#1' }, 'a1');
    // The person opens deck B from the Work menu: the segment stays a1, the page is B's.
    ch.showingPage('b.slides.md');
    ch.go({ how: 'slide', slide: { n: 2, total: 3 } });
    await ch.nextTurn();
    expect(said).toEqual([]);
    expect(sent.some((e) => e.type === 'segment')).toBe(false);
  });

  it('with the voice off shows the words and lands the first move at once', async () => {
    const events: UiEvent[] = [];
    const said: string[] = [];
    const ch = new AppChannel((e) => events.push(e), preview, tts(said), undefined, false, 'orb');
    await ch.sayBeats('page', beats);
    expect(said).toEqual([]);
    expect(events.find((e) => e.type === 'spoken')).toMatchObject({
      beat: { id: 'name', at: 'name', first: true },
    });
  });

  it('only takes a response’s first words for the app once', () => {
    const v = new ResponseVoice(() => undefined);
    v.start();
    expect(v.claim()).toBe(true);
    expect(v.claim()).toBe(false);
    expect(v.sayIfSilent('Words.')).toBe(false);
  });
});
