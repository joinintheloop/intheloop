/**
 * Measures how quickly the native Mac app speaks: Join → first sound, and the end of the
 * person's speech → the first sound of the reply. Drives the app like mac-smoke (INLOOP_FAKE_MIC
 * stands in for the microphone) and reads the times from the shell log, which has milliseconds.
 * A short host meeting, so a little plan usage.
 *
 *   npm run app:build && mac/build.sh && npx tsx scripts/voice-timing.ts <project-dir> <wav> [--fresh-plan] [--wait <s>]
 *
 * `--fresh-plan` marks the project's prepared meeting plan (ADR-016) as written for the project
 * as it is now, so a copied project opens with its prepared words. `--wait` is how long to stay
 * on the pre-join screen before joining (default 6 s, about what a person takes). `--keep` keeps
 * the throwaway home (its trace) to look at.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const [src, wav] = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--wait');
if (!src || !wav) throw new Error('usage: voice-timing.ts <project-dir> <wav> [--fresh-plan]');
const waitS = Number(opt('--wait') ?? 6);
const app = resolve(
  process.env.INLOOP_APP
    ? `${process.env.INLOOP_APP}/Contents/MacOS/InLoop`
    : 'mac/build/In the Loop.app/Contents/MacOS/InLoop',
);
if (!existsSync(app)) throw new Error('build the app first: mac/build.sh');

const home = mkdtempSync(join(tmpdir(), 'inloop-timing-'));
const project = join(home, basename(resolve(src)));
cpSync(resolve(src), project, { recursive: true });
if (flag('--fresh-plan')) {
  // Imported here so the script still runs without a plan to refresh.
  const { openProject } = await import('../src/core/project/scaffold.js');
  const { PREPARED_FILE, inputsKey } = await import('../src/core/meeting/prepare.js');
  const { head } = await import('../src/core/project/git.js');
  process.env.INLOOP_HOME = home;
  const store = openProject(basename(project));
  const p = JSON.parse(store.read(PREPARED_FILE));
  p.head = await head(store.dir);
  p.planRevision = store.planRevision();
  p.inputs = inputsKey(store);
  store.write(PREPARED_FILE, JSON.stringify(p, null, 2));
}
const dbg = join(home, '.debug');
mkdirSync(dbg);
const logPath = join(homedir(), 'Library', 'Logs', 'In the Loop', 'shell.log');
const logStart = existsSync(logPath) ? statSync(logPath).size : 0;

const child: ChildProcess = spawn(app, [], {
  env: { ...process.env, INLOOP_HOME: home, INLOOP_DEBUG_DIR: dbg, INLOOP_FAKE_MIC: resolve(wav) },
  stdio: 'ignore',
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
async function js<T = unknown>(code: string, timeoutMs = 15_000): Promise<T> {
  const result = join(dbg, 'result.json');
  rmSync(result, { force: true });
  writeFileSync(join(dbg, 'cmd.js'), `// ${++n}\n${code}`);
  const until = Date.now() + timeoutMs + 5000;
  while (Date.now() < until) {
    await sleep(100);
    if (existsSync(result)) {
      await sleep(50);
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
const waitFor = (expr: string, ms: number) =>
  js<boolean>(
    `for (let i = 0; i < ${Math.ceil(ms / 200)}; i++) { if (${expr}) return true; await new Promise(r => setTimeout(r, 200)); } return false;`,
    ms,
  );

let joinedAt = 0;
let caps: [number, string][] = [];
let ok = false;
try {
  await sleep(3000);
  if (
    (await waitFor(`document.querySelector('.onboarding, .proj-item')`, 40_000)) &&
    (await waitFor(`document.querySelector('.onboarding')`, 500))
  )
    await js(
      `[...document.querySelectorAll('button')].find(b => /skip setup/i.test(b.textContent)).click(); return true;`,
    );
  await waitFor(`document.querySelector('.proj-item')`, 30_000);
  await js(`document.querySelector('.proj-item').click(); return true;`);
  await waitFor(`document.querySelector('.prejoin')`, 10_000);
  await sleep(waitS * 1000);
  joinedAt = await js<number>(
    // Also records each caption change, to check the caption follows the voice.
    `window.__caps = []; let last = ''; setInterval(() => { const t = document.querySelector('.cap-text')?.textContent ?? ''; if (t !== last) { last = t; window.__caps.push([Date.now(), t]); } }, 50); [...document.querySelectorAll('button')].find(b => /join now|join anyway|start a meeting/i.test(b.textContent)).click(); return Date.now();`,
  );
  await waitFor(`document.querySelector('.line.you')`, 120_000);
  ok = await waitFor(
    `document.querySelectorAll('.line.host').length >= 2 || document.querySelector('.ask')`,
    150_000,
  );
  // Let the reply's speech play out, so its sentences are in the log.
  await sleep(15_000);
  console.log(
    await js<string>(
      `return [...document.querySelectorAll('.line')].map(e => e.className.replace('line ', '') + ': ' + e.textContent).join('\\n') + (document.querySelector('.ask') ? '\\nask: ' + document.querySelector('.ask').textContent : '');`,
    ),
  );
  caps = await js<[number, string][]>('return window.__caps;');
} finally {
  child.kill();
}

const log = readFileSync(logPath).subarray(logStart).toString('utf8').split('\n');
const at = (l: string) => Date.parse(l.slice(0, l.indexOf(' ')));
const plays = log.filter((l) => /\[voice\] play a\d+/.test(l));
const firstPlay = plays.map(at).find((t) => t >= joinedAt);
const utter = log.find((l) => l.includes('[voice] utterance:'));
const afterUtter = utter ? plays.map(at).find((t) => t > at(utter)) : undefined;
const s = (ms?: number) => (ms === undefined ? 'n/a' : `${(ms / 1000).toFixed(2)} s`);
// The shell's log and the captions, in time order.
console.log(
  [
    ...log.filter((l) => /\[voice\] (play|speech a|utterance)/.test(l)),
    ...caps.map(([t, text]) => `${new Date(t).toISOString()} [caption] ${text.slice(0, 70)}`),
  ]
    .sort()
    .join('\n'),
);
console.log(`Join → first audio: ${s(firstPlay === undefined ? undefined : firstPlay - joinedAt)}`);
console.log(
  `End of speech → first audio: ${s(utter && afterUtter !== undefined ? afterUtter - at(utter) : undefined)}`,
);
if (!ok || flag('--keep'))
  console.log(`${ok ? '' : 'no reply to the voice turn; '}home kept: ${home}`);
else rmSync(home, { recursive: true, force: true });
