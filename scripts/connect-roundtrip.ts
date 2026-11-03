/**
 * Connect's round trip on a copy of a real home (ADR-041): pair, read encrypted snapshots, queue
 * a note while the Mac is stopped, drain it exactly once, revoke, turn Connect off. Prints the
 * operations it took, for the cost model.
 *
 *   scripts/with-emulators.sh npx tsx scripts/connect-roundtrip.ts <home> [project]   emulator
 *   npx tsx scripts/connect-roundtrip.ts <home> [project] --live                         real project, once
 *
 * The home is copied to a temp folder first (removed afterwards) and never written in place.
 */
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emulatorsFromEnv } from '../src/phone/firebase.js';
import { roundTrip } from '../test/connect-flow.js';

const args = process.argv.slice(2);
const live = args.includes('--live');
const [source, project = 'crumb'] = args.filter((a) => !a.startsWith('--'));
if (!source) {
  console.error('usage: connect-roundtrip.ts <home> [project] [--live]');
  process.exit(2);
}
const emulators = emulatorsFromEnv();
if (!live && !emulators) {
  console.error('No emulators: run it under scripts/with-emulators.sh, or pass --live.');
  process.exit(2);
}
const home = mkdtempSync(join(tmpdir(), 'inloop-connect-'));
let failed = false;
try {
  // Never the source's own Connect identity or keys: the round trip ends by deleting its
  // account (Codex review).
  cpSync(source, home, {
    recursive: true,
    filter: (src) => !/(^|\/)connect\.json$/.test(src),
  });
  process.env.INLOOP_HOME = home;
  console.log(`${live ? 'LIVE project' : 'emulator'}; scratch home ${home}`);
  const r = await roundTrip({
    home,
    project,
    ...(!live && emulators && { emulators }),
    log: (l) => console.log(l),
  });
  console.log(
    JSON.stringify(
      { macUid: r.macUid, phoneUid: r.phoneUid, mac: r.macOps, phone: r.phoneOps },
      null,
      2,
    ),
  );
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  if (!failed) rmSync(home, { recursive: true, force: true });
  else console.error(`kept ${home} for a look`);
}
process.exit(failed ? 1 : 0);
