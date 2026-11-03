import { runGit } from '../project/git.js';
import { type Item, parseItem } from '../project/items.js';
import { kindOf } from '../work/render.js';
import { readClaim } from './claim.js';
import { type Identity, personView, readMembers } from './identity.js';
import type { ElsewhereCard } from './shared.js';
import { BOOKKEEPING, readLocal } from './sync.js';

/**
 * "Done on Sam's Mac" (ADR-091): what another Mac's work brought in since this person last
 * looked. Read from git (the commits since `seenHead`, by their `InLoop-By` trailer), so it's the
 * same whether the work arrived in one pull or over days offline.
 */

export interface InCommit {
  sha: string;
  at: number;
  subject: string;
  by: string;
  mac: string;
  run?: string;
  meeting?: string;
  event?: string;
  files: string[];
}

/** The non-merge commits in `since..HEAD`, newest first, with what each touched. */
export async function commitsSince(dir: string, since?: string): Promise<InCommit[]> {
  const fmt =
    '%x1e%H%x1f%ct%x1f%s%x1f%(trailers:key=InLoop-By,valueonly)%x1f%(trailers:key=InLoop-Mac,valueonly)%x1f%(trailers:key=InLoop-Run,valueonly)%x1f%(trailers:key=InLoop-Meeting,valueonly)%x1f%(trailers:key=InLoop-Event,valueonly)%x1f';
  const range = since ? [`${since}..HEAD`] : ['-n', '50', 'HEAD'];
  const r = await runGit(dir, ['log', '--no-merges', '--name-only', `--format=${fmt}`, ...range], {
    allowFail: true,
    raw: true,
  });
  if (r.exitCode !== 0) return [];
  return r.stdout
    .split('\x1e')
    .filter((x) => x.trim())
    .map((rec) => {
      const f = rec.split('\x1f');
      const t = (i: number) => (f[i] ?? '').trim();
      return {
        sha: t(0),
        at: Number(t(1)) * 1000,
        subject: t(2),
        by: t(3),
        mac: t(4),
        ...(t(5) && { run: t(5) }),
        ...(t(6) && { meeting: t(6) }),
        ...(t(7) && { event: t(7) }),
        files: (f[8] ?? '')
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
      };
    });
}

async function itemsAt(dir: string, rev: string | undefined, file: string): Promise<Item[]> {
  const r = rev
    ? await runGit(dir, ['show', `${rev}:${file}`], { allowFail: true, raw: true })
    : { stdout: '', exitCode: 0 };
  return r.stdout
    .split('\n')
    .map(parseItem)
    .filter((i): i is Item => Boolean(i));
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "today's", "yesterday's", "Tuesday's". */
export function dayWord(at: Date, now: Date): string {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(now) - day(at)) / 86_400_000);
  if (diff <= 0) return 'today’s';
  if (diff === 1) return 'yesterday’s';
  if (diff < 7) return `${at.toLocaleDateString('en-US', { weekday: 'long' })}’s`;
  return `the ${at.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`;
}

/** What changed, in a line: "3 pages changed, a logo, the plan updated". */
export function summaryLine(files: string[], decisions: number, planChanged: boolean): string {
  const work = [...new Set(files.filter((f) => f.startsWith('site/')))];
  const kinds = work.map((f) => ({ f, k: kindOf(f) }));
  const logo = kinds.filter((x) => x.k === 'image' && /logo|mark|brand/i.test(x.f)).length;
  const parts: string[] = [];
  const pages = kinds.filter((x) => x.k === 'page').length;
  if (pages) parts.push(`${plural(pages, 'page')} changed`);
  const decks = kinds.filter((x) => x.k === 'slides').length;
  if (decks) parts.push(decks === 1 ? 'a deck' : plural(decks, 'deck'));
  const docs = kinds.filter((x) => x.k === 'doc').length;
  if (docs) parts.push(docs === 1 ? 'a document' : plural(docs, 'document'));
  const sheets = kinds.filter((x) => x.k === 'sheet').length;
  if (sheets) parts.push(sheets === 1 ? 'a sheet' : plural(sheets, 'sheet'));
  if (logo) parts.push(logo === 1 ? 'a logo' : plural(logo, 'logo'));
  const images = kinds.filter((x) => x.k === 'image').length - logo;
  if (images > 0) parts.push(images === 1 ? 'a picture' : plural(images, 'picture'));
  if (planChanged) parts.push('the plan updated');
  if (decisions) parts.push(plural(decisions, 'decision'));
  if (!parts.length) parts.push('notes and the plan');
  return parts.join(', ');
}

/**
 * The card, or undefined when nothing came in from anyone else since this person last looked.
 * About the most recent other person whose work arrived.
 */
export async function elsewhereCard(
  dir: string,
  me: Identity,
  now: Date,
): Promise<ElsewhereCard | undefined> {
  const seen = readLocal(dir).seenHead;
  const all = await commitsSince(dir, seen);
  const theirs = all.filter(
    (c) => c.by && c.by !== me.person.id && !BOOKKEEPING.has(c.event ?? ''),
  );
  const latest = theirs[0];
  if (!latest) return undefined;
  const who = latest.by;
  const mine = theirs.filter((c) => c.by === who);
  const members = readMembers(dir);
  const member = members?.people.find((p) => p.id === who);
  const person = personView(member, who, me.person.id);
  const mac = member?.macs[latest.mac] ?? `${person.name}’s Mac`;
  const meetingCommit = mine.find((c) => c.meeting);
  const claim = readClaim(dir);
  const theirClaim = claim?.holder.person === who ? claim : undefined;
  const meetingId = meetingCommit?.meeting ?? theirClaim?.meetingId;
  const meetingAt = meetingCommit
    ? new Date(meetingCommit.at).toISOString()
    : theirClaim
      ? theirClaim.since
      : undefined;
  const finished = !(theirClaim && theirClaim.state !== 'done');
  const builds = mine.filter((c) => c.run && !c.meeting);
  const files = mine.flatMap((c) => c.files);
  const planChanged = builds.some((c) => c.files.includes('plan.md'));
  const before = new Set((await itemsAt(dir, seen, 'decisions.md')).map((d) => d.id));
  const decisions = (await itemsAt(dir, 'HEAD', 'decisions.md')).filter(
    (d) => !before.has(d.id) && (d.attrs.who ?? who) === who,
  );
  const fbBefore = new Set((await itemsAt(dir, seen, 'feedback.md')).map((d) => d.id));
  const feedback = (await itemsAt(dir, 'HEAD', 'feedback.md')).filter(
    (d) => !fbBefore.has(d.id) && (d.attrs.who ?? who) === who,
  );
  const work = [...new Set(builds.flatMap((c) => c.files).filter((f) => f.startsWith('site/')))];
  const when = meetingAt ? dayWord(new Date(meetingAt), now) : undefined;
  const headline = finished
    ? when
      ? `${person.name}’s Mac finished the work from ${when} meeting`
      : `${person.name}’s Mac finished some work`
    : when
      ? `${person.name}’s Mac is still working on ${when} meeting`
      : `${person.name}’s Mac is working on it`;
  return {
    id: latest.sha,
    person,
    mac,
    ...(meetingId && { meetingId }),
    ...(meetingAt && { meetingAt }),
    finished,
    headline,
    summary: summaryLine(
      builds.length ? builds.flatMap((c) => c.files) : files,
      decisions.length,
      planChanged,
    ),
    built: builds
      .slice(0, 8)
      .reverse()
      .map((c) => c.subject),
    decisions: decisions.slice(-6).map((d) => d.text),
    work: work.slice(0, 20),
    counts: {
      pages: work.filter((f) => kindOf(f) === 'page').length,
      work: work.length,
      decisions: decisions.length,
      feedback: feedback.length,
      plan: planChanged,
    },
    at: new Date(latest.at).toISOString(),
  };
}
