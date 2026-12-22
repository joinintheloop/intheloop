/**
 * Drives the native Mac app end to end: lobby → meeting → the host speaks through the native
 * engine → a WAV goes through the native voice detector (INLOOP_FAKE_MIC) → transcribed → the
 * host answers. Uses the app's dev-only control hook (INLOOP_DEBUG_DIR): it runs `cmd.js` in the
 * window and writes `result.json` and `snap.png`. Spends a little plan usage (a short host
 * meeting) and quits before the between-meetings build.
 *
 *   npm run app:build && mac/build.sh && npx tsx scripts/mac-smoke.ts <project-dir> <wav> [out-dir]
 *
 * INLOOP_SMOKE_ORB=1 runs it with the orb presenter (#38): the copy gets a deck built for it (named
 * parts) and a prepared plan whose beats point at them, and the run checks the orb lands on them.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { inputsKey, PREPARED_FILE } from '../src/core/meeting/prepare.js';
import type { MeetingScript } from '../src/core/meeting/stage.js';
import { commit, head } from '../src/core/project/git.js';
import { openProject } from '../src/core/project/scaffold.js';

const [src, wav, outDir = 'scratch/macshots'] = process.argv.slice(2);
if (!src || !wav) throw new Error('usage: mac-smoke.ts <project-dir> <wav> [out-dir]');
// INLOOP_APP points at another build, e.g. the packaged dist-mac/arm64/In the Loop.app.
const app = resolve(
  process.env.INLOOP_APP
    ? `${process.env.INLOOP_APP}/Contents/MacOS/InLoop`
    : 'mac/build/In the Loop.app/Contents/MacOS/InLoop',
);
if (!existsSync(app)) throw new Error('build the app first: mac/build.sh');
mkdirSync(outDir, { recursive: true });

const home = mkdtempSync(join(tmpdir(), 'inloop-mac-'));
cpSync(resolve(src), join(home, basename(resolve(src))), { recursive: true });
const dbg = join(home, '.debug');
mkdirSync(dbg);
const orb = process.env.INLOOP_SMOKE_ORB === '1';
if (orb) await setUpOrb(home, basename(resolve(src)));

/**
 * The orb presenter on a deck built for it: named parts on two slides, and a prepared plan whose
 * opening and next section say beats that point at them. Written into the throwaway copy only.
 */
async function setUpOrb(home: string, name: string): Promise<void> {
  writeFileSync(join(home, 'config.json'), JSON.stringify({ meeting: { presenter: 'orb' } }));
  const store = openProject(name, home);
  store.write(
    'site/weekend.slides.md',
    '# Crumb and Co {@title}\n\nThe weekend plan\n\n---\n\n## Saturday mornings {@saturday}\n\n- Doors at 7am {@doors}\n- Preorders ready by 8 {@ready}\n\n---\n\n## What we bake {@bakes}\n\n- Country loaf {@country}\n- Seeded rye {@rye}\n',
  );
  await commit(store.dir, 'A deck for the weekend', { 'InLoop-Run': 'run_smoke' }, ['site']);
  const deck = (n: number) => ({ kind: 'site' as const, page: `weekend.slides.md#${n}` });
  const script: MeetingScript = {
    meetingId: 'mtg_next',
    kind: 'regular',
    prepStatus: 'ready',
    author: 'model',
    story: 'Walk the weekend deck, then next steps.',
    segments: [
      {
        id: 'opening',
        title: 'Saturday mornings',
        section: 'What changed',
        say: 'x',
        stage: deck(2),
        beats: [
          { id: 'doors', say: 'Doors open at seven on Saturdays.', at: 'doors' },
          { id: 'ready', say: 'And preorders are ready by eight.', at: 'ready', move: 'loop' },
        ],
        script: 'Doors open at seven on Saturdays. And preorders are ready by eight.',
        prompt: 'Does that timing work?',
      },
      {
        id: 'bakes',
        title: 'What we bake',
        section: 'What changed',
        say: 'x',
        stage: deck(3),
        beats: [
          { id: 'country', say: 'The country loaf leads.', at: 'country' },
          { id: 'rye', say: 'Then the seeded rye.', at: 'rye' },
        ],
        script: 'The country loaf leads. Then the seeded rye.',
      },
      {
        id: 'next',
        title: 'Next steps',
        section: 'Next',
        say: 'Say what comes next, briefly.',
        stage: { kind: 'slide', title: 'Next up', bullets: ['A menu page'] },
      },
    ],
  };
  store.write(
    PREPARED_FILE,
    `${JSON.stringify({ head: await head(store.dir), planRevision: store.planRevision(), inputs: inputsKey(store), preparedAt: new Date().toISOString(), runId: 'run_smoke', script }, null, 2)}\n`,
  );
}

const child: ChildProcess = spawn(app, [], {
  env: {
    ...process.env,
    INLOOP_HOME: home,
    INLOOP_DEBUG_DIR: dbg,
    // Its shell log stays in the throwaway home, out of the owner's ~/Library/Logs.
    INLOOP_LOG_DIR: join(home, '.logs'),
    INLOOP_FAKE_MIC: resolve(wav),
    // Never on the network as a second Mac: a paired iPhone that found this copy by Bonjour
    // would be refused and could take that as being unpaired.
    INLOOP_PHONE_ADVERTISE: '0',
    // Nor on the real app's port (47930), which the owner's running copy holds.
    INLOOP_PHONE_PORT: process.env.INLOOP_PHONE_PORT ?? '47939',
  },
  stdio: 'ignore',
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
/** Runs `code` (an async function body) in the window and returns its value. */
async function js<T = unknown>(code: string, timeoutMs = 15_000): Promise<T> {
  const result = join(dbg, 'result.json');
  rmSync(result, { force: true });
  writeFileSync(join(dbg, 'cmd.js'), `// ${++n}\n${code}`);
  const until = Date.now() + timeoutMs + 5000;
  while (Date.now() < until) {
    await sleep(250);
    if (existsSync(result)) {
      await sleep(100);
      const r = JSON.parse(readFileSync(result, 'utf8')) as {
        ok: boolean;
        value?: T;
        error?: string;
      };
      if (!r.ok) throw new Error(r.error);
      return r.value as T;
    }
  }
  throw new Error(`no result for: ${code.slice(0, 60)}`);
}
const shot = (name: string) => copyFileSync(join(dbg, 'snap.png'), join(outDir, `${name}.png`));
const results: string[] = [];
const check = (label: string, ok: boolean, detail = '') =>
  results.push(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? `: ${detail}` : ''}`);

const waitFor = (expr: string, ms: number) =>
  js<boolean>(
    `for (let i = 0; i < ${Math.ceil(ms / 500)}; i++) { if (${expr}) return true; await new Promise(r => setTimeout(r, 500)); } return false;`,
    ms,
  );

try {
  await sleep(4000);
  // First run shows setup (the debug hook's store is fresh every time); skip it here.
  // Generous waits: an Intel build under Rosetta launches slowly.
  if (
    (await waitFor(`document.querySelector('.onboarding, .proj-item')`, 40_000)) &&
    (await waitFor(`document.querySelector('.onboarding')`, 1000))
  ) {
    shot('0-onboarding');
    await js(
      `[...document.querySelectorAll('button')].find(b => /skip setup/i.test(b.textContent)).click(); return true;`,
    );
  }
  check('home renders', await waitFor(`document.querySelector('.proj-item')`, 30_000));
  await sleep(1500);
  shot('1-home');

  // The new-loop sheet in WebKit (ADR-055, Oct 31): the gallery's glyphs drawn, then closed.
  await js(`document.querySelector('.side-new')?.click(); return true;`);
  check(
    'the new-loop sheet shows the short row with its glyphs',
    await waitFor(
      `document.querySelectorAll('.start-quick-pick .glyph path, .start-quick-pick .glyph circle').length > 10`,
      10_000,
    ),
  );
  await sleep(900);
  shot('1a-new-loop');
  await js(`document.querySelector('.sheet-close')?.click(); return true;`);
  await waitFor(`!document.querySelector('.start-sheet')`, 5000);

  // Between meetings: the Work shelf, and a note on a pinned part, which Claude starts on. (Not
  // in the orb run: the note changes the plan, so the prepared plan it set up would go stale.)
  if (
    !orb &&
    (await waitFor(
      `[...document.querySelectorAll('button')].some(b => b.textContent === 'See the work')`,
      5000,
    ))
  ) {
    await js(
      `[...document.querySelectorAll('button')].find(b => b.textContent === 'See the work').click(); return true;`,
    );
  }
  // A loop with nothing made yet (ADR-084) opens on its empty Work view instead of a shelf.
  const emptyWork =
    !orb && (await waitFor(`document.querySelector('.work-empty, .shelf-item')`, 15_000))
      ? await js<boolean>(`return Boolean(document.querySelector('.work-empty'));`)
      : false;
  if (emptyWork) {
    check(
      'the empty Work view shows the loop, not a placeholder page',
      await js<boolean>(
        `return Boolean(document.querySelector('.work-empty h2')?.textContent) && !document.querySelector('.work-frame iframe');`,
      ),
    );
    shot('1b-work-empty');
    await js(
      `[...document.querySelectorAll('button')].find(b => /Home/.test(b.textContent)).click(); return true;`,
    );
    await waitFor(`document.querySelector('.proj-item')`, 10_000);
  } else if (
    !orb &&
    (await js<boolean>(`return Boolean(document.querySelector('.shelf-item'));`))
  ) {
    check(
      "work shelf lists Claude's work",
      await waitFor(`document.querySelectorAll('.shelf-item').length > 0`, 15_000),
    );
    check(
      'work opens on the stage',
      await waitFor(`document.querySelector('.work-frame iframe')`, 10_000),
    );
    await sleep(1500);
    shot('1b-work');
    const r = await js<{ id: string; building: boolean }>(
      `return await window.inloop.workNote(document.querySelector('.work-side h1') ? [...document.querySelectorAll('.shelf-item')].length && (await window.inloop.listProjects())[0].name : '', 'Make the heading a little smaller on phones.', JSON.stringify({ pinned: true, page: 'index.html', selector: 'h1', text: 'Crumb and Co' }));`,
      30_000,
    );
    check(
      'a note between meetings becomes feedback and starts the build',
      Boolean(r?.id) && r.building,
      JSON.stringify(r),
    );
    await js(
      `[...document.querySelectorAll('button')].find(b => /Home/.test(b.textContent)).click(); return true;`,
    );
    await waitFor(`document.querySelector('.proj-item')`, 10_000);
  }
  // Settings › Your phone: a pairing code in the window (WebKit draws the QR), then Cancel, which
  // removes the unused secret. The phone port is INLOOP_PHONE_PORT, 47939 unless set.
  if (!orb && (await js<boolean>(`return Boolean(window.inloop.phone);`))) {
    await js(
      `document.querySelector('.side-settings:not(.side-mood):not(.side-work)').click(); return true;`,
    );
    await waitFor(`document.querySelector('[data-pane="phone"]')`, 5000);
    await js(`document.querySelector('[data-pane="phone"]').click(); return true;`);
    await waitFor(`document.querySelector('.phone-pane button.join')`, 10_000);
    await js(`document.querySelector('.phone-pane button.join').click(); return true;`);
    const code = await waitFor(
      `document.querySelector('.pair-card .qr path')?.getAttribute('d')?.length > 1000 && document.querySelector('.pair-link code')?.textContent.startsWith('inloop://pair?')`,
      10_000,
    );
    check(
      'Settings › Your phone shows a pairing code',
      code,
      code
        ? ''
        : await js<string>(`return document.querySelector('.phone-pane')?.innerText ?? '';`),
    );
    await sleep(500);
    shot('1c-phone-pair');
    await js(
      `[...document.querySelectorAll('.pair-card button')].find(b => b.textContent === 'Cancel')?.click(); return true;`,
    );
    const status = await js<{ phones: unknown[]; pairing?: unknown }>(
      `return await window.inloop.phone.status();`,
    );
    check(
      'Cancel takes the unused code down',
      !status.pairing && status.phones.length === 0,
      JSON.stringify(status).slice(0, 120),
    );
    // Rename reaches the service through the native bridge (no phone here, so it's refused).
    const renamed = await js<string>(
      `return await window.inloop.phone.rename('00000000', 'Kitchen').then(() => 'ok', (e) => String(e?.message ?? e));`,
    );
    check('Rename reaches the service', /isn’t paired/.test(renamed), renamed);
    await js(`document.querySelector('.settings .sheet-close').click(); return true;`);
    await waitFor(`!document.querySelector('.settings')`, 5000);
  }
  // A project in the sidebar opens its page (ADR-085); the meeting starts from its Join.
  await js(`document.querySelector('.proj-item').click(); return true;`);
  check('loop page opens', await waitFor(`document.querySelector('.landing .nextup')`, 10_000));
  const detail = await js<unknown>(
    `return await window.inloop.loopDetail((await window.inloop.listProjects())[0].name).then((d) => Array.isArray(d.plan.phases) && Array.isArray(d.meetings), (e) => String(e?.message ?? e));`,
    15_000,
  );
  check('the loop page reads its plan through the native bridge', detail === true, String(detail));
  shot('1d-loop-page');
  await js(`document.querySelector('.landing .nextup-actions button').click(); return true;`);
  check('pre-join opens', await waitFor(`document.querySelector('.prejoin')`, 10_000));
  shot('2-prejoin');
  // Your look (#23): a pick on pre-join goes through the native bridge into config.json.
  await js(
    `document.querySelector('.pj-look-button').click(); await new Promise(r => setTimeout(r, 300));
     document.querySelectorAll('.pj-look-style')[2].click();
     document.querySelector('.pj-look-color[aria-label="Iris"]').click();
     await new Promise(r => setTimeout(r, 800)); return true;`,
  );
  shot('2b-your-look');
  const saved = existsSync(join(home, 'config.json'))
    ? (JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).me?.appearance ?? null)
    : null;
  check(
    'your look is saved for every meeting',
    saved?.style === 'bloom' && saved?.color === 'iris',
    JSON.stringify(saved),
  );
  await js(
    `[...document.querySelectorAll('button')].find(b => /join now|join anyway|start a meeting/i.test(b.textContent)).click(); return true;`,
  );
  check('meeting room opens', await waitFor(`document.querySelector('.room')`, 15_000));
  if (orb) {
    // The prepared opening is said by the app, and the orb lands on the parts it names.
    const landed = await waitFor(
      `/^(line|loop):(doors|ready)$/.test(document.querySelector('.stage')?.dataset.orb || '')`,
      60_000,
    );
    check(
      'orb lands on the anchors the opening names',
      landed,
      await js<string>(`return document.querySelector('.stage')?.dataset.orb || 'nothing';`),
    );
    check(
      'Claude is on the stage, with no tile, while the orb presents',
      await waitFor(
        `Boolean(document.querySelector('.stage .orb-layer')) && !document.querySelector('.tile.claude')`,
        2000,
      ),
    );
    shot('2b-orb');
  }

  check('host speaks', await waitFor(`document.querySelector('.msg.host')`, 90_000));
  const heard = await waitFor(`document.querySelector('.msg.you')`, 120_000);
  const you = heard
    ? await js<string>(`return document.querySelector('.msg.you').textContent;`)
    : '';
  check('voice turn transcribed through the native mic pipeline', heard, you.slice(0, 80));
  // An answer is a second spoken line, or a question card (a decision or a confirmation).
  check(
    'host answers the voice turn',
    await waitFor(
      `document.querySelectorAll('.msg.host').length >= 2 || document.querySelector('.ask .option, .ask .confirm-row')`,
      150_000,
    ),
  );
  shot('3-meeting');
  // Point and select (#20): with work on the stage, clicks point by default; a decision's
  // option selects without leaving a point behind. (Clicks inside the page itself are covered
  // in WebKit by test/preview.test.ts with INLOOP_TEST_BROWSER=webkit.)
  if (await waitFor(`document.querySelector('.work-frame iframe')`, 2000)) {
    check(
      'pointing is on by default over the work',
      await waitFor(`document.querySelector('.callbar .round.point[aria-pressed="true"]')`, 3000),
    );
  }
  if (await waitFor(`document.querySelector('.ask .option')`, 1000)) {
    await js(`document.querySelector('.ask .option').click(); return true;`);
    check(
      'a decision option selects, with no point left behind',
      await waitFor(
        `!document.querySelector('.ask .option') && !document.querySelector('.wb-extra .point-pin')`,
        10_000,
      ),
    );
  }
  // Going next by click (#36): Claude stops, the next section goes up, and the host goes on
  // from there.
  if (await waitFor(`document.querySelector('.nav-next')`, 5000)) {
    const before = await js<number>(`return document.querySelectorAll('.msg.host').length;`);
    const label = await js<string>(`return document.querySelector('.nav-next').textContent;`);
    await js(`document.querySelector('.nav-next').click(); return true;`);
    check(
      'next moves the meeting on',
      // A section move says "You went to …"; in a deck, Next steps a slide, which shows as the
      // next pill's label changing (no note).
      await waitFor(
        `[...document.querySelectorAll('.msg.note')].some(e => /You went to/.test(e.textContent)) || document.querySelector('.nav-next')?.textContent !== ${JSON.stringify(label)}`,
        5000,
      ),
      label,
    );
    if (orb)
      check(
        'orb presents the next section on its anchors',
        await waitFor(
          `/:(country|rye|bakes)\\b/.test(document.querySelector('.stage')?.dataset.orbSeen || '')`,
          60_000,
        ),
        await js<string>(`return document.querySelector('.stage')?.dataset.orbSeen || 'nothing';`),
      );
    check(
      'host picks up after next',
      await waitFor(
        `document.querySelectorAll('.msg.host').length > ${before} || document.querySelector('.ask .option, .ask .confirm-row')`,
        120_000,
      ),
    );
    shot('3b-next');
  } else {
    check('next moves the meeting on', false, 'no next button on the stage');
  }
  // Reading instead of listening: the voice turns off and the caption gets a play button.
  // Claude's voice is a switch in ⋯ (polish wave 2), so open the menu and turn it off there.
  await js(
    `document.querySelector('.more > button')?.click(); await new Promise((r) => setTimeout(r, 300)); [...document.querySelectorAll('.more-toggle')].find((b) => b.textContent.startsWith("Claude's voice"))?.click(); return true;`,
  );
  check(
    'voice off shows a readable caption with play',
    // A decision card hides captions (the card shows the question), so check the toggle then.
    // Turning the voice off mid-meeting opens the chat (#39), where each reply has Hear instead.
    await waitFor(
      `document.querySelector('.captions.reading .cap-play') || ((document.querySelector('.ask') || document.querySelector('.panel:not(.closed) .msg.host .msg-hear')) && document.querySelector('.room.call.reading'))`,
      20_000,
    ),
  );
  shot('4-reading');
  // A pin: a line about one element, as if the person clicked it on the stage. The meeting
  // keeps a screenshot of that element for the feedback and the builder.
  const hostLines = await js<number>(`return document.querySelectorAll('.msg.host').length;`);
  await js(
    `await window.inloop.say('This heading is too big on phones. Make it smaller.', JSON.stringify({ pinned: true, page: 'index.html', selector: 'h1', text: 'Crumb and Co' })); return true;`,
  );
  check(
    'host answers a pinned line',
    await waitFor(`document.querySelectorAll('.msg.host').length > ${hostLines}`, 120_000),
  );
  // The pin's screenshot is taken in the background (a browser starts), and a reply already on
  // its way can count as the answer above. The app waits for it before the meeting's commit;
  // the smoke kills the app instead, so give it the same chance first.
  // Likewise the host's capture of it, which cites the shot (bounded: it's optional).
  const pinDir = join(home, basename(resolve(src)));
  const pinShots = join(pinDir, 'feedback', 'shots');
  for (let t = Date.now(); Date.now() - t < 30_000; ) {
    const shot = existsSync(pinShots) ? readdirSync(pinShots)[0] : undefined;
    const cited =
      shot &&
      existsSync(join(pinDir, 'feedback.md')) &&
      readFileSync(join(pinDir, 'feedback.md'), 'utf8').includes(shot);
    if (cited) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const transcript = await js<string>(
    `return [...document.querySelectorAll('.msg')].map(e => e.className.replace('msg ', '') + ': ' + e.textContent).join('\\n');`,
  );
  console.log(transcript);
} catch (err) {
  check('run', false, (err as Error).message);
} finally {
  child.kill();
}
const project = join(home, basename(resolve(src)));
const shots = join(project, 'feedback', 'shots');
check('pinned element screenshot saved', existsSync(shots) && readdirSync(shots).length > 0);
const fb = existsSync(join(project, 'feedback.md'))
  ? readFileSync(join(project, 'feedback.md'), 'utf8')
  : '';
check(
  'feedback keeps the pin screenshot',
  /shot=feedback\/shots\//.test(fb),
  'optional: depends on the host capturing it',
);
console.log(results.join('\n'));
// Keep the throwaway home only when something failed, to look at, or when asked
// (INLOOP_SMOKE_KEEP=1, e.g. to read which host provider ran the meeting); otherwise remove it.
if (results.some((r) => r.startsWith('FAIL')) || process.env.INLOOP_SMOKE_KEEP === '1')
  console.log(`home (kept): ${home}`);
else rmSync(home, { recursive: true, force: true });
if (results.some((r) => r.startsWith('FAIL'))) process.exitCode = 1;
