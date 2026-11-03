import { stopKokoro, workerEngine } from '../../src/core/voice/kokoro.js';

/**
 * A process that quits while its voice worker is inside onnxruntime, as the service does when
 * the app quits mid-sentence. Run by `test/voice-exit.test.ts`:
 *
 *   tsx test/voice-exit/quit.ts <how> <ms>
 *
 * how: `stop` quits the way the service does (stopKokoro, then exit); `exit` exits straight
 * away, as the service did before (the crash); `slow-load` gives up on a worker whose warm-up
 * is still running, as the 45 s ready deadline did, then quits.
 */
const [how = 'stop', ms = '1500'] = process.argv.slice(2);
const entry = new URL('./busy-worker.ts', import.meta.url);
const say = (s: string) => console.error(`[quit] ${s}`);

if (how === 'slow-load') {
  await workerEngine(entry, { readyTimeoutMs: 1500 }).then(
    () => say('ready (too soon: the warm-up should still be running)'),
    (err: Error) => say(`gave up: ${err.message}`),
  );
  await stopKokoro();
  say('stopped');
  process.exit(0);
}

const tts = await workerEngine(entry, { readyTimeoutMs: 60_000 });
say('ready');
// One sentence in progress and one waiting behind it. Each takes `ms`, well past the 300 ms wait.
const made = [tts.generate(ms, { voice: 'x' }), tts.generate(ms, { voice: 'x' })];
for (const p of made)
  p.then(
    () => say('made'),
    (err: Error) => say(`not made: ${err.message}`),
  );
await new Promise((r) => setTimeout(r, 300));
if (how === 'stop') await stopKokoro();
say('exiting');
process.exit(0);
