/**
 * Connect end to end with the real iOS code (ADR-041, ADR-048): this script is the Mac (the
 * real `ConnectMac` and `PhoneHub` on a scratch copy of a home), and the Swift `CloudTransport`
 * in `CloudEmulatorTests` is the phone. They take turns through files in a temp folder:
 *
 *   Mac: Connect on, invite                    → link
 *   phone: claim, wait                         ← Mac approves (named "E2E iPhone"), starts relaying
 *   phone: Today and a loop decrypted          → ready-for-stop
 *   Mac: stops (asleep)                        → mac-stopped
 *   phone: sees "asleep", queues a note        → note-queued (it is in the relay, not applied)
 *   Mac: starts again, drains the mailbox      → mac-started
 *   phone: the outbox shows it sent; listens   → listening
 *   Mac: a meeting: a line, then meeting-ended
 *   phone: follows it through meeting-ended, leaves Connect (deletes its account) → done
 *   Mac: the note is in feedback.md exactly once; Connect off (everything deleted)
 *
 *   scripts/with-emulators.sh npx tsx scripts/ios-connect-e2e.ts [home] [project]
 *   npx tsx scripts/ios-connect-e2e.ts [home] [project] --live      the real project, once
 *
 * The home (default: the main checkout's scratch/home) is copied to a temp folder, removed after
 * (kept only when the run fails, for a look).
 */
import { execSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { ConnectMac } from '../src/phone/cloud.js';
import { inviteParams } from '../src/phone/cloud-model.js';
import { emulatorsFromEnv } from '../src/phone/firebase.js';
import { PhoneHub } from '../src/phone/hub.js';
import { CommandLedger } from '../src/phone/ledger.js';
import { scratchService } from '../test/connect-flow.js';

const args = process.argv.slice(2);
const live = args.includes('--live');
const root = resolve(import.meta.dirname, '..');
// The main checkout's scratch home (worktrees share it).
const mainCheckout = dirname(
  execSync('git rev-parse --path-format=absolute --git-common-dir', { cwd: root })
    .toString()
    .trim(),
);
const [source = join(mainCheckout, 'scratch/home'), project = 'crumb'] = args.filter(
  (a) => !a.startsWith('--'),
);
const emulators = emulatorsFromEnv();
if (!live && !emulators) {
  console.error('No emulators: run it under scripts/with-emulators.sh, or pass --live.');
  process.exit(2);
}
if (!existsSync(join(source, project))) {
  console.error(`No ${project} in ${source}.`);
  process.exit(2);
}

const home = mkdtempSync(join(tmpdir(), 'inloop-ios-connect-'));
const turns = mkdtempSync(join(tmpdir(), 'inloop-ios-turns-'));
cpSync(source, home, { recursive: true, filter: (src) => !/(^|\/)connect\.json$/.test(src) });
process.env.INLOOP_HOME = home;

const log = (l: string) => console.log(`[mac] ${l}`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const turn = (name: string) => writeFileSync(join(turns, name), String(Date.now()));
async function until(name: string, ms = 120_000): Promise<void> {
  const end = Date.now() + ms;
  while (!existsSync(join(turns, name))) {
    if (Date.now() > end) throw new Error(`the phone never got to "${name}"`);
    if (phoneExit !== undefined)
      throw new Error(`the phone stopped (exit ${phoneExit}) before "${name}"`);
    await wait(200);
  }
}

const service = scratchService();
const hub = new PhoneHub({
  service,
  ledger: new CommandLedger(join(home, 'phone-ledger.json')),
  mac: 'Scratch Mac',
  coalesceMs: 50,
  snapshotDelayMs: 100,
});
const mkMac = () =>
  new ConnectMac({ hub, home, ...(emulators && !live && { emulators }), eventsMs: 100, log });
let mac = mkMac();
const note = `iOS Connect e2e ${Date.now().toString(36)}: make the button green.`;
const feedback = () =>
  readFileSync(join(home, project, 'feedback.md'), 'utf8').split(note).length - 1;
let phoneExit: number | undefined;
let failed = false;

try {
  await mac.enable('Scratch Mac');
  const invite = await mac.createInvite();
  const link = `inloop://pair?mac=Scratch%20Mac&hosts=&port=1&id=e2e&secret=e2e-secret-not-for-the-lan-0000&${new URLSearchParams(inviteParams(invite))}`;
  writeFileSync(join(turns, 'link'), link);
  log(`Connect on (${live ? 'LIVE project' : 'emulator'}), invite ${invite.invite.slice(0, 6)}…`);

  const env = {
    ...process.env,
    INLOOP_CONNECT_E2E: turns,
    INLOOP_E2E_PROJECT: project,
    INLOOP_E2E_NOTE: note,
    ...(live && { INLOOP_E2E_LIVE: '1' }),
  };
  const phone = spawn(
    'swift',
    [
      'test',
      '--package-path',
      join(root, 'ios/Packages/InLoopKit'),
      '--filter',
      'CloudEmulatorTests',
    ],
    { env, stdio: 'inherit' },
  );
  const phoneDone = new Promise<number>((r) =>
    phone.on('exit', (code) => {
      phoneExit = code ?? 1;
      r(phoneExit);
    }),
  );

  // The approve card: the first verified claim, if it's the phone we expect.
  for (const end = Date.now() + 15 * 60_000; ; ) {
    if (Date.now() > end) throw new Error('no claim came');
    if (phoneExit !== undefined)
      throw new Error(`the phone stopped (exit ${phoneExit}) before claiming`);
    const [claim] = await mac.claims(invite.invite);
    if (claim) {
      if (claim.label !== 'E2E iPhone') throw new Error(`claim from "${claim.label}"`);
      await mac.approve(invite.invite, claim.phone);
      log(`approved ${claim.label} (${claim.phone.slice(0, 6)}…)`);
      break;
    }
    await wait(1000);
  }
  await mac.start();
  await mac.publish('loop', project);
  log('relaying; Today and the loop published');

  await until('ready-for-stop');
  await mac.stop();
  turn('mac-stopped');
  log('stopped (asleep)');

  await until('note-queued');
  await wait(500);
  if (feedback() !== 0) throw new Error('the note was applied while the Mac was off');
  mac = mkMac();
  await mac.start();
  turn('mac-started');
  log('started again; draining');

  await until('listening');
  await wait(1500);
  hub.publish({ type: 'host', text: 'Hello from the scratch Mac.' } as never);
  await wait(600);
  hub.publish({ type: 'meeting-ended', meetingId: 'e2e-meeting' } as never);
  log('a meeting: one line, then meeting-ended');

  const code = await phoneDone;
  if (code !== 0) throw new Error(`the phone's tests failed (exit ${code})`);
  const n = feedback();
  if (n !== 1) throw new Error(`the note is in feedback.md ${n} times, not once`);
  log('the note is in feedback.md exactly once');
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  await mac.stop().catch(() => {});
  try {
    const off = mkMac();
    await off.disable();
    log('Connect off: the Mac’s documents and anonymous account deleted');
  } catch (err) {
    console.error(`cleanup: ${(err as Error).message}`);
    failed = true;
  }
  hub.close();
  service.shutdown();
  rmSync(turns, { recursive: true, force: true });
  if (!failed) rmSync(home, { recursive: true, force: true });
  else console.error(`kept ${home} for a look`);
}
console.log(failed ? 'FAILED' : 'PASSED');
process.exit(failed ? 1 : 0);
