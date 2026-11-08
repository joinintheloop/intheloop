/**
 * Measures how quickly the native Mac app speaks: Join → first sound, and the end of the
 * person's speech → the first sound of the reply. With the orb presenting (the default), also how
 * quickly it turns to listen: the mic hearing you start → the orb stopped and turning towards
 * you (#38, target under 500 ms). Drives the app like mac-smoke (INLOOP_FAKE_MIC
 * stands in for the microphone) and reads the times from the shell log, which has milliseconds.
 * A short host meeting, so a little plan usage.
 *
 *   npm run app:build && mac/build.sh && npx tsx scripts/voice-timing.ts <project-dir> <wav> [--fresh-plan] [--wait <s>]
 *
 * `--fresh-plan` marks the project's prepared meeting plan (ADR-016) as written for the project
 * as it is now, so a copied project opens with its prepared words. `--wait` is how long to stay
 * on the pre-join screen before joining (default 6 s, about what a person takes). `--keep` keeps
 * the throwaway home (its trace) to look at. `<wav>` can be several absolute paths joined by ":",
 * played one per turn (a sentence, then "B." for the card it brings up); `--settle <s>` waits
 * longer after the reply (default 15 s) so the later turns happen. `--host <model>` sets the
 * model that hosts the meeting (ADR-076), to compare Haiku and Sonnet. With the bridge on (the
 * default, ADR-078) it also prints when its line sounded and when Claude's own first words did;
 * `--no-bridge` turns it off. With `INLOOP_WORKER=fake:<ms>` and a question the host hands to Claude,
 * it also prints when the hand-off line and Claude's answer sounded (ADR-093).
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
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const [src, wav] = args.filter(
  (a, i) =>
    !a.startsWith('--') &&
    args[i - 1] !== '--wait' &&
    args[i - 1] !== '--settle' &&
    args[i - 1] !== '--host',
);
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
const hostModel = opt('--host');
// `--no-bridge` turns off the line said while Claude writes (ADR-078), to compare.
if (hostModel || flag('--no-bridge'))
  writeFileSync(
    join(home, 'config.json'),
    `${JSON.stringify({
      ...(hostModel && { models: { host: hostModel } }),
      ...(flag('--no-bridge') && { meeting: { bridge: false } }),
    })}\n`,
  );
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
// The app logs into the throwaway home (INLOOP_LOG_DIR below), not the owner's shell.log.
const logDir = join(home, '.logs');
mkdirSync(logDir);
const logPath = join(logDir, 'shell.log');
const logStart = existsSync(logPath) ? statSync(logPath).size : 0;

const child: ChildProcess = spawn(app, [], {
  env: {
    ...process.env,
    INLOOP_HOME: home,
    INLOOP_DEBUG_DIR: dbg,
    INLOOP_LOG_DIR: logDir,
    // A second Mac a paired iPhone must not find (as mac-smoke).
    INLOOP_PHONE_ADVERTISE: '0',
    INLOOP_FAKE_MIC: wav
      .split(':')
      .map((w) => resolve(w))
      .join(':'),
  },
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
  // A project in the sidebar opens its page (ADR-087); the meeting starts from its Join.
  await waitFor(`document.querySelector('.landing .nextup-actions button, .prejoin')`, 20_000);
  await js(
    `document.querySelector('.prejoin') || document.querySelector('.landing .nextup-actions button').click(); return true;`,
  );
  await waitFor(`document.querySelector('.prejoin')`, 20_000);
  await sleep(waitS * 1000);
  joinedAt = await js<number>(
    // Also records each caption change, to check the caption follows the voice.
    // And what the room says Claude is doing (its read-out line), to time "Thinking".
    `window.__caps = []; let last = '', lastState = '', lastHost = '', lastStage = ''; setInterval(() => { const all = document.querySelectorAll('.cap-text'); const t = all[all.length - 1]?.textContent ?? ''; if (t !== last) { last = t; window.__caps.push([Date.now(), t]); } const hs = document.querySelectorAll('.cap-text.host'); const h = hs[hs.length - 1]?.textContent ?? ''; if (h !== lastHost) { lastHost = h; window.__caps.push([Date.now(), '[host] ' + h]); } const st = [...document.querySelectorAll('.sr-only, .presence-label')].map(e => e.textContent).find(x => /^Claude, /.test(x) || /^(Speaking|Thinking|Listening|Writing)/.test(x)) ?? ''; if (st !== lastState) { lastState = st; window.__caps.push([Date.now(), '[state] ' + st]); } const fr = document.querySelector('.work-frame iframe'); const bd = document.querySelector('.stage-content .board'); const sg = document.querySelector('.ready-board') ? 'waiting: ' + (document.querySelector('.ready-line')?.textContent ?? '') : fr ? 'site ' + (fr.getAttribute('src') ?? '').replace(/^https?:\\/\\/[^/]+/, '') : bd ? 'board ' + bd.className + ' ' + (bd.textContent ?? '').slice(0, 40) : ''; if (sg !== lastStage) { lastStage = sg; window.__caps.push([Date.now(), '[stage] ' + sg]); } }, 50); (document.querySelector('.prejoin button.join') ?? [...document.querySelectorAll('button')].find(b => /join now|join anyway|start a meeting/i.test(b.textContent))).click(); return Date.now();`,
  );
  await waitFor(`document.querySelector('.msg.you')`, 120_000);
  ok = await waitFor(
    `document.querySelectorAll('.msg.host').length >= 2 || document.querySelector('.ask')`,
    150_000,
  );
  // Let the reply's speech play out, so its sentences are in the log (longer with --settle, for
  // a second recording that answers the card the reply brings up).
  await sleep(Number(opt('--settle') ?? 15) * 1000);
  console.log(
    await js<string>(
      `return [...document.querySelectorAll('.msg')].map(e => e.className.replace('msg ', '') + ': ' + e.textContent).join('\\n') + (document.querySelector('.ask') ? '\\nask: ' + document.querySelector('.ask').textContent : '');`,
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
    ...log.filter((l) => /\[voice\] (play|speech a|utterance|hearing you)|\[orb\]/.test(l)),
    ...caps.map(([t, text]) => `${new Date(t).toISOString()} [caption] ${text.slice(0, 70)}`),
  ]
    .sort()
    .join('\n'),
);
// The stage at the start (the waiting board, then each thing put up), from Join.
const stages = caps.filter(([, text]) => text.startsWith('[stage] '));
for (const [t, text] of stages)
  console.log(`Join → ${text.slice(8, 90) || '(nothing)'}: ${s(t - joinedAt)}`);
const firstStage = stages.find(([, text]) => !/^\[stage\] (waiting|$)/.test(text));
console.log(
  `Join → first stage: ${s(firstStage ? firstStage[0] - joinedAt : undefined)} (${stages.filter(([, text]) => !/^\[stage\] (waiting|$)/.test(text)).length} stage renders before the reply)`,
);
const firstWords = caps.find(
  ([t, text]) => t >= joinedAt && text.startsWith('[host] ') && text.length > 7,
);
console.log(
  `Join → Claude's first sentence (caption): ${s(firstWords ? firstWords[0] - joinedAt : undefined)}`,
);
console.log(`Join → first audio: ${s(firstPlay === undefined ? undefined : firstPlay - joinedAt)}`);
console.log(
  `End of speech → first audio: ${s(utter && afterUtter !== undefined ? afterUtter - at(utter) : undefined)}`,
);
// What the room showed in that gap: Claude thinking, and your words.
const after = (re: RegExp) =>
  utter ? caps.find(([t, text]) => t >= at(utter) && re.test(text))?.[0] : undefined;
const since = (t?: number) => (utter && t !== undefined ? t - at(utter) : undefined);
console.log(`End of speech → shown thinking: ${s(since(after(/^\[state\] .*Thinking/)))}`);
// With the bridge on (ADR-078), the first sound is its line; Claude's own first words follow.
const { BRIDGE_ACKS, BRIDGE_SHORT, BRIDGE_STILL } = await import('../src/core/meeting/bridge.js');
const bridgeLines = new Set<string>([...BRIDGE_ACKS, ...BRIDGE_SHORT, ...BRIDGE_STILL]);
const hostCaps = caps.filter(
  ([t, text]) => utter && t >= at(utter) && text.startsWith('[host] ') && text.length > 7,
);
const bridgeAt = hostCaps.find(([, text]) => bridgeLines.has(text.slice(7).trim()));
// Claude's own first sound: its first caption that isn't the bridge, or (a card's words aren't
// captioned) the room turning to "Speaking" again after the bridge line gave way to "Thinking".
const captionAt = hostCaps.find(
  ([, text]) => !bridgeLines.has(text.slice(7).trim()) && !/^Thinking/.test(text.slice(7)),
)?.[0];
const states = caps.filter(([t, text]) => utter && t >= at(utter) && text.startsWith('[state]'));
const from = bridgeAt ? bridgeAt[0] + 100 : 0;
const thinkingAgain = states.find(([t, text]) => t >= from && /Thinking/.test(text))?.[0];
const speakingAt =
  thinkingAgain === undefined
    ? undefined
    : states.find(([t, text]) => t > thinkingAgain && /Speaking/.test(text))?.[0];
const claudeT = [captionAt, speakingAt].filter((t): t is number => t !== undefined);
const claudeAt = claudeT.length ? [Math.min(...claudeT)] : undefined;
console.log(
  `End of speech → bridge line: ${bridgeAt ? `${s(since(bridgeAt[0]))} ("${bridgeAt[1]}")` : 'none'}`,
);
console.log(`End of speech → Claude's first words (caption): ${s(since(claudeAt?.[0]))}`);
console.log(`End of speech → your words: ${s(since(after(/^(?!\[state\])\w/)))}`);
// A question handed to Claude in the background (ADR-093; run with INLOOP_WORKER=fake:<ms> for
// a free worker): when the app's hand-off line sounded, and when Claude's answer did.
const { HANDOFF_LINES, HANDOFF_PARKED } = await import('../src/core/meeting/delivery.js');
const handoffs = new Set<string>([...HANDOFF_LINES, ...HANDOFF_PARKED]);
const handoffAt = hostCaps.find(([, text]) =>
  [...handoffs].some(
    (h) => h.startsWith(text.slice(7).trim()) || text.slice(7).trim().startsWith(h.split('.')[0]!),
  ),
);
const answerAt = hostCaps.find(([, text]) =>
  /^Claude's back on|^A correction from Claude|^The rest of Claude/.test(text.slice(7)),
);
console.log(
  `End of speech → hand-off line (caption): ${handoffAt ? `${s(since(handoffAt[0]))} ("${handoffAt[1].slice(7, 80)}")` : 'none'}`,
);
console.log(
  `End of speech → Claude's answer (caption): ${answerAt ? `${s(since(answerAt[0]))} ("${answerAt[1].slice(7, 90)}")` : 'none'}`,
);
const jobLines = log.filter((l) => /\[jobs\]/.test(l));
if (jobLines.length) console.log(jobLines.join('\n'));
// Turn and listen: each time the mic heard you start, how long until the orb turned to you.
const turns = log
  .filter((l) => l.includes('[voice] hearing you'))
  .map((l) => {
    const heard = at(l);
    const turned = log
      .filter((m) => m.includes('[orb] listening'))
      .map(at)
      .find((t) => t >= heard && t - heard < 3000);
    return turned === undefined ? undefined : turned - heard;
  });
console.log(
  `You start → orb listening: ${turns.length ? turns.map((ms) => (ms === undefined ? 'no turn' : `${ms} ms`)).join(', ') : 'n/a'}`,
);
if (!ok || flag('--keep'))
  console.log(`${ok ? '' : 'no reply to the voice turn; '}home kept: ${home}`);
else rmSync(home, { recursive: true, force: true });
