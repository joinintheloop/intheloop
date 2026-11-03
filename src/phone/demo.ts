import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectSummary, UiEvent } from '../app/shared/ipc.js';
import { ScreenAssembler } from '../core/meeting/screens.js';
import { FIXTURES } from './fixtures.js';
import type { PhoneService, SnapshotSource } from './hub.js';
import {
  type CalendarEntry,
  type HomeSnapshot,
  type InboxItem,
  type LoopSnapshot,
  MoodboardSave,
} from './protocol.js';
import type { StageRenderer } from './stage.js';
import { renderPage } from './stage-render.js';

/**
 * A scripted meeting for trying the companion app without a real one (`inloop phone
 * --demo-meeting`): the events the Mac window would get, on a loop, with no Claude calls. Its
 * stage is a real page (`demo-site/`), so the phone's stage pictures are real too.
 */
export const DEMO_SCRIPT: [number, UiEvent][] = [
  [
    0,
    {
      type: 'stage',
      item: { kind: 'site', page: 'index.html', selector: '.brand', caption: 'The new header' },
      segment: 'change-a',
    },
  ],
  [400, { type: 'presence', presence: 'speaking' }],
  [600, { type: 'spoken', text: 'The bakery name is now the first thing you see.' }],
  [2600, { type: 'spoken', text: 'It scales down cleanly on phones, too.' }],
  [
    4200,
    {
      type: 'host',
      text: 'The bakery name is now the first thing you see. It scales down cleanly on phones, too. Does this feel right?',
    },
  ],
  [4300, { type: 'spoken', text: 'Does this feel right?' }],
  [5600, { type: 'presence', presence: 'listening' }],
  [7000, { type: 'you', text: 'Yes, much better.' }],
  [7200, { type: 'presence', presence: 'thinking' }],
  [
    8200,
    {
      type: 'stage',
      item: {
        kind: 'site',
        page: 'index.html',
        selector: '.preorder',
        caption: 'The preorder button',
      },
      segment: 'change-b',
    },
  ],
  [8400, { type: 'presence', presence: 'speaking' }],
  [8600, { type: 'spoken', text: 'The preorder button is green now, as you asked last time.' }],
  [
    10600,
    {
      type: 'host',
      text: 'The preorder button is green now, as you asked last time. Here it is next to how it was.',
    },
  ],
  [10700, { type: 'spoken', text: 'Here it is next to how it was.' }],
  [
    13400,
    {
      type: 'stage',
      item: {
        kind: 'before_after',
        page: 'index.html',
        before: 'before',
        after: 'after',
        caption: 'The preorder button, before and after',
      },
      segment: 'change-b',
    },
  ],
  [13600, { type: 'spoken', text: 'Grey before, green now, and it says which day.' }],
  [
    15600,
    {
      type: 'host',
      text: 'Grey before, green now, and it says which day. One call for you on the logo.',
    },
  ],
  [16600, { type: 'spoken', text: 'One call for you on the logo.' }],
  [
    18600,
    {
      type: 'ask',
      ask: {
        id: 'ask_demo',
        kind: 'choice',
        question: 'Use your Instagram logo, or keep the drawn emblem?',
        options: [
          { id: 'A', label: 'Use my Instagram logo', detail: '' },
          { id: 'B', label: 'Keep the drawn emblem', detail: '' },
        ],
      },
    },
  ],
];

const DEMO_SITE = join(import.meta.dirname, 'demo-site');

/**
 * The demo's stage pictures, through the same renderer as a real project's: the site is the
 * checked-in bakery page, and "before" is its older copy (no git).
 */
export function demoStageRenderer(site = DEMO_SITE): StageRenderer {
  const mtime = (f: string) => String(statSync(join(site, f)).mtimeMs);
  return {
    async version() {
      return `${mtime('index.html')}-${mtime('before/index.html')}`;
    },
    async render(e) {
      if (e.item.kind === 'site') {
        const page = e.item.page ?? 'index.html';
        const shot = await renderPage({
          siteDir: site,
          page,
          ...(e.item.selector && { selector: e.item.selector }),
          name: 'page',
          mode: 'target',
        });
        return { page, parts: [shot] };
      }
      if (e.item.kind !== 'before_after') return { parts: [] };
      const page = e.item.page ?? 'index.html';
      const [before, after] = await Promise.all([
        renderPage({ siteDir: join(site, 'before'), page, name: 'before', mode: 'top' }),
        renderPage({ siteDir: site, page, name: 'after', mode: 'top' }),
      ]);
      return { page, parts: [before, after] };
    },
  };
}

export async function playDemoMeeting(
  publish: (e: UiEvent) => void,
  rounds = 1000,
  signal?: AbortSignal,
): Promise<void> {
  const wait = (ms: number) =>
    new Promise<void>((ok) => {
      const t = setTimeout(ok, ms);
      signal?.addEventListener('abort', () => {
        clearTimeout(t);
        ok();
      });
    });
  for (let r = 0; r < rounds && !signal?.aborted; r++) {
    let t = 0;
    for (const [at, e] of DEMO_SCRIPT) {
      await wait(at - t);
      if (signal?.aborted) return;
      t = at;
      publish(e);
    }
    await wait(15_000);
    if (signal?.aborted) return;
    publish({ type: 'answered', id: 'ask_demo', text: '' });
  }
}

// ── --demo-home: a whole Mac's worth of loops, with no real project touched ──────────────

const HOUR = 3_600_000;
const FIXTURE_NEXT = Date.UTC(2026, 9, 31, 17); // the fixtures' next meeting

/** Moves every ISO time in the fixtures by `delta`, so the demo's week is this week. */
function shift<T>(v: T, delta: number): T {
  if (typeof v === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v))
    return new Date(Date.parse(v) + delta).toISOString() as T;
  if (Array.isArray(v)) return v.map((x) => shift(x, delta)) as T;
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shift(x, delta)])) as T;
  return v;
}

/**
 * Snapshots for `inloop phone --demo-home`: the fixtures' loops plus a quiet third one, with
 * the next meeting an hour from now. A note or an answer sent from the phone shows up in them.
 */
export class DemoHome implements SnapshotSource, PhoneService {
  private notes: InboxItem[] = [];
  private saves = 0;
  private answered = new Set<string>();
  private meeting?: AbortController;
  private screens = new ScreenAssembler();
  private startedAt?: string;

  constructor(
    private publish: (e: UiEvent) => void,
    private now: () => number = Date.now,
  ) {}

  private get delta(): number {
    return Math.ceil(this.now() / HOUR) * HOUR + HOUR - FIXTURE_NEXT;
  }

  get inMeeting(): boolean {
    return Boolean(this.meeting);
  }

  liveMeeting() {
    return this.meeting && this.startedAt
      ? { project: 'crumb', startedAt: this.startedAt, channel: 'phone' }
      : undefined;
  }

  async home(): Promise<HomeSnapshot> {
    const body = FIXTURES['snapshot-home']!.body as { data: HomeSnapshot };
    const data = shift(body.data, this.delta);
    const at = (h: number) =>
      new Date(Date.parse(data.calendar[0]!.start) + h * HOUR).toISOString();
    const { live: _fixtureLive, ...rest } = data;
    const live = this.liveMeeting();
    return {
      ...rest,
      mac: { ...data.mac, name: 'Demo Mac', at: new Date(this.now()).toISOString() },
      loops: [...data.loops, QUIET_LOOP],
      calendar: (
        [
          ...data.calendar,
          {
            project: 'party',
            title: "Mia's 40th garden party",
            kind: 'meeting',
            start: at(26),
            end: at(26.4),
          },
          {
            project: 'board',
            title: 'Q4 board deck',
            kind: 'held',
            start: at(-26),
            end: at(-25.6),
          },
          {
            project: 'crumb',
            title: 'Crumb and Co website',
            kind: 'meeting',
            start: at(72),
            end: at(72.4),
          },
        ] as CalendarEntry[]
      ).sort((a, b) => a.start.localeCompare(b.start)),
      inbox: [
        ...data.inbox.filter((i) => !(i.kind === 'question' && this.answered.has(i.id))),
        ...this.notes,
      ],
      ...(live && {
        live: { project: live.project, title: 'Crumb and Co website', startedAt: live.startedAt },
      }),
    };
  }

  async loop(project: string): Promise<LoopSnapshot> {
    const body = FIXTURES['snapshot-loop']!.body as { data: LoopSnapshot };
    const crumb = shift(body.data, this.delta);
    const home = await this.home();
    const summary = home.loops.find((l) => l.name === project);
    if (!summary) throw new Error(`no demo loop "${project}"`);
    if (project === 'crumb')
      return {
        ...crumb,
        questions: crumb.questions.filter((q) => !this.answered.has(q.id)),
      };
    return { loop: summary, work: [], meetings: [], questions: [] };
  }

  async summary(name: string) {
    const loop = (await this.home()).loops.find((l) => l.name === name);
    if (!loop) throw new Error(`no demo loop "${name}"`);
    return loop as unknown as ProjectSummary;
  }

  /** The service methods a phone may call, played out with no Claude calls. */
  async call(method: string, args: unknown[]): Promise<unknown> {
    const [a, b] = args;
    switch (method) {
      case 'projects:list':
        return (await this.home()).loops;
      case 'projects:calendar':
        return (await this.home()).calendar;
      case 'work:list':
        return (await this.loop(String(a))).work;
      case 'join:info':
        return {
          project: await this.summary(String(a)),
          meetingId: '',
          status: 'now',
          agenda: [],
          changes: 3,
        };
      case 'work:note': {
        const text = typeof b === 'string' ? b.trim().slice(0, 2000) : '';
        if (!text) throw new Error('Write a note first.');
        const id = `fb_demo${this.notes.length + 1}`;
        this.notes.unshift({
          kind: 'feedback',
          project: String(a),
          id,
          text,
          state: 'queued',
          at: new Date(this.now()).toISOString(),
        });
        this.publish({ type: 'projects-changed' });
        return { id, building: false };
      }
      case 'questions:answer':
        this.answered.add(String(b));
        this.publish({ type: 'projects-changed' });
        return { id: String(b), answered: true };
      case 'meeting:start': {
        if (this.meeting) throw new Error('A meeting is already running.');
        const run = new AbortController();
        this.meeting = run;
        this.startedAt = new Date(this.now()).toISOString();
        this.publish({ type: 'projects-changed' });
        void playDemoMeeting(this.publish, 1, run.signal);
        return null;
      }
      case 'meeting:say':
        this.publish({ type: 'you', text: String(a ?? '').slice(0, 2000) });
        this.publish({ type: 'host', text: 'Got it. I’ll take that into the next build.' });
        return null;
      case 'meeting:screen': {
        // Put together like the real one (ADR-081), and kept nowhere: on stage, then a reply.
        if (!this.meeting) throw new Error("The meeting isn't running.");
        const r = this.screens.add(a);
        const sent = a as { id: string; part: number };
        if (r.complete && r.screen.from === 'live') {
          // A frame from a live share: on stage, and nothing said for it.
          this.publish({
            type: 'stage',
            item: { kind: 'screen', id: r.screen.id, caption: 'Your screen' },
          });
        } else if (r.complete) {
          const s = r.screen;
          this.publish({ type: 'you', text: s.note ?? "Here's my screen.", screen: s.id });
          this.publish({
            type: 'stage',
            item: { kind: 'screen', id: s.id, caption: 'Your screen' },
          });
          this.publish({
            type: 'host',
            text: 'Thanks, I can see your screen. Let’s look at the top of it together.',
          });
          this.publish({
            type: 'stage',
            item: {
              kind: 'screen',
              id: s.id,
              caption: 'Your screen',
              box: { x: 0.05, y: 0.08, w: 0.9, h: 0.2 },
            },
          });
        }
        return { id: sent.id, part: sent.part, complete: r.complete || Boolean(r.repeat) };
      }
      case 'meeting:next':
        this.publish({ type: 'you', text: 'Next, please.' });
        this.publish({ type: 'spoken', text: 'On to the next part.' });
        return { ok: true };
      case 'meeting:go':
        this.publish({ type: 'spoken', text: 'Let’s go there.' });
        return null;
      case 'meeting:answer': {
        const ans = a as { id?: string; optionId?: string } | undefined;
        this.publish({
          type: 'answered',
          id: String(ans?.id ?? ''),
          text: `Decided: ${ans?.optionId ?? ''}`,
        });
        return null;
      }
      case 'meeting:speaking':
        this.publish({ type: 'speaking', on: a === true });
        return null;
      case 'meeting:sharing':
        // A live screen share starting or stopping: the demo's recording has nothing to change.
        return { ok: true };
      case 'meeting:away':
        // The demo's meeting is a recording: leaving the app has nothing to hold (ADR-083).
        return { away: a === true };
      case 'moodboard:save': {
        // Checked like the real one, and kept nowhere: the demo never touches the person's files.
        const r = MoodboardSave.safeParse(a);
        if (!r.success)
          throw new Error(r.error.issues[0]?.message ?? 'That save couldn’t be read.');
        this.saves += 1;
        return { id: `mb_demo${this.saves}`, saved: true };
      }
      case 'meeting:leave':
        this.meeting?.abort();
        this.meeting = undefined;
        this.publish({ type: 'meeting-ended', meetingId: 'mtg_demo', endedIn: 'ended' });
        this.publish({ type: 'projects-changed' });
        return null;
      default:
        throw new Error(`The demo can't do ${method}.`);
    }
  }
}

const QUIET_LOOP = {
  name: 'board',
  title: 'Q4 board deck',
  goal: 'Ten slides for the October board meeting.',
  status: 'idle',
  openTasks: 0,
  doneTasks: 6,
  workCount: 1,
  changes: 0,
};
