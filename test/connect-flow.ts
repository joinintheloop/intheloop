import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deleteUser } from 'firebase/auth';
import type { ProjectSummary } from '../src/app/shared/ipc.js';
import { openProject } from '../src/core/project/scaffold.js';
import { ConnectMac, type Ops } from '../src/phone/cloud.js';
import { ConnectPhone } from '../src/phone/cloud-phone.js';
import type { Emulators } from '../src/phone/firebase.js';
import { PhoneHub, type PhoneService } from '../src/phone/hub.js';
import { CommandLedger } from '../src/phone/ledger.js';
import { envelope, type HomeSnapshot, type LoopSnapshot } from '../src/phone/protocol.js';
import { InLoopService } from '../src/service/service.js';

/**
 * Connect end to end (ADR-041), shared by `test/connect-cloud.test.ts` (emulator) and
 * `scripts/connect-roundtrip.ts` (emulator or the real project, once): a Mac on a scratch home
 * turns Connect on and invites; a Node "phone" with the same crypto as iOS claims, is approved,
 * reads the encrypted Today and a loop; queues a note while the Mac is stopped; the Mac starts,
 * the note lands in feedback.md exactly once and the receipt comes back; a resend gets
 * `repeat`; revoking cuts the phone off; turning Connect off deletes everything.
 *
 * INLOOP_HOME must already point at the scratch home (the hub's snapshots read it).
 */
export interface FlowResult {
  steps: string[];
  macOps: Ops;
  phoneOps: { reads: number; writes: number };
  phoneUid: string;
  macUid: string;
  invites: string[];
  noteCount: number;
}

/** The real service for reading, but a note only writes feedback.md: no builder, no Claude. */
export function scratchService(): PhoneService & { shutdown(): void } {
  const real = new InLoopService({ emit: () => {}, allowPromote: false, noSpeech: true });
  return {
    get inMeeting() {
      return false;
    },
    liveMeeting: () => undefined,
    summary: (name: string): Promise<ProjectSummary> => real.summary(name),
    async call(method, args) {
      if (method === 'work:note') {
        const fb = openProject(String(args[0])).addFeedback({
          text: String(args[1]),
          meetingId: 'between-meetings',
        });
        return { id: fb.id, building: false };
      }
      return real.call(method, args);
    },
    shutdown: () => real.shutdown(),
  };
}

const check = (ok: unknown, what: string) => {
  if (!ok) throw new Error(`round trip failed: ${what}`);
};

const denied = async (p: Promise<unknown>) => {
  try {
    await p;
    return false;
  } catch (err) {
    return (err as { code?: string }).code === 'permission-denied';
  }
};

export async function roundTrip(o: {
  home: string;
  project: string;
  emulators?: Emulators;
  log?: (l: string) => void;
}): Promise<FlowResult> {
  if (existsSync(join(o.home, 'connect.json')))
    throw new Error('This home already has a Connect identity; the round trip would delete it.');
  const steps: string[] = [];
  const step = (s: string) => {
    steps.push(s);
    o.log?.(`✓ ${s}`);
  };
  const service = scratchService();
  const hub = new PhoneHub({
    service,
    ledger: new CommandLedger(join(o.home, 'phone-ledger.json')),
    mac: 'Scratch Mac',
    coalesceMs: 50,
    snapshotDelayMs: 100,
  });
  const em = o.emulators && { emulators: o.emulators };
  const mkMac = () => new ConnectMac({ hub, home: o.home, ...em, eventsMs: 100 });
  let mac = mkMac();
  const macOps: Ops = { reads: 0, writes: 0, deletes: 0, bytes: 0, commands: 0 };
  const addOps = (m: ConnectMac) => {
    for (const k of Object.keys(macOps) as (keyof Ops)[]) macOps[k] += m.total[k];
  };
  const phoneOps = { reads: 0, writes: 0 };
  const phone = await ConnectPhone.open({ name: `phone-${Date.now()}`, ...em });
  const feedback = () => readFileSync(join(o.home, o.project, 'feedback.md'), 'utf8');
  const note = `Connect round trip ${Date.now().toString(36)}: make the button green.`;
  try {
    await mac.enable('Scratch Mac');
    const macUid = mac.status().uid!;
    step(`Connect on: users/${macUid.slice(0, 6)}… and the Mac created`);

    const invite = await mac.createInvite();
    await phone.claim(invite, 'Test iPhone');
    phoneOps.reads += 1;
    phoneOps.writes += 1;
    const claims = await mac.claims(invite.invite);
    check(claims.length === 1 && claims[0]!.phone === phone.uid, 'one verified claim');
    check(claims[0]!.label === 'Test iPhone', 'claim label');
    await mac.approve(invite.invite, phone.uid);
    await phone.waitForApproval(20_000);
    phoneOps.reads += 3;
    check(phone.spaceKeys.size === 1, 'phone unwrapped the space key');
    step('phone claimed, Mac verified and approved in one transaction, phone unwrapped the key');

    await mac.start();
    const home = await phone.snapshot('home');
    phoneOps.reads += 1;
    check(home?.body.kind === 'snapshot' && home.body.name === 'home', 'home snapshot decrypts');
    const data = (home!.body as { data: HomeSnapshot }).data;
    const loop = data.loops.find((l) => l.name === o.project) as
      | (HomeSnapshot['loops'][number] & { cloudId?: string })
      | undefined;
    check(loop?.cloudId, `home lists ${o.project} with its opaque id`);
    await mac.publish('loop', o.project);
    const detail = await phone.snapshot(loop!.cloudId);
    phoneOps.reads += 1;
    check(
      (detail?.body as { data?: LoopSnapshot } | undefined)?.data?.loop.name === o.project,
      'loop snapshot decrypts',
    );
    step(`phone decrypted Today (${data.loops.length} loops) and ${o.project}'s loop snapshot`);

    hub.publish({ type: 'host', text: 'Hello from the scratch Mac.' });
    hub.publish({ type: 'presence', presence: 'listening' });
    await new Promise((r) => setTimeout(r, 1200));
    const events = await phone.liveEvents();
    phoneOps.reads += 2;
    check(
      events.some((e) => e.body.kind === 'events' && e.body.events.some((x) => x.type === 'host')),
      'live events decrypt',
    );
    step(`phone decrypted ${events.length} live event batch(es)`);

    await mac.stop();
    addOps(mac);
    const asleep = await phone.presence();
    phoneOps.reads += 1;
    check(!asleep.awake, 'phone sees the Mac asleep');
    const before = feedback().split(note).length - 1;
    const call = envelope('phone', { kind: 'call', method: 'work:note', args: [o.project, note] });
    const C = await phone.send(
      'work:note',
      call.body.kind === 'call' ? call.body.args : [],
      'durable',
      call,
    );
    phoneOps.reads += 1;
    phoneOps.writes += 1;
    // A retry before the Mac has seen it (a lost acknowledgement): already queued, not an error.
    check((await phone.send('work:note', [], 'durable', call)) === C, 'pending retry accepted');
    phoneOps.reads += 3;
    phoneOps.writes += 1;
    await new Promise((r) => setTimeout(r, 500));
    check(feedback().split(note).length - 1 === before, 'nothing applied while the Mac is off');
    step('phone queued a note while the Mac was stopped (and a retry of it was accepted)');

    mac = mkMac();
    await mac.start();
    const receipt = await phone.waitForReceipt(C, 20_000);
    phoneOps.reads += 2;
    check(receipt.body.kind === 'result' && receipt.body.ok && !receipt.body.repeat, 'receipt ok');
    const count1 = feedback().split(note).length - 1;
    check(count1 === 1, `note in feedback.md once (got ${count1})`);
    step('Mac started, drained the note into feedback.md once, receipt came back');

    // The phone never saw the answer and sends the same command again.
    await phone.send('work:note', [], 'durable', call);
    phoneOps.reads += 1;
    phoneOps.writes += 1;
    await new Promise((r) => setTimeout(r, 1500));
    const again = await phone.waitForReceipt(C, 20_000);
    phoneOps.reads += 2;
    check(again.body.kind === 'result' && again.body.repeat === true, 'resend answered as repeat');
    const count2 = feedback().split(note).length - 1;
    check(count2 === 1, `still once after a resend (got ${count2})`);
    step('a resend of the same command id got repeat: true and no second note');

    await mac.revoke(phone.uid);
    check(await denied(phone.snapshot('home')), 'revoked phone cannot read');
    check(
      await denied(phone.send('work:note', [o.project, 'after revoke'], 'durable')),
      'revoked phone cannot send',
    );
    phoneOps.reads += 2;
    step('revoked: the phone can neither read nor send; epoch rotated');

    await mac.stop();
    addOps(mac);
    mac = mkMac();
    await mac.disable();
    addOps(mac);
    step('Connect off: every document and the Mac’s anonymous account deleted');
    return {
      steps,
      macOps,
      phoneOps,
      phoneUid: phone.uid,
      macUid,
      invites: [invite.invite],
      noteCount: count2,
    };
  } finally {
    await mac.stop().catch(() => {});
    await deleteUser(phone.session.user).catch((err: Error) =>
      o.log?.(`phone user: ${err.message}`),
    );
    await phone.close();
    hub.close();
    service.shutdown();
  }
}
