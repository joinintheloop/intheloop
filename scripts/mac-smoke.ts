/**
 * Drives the native Mac app end to end: lobby → meeting → the host speaks through the native
 * engine → a WAV goes through the native voice detector (INLOOP_FAKE_MIC) → transcribed → the
 * host answers. Uses the app's dev-only control hook (INLOOP_DEBUG_DIR): it runs `cmd.js` in the
 * window and writes `result.json` and `snap.png`. Spends a little plan usage (a short host
 * meeting) and quits before the between-meetings build.
 *
 *   npm run app:build && mac/build.sh && npx tsx scripts/mac-smoke.ts <project-dir> <wav> [out-dir]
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

const child: ChildProcess = spawn(app, [], {
  env: { ...process.env, INLOOP_HOME: home, INLOOP_DEBUG_DIR: dbg, INLOOP_FAKE_MIC: resolve(wav) },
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

  // Between meetings: the Work shelf, and a note on a pinned part, which Claude starts on.
  if (
    await waitFor(
      `[...document.querySelectorAll('button')].some(b => b.textContent === 'See the work')`,
      5000,
    )
  ) {
    await js(
      `[...document.querySelectorAll('button')].find(b => b.textContent === 'See the work').click(); return true;`,
    );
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
  await js(`document.querySelector('.proj-item').click(); return true;`);
  check('pre-join opens', await waitFor(`document.querySelector('.prejoin')`, 10_000));
  shot('2-prejoin');
  await js(
    `[...document.querySelectorAll('button')].find(b => /join now|join anyway|start a meeting/i.test(b.textContent)).click(); return true;`,
  );
  check('meeting room opens', await waitFor(`document.querySelector('.room')`, 15_000));

  check('host speaks', await waitFor(`document.querySelector('.line.host')`, 90_000));
  const heard = await waitFor(`document.querySelector('.line.you')`, 120_000);
  const you = heard
    ? await js<string>(`return document.querySelector('.line.you').textContent;`)
    : '';
  check('voice turn transcribed through the native mic pipeline', heard, you.slice(0, 80));
  // An answer is a second spoken line, or a question card (a decision or a confirmation).
  check(
    'host answers the voice turn',
    await waitFor(
      `document.querySelectorAll('.line.host').length >= 2 || document.querySelector('.ask .option, .ask .confirm-row')`,
      150_000,
    ),
  );
  shot('3-meeting');
  // Reading instead of listening: the voice turns off and the caption gets a play button.
  await js(`document.querySelector('[aria-label^="Read instead"]')?.click(); return true;`);
  check(
    'voice off shows a readable caption with play',
    // A decision card hides captions (the card shows the question), so check the toggle then.
    await waitFor(
      `document.querySelector('.captions.reading .cap-play') || (document.querySelector('.ask') && document.querySelector('[aria-label^="Turn on Claude"]'))`,
      20_000,
    ),
  );
  shot('4-reading');
  // A pin: a line about one element, as if the person clicked it on the stage. The meeting
  // keeps a screenshot of that element for the feedback and the builder.
  const hostLines = await js<number>(`return document.querySelectorAll('.line.host').length;`);
  await js(
    `await window.inloop.say('This heading is too big on phones. Make it smaller.', JSON.stringify({ pinned: true, page: 'index.html', selector: 'h1', text: 'Crumb and Co' })); return true;`,
  );
  check(
    'host answers a pinned line',
    await waitFor(`document.querySelectorAll('.line.host').length > ${hostLines}`, 120_000),
  );
  const transcript = await js<string>(
    `return [...document.querySelectorAll('.line')].map(e => e.className.replace('line ', '') + ': ' + e.textContent).join('\\n');`,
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
// Keep the throwaway home only when something failed, to look at; otherwise remove it.
if (results.some((r) => r.startsWith('FAIL'))) console.log(`home (kept for debugging): ${home}`);
else rmSync(home, { recursive: true, force: true });
if (results.some((r) => r.startsWith('FAIL'))) process.exitCode = 1;
