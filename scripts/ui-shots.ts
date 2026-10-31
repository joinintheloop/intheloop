/**
 * Screenshots every screen and state of the window, with a fake bridge in place of the service:
 * home (ready, building, empty, loading, a busy week), sheets (connected tools loading and
 * failing), the trace viewer (a stopped build, loading), pre-join, the meeting (presenting, reading, a decision) and
 * the build after it, at two window sizes. Free and fast, for checking layout after UI changes.
 * The real app still needs a look (WebKit, not Chromium; real audio): see mac-smoke.ts.
 *
 *   npm run app:build && npx tsx scripts/ui-shots.ts [out-dir]
 */
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { renderWork } from '../src/core/work/render.js';

const outDir = resolve(process.argv[2] ?? 'scratch/uishots');
const root = resolve('out/renderer');
if (!existsSync(join(root, 'index.html'))) throw new Error('build first: npm run app:build');
mkdirSync(outDir, { recursive: true });

const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
const SITE = `<!doctype html><html><body style="margin:0;font-family:Georgia,serif;background:#f6efe3;color:#3b2a1e">
<div style="background:#3b2a1e;color:#f6efe3;padding:20px;text-align:center;font:14px system-ui">Open Wed–Sun, 7am–2pm · Alberta Street, Portland</div>
<div style="text-align:center;padding-top:60px"><div style="width:110px;height:110px;border:3px solid #3b2a1e;border-radius:50%;margin:0 auto 18px"></div>
<h1 style="font-size:84px;margin:0;font-weight:400">Crumb <em style="color:#a34a24">and</em> Co</h1>
<p style="font-style:italic;font-size:20px">A small sourdough bakery on Alberta Street</p></div></body></html>`;

// The work Claude made, rendered by the app's own renderers, on its own origin like the real
// preview server.
const WORK: Record<string, string> = {
  'index.html': SITE,
  'budget.csv': renderWork(
    'budget.csv',
    'Item,Category,Estimate,Notes\nGrazing platters,Food,420,About $10 a head\nBirthday cake,Food,80,Bakery cake for 40\nWine and beer,Drinks,200,Plus a toast\nSoft and hot drinks,Drinks,50,Cider for a cold evening\nTent,Rentals,250,Only for the rain plan\nChairs (40),Rentals,120,\nPatio heaters,Rentals,100,Two or three\nDecorations,Decor,80,Lights and flowers\nBuffer,Other,200,About 13%\nTotal,,1500,\n',
  ),
  'party.slides.md': renderWork(
    'party.slides.md',
    "# Mia's 40th\n\nA garden party, Saturday 21 November\n\n---\n\n## The plan\n\n- About 40 people in our back garden\n- Food, drinks and music from 3pm\n- A tent and heaters if it rains\n\n---\n\n## What it costs\n\n- Food $500\n- Drinks $250\n- Rentals $470\n- About $1,500 in all\n\nNote: lead with the total\n\n---\n\n## How you can help\n\n- Bring a dessert\n- Help set up at 10am\n- Keep it a surprise",
  ),
  'plan.md': renderWork(
    'plan.md',
    '# The plan for the day\n\nSaturday 21 November, in the back garden.\n\n## Timeline\n\n- **10:00** Set up tables, chairs and lights\n- **14:30** Food arrives\n- **15:00** Guests arrive\n- **17:00** Cake and a toast\n\n## Rain plan\n\nIf the forecast on Thursday shows rain, we book the tent and move the food inside.',
  ),
};
const siteServer = createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://x').pathname.slice(1) || 'index.html';
  const body = WORK[path];
  if (!body) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
});
await new Promise<void>((r) => siteServer.listen(0, '127.0.0.1', r));
const siteOrigin = `http://127.0.0.1:${(siteServer.address() as AddressInfo).port}`;

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const file = join(root, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

/** Runs in the page before the app: a fake `window.inloop` that plays one scenario. */
function mockBridge(args: { scenario: string; site: string }) {
  const { scenario, site } = args;
  localStorage.setItem('inloop.onboarded', '1');
  const listeners: ((e: unknown) => void)[] = [];
  const emit = (e: unknown) => {
    for (const l of [...listeners]) l(e);
  };
  (window as unknown as { __emit: typeof emit }).__emit = emit;
  const at = (days: number, h: number, m = 0) => {
    const d = new Date();
    d.setHours(h, m, 0, 0);
    d.setDate(d.getDate() + days);
    return d.toISOString();
  };
  const crumb = {
    name: 'crumb',
    title: 'Crumb and Co website',
    goal: 'A warm one-page site for a sourdough bakery.',
    openTasks: 0,
    doneTasks: 6,
    lastMeeting: at(-1, 10, 25),
    nextMeeting: at(1, 10),
    nextMeetingId: 'mtg_next_crumb',
    status: 'ready',
    workCount: 4,
    changes: 3,
    openQuestions: 1,
    prepared: {
      story: 'Show the bigger name and the preorder button, then settle the logo question.',
      segments: 6,
      sections: ['What changed', 'Your call', 'Next'],
    },
  };
  const wedding = {
    name: 'wedding',
    title: 'Wedding planner',
    goal: 'Everything guests need in one place.',
    openTasks: 4,
    doneTasks: 3,
    lastMeeting: at(0, 11, 18),
    nextMeeting: at(2, 14, 30),
    nextMeetingId: 'mtg_next_wedding',
    status: 'building',
    changes: 2,
    openQuestions: 0,
    progress: { done: 2, total: 4, current: 'Schedule for the day, phone layout first' },
  };
  const garden = {
    name: 'garden',
    title: 'Garden club',
    goal: 'Events and a join form.',
    openTasks: 0,
    doneTasks: 5,
    lastMeeting: at(-16, 9),
    status: 'idle',
    changes: 0,
    openQuestions: 0,
  };
  const launch = {
    name: 'crumb-launch',
    title: 'Opening weekend',
    goal: 'A launch party for the new shop.',
    openTasks: 3,
    doneTasks: 0,
    status: 'waiting',
    changes: 0,
    openQuestions: 0,
    loop: 'event',
    parent: 'crumb',
  };
  const projects =
    scenario === 'home-empty'
      ? []
      : scenario === 'home-building'
        ? [wedding, garden]
        : [crumb, launch, wedding, garden];
  const events = [
    { project: 'crumb', title: crumb.title, kind: 'held', start: at(-1, 10), end: at(-1, 10, 25) },
    {
      project: 'crumb',
      title: crumb.title,
      kind: 'build',
      start: at(-1, 10, 30),
      end: at(-1, 12, 40),
    },
    {
      project: 'wedding',
      title: wedding.title,
      kind: 'held',
      start: at(0, 11),
      end: at(0, 11, 18),
    },
    {
      project: 'wedding',
      title: wedding.title,
      kind: 'build',
      start: at(0, 11, 20),
      end: at(0, 13),
    },
    {
      project: 'crumb',
      title: crumb.title,
      kind: 'meeting',
      meetingId: 'mtg_next_crumb',
      start: at(1, 10),
      end: at(1, 10, 25),
    },
    {
      project: 'wedding',
      title: wedding.title,
      kind: 'meeting',
      meetingId: 'mtg_next_wedding',
      start: at(2, 14, 30),
      end: at(2, 14, 55),
    },
  ];
  // A busy week, like the owner's: two meetings at the same time, a third just after, a late
  // one, and a build running towards midnight.
  if (scenario === 'home-busy-week')
    events.push(
      {
        project: 'crumb',
        title: 'test-site',
        kind: 'held',
        start: at(-1, 21, 4),
        end: at(-1, 21, 9),
      },
      {
        project: 'garden',
        title: 'test-event',
        kind: 'held',
        start: at(-1, 21, 4),
        end: at(-1, 21, 9),
      },
      {
        project: 'crumb',
        title: 'test-site',
        kind: 'held',
        start: at(-1, 21, 17),
        end: at(-1, 21, 22),
      },
      {
        project: 'crumb',
        title: 'test-site',
        kind: 'build',
        start: at(-1, 21, 20),
        end: at(-1, 23, 50),
      },
      {
        project: 'crumb',
        title: 'test-site',
        kind: 'meeting',
        start: at(-2, 22, 30),
        end: at(-2, 22, 55),
      },
      {
        project: 'wedding',
        title: wedding.title,
        kind: 'meeting',
        start: at(0, 9),
        end: at(0, 9, 25),
      },
      {
        project: 'garden',
        title: garden.title,
        kind: 'meeting',
        start: at(0, 9, 10),
        end: at(0, 9, 40),
      },
    );
  const shown = events.filter((e) => projects.some((p) => p.name === e.project));

  const plan = {
    type: 'plan',
    author: 'model',
    story: crumb.prepared.story,
    segments: [
      { id: 'opening', title: 'Three changes', section: 'What changed', kind: 'changes' },
      {
        id: 'change-a',
        title: 'Bigger bakery name',
        section: 'What changed',
        kind: 'before_after',
      },
      { id: 'change-b', title: 'Preorder button', section: 'What changed', kind: 'before_after' },
      { id: 'change-c', title: 'Hours on phones', section: 'What changed', kind: 'before_after' },
      { id: 'logo', title: 'Your logo', section: 'Your call', kind: 'decision' },
      { id: 'next', title: 'Next steps', section: 'Next', kind: 'slide' },
    ],
  };
  const say =
    'The bakery name is now the first thing you see, and it scales down cleanly on phones. You said it felt timid, so it is about twice the size. Does this feel right?';

  const meeting = () => {
    const reading = scenario === 'meeting-reading';
    setTimeout(() => {
      emit({ type: 'speaking', on: !reading });
      emit(plan);
      emit({
        type: 'stage',
        item: { kind: 'site', caption: 'The site' },
        segment: 'change-a',
        url: site,
      });
      emit({ type: 'phase', phase: 'review' });
      emit({
        type: 'audio',
        mic: 'on',
        echoCancellation: true,
        input: 'MacBook Pro Microphone',
        output: 'MacBook Pro Speakers',
      });
      emit({ type: 'host', text: 'Welcome back. Three things changed since Tuesday.' });
      emit({ type: 'you', text: 'Start with the name.' });
      emit({ type: 'host', text: say });
      // The caption follows the voice: the sentence being said, not the whole reply.
      if (!reading) emit({ type: 'spoken', text: say.split(/(?<=[.!?])\s+/)[0] ?? say });
      emit({ type: 'presence', presence: reading ? 'listening' : 'speaking' });
      emit({ type: 'usage', billing: 'subscription', fiveHour: 0.18, week: 0.31 });
      if (scenario === 'meeting-deck')
        emit({
          type: 'stage',
          item: { kind: 'site', page: 'party.slides.md' },
          url: `${site}party.slides.md#3`,
        });
      if (scenario === 'meeting-sheet')
        emit({
          type: 'stage',
          item: { kind: 'site', page: 'budget.csv' },
          url: `${site}budget.csv`,
        });
      if (scenario === 'meeting-decision') {
        emit({
          type: 'stage',
          item: { kind: 'decision', question: 'Your logo', options: [] },
          segment: 'logo',
        });
        emit({
          type: 'ask',
          ask: {
            id: 'ask_1',
            kind: 'choice',
            question: 'Do you want to use your Instagram logo, or keep the drawn emblem?',
            options: [
              {
                id: 'A',
                label: 'Use my Instagram logo',
                detail: 'Send the file; I swap it in before Friday',
              },
              {
                id: 'B',
                label: 'Keep the drawn emblem',
                detail: 'Matches the warm, hand-made look',
              },
            ],
          },
        });
      }
      if (scenario === 'after') {
        emit({ type: 'meeting-ended', meetingId: 'mtg_1', endedIn: 'ended' });
        emit({ type: 'booked', meetingId: 'mtg_next_crumb', when: at(1, 10) });
        emit({
          type: 'build',
          status: 'started',
          text: 'Working through the plan until your next meeting.',
        });
        emit({ type: 'build', status: 'progress', text: 'Made the bakery name twice the size.' });
        emit({ type: 'build', status: 'progress', text: 'Added a weekend preorder button.' });
      }
    }, 50);
  };

  const devices = {
    inputs: [{ id: 'mic', name: 'MacBook Pro Microphone' }],
    outputs: [{ id: 'spk', name: 'MacBook Pro Speakers' }],
    input: '',
    output: '',
  };
  const ok = async () => undefined;
  // The trace: a finished meeting, and the build after it that stopped when the app quit.
  const flags = {
    denials: 0,
    errors: 0,
    violations: 0,
    questions: 0,
    commits: 1,
    missingReasons: 0,
    rejectedPhases: 0,
  };
  const tokens = { input: 12000, output: 3100, cached: 4000 };
  const hostRun = {
    runId: 'run_01host0000000',
    role: 'host',
    startedAt: at(-1, 21, 4),
    durationMs: 169_800,
    outcome: 'success',
    isError: false,
    model: 'claude-haiku-5-5',
    turns: 2,
    tokens,
    estUsd: 0,
    flags,
    title: 'Meeting',
  };
  const buildRun = {
    ...hostRun,
    runId: 'run_01build000000',
    role: 'builder',
    parentRunId: hostRun.runId,
    startedAt: at(-1, 21, 7),
    durationMs: 1_260_000,
    outcome: undefined,
    interrupted: true,
    model: 'claude-sonnet-5',
    turns: 14,
    flags: { ...flags, commits: 0 },
    title: 'Build',
  };
  const traceItems = (role: string) =>
    [
      ['run', 'Meeting started', 'claude-haiku-5-5, subscription'],
      ['phase', 'Opening', ''],
      ['said', 'Claude', 'Welcome back. Three things changed since Tuesday.'],
      ['heard', 'You', 'Start with the name, it still feels small.'],
      ['tool', 'show_segment', 'Showing the bigger bakery name, before and after.'],
      ['feedback', 'Feedback noted', 'Make the name bigger on phones too (fb_01name)'],
      ['commit', 'Bigger bakery name on phones', 'deadbeef, site/styles.css'],
      ['end', role === 'host' ? 'Meeting ended' : 'Last event before the app quit', ''],
    ].map(([kind, title, detail], i) => ({
      seq: i,
      at: i * 9_400,
      kind,
      title,
      ...(detail && { detail }),
      tone: kind === 'commit' ? 'good' : 'plain',
      flags: [],
      refs: [],
    }));
  const connectorList = [
    { name: 'claude.ai Google Drive', label: 'Google Drive', status: 'connected', tools: 11 },
    { name: 'claude.ai Google Slides', label: 'Google Slides', status: 'connected', tools: 4 },
    { name: 'claude.ai Slack', label: 'Slack', status: 'connected', tools: 27 },
    { name: 'claude.ai Spotify', label: 'Spotify', status: 'needs-auth', tools: 0 },
  ];
  const workItems = [
    { path: 'index.html', kind: 'page', title: 'Home page', updatedAt: at(0, 9) },
    {
      path: 'party.slides.md',
      kind: 'slides',
      title: "Mia's 40th",
      count: 4,
      updatedAt: at(0, 9),
    },
    { path: 'budget.csv', kind: 'sheet', title: 'Budget', count: 10, updatedAt: at(0, 9) },
    { path: 'plan.md', kind: 'doc', title: 'The plan for the day', updatedAt: at(0, 9) },
  ];
  (window as unknown as { inloop: unknown }).inloop = {
    listProjects: async () => {
      if (scenario === 'home-loading') await new Promise(() => {});
      return projects;
    },
    createProject: async (name: string) => ({ ...garden, name, title: name, status: 'new' }),
    workList: async () => {
      if (scenario === 'work-loading') await new Promise(() => {});
      return workItems;
    },
    workPreview: async () => ({ origin: site.replace(/\/$/, '') }),
    workNote: async () => ({ id: 'fb_1', building: true }),
    workExports: async () => ({
      'budget.csv': {
        path: 'budget.csv',
        app: 'Google Sheets',
        url: 'https://docs.google.com/spreadsheets/d/x',
        exportedAt: at(0, 9),
      },
    }),
    workExport: async () => {
      throw new Error(
        'Connect Google Drive in Claude first (claude.ai → Settings → Connectors), with Claude Code signed in to the same Claude account.',
      );
    },
    connectors: async () => {
      if (scenario === 'tools-loading') await new Promise(() => {});
      if (scenario === 'tools-error')
        throw new Error(
          "Error invoking remote method 'connectors': Error: Claude Code didn't answer in time.",
        );
      return connectorList;
    },
    starters: async () => [
      {
        id: 'website',
        label: 'Build a website',
        blurb: 'A site for a business, an event or yourself. Claude builds it; you react to it.',
        lengthMinutes: 25,
        frequency: 'every 2 days',
        source: 'shipped',
      },
      {
        id: 'event',
        label: 'Plan an event',
        blurb: 'A party, a wedding, a trip or a launch: the plan, budget, guest list and to-dos.',
        lengthMinutes: 20,
        frequency: 'twice a week',
        source: 'shipped',
      },
      {
        id: 'business',
        label: 'Start a business',
        blurb:
          'From idea to first customers: the one-pager, who it’s for, pricing and first steps.',
        lengthMinutes: 30,
        frequency: 'weekly',
        source: 'shipped',
      },
      {
        id: 'hobby',
        label: 'Start a hobby',
        blurb:
          'Learn something new: a plan that fits your time, what to get, and what to practise.',
        lengthMinutes: 15,
        frequency: 'weekly',
        source: 'shipped',
      },
      {
        id: 'coaching',
        label: 'Coaching or a goal',
        blurb: 'A goal you want to stick with: fitness, a habit, a career move.',
        lengthMinutes: 15,
        frequency: 'weekly',
        source: 'shipped',
      },
      {
        id: 'thesis',
        label: 'Write a thesis',
        blurb: 'Chapters, a reading list and a timeline; a weekly check-in on what you wrote.',
        author: 'Sam Okafor',
        source: 'personal',
        lengthMinutes: 20,
        frequency: 'weekly',
      },
    ],
    getMe: async () => ({ name: 'Jack Smith' }),
    getAboutMe: async () =>
      '# About me\n\nI run a small bakery with my partner. Mornings are busy; meetings after 2pm work best.\n',
    setAboutMe: ok,
    calendar: async () => shown,
    getVoice: async () => ({
      listening: 'always',
      speak: true,
      sttReady: true,
      claude: 'af_heart',
      naturalReady: true,
    }),
    previewClaudeVoice: ok,
    setVoice: async () => ({ listening: 'always', speak: true, sttReady: true }),
    startMeeting: async () => meeting(),
    addToCalendar: ok,
    pendingLink: async () => null,
    joinInfo: async (p: string) => {
      // The meeting's details never arrive, to show the screen while they load.
      if (scenario === 'prejoin-loading') await new Promise(() => {});
      const proj: Record<string, unknown> & { changes: number } =
        projects.find((x) => x.name === p) ?? crumb;
      return {
        project: proj,
        meetingId: proj.nextMeetingId ?? '',
        status: proj.nextMeeting ? 'booked' : 'now',
        ...(proj.nextMeeting ? { when: proj.nextMeeting } : {}),
        agenda: [],
        changes: proj.changes,
      };
    },
    say: ok,
    setSpeaking: async (on: boolean) => emit({ type: 'speaking', on }),
    playLine: ok,
    audio: async () => '',
    answer: ok,
    leave: ok,
    stopSpeaking: ok,
    onEvent: (fn: (e: unknown) => void) => {
      listeners.push(fn);
      return () => listeners.splice(listeners.indexOf(fn), 1);
    },
    traceRuns: async () => {
      if (scenario === 'trace-loading') await new Promise(() => {});
      return { groups: [{ run: hostRun, children: [buildRun] }], billing: 'subscription' };
    },
    traceRun: async (_p: string, id: string) =>
      id === buildRun.runId
        ? { info: buildRun, items: traceItems('build') }
        : { info: hostRun, items: traceItems('host') },
    traceWhy: async () => ({ commits: [] }),
    rateRun: async () => ({ candidate: false }),
    promoteRun: async () => '',
    fakeMic: async () => null,
    nativeVoice: { hold: () => undefined, setTarget: () => undefined },
    media: {
      devices: async () => devices,
      select: async () => devices,
      preview: async () => ({
        mic: 'on',
        echoCancellation: true,
        input: 'MacBook Pro Microphone',
        output: 'MacBook Pro Speakers',
      }),
      testSpeaker: ok,
      setMuted: ok,
      openSettings: ok,
      checkSpeech: async () =>
        scenario === 'dictation-off'
          ? { state: 'dictation-off', fallback: false }
          : { state: 'ok', fallback: true },
      voices: async () => ({
        voices: [{ id: 'v', name: 'Ava', quality: 'premium' }],
        selected: 'v',
        quality: 'premium',
      }),
      selectVoice: async () => ({ voices: [], selected: 'v', quality: 'premium' }),
    },
    account: {
      status: async () =>
        scenario === 'no-claude'
          ? { mode: 'none', keyHint: '', loginLikely: false, claudeCode: false }
          : { mode: 'login', keyHint: '', loginLikely: true, claudeCode: true },
      setKey: ok,
      chooseLogin: ok,
      forgetKey: ok,
      openKeyPage: ok,
    },
    app: { checks: async () => ({ git: true }), installTools: ok },
  };
}

type Step = {
  name: string;
  scenario: string;
  go?: string[];
  /** Scrolled to the bottom before the shot. */
  scroll?: string;
  /** Hovered before the shot. */
  hover?: string;
  /** Must be on screen at this size, or it's reported. */
  expect?: Record<string, string>;
};
const STEPS: Step[] = [
  { name: 'home-ready', scenario: 'home-ready' },
  { name: 'home-building', scenario: 'home-building' },
  { name: 'home-empty', scenario: 'home-empty' },
  { name: 'home-loading', scenario: 'home-loading' },
  { name: 'home-busy-week', scenario: 'home-busy-week' },
  // The same week scrolled to the bottom: the late meeting and the build stay inside the card.
  { name: 'home-busy-week-late', scenario: 'home-busy-week', scroll: '.week-grid' },
  // At 1180 a day is too narrow for three side by side: one combined card, its list on hover.
  {
    name: 'home-busy-week-combined',
    scenario: 'home-busy-week',
    hover: '.cal-group',
    expect: { '1180': '.cal-group .cal-group-list' },
  },
  { name: 'account-no-claude', scenario: 'no-claude' },
  { name: 'start-sheet', scenario: 'home-ready', go: ['.new-link'] },
  { name: 'about-me', scenario: 'home-ready', go: ['.side-links .link'] },
  { name: 'connected-tools', scenario: 'home-ready', go: ['text=Connected tools'] },
  { name: 'connected-tools-loading', scenario: 'tools-loading', go: ['text=Connected tools'] },
  { name: 'connected-tools-error', scenario: 'tools-error', go: ['text=Connected tools'] },
  { name: 'trace', scenario: 'home-ready', go: ['text=Trace'] },
  { name: 'trace-stale-run', scenario: 'home-ready', go: ['text=Trace', '.run-row.child'] },
  { name: 'trace-loading', scenario: 'trace-loading', go: ['text=Trace'] },
  { name: 'voice-step', scenario: 'home-ready', go: ['text=Audio and voice'] },
  { name: 'prejoin', scenario: 'home-ready', go: ['.nextup .join'] },
  { name: 'prejoin-loading', scenario: 'prejoin-loading', go: ['.proj-item'] },
  { name: 'prejoin-dictation-off', scenario: 'dictation-off', go: ['.nextup .join'] },
  { name: 'meeting', scenario: 'meeting', go: ['.nextup .join', 'button.join'] },
  { name: 'meeting-reading', scenario: 'meeting-reading', go: ['.nextup .join', 'button.join'] },
  { name: 'meeting-decision', scenario: 'meeting-decision', go: ['.nextup .join', 'button.join'] },
  { name: 'after', scenario: 'after', go: ['.nextup .join', 'button.join'] },
  { name: 'meeting-deck', scenario: 'meeting-deck', go: ['.nextup .join', 'button.join'] },
  { name: 'meeting-sheet', scenario: 'meeting-sheet', go: ['.nextup .join', 'button.join'] },
  { name: 'work-view', scenario: 'home-ready', go: ['text=See the work'] },
  { name: 'work-loading', scenario: 'work-loading', go: ['text=See the work'] },
  {
    name: 'work-google',
    scenario: 'home-ready',
    go: [
      'text=See the work',
      '.shelf-item:has-text("The plan for the day")',
      'text=Copy to Google Docs',
    ],
  },
  {
    name: 'work-google-copied',
    scenario: 'home-ready',
    go: ['text=See the work', '.shelf-item:has-text("Budget")'],
  },
  {
    name: 'work-view-sheet',
    scenario: 'home-ready',
    go: ['text=See the work', '.shelf-item >> text=Budget'],
  },
  {
    name: 'work-view-phone',
    scenario: 'home-ready',
    go: ['text=See the work', '.wb-device >> text=Phone'],
  },
];
const SIZES = [
  { tag: '1440', width: 1440, height: 900 },
  { tag: '1180', width: 1180, height: 760 },
];

const browser = await chromium.launch();
const problems: string[] = [];
for (const size of SIZES) {
  for (const step of STEPS) {
    const page = await browser.newPage({ viewport: { width: size.width, height: size.height } });
    page.on('pageerror', (e) => problems.push(`${step.name}@${size.tag}: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error') problems.push(`${step.name}@${size.tag}: console: ${m.text()}`);
    });
    // tsx compiles the mock with esbuild's __name helper, which doesn't exist in the page.
    await page.addInitScript({ content: 'window.__name = (f) => f;' });
    await page.addInitScript(mockBridge, { scenario: step.scenario, site: `${siteOrigin}/` });
    await page.goto(base);
    await page.waitForTimeout(400);
    try {
      for (const sel of step.go ?? []) {
        await page.click(sel, { timeout: 5000 });
        await page.waitForTimeout(400);
      }
    } catch (err) {
      problems.push(`${step.name}@${size.tag}: ${(err as Error).message.split('\n')[0]}`);
    }
    await page.waitForTimeout(500);
    if (step.scroll) {
      await page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (el) el.scrollTop = el.scrollHeight;
      }, step.scroll);
      await page.waitForTimeout(100);
    }
    if (step.hover) {
      try {
        await page.hover(step.hover, { timeout: 2000 });
        await page.waitForTimeout(150);
      } catch (err) {
        problems.push(`${step.name}@${size.tag}: ${(err as Error).message.split('\n')[0]}`);
      }
    }
    const expected = step.expect?.[size.tag];
    if (expected && !(await page.locator(expected).first().isVisible()))
      problems.push(`${step.name}@${size.tag}: expected ${expected} on screen`);
    // A meeting card narrower than this can't be read; overlapping ones should have combined.
    const slivers = await page.evaluate(
      () =>
        [...document.querySelectorAll('.week-col > .cal-ev:not(.build)')].filter(
          (el) => el.getBoundingClientRect().width < 68,
        ).length,
    );
    if (slivers)
      problems.push(`${step.name}@${size.tag}: ${slivers} meeting cards too narrow to read`);
    // Anything wider than the window means something will be cut off or scroll sideways.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    if (overflow) problems.push(`${step.name}@${size.tag}: page scrolls sideways`);
    await page.screenshot({ path: join(outDir, `${step.name}-${size.tag}.png`) });
    await page.close();
  }
}
await browser.close();
server.close();
siteServer.close();
console.log(`${STEPS.length * SIZES.length} screenshots in ${outDir}`);
for (const p of problems) console.log(`! ${p}`);
