import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { SHARED_DIR } from './files.js';
import type { Identity } from './identity.js';
import { QUIET_MS } from './shared.js';

/**
 * The builder rule for shared loops (ADR-091): whichever Mac took the meeting does the work.
 *
 * `.inloop-shared/builder.json` (shared, committed) names the Mac that holds the builder, the
 * meeting it's working from, and when it was last heard from. Only the holder's builder runs;
 * every other Mac only pulls. A meeting claims the builder when it starts, unless another Mac's
 * claim is still working (meeting or building); then this meeting queues behind it (`next`), and
 * the claim passes to it when that build is done. A claim with no word for two hours has gone
 * quiet: it can be taken over, only when the person says so, and still queues meetings until then.
 *
 * Each Mac's presence (`.inloop-shared/presence/<mac>.json`) says whether that Mac is in a
 * meeting on the loop now. Each Mac writes only its own file, so two Macs never conflict on one.
 */

export const CLAIM_FILE = `${SHARED_DIR}/builder.json`;
export const PRESENCE_DIR = `${SHARED_DIR}/presence`;

export interface Holder {
  person: string;
  mac: string;
  macName: string;
}

export interface Claim {
  v: 1;
  holder: Holder;
  /** The meeting whose work this is (absent for a takeover of none). */
  meetingId?: string;
  since: string;
  /** meeting: it's in the meeting now; building: working; done: finished and pushed. */
  state: 'meeting' | 'building' | 'done';
  /** Last word from the holder: set at each step, each commit pushed, and every few minutes. */
  heartbeat: string;
  /** Meetings that ended while this claim was live; the claim passes to the first when done. */
  next: (Holder & { meetingId?: string; at: string })[];
  /** It was taken over from a quiet Mac, with its person's yes. */
  takenOver?: { from: Holder; at: string };
}

export interface Presence {
  person: string;
  mac: string;
  macName: string;
  state: 'meeting' | 'idle';
  meetingId?: string;
  since: string;
  at: string;
}

/** A presence older than this is a Mac that went away mid-meeting: ignored. */
export const PRESENCE_STALE_MS = 3 * 60 * 60_000;

function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

export function parseClaim(text: string): Claim | undefined {
  try {
    const c = JSON.parse(text) as Claim;
    if (
      c.v !== 1 ||
      !c.holder?.mac ||
      !c.since ||
      !['meeting', 'building', 'done'].includes(c.state)
    )
      return undefined;
    return { ...c, next: Array.isArray(c.next) ? c.next : [] };
  } catch {
    return undefined;
  }
}

export function readClaim(dir: string): Claim | undefined {
  const f = join(dir, CLAIM_FILE);
  return existsSync(f) ? parseClaim(readFileSync(f, 'utf8')) : undefined;
}

export function writeClaim(dir: string, c: Claim): void {
  writeJson(join(dir, CLAIM_FILE), c);
}

export const holderOf = (me: Identity): Holder => ({
  person: me.person.id,
  mac: me.mac.id,
  macName: me.mac.name,
});

/** Still working (in the meeting or building), whether or not it's gone quiet. */
export const working = (c: Claim | undefined): c is Claim => Boolean(c && c.state !== 'done');

/** Working, and no word for two hours: another Mac may offer to take over. */
export function isQuiet(c: Claim | undefined, now: Date, lastHeard?: Date): boolean {
  if (!working(c)) return false;
  const heard = Math.max(Date.parse(c.heartbeat) || 0, lastHeard?.getTime() ?? 0);
  return now.getTime() - heard > QUIET_MS;
}

/** Working and heard from recently. */
export const isLive = (c: Claim | undefined, now: Date, lastHeard?: Date): boolean =>
  working(c) && !isQuiet(c, now, lastHeard);

export const isMine = (c: Claim | undefined, me: Identity) => c?.holder.mac === me.mac.id;

/** May this Mac's builder work on the loop? Only if it holds the claim (ADR-091). */
export const mayBuild = (c: Claim | undefined, me: Identity) => isMine(c, me);

/**
 * A meeting is starting on this Mac. It takes the builder, unless another Mac's claim is still
 * working; then it doesn't (yet): `behind` and the claim untouched. That holds even when the
 * claim has gone quiet: replacing it needs the person's yes (`takeOver`), never just a meeting
 * starting (Codex review, PR 105).
 */
export function claimForMeeting(
  dir: string,
  me: Identity,
  meetingId: string,
  now: Date,
): 'claimed' | 'behind' {
  const c = readClaim(dir);
  if (working(c) && !isMine(c, me)) return 'behind';
  writeClaim(dir, {
    v: 1,
    holder: holderOf(me),
    meetingId,
    since: now.toISOString(),
    state: 'meeting',
    heartbeat: now.toISOString(),
    // A queue behind an older claim carries over, without this Mac.
    next: (c?.next ?? []).filter((n) => n.mac !== me.mac.id),
  });
  return 'claimed';
}

/**
 * The meeting on this Mac ended. If this Mac holds the claim it moves to building. If another
 * Mac's claim is still live, this meeting joins the queue behind it. If that claim went done or
 * quiet meanwhile, a done one is taken (the work is this Mac's now), a quiet one isn't (that
 * needs the person's yes): it queues.
 */
export function meetingEnded(
  dir: string,
  me: Identity,
  meetingId: string,
  now: Date,
): 'building' | 'queued' {
  const c = readClaim(dir);
  const at = now.toISOString();
  if (isMine(c, me) || !working(c)) {
    writeClaim(dir, {
      v: 1,
      holder: holderOf(me),
      meetingId,
      since: isMine(c, me) && c ? c.since : at,
      state: 'building',
      heartbeat: at,
      next: (c?.next ?? []).filter((n) => n.mac !== me.mac.id),
    });
    return 'building';
  }
  if (!c.next.some((n) => n.mac === me.mac.id && n.meetingId === meetingId))
    c.next.push({ ...holderOf(me), meetingId, at });
  writeClaim(dir, c);
  return 'queued';
}

/** A heartbeat from the holder: it's still working. */
export function heartbeat(dir: string, me: Identity, now: Date): boolean {
  const c = readClaim(dir);
  if (!isMine(c, me) || !c) return false;
  writeClaim(dir, { ...c, heartbeat: now.toISOString() });
  return true;
}

/**
 * The holder's build is done (finished or stopped). The claim passes to the first meeting that
 * queued behind it, which starts building when its Mac next pulls; else it stays with this Mac,
 * done (so a retry here may still build).
 */
export function buildDone(dir: string, me: Identity, now: Date): 'done' | 'passed' {
  const c = readClaim(dir);
  if (!c || !isMine(c, me)) return 'done';
  const at = now.toISOString();
  const [first, ...rest] = c.next;
  if (first) {
    writeClaim(dir, {
      v: 1,
      holder: { person: first.person, mac: first.mac, macName: first.macName },
      ...(first.meetingId && { meetingId: first.meetingId }),
      since: at,
      state: 'building',
      heartbeat: at,
      next: rest,
    });
    return 'passed';
  }
  writeClaim(dir, { ...c, state: 'done', heartbeat: at });
  return 'done';
}

/** The person said yes: this Mac takes the quiet Mac's work over. */
export function takeOver(dir: string, me: Identity, now: Date): Claim {
  const c = readClaim(dir);
  if (!c || isMine(c, me)) throw new Error('This Mac already has the work.');
  if (!isQuiet(c, now)) throw new Error(`${c.holder.macName} is still working on it.`);
  const at = now.toISOString();
  const taken: Claim = {
    v: 1,
    holder: holderOf(me),
    ...(c.meetingId && { meetingId: c.meetingId }),
    since: at,
    state: 'building',
    heartbeat: at,
    next: c.next.filter((n) => n.mac !== me.mac.id),
    takenOver: { from: c.holder, at },
  };
  writeClaim(dir, taken);
  return taken;
}

/**
 * Two Macs changed the claim at once (a merge conflict). Deterministic, so both Macs get the same
 * answer:
 * - a takeover beats the claim it took over;
 * - else a live claim beats one that isn't (done or quiet);
 * - two live claims: the earlier one wins and the later one queues behind it;
 * - neither live: the later one wins.
 * The queues are joined. Nothing is dropped: a losing claim that was still working queues.
 */
export function mergeClaims(a: Claim, b: Claim, now: Date): Claim {
  const tookOver = (x: Claim, y: Claim) =>
    x.takenOver?.from.mac === y.holder.mac && x.meetingId === y.meetingId;
  let win: Claim;
  let lose: Claim;
  if (a.holder.mac === b.holder.mac) {
    [win, lose] = Date.parse(a.heartbeat) >= Date.parse(b.heartbeat) ? [a, b] : [b, a];
    // The same Mac: just its later word, with both queues.
    return { ...win, next: joinQueues(win.next, lose.next, win.holder.mac) };
  }
  if (tookOver(a, b)) [win, lose] = [a, b];
  else if (tookOver(b, a)) [win, lose] = [b, a];
  else {
    const la = isLive(a, now);
    const lb = isLive(b, now);
    if (la !== lb) [win, lose] = la ? [a, b] : [b, a];
    else if (la) [win, lose] = Date.parse(a.since) <= Date.parse(b.since) ? [a, b] : [b, a];
    else [win, lose] = Date.parse(a.since) >= Date.parse(b.since) ? [a, b] : [b, a];
  }
  const queued =
    working(lose) && !tookOver(win, lose)
      ? [{ ...lose.holder, ...(lose.meetingId && { meetingId: lose.meetingId }), at: lose.since }]
      : [];
  return { ...win, next: joinQueues(win.next, [...queued, ...lose.next], win.holder.mac) };
}

function joinQueues(a: Claim['next'], b: Claim['next'], holder: string): Claim['next'] {
  const out: Claim['next'] = [];
  for (const n of [...a, ...b]) {
    if (n.mac === holder) continue;
    if (out.some((o) => o.mac === n.mac && o.meetingId === n.meetingId)) continue;
    out.push(n);
  }
  return out.sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
}

// ── presence ────────────────────────────────────────────────────────────────────────────────

export const presenceFile = (mac: string) => `${PRESENCE_DIR}/${mac}.json`;

export function setPresence(
  dir: string,
  me: Identity,
  state: Presence['state'],
  now: Date,
  meetingId?: string,
): void {
  writeJson(join(dir, presenceFile(me.mac.id)), {
    person: me.person.id,
    mac: me.mac.id,
    macName: me.mac.name,
    state,
    ...(meetingId && { meetingId }),
    since: now.toISOString(),
    at: now.toISOString(),
  } satisfies Presence);
}

/** Other Macs in a meeting on this loop now (fresh presences only). */
export function othersMeeting(dir: string, me: Identity, now: Date): Presence[] {
  const d = join(dir, PRESENCE_DIR);
  if (!existsSync(d)) return [];
  const out: Presence[] = [];
  for (const f of readdirSync(d)) {
    if (!f.endsWith('.json')) continue;
    try {
      const p = JSON.parse(readFileSync(join(d, f), 'utf8')) as Presence;
      if (p.mac === me.mac.id || p.state !== 'meeting') continue;
      if (now.getTime() - Date.parse(p.at) > PRESENCE_STALE_MS) continue;
      out.push(p);
    } catch {
      // a torn or hand-edited file: no presence
    }
  }
  return out;
}
