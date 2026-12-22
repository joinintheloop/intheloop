/**
 * The sample meeting (ADR-147) in the native Mac app, from its first screen to the end card, as
 * someone who just downloaded it: an empty home, no loop, no microphone. Plays with the Mac's own
 * voice, out loud. Free: no model is called. Pictures go to scratch/sampleshots/.
 *
 *   npm run app:build && mac/build.sh && npx tsx scripts/sample-smoke.ts [out-dir]
 *
 * INLOOP_APP points at another build, e.g. the packaged dist-mac/arm64/In the Loop.app.
 */
import { spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const outDir = process.argv[2] ?? 'scratch/sampleshots';
const app = resolve(process.env.INLOOP_APP ?? 'mac/build/In the Loop.app', 'Contents/MacOS/InLoop');
if (!existsSync(app)) throw new Error('build the app first: mac/build.sh');
mkdirSync(outDir, { recursive: true });
const home = mkdtempSync(join(tmpdir(), 'inloop-sample-'));
const dbg = join(home, '.debug');
const logs = join(home, '.logs');
mkdirSync(dbg);

const child = spawn(app, [], {
  env: {
    ...process.env,
    INLOOP_HOME: home,
    INLOOP_DEBUG_DIR: dbg,
    INLOOP_LOG_DIR: logs,
    // Never found by the owner's iPhone, nor on the real app's port (as in mac-smoke).
    INLOOP_PHONE_ADVERTISE: '0',
    INLOOP_PHONE_PORT: process.env.INLOOP_PHONE_PORT ?? '47938',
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
    if (!existsSync(result)) continue;
    await sleep(100);
    const r = JSON.parse(readFileSync(result, 'utf8')) as {
      ok: boolean;
      value?: T;
      error?: string;
    };
    if (!r.ok) throw new Error(r.error);
    return r.value as T;
  }
  throw new Error(`no result for: ${code.slice(0, 60)}`);
}
const until = (expr: string, ms = 15_000) =>
  js<boolean>(
    `for (let i = 0; i < ${Math.ceil(ms / 250)}; i++) { if (${expr}) return true; await new Promise(r => setTimeout(r, 250)); } return false;`,
    ms,
  );
const press = (label: string) =>
  js(
    `const b = [...document.querySelectorAll('button')].find((b) => b.textContent.includes(${JSON.stringify(label)}) && !b.disabled); if (!b) throw new Error('no button: ' + ${JSON.stringify(label)}); b.click(); return true;`,
  );
/** The window is pictured when a command ends, so this asks for one more. */
const shot = async (name: string) => {
  await js('return true;');
  copyFileSync(join(dbg, 'snap.png'), join(outDir, `${name}.png`));
};
let failed = false;
const check = (label: string, ok: boolean) => {
  if (!ok) failed = true;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`);
};
const nextIs = (title: string) =>
  `document.querySelector('.nav-next')?.textContent.includes('${title}')`;
/** What the shell and the service left in the home, beside this script's own folders. */
const files = () =>
  (readdirSync(home, { recursive: true }) as string[])
    .filter((f) => !/^\.(debug|logs)/.test(f))
    .sort();

try {
  await sleep(4000);
  check(
    'the first screen offers it',
    await until(`document.body.textContent.includes('See a sample meeting')`, 40_000),
  );
  await sleep(1000);
  await shot('1-welcome');
  const before = files();
  await press('See a sample meeting');
  check('it opens on what changed', await until(`document.querySelector('.change')`));
  check('and says it is a sample', await until(`document.querySelector('.sample-tag')`));
  await sleep(4000);
  await shot('2-opening');
  await press('Next: A clearer');
  check('before and after', await until(nextIs('Levels a parent')));
  await sleep(2500);
  await shot('3-before-after');
  await press('Next: Levels');
  check(
    'the page is on the stage',
    await until(`document.querySelector('iframe.site')?.src.includes('127.0.0.1')`),
  );
  await sleep(3500);
  await shot('4-levels');
  await press('How parents book');
  check(
    'the decision',
    await until(`document.querySelectorAll('.ask .option').length === 2`, 30_000),
  );
  await sleep(1500);
  await shot('5-decision');
  await js(`document.querySelector('.ask .option').click(); return true;`);
  check(
    'the pick is built and shown',
    await until(`document.querySelector('iframe.site')?.src.includes('pick.html')`, 30_000),
  );
  await sleep(4000);
  await shot('6-built');
  await press('Next: Wrap up');
  check(
    'the next meeting is offered',
    await until(`document.querySelector('.ask')?.textContent.includes('Next meeting')`, 30_000),
  );
  await sleep(1500);
  await shot('7-wrap');
  await js(`document.querySelector('.ask .primary').click(); return true;`);
  await sleep(1500);
  await press('Finish meeting');
  check('the end card', await until(`document.querySelector('.sample-end')`));
  await sleep(1500);
  await shot('8-end');
  await press('Watch it again');
  check('plays again', await until(`document.querySelector('.change')`));
  await press('Leave meeting');
  check(
    'Leave goes back to the first screen',
    await until(`document.body.textContent.includes('See a sample meeting')`),
  );
  check('nothing was added to the home', JSON.stringify(files()) === JSON.stringify(before));
  if (files().length) console.log('  in the home from the start:', files().slice(0, 12).join(', '));
  const log = existsSync(join(logs, 'shell.log'))
    ? readFileSync(join(logs, 'shell.log'), 'utf8')
    : '';
  writeFileSync(join(outDir, 'shell.log'), log);
} catch (err) {
  check(String(err), false);
  if (existsSync(join(dbg, 'snap.png')))
    copyFileSync(join(dbg, 'snap.png'), join(outDir, 'failed.png'));
} finally {
  child.kill();
  await sleep(1500);
  if (failed) console.log(`kept: ${home}`);
  else rmSync(home, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
