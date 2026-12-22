import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Ask, SampleAction, UiEvent } from '../src/app/shared/ipc.js';
import { nextTimes } from '../src/core/meeting/sample.js';
import {
  AFTER_PICK,
  BOOKED,
  LEFT_OPEN,
  NO_ANSWER,
  NO_ANSWER_CHOICE,
  NO_ANSWER_CONFIRM,
  partFor,
  SAMPLE_PAGES,
  SAMPLE_PARTS,
  type SamplePick,
  sampleSegments,
} from '../src/core/meeting/sample-script.js';
import { MeetingScriptSchema } from '../src/core/meeting/stage.js';
import type { TextToSpeech } from '../src/core/voice/providers.js';
import { PhoneHub } from '../src/phone/hub.js';
import { CommandLedger } from '../src/phone/ledger.js';
import {
  PacedVoice,
  parseSampleAction,
  SAMPLE_DIR,
  SampleMeeting,
} from '../src/service/sample-meeting.js';
import { InLoopService } from '../src/service/service.js';
import { tmp } from './helpers.js';

const TUESDAY = new Date('2026-11-03T09:00:00');
const page = (name: string) => readFileSync(join(SAMPLE_DIR, 'site', name), 'utf8');
const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));

const open: SampleMeeting[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.end(true);
  vi.unstubAllEnvs();
});

/** The sample as the window plays it: its own events unwrapped, and what was said aloud. */
async function play(
  o: { presenter?: 'orb' | 'classic'; speak?: boolean; tts?: TextToSpeech } = {},
) {
  const raw: UiEvent[] = [];
  const spoken: string[] = [];
  const sample = new SampleMeeting({
    emit: (e) => raw.push(e),
    tts: o.tts ?? {
      speak: async (t, _s, opts) => {
        spoken.push(t);
        opts?.onStart?.();
      },
    },
    speak: o.speak ?? true,
    presenter: o.presenter ?? 'orb',
    now: () => TUESDAY,
  });
  open.push(sample);
  await sample.start();
  await tick();
  const events = () => raw.flatMap((e) => (e.type === 'sample' && 'event' in e ? [e.event] : []));
  const of = <T extends UiEvent['type']>(type: T) =>
    events().filter((e): e is Extract<UiEvent, { type: T }> => e.type === type);
  return {
    sample,
    raw,
    spoken,
    of,
    said: () => of('host').map((e) => e.text),
    stage: () => of('stage').at(-1),
    ask: (): Ask => of('ask').at(-1)!.ask,
    ended: () =>
      raw.flatMap((e) => (e.type === 'sample' && 'ended' in e ? [e.ended.finished] : [])),
    act: async (a: SampleAction) => {
      await sample.act(a);
      await tick();
    },
    async next(...to: string[]) {
      for (const id of to) await this.act({ do: 'go', go: { how: 'next', to: id } });
    },
    async pick(optionId: string) {
      await this.act({
        do: 'answer',
        answer: { id: this.ask().id, kind: 'choice', optionId },
      });
    },
    async confirm(yes: boolean) {
      await this.act({ do: 'answer', answer: { id: this.ask().id, kind: 'confirm', yes } });
    },
    async point(selector: string) {
      await this.act({
        do: 'point',
        at: JSON.stringify({ pinned: true, page: 'index.html', selector }),
      });
    },
  };
}

describe('the sample’s script', () => {
  const picks: (SamplePick | undefined)[] = [undefined, 'A', 'B'];

  it('is a meeting script like any other, whatever they pick', () => {
    for (const pick of picks) {
      const segments = sampleSegments({ pick, pointedAt: 'the picture', day: 'Thursday' });
      const script = { meetingId: 'sample', kind: 'regular', prepStatus: 'ready', segments };
      expect(MeetingScriptSchema.safeParse(script).error).toBeUndefined();
    }
  });

  it('only points at things that are on its pages', () => {
    for (const pick of picks)
      for (const s of sampleSegments({ pick, day: 'Thursday' })) {
        if (s.stage.kind !== 'site') continue;
        const html = page(s.stage.page!);
        for (const b of s.beats) if (b.at) expect(html).toContain(`data-anchor="${b.at}"`);
      }
    const all = ['index.html', ...Object.values(SAMPLE_PAGES)].map(page).join('');
    for (const name of Object.keys(SAMPLE_PARTS)) expect(all).toMatch(new RegExp(`"p-${name}\\b`));
  });

  it('opens by saying it’s a sample, made up and scripted', () => {
    expect(sampleSegments({ day: 'Thursday' })[0]!.beats[0]!.say).toMatch(
      /sample.*made up.*script/,
    );
  });

  it('has no em dashes, and says so on the page too that it’s made up', () => {
    const words = JSON.stringify([
      picks.map((pick) => sampleSegments({ pick, day: 'Thursday' })),
      SAMPLE_PARTS,
      AFTER_PICK,
      NO_ANSWER,
      BOOKED,
      LEFT_OPEN,
    ]);
    expect(words).not.toMatch(/—|--/);
    for (const p of ['index.html', ...Object.values(SAMPLE_PAGES)]) {
      expect(page(p)).not.toContain('—');
      expect(page(p)).toContain('Harbor Swim School is made up');
    }
  });

  it('names the innermost part a click was in', () => {
    expect(partFor('div.cards > article.p-float.level > p.can').name).toBe('the Float level');
    expect(partFor('div.p-booking.book-card > div.p-times.times > button').name).toBe(
      'the lesson times',
    );
    expect(partFor('footer > p').name).toBe('the part you pointed at');
    expect(partFor('div.p-constructor').name).toBe('the part you pointed at');
  });

  it('books on a weekday', () => {
    const days = (d: string) => {
      const t = nextTimes(new Date(d));
      return [t.first.getDay(), t.later.getDay(), t.first.getHours()];
    };
    expect(days('2026-11-03T09:00:00')).toEqual([4, 5, 10]);
    expect(days('2026-11-05T09:00:00')).toEqual([1, 2, 10]);
    expect(days('2026-11-04T09:00:00')).toEqual([5, 1, 10]);
  });
});

describe('what ships', () => {
  it('needs nothing from the network', () => {
    const site = join(SAMPLE_DIR, 'site');
    for (const f of readdirSync(site).filter((f) => /\.(html|css|js)$/.test(f)))
      expect(readFileSync(join(site, f), 'utf8')).not.toMatch(/https?:|@import|\bfetch\b/);
    for (const f of ['fonts/Fraunces.woff2', 'fonts/OFL-Fraunces.txt', 'fonts/OFL-Figtree.txt'])
      expect(existsSync(join(site, f))).toBe(true);
    for (const f of ['before', 'after', 'levels'])
      expect(existsSync(join(SAMPLE_DIR, 'shots', `${f}.jpg`))).toBe(true);
  });

  it('is in the packaged app: the package script copies all of examples/', () => {
    const sh = readFileSync(join(SAMPLE_DIR, '../../scripts/package-mac.sh'), 'utf8');
    expect(sh).toMatch(/^cp -R prompts templates examples "\$RES\/service\/"$/m);
  });

  it('is wired in the Mac app’s bridge', () => {
    const swift = readFileSync(join(SAMPLE_DIR, '../../mac/Sources/InLoop/WebShell.swift'), 'utf8');
    for (const m of ['start', 'leave', 'do', 'work']) expect(swift).toContain(`'sample:${m}'`);
  });

  it('says so plainly when the sample is missing from this copy', () => {
    const o = { emit: () => {}, tts: { speak: async () => {} }, speak: true };
    expect(() => new SampleMeeting({ ...o, presenter: 'orb', dir: tmp() })).toThrow(/Download it/);
  });
});

describe('playing the sample', () => {
  it('goes all the way: the work, a point, a pick, the change, the next meeting', async () => {
    const m = await play();
    expect(m.stage()).toMatchObject({ segment: 'overview', item: { kind: 'changes' } });
    expect(Object.keys(m.stage()!.images!)).toEqual(['sample-hero', 'sample-levels']);

    await m.next('hero');
    expect(m.stage()!.images!.before).toMatch(/^data:image\/jpeg/);
    expect(m.stage()!.images!.after).toMatch(/^data:image\/jpeg/);

    await m.next('levels');
    expect(m.stage()!.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/index\.html$/);
    await m.point('article.p-float.level > h3');
    expect(m.said().at(-1)).toMatch(/^Float, the middle one.*Press Next/);

    await m.next('decision');
    expect(m.ask()).toMatchObject({ kind: 'choice', options: [{ id: 'A' }, { id: 'B' }] });
    await m.pick('B');
    expect(m.said()).toContain(AFTER_PICK.B);
    expect(m.stage()).toMatchObject({ segment: 'built', item: { page: 'call.html' } });
    expect(m.sample.work().map((w) => w.path)).toEqual(['index.html', 'call.html']);

    await m.next('wrap');
    expect(m.said().at(-1)).toMatch(/You pointed at the Float level/);
    expect(m.stage()!.item).toMatchObject({ body: expect.stringContaining('ask for a call') });
    expect(m.ask()).toMatchObject({ kind: 'confirm', summary: expect.stringMatching(/Thursday/) });
    await m.confirm(true);
    expect(m.of('booked')).toHaveLength(1);
    expect(m.said().at(-1)).toBe(BOOKED);

    m.sample.end();
    expect(m.ended()).toEqual([true]);
  });

  it('shows the option they picked, and the other one when they change their mind', async () => {
    const m = await play();
    await m.next('decision');
    await m.pick('A');
    expect(m.stage()!.item).toMatchObject({ page: 'pick.html' });
    await m.act({ do: 'go', go: { how: 'back', to: 'decision' } });
    await m.pick('B');
    expect(m.stage()!.item).toMatchObject({ page: 'call.html' });
  });

  it('left for later: says so, shows its own pick, and keeps it open', async () => {
    const m = await play();
    await m.next('decision', 'built');
    expect(m.said().at(-1)).toMatch(/^You left that one open/);
    expect(m.sample.work()).toHaveLength(1);
    await m.next('wrap');
    expect(m.stage()!.item).toMatchObject({ body: expect.stringContaining('Still your call') });
  });

  it('not that day: offers the next, and leaves it open after a second no', async () => {
    const m = await play();
    await m.next('wrap');
    await m.confirm(false);
    expect(m.ask()).toMatchObject({ summary: expect.stringMatching(/Friday/) });
    await m.confirm(false);
    expect(m.said().at(-1)).toBe(LEFT_OPEN);
    expect(m.of('booked')).toHaveLength(0);
  });

  it('never moves on by itself', async () => {
    const m = await play();
    await tick(80);
    expect(m.of('stage')).toHaveLength(1);
  });

  it('starts at a change picked on the overview', async () => {
    const m = await play();
    await m.act({ do: 'say', text: 'Let’s start with: Levels.', target: 'levels' });
    expect(m.stage()).toMatchObject({ segment: 'levels' });
  });

  it('answers typed words it has no script for, without pretending', async () => {
    const m = await play();
    await m.act({ do: 'say', text: 'Can you do this for my bakery?' });
    expect(m.said().at(-1)).toBe(NO_ANSWER[0]);
    await m.act({ do: 'say', text: 'What about Sundays?' });
    expect(m.said().at(-1)).toBe(NO_ANSWER[1]);
    await m.act({ do: 'say', text: 'next' });
    expect(m.stage()).toMatchObject({ segment: 'hero' });
  });

  it('keeps a card up through words that don’t answer it, and takes words that do', async () => {
    const m = await play();
    await m.next('decision');
    await m.act({ do: 'say', text: 'What would you charge?' });
    expect(m.said().at(-1)).toBe(NO_ANSWER_CHOICE);
    await m.act({ do: 'say', text: 'pick a time' });
    expect(m.stage()!.item).toMatchObject({ page: 'pick.html' });
    await m.next('wrap');
    await m.act({ do: 'say', text: 'Who are you?' });
    expect(m.said().at(-1)).toBe(NO_ANSWER_CONFIRM);
    await m.act({ do: 'say', text: 'yes' });
    expect(m.of('booked')).toHaveLength(1);
  });

  it('answers a point once, not while a card is up, and not on a board', async () => {
    const m = await play();
    await m.point('article.p-swim');
    expect(m.said()).toHaveLength(1);
    await m.next('levels');
    const before = m.said().length;
    await m.point('article.p-swim');
    await m.point('article.p-swim');
    expect(m.said()).toHaveLength(before + 1);
    await m.next('decision');
    const asked = m.said().length;
    await m.point('article.p-float');
    expect(m.said()).toHaveLength(asked);
  });

  it('says every section with Claude in its tile too', async () => {
    const m = await play({ presenter: 'classic' });
    expect(m.said()[0]).toMatch(/^Hi, I'm Claude/);
    await m.next('hero');
    expect(m.said().at(-1)).toMatch(/^On the left/);
    await m.next('decision');
    await m.pick('A');
    expect(m.said().at(-1)).toMatch(/^Here it is/);
  });

  it('works with the voice off: everything is shown, nothing is said aloud', async () => {
    const m = await play({ speak: false });
    await m.next('levels', 'decision');
    await m.pick('A');
    expect(m.said().at(-1)).toMatch(/^Here it is/);
    expect(m.spoken).toEqual([]);
  });

  it('never offers to put anything back: there is no history behind it', async () => {
    const m = await play();
    await m.next('hero');
    expect(m.of('put-back-offer')).toEqual([]);
  });
});

describe('leaving', () => {
  const steps: [string, (m: Awaited<ReturnType<typeof play>>) => Promise<void>][] = [
    ['at the start', async () => {}],
    ['with a choice up', (m) => m.next('decision')],
    [
      'while the picked page is on its way',
      async (m) => {
        await m.next('decision');
        void m.sample.act({
          do: 'answer',
          answer: { id: m.ask().id, kind: 'choice', optionId: 'A' },
        });
      },
    ],
  ];
  it.each(steps)('works %s, ends once, and stops everything', async (_name, get) => {
    const m = await play();
    await get(m);
    m.sample.end();
    m.sample.end();
    const n = m.raw.length;
    expect(m.ended()).toEqual([false]);
    await m.act({ do: 'say', text: 'hello?' });
    await tick(30);
    expect(m.raw).toHaveLength(n);
  });

  it('closes the pages it was serving', async () => {
    const m = await play();
    await m.next('levels');
    const url = m.stage()!.url!;
    expect((await fetch(url)).ok).toBe(true);
    m.sample.end();
    await tick(30);
    await expect(fetch(url)).rejects.toThrow();
  });

  it('left before the first page was up: nothing starts', async () => {
    const raw: UiEvent[] = [];
    const s = new SampleMeeting({
      emit: (e) => raw.push(e),
      tts: { speak: async () => {} },
      speak: true,
      presenter: 'orb',
    });
    const starting = s.start();
    s.end();
    await starting;
    await tick();
    expect(raw).toEqual([{ type: 'sample', ended: { finished: false } }]);
  });
});

describe('the voice', () => {
  it('that fails at once leaves each line up long enough to read', async () => {
    const v = new PacedVoice({ speak: () => Promise.reject(new Error('no voice')) }, 20);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let shown = false;
    const t = Date.now();
    await v.speak('five words are said here', undefined, { onStart: () => (shown = true) });
    expect(shown).toBe(true);
    expect(Date.now() - t).toBeGreaterThanOrEqual(90);
    warn.mockRestore();
  });

  it('that never finishes is given up on, and told to stop', async () => {
    vi.useFakeTimers();
    let stopped = false;
    const v = new PacedVoice(
      {
        speak: (_t, signal) =>
          new Promise(() => signal?.addEventListener('abort', () => (stopped = true))),
      },
      300,
      700,
    );
    const done = v.speak('three short words');
    await vi.advanceTimersByTimeAsync(5200);
    await done;
    vi.useRealTimers();
    expect(stopped).toBe(true);
  });

  it('stops the moment it’s cut off', async () => {
    const own = new AbortController();
    const v = new PacedVoice({ speak: () => new Promise(() => undefined) });
    const done = v.speak('a line that goes on for a while', own.signal);
    own.abort();
    await done;
  });
});

describe('in the service', () => {
  const service = (events: UiEvent[]) =>
    new InLoopService({
      emit: (e) => events.push(e),
      tts: () => ({ speak: async () => undefined }),
      allowPromote: false,
    });

  it('writes nothing, isn’t a meeting, and shows nowhere', async () => {
    const home = tmp();
    vi.stubEnv('INLOOP_HOME', home);
    const events: UiEvent[] = [];
    const s = service(events);
    const before = readdirSync(home, { recursive: true }).sort();
    await s.call('sample:start', []);
    await tick();
    await s.call('sample:do', [{ do: 'go', go: { how: 'next', to: 'wrap' } }]);
    await tick();
    expect(s.inMeeting).toBe(false);
    expect(await s.call('projects:list', [])).toEqual([]);
    await s.call('sample:leave', []);
    await tick(30);
    expect(readdirSync(home, { recursive: true }).sort()).toEqual(before);
    expect(new Set(events.map((e) => e.type))).toEqual(new Set(['sample']));
    s.shutdown();
  });

  it('never reaches a phone', async () => {
    const service = {
      call: async () => undefined,
      inMeeting: false,
      liveMeeting: () => undefined,
      summary: () => Promise.reject(new Error('not asked for')),
    };
    const hub = new PhoneHub({ service, ledger: new CommandLedger(join(tmp(), 'ledger.json')) });
    const got: unknown[] = [];
    hub.subscribe((env) => got.push(env));
    hub.publish({ type: 'sample', event: { type: 'host', text: 'Hi' } });
    hub.publish({ type: 'sample', ended: { finished: true } });
    await tick(400);
    expect(got).toEqual([]);
    hub.publish({ type: 'host', text: 'A real line' });
    await tick(400);
    expect(JSON.stringify(got)).toContain('A real line');
    hub.close();
  });

  it('starts over without telling the window the last one ended', async () => {
    vi.stubEnv('INLOOP_HOME', tmp());
    const events: UiEvent[] = [];
    const s = service(events);
    await s.call('sample:start', []);
    await s.call('sample:start', []);
    expect(events.some((e) => e.type === 'sample' && 'ended' in e)).toBe(false);
    s.shutdown();
    expect(events.at(-1)).toEqual({ type: 'sample', ended: { finished: false } });
  });

  it('won’t start over a real meeting', async () => {
    vi.stubEnv('INLOOP_HOME', tmp());
    const events: UiEvent[] = [];
    const s = service(events);
    Object.assign(s, { busy: true });
    await expect(s.call('sample:start', [])).rejects.toThrow(/already running/);
    expect(events).toEqual([]);
    s.shutdown();
  });

  it('gives way to a real meeting', async () => {
    vi.stubEnv('INLOOP_HOME', tmp());
    const events: UiEvent[] = [];
    const s = service(events);
    await s.call('sample:start', []);
    await s.call('meeting:start', ['no-such-loop']).catch(() => undefined);
    expect(events).toContainEqual({ type: 'sample', ended: { finished: false } });
    s.shutdown();
  });

  it('refuses moves it doesn’t know, and ignores them when nothing is playing', async () => {
    for (const bad of [null, {}, { do: 'start' }, { do: 'go', go: { how: 'slide' } }])
      expect(() => parseSampleAction(bad)).toThrow();
    expect(() =>
      parseSampleAction({ do: 'answer', answer: { id: 'x', kind: 'choice', optionId: 'C' } }),
    ).toThrow();
    expect(() => parseSampleAction({ do: 'page', page: '../../etc/passwd?' })).toThrow();
    vi.stubEnv('INLOOP_HOME', tmp());
    const s = service([]);
    await expect(s.call('sample:do', [{ do: 'stop' }])).resolves.toBeUndefined();
    await expect(s.call('sample:work', [])).resolves.toEqual([]);
    s.shutdown();
  });
});
