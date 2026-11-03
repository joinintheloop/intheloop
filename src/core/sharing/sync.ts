import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { commit, head, runGit, withRepoLock } from '../project/git.js';
import { ProjectStore } from '../project/store.js';
import { CLAIM_FILE, readClaim } from './claim.js';
import { isPrivatePath, SHARED_DIR, writeSharedGitignore } from './files.js';
import { type GitHubPort, REPO_MARK, type RepoRef } from './github.js';
import {
  appearanceIn,
  type Identity,
  isSharedLoop,
  MEMBERS,
  readMembers,
  upsertMember,
  writeMembers,
} from './identity.js';
import {
  CLAUDE_MERGED,
  checkMerged,
  type MergeModel,
  mergeClaimText,
  mergeItems,
  mergeJson,
  mergeMembers,
  type Resolution,
  strategyFor,
} from './merge.js';

/**
 * Moving a shared loop between Macs through its private GitHub repo (ADR-091): sharing a loop
 * (its history rewritten without the private files first), joining one, pulling (fetch, then a
 * fast-forward or a merge with the conflict rules in merge.ts) and pushing. All git is the app's
 * own (`runGit`: fixed arguments, no hooks); the token reaches git as env-only config.
 */

export interface SharingCtx {
  /** This Mac's In the Loop home (loops are `<home>/<name>`). */
  home: string;
  me: Identity;
  github: GitHubPort;
  /** Claude, for merging a plan or charter both Macs changed. Without it they're kept both ways. */
  merge?: MergeModel;
  now?: () => Date;
  log?: (line: string) => void;
}

const nowOf = (ctx: SharingCtx) => ctx.now?.() ?? new Date();

/** Commits that are only bookkeeping (who's here, the claim, heartbeats): never "work". */
export const BOOKKEEPING = new Set(['presence', 'claim', 'heartbeat', 'sync', 'joined', 'shared']);

// ── this Mac's own state for a shared loop (private: `.inloop/`) ────────────────────────────

export interface LocalState {
  /** Everything up to this commit has been seen here (the "done on Sam's Mac" card). */
  seenHead?: string;
  lastSync?: string;
  lastError?: string;
  offline?: boolean;
  /** Something was kept both ways and needs a look. */
  attention?: string;
}

const localFile = (dir: string) => join(dir, '.inloop', 'sharing.json');

export function readLocal(dir: string): LocalState {
  try {
    return JSON.parse(readFileSync(localFile(dir), 'utf8')) as LocalState;
  } catch {
    return {};
  }
}

export function writeLocal(dir: string, patch: Partial<LocalState>): LocalState {
  const next = { ...readLocal(dir), ...patch };
  for (const [k, v] of Object.entries(next)) if (v === undefined) delete (next as never)[k];
  mkdirSync(join(dir, '.inloop'), { recursive: true });
  const tmp = `${localFile(dir)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, localFile(dir));
  return next;
}

// ── keeping private files out ───────────────────────────────────────────────────────────────

/** Every path any commit in `range` ever held (`--root -m`: root commits and merges too). */
async function pathsEver(dir: string, range: string[]): Promise<string[]> {
  const r = await runGit(
    dir,
    ['log', '--root', '-m', '--no-renames', '--name-only', '-z', '--format=', ...range, '--'],
    { allowFail: true, raw: true },
  );
  return [
    ...new Set(
      r.stdout
        .split('\0')
        .map((p) => p.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * Refuses if any commit about to be pushed (or, with no remote yet, any commit at all) holds a
 * private file. The last line of defence: `.gitignore` and the rewrite at sharing keep them out
 * first.
 */
export async function assertNothingPrivate(dir: string, range?: string[]): Promise<void> {
  const remote = await runGit(dir, ['rev-parse', '-q', '--verify', 'refs/remotes/origin/main'], {
    allowFail: true,
  });
  const r = range ?? (remote.exitCode === 0 ? ['refs/remotes/origin/main..HEAD'] : ['HEAD']);
  const bad = (await pathsEver(dir, r)).filter(isPrivatePath);
  if (bad.length) throw new Error(`Refusing to push private files: ${bad.slice(0, 5).join(', ')}`);
}

/**
 * Rewrites the loop's history without its private files, before its first push: every commit
 * keeps its message, author and dates, but transcripts, memory and the rest never leave the Mac.
 * The old history stays here under `refs/inloop/before-share` (never pushed), and this Mac's
 * meeting records are pointed at the new commits. The working tree isn't touched.
 */
export async function rewriteWithoutPrivate(dir: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const old = await head(dir);
  if (!old) return map;
  const branch =
    (await runGit(dir, ['symbolic-ref', '--short', 'HEAD'], { allowFail: true })).stdout || 'main';
  const revs = (await runGit(dir, ['rev-list', '--reverse', '--topo-order', 'HEAD'])).stdout
    .split('\n')
    .filter(Boolean);
  const index = join(dir, '.git', `inloop-share-${process.pid}.index`);
  const env = { GIT_INDEX_FILE: index };
  try {
    for (const c of revs) {
      const meta = (
        await runGit(
          dir,
          ['show', '-s', '--format=%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00%P%x00%B', c],
          { raw: true },
        )
      ).stdout.split('\0');
      const [an = '', ae = '', ad = '', cn = '', ce = '', cd = '', parents = ''] = meta;
      const message = meta.slice(7).join('\0').replace(/\n+$/, '\n');
      const entries = (
        await runGit(dir, ['ls-tree', '-r', '-z', '--full-tree', c], { raw: true })
      ).stdout
        .split('\0')
        .filter(Boolean)
        .filter((e) => !isPrivatePath(e.slice(e.indexOf('\t') + 1)));
      rmSync(index, { force: true });
      await runGit(dir, ['read-tree', '--empty'], { env });
      if (entries.length)
        await runGit(dir, ['update-index', '-z', '--index-info'], {
          env,
          input: `${entries.join('\0')}\0`,
        });
      const tree = (await runGit(dir, ['write-tree'], { env })).stdout;
      const ps = parents
        .split(' ')
        .filter(Boolean)
        .map((p) => map.get(p))
        .filter((p): p is string => Boolean(p))
        .flatMap((p) => ['-p', p]);
      const sha = (
        await runGit(dir, ['commit-tree', tree, ...ps], {
          input: message,
          env: {
            GIT_AUTHOR_NAME: an,
            GIT_AUTHOR_EMAIL: ae,
            GIT_AUTHOR_DATE: ad,
            GIT_COMMITTER_NAME: cn,
            GIT_COMMITTER_EMAIL: ce,
            GIT_COMMITTER_DATE: cd,
          },
        })
      ).stdout;
      map.set(c, sha);
    }
  } finally {
    rmSync(index, { force: true });
  }
  const now = map.get(old)!;
  await runGit(dir, ['update-ref', 'refs/inloop/before-share', old]);
  await runGit(dir, ['update-ref', `refs/heads/${branch}`, now]);
  // The index follows the new HEAD; the files on disk stay as they are (now ignored, untracked).
  await runGit(dir, ['reset', '-q', '--mixed']);
  repointMeetings(dir, map);
  return map;
}

/** This Mac's meeting records name commits; after a rewrite they name the new ones. */
function repointMeetings(dir: string, map: Map<string, string>): void {
  const f = join(dir, 'sessions.json');
  if (!existsSync(f)) return;
  try {
    const raw = JSON.parse(readFileSync(f, 'utf8')) as { meetings?: { base_commit?: string }[] };
    for (const m of raw.meetings ?? [])
      if (m.base_commit && map.has(m.base_commit)) m.base_commit = map.get(m.base_commit);
    writeFileSync(f, `${JSON.stringify(raw, null, 2)}\n`);
  } catch {
    // an unreadable sessions.json stays as it is
  }
}

// ── share and join ──────────────────────────────────────────────────────────────────────────

/** A repo name for a loop folder: the folder's name, made unique by GitHub's answer. */
async function createRepoFor(ctx: SharingCtx, name: string, title: string): Promise<RepoRef> {
  const description = `${REPO_MARK} ${title}`.slice(0, 300);
  let lastErr: unknown;
  for (let n = 1; n <= 5; n++) {
    try {
      return await ctx.github.createRepo(n === 1 ? name : `${name}-${n}`, description);
    } catch (e) {
      lastErr = e;
      if (!/already exists|422/.test((e as Error).message)) throw e;
    }
  }
  throw lastErr;
}

/**
 * Shares a loop: a private repo of the sharer's, the history pushed without private files, and
 * `invite` (a GitHub username) invited. The repo is made first, so a failure there changes
 * nothing here.
 */
export async function shareLoop(
  ctx: SharingCtx,
  dir: string,
  opts: { invite: string; title: string },
): Promise<RepoRef> {
  if (isSharedLoop(dir)) throw new Error('This loop is already shared.');
  const login = opts.invite.trim().replace(/^@/, '');
  if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) throw new Error('That isn’t a GitHub username.');
  if (login.toLowerCase() === ctx.me.person.id) throw new Error('That’s you.');
  const repo = await createRepoFor(ctx, basename(dir), opts.title);
  // Anything not yet committed goes in first, so nothing is left out (private files included:
  // the rewrite takes them out of every commit, and they stay on disk).
  await commit(dir, 'Before sharing', { 'InLoop-Event': 'before-share' });
  await rewriteWithoutPrivate(dir);
  writeSharedGitignore(dir);
  const now = nowOf(ctx);
  writeMembers(dir, {
    v: 1,
    repo: repo.fullName,
    ...(repo.htmlUrl && { url: repo.htmlUrl }),
    owner: ctx.me.person.id,
    people: [
      {
        id: ctx.me.person.id,
        name: ctx.me.person.name,
        appearance: appearanceIn(ctx.home),
        ...(ctx.me.person.github && { github: ctx.me.person.github }),
        joinedAt: now.toISOString(),
        macs: { [ctx.me.mac.id]: ctx.me.mac.name },
      },
    ],
    invited: [login.toLowerCase()],
  });
  await commit(dir, `Shared with ${login}`, { 'InLoop-Event': 'shared' }, existing(dir, LOOSE));
  await assertNothingPrivate(dir, ['HEAD']);
  await setRemote(dir, repo.cloneUrl);
  const pushed = await push(ctx, dir);
  if (!pushed.ok) ctx.log?.(`[sharing] first push waits: ${pushed.error}`);
  await ctx.github.invite(repo.fullName, login);
  writeLocal(dir, { seenHead: await head(dir), lastSync: now.toISOString() });
  return repo;
}

export async function inviteMore(ctx: SharingCtx, dir: string, invite: string): Promise<void> {
  const m = readMembers(dir);
  if (!m) throw new Error('This loop isn’t shared.');
  const login = invite.trim().replace(/^@/, '').toLowerCase();
  if (!/^[a-z0-9-]{1,39}$/.test(login)) throw new Error('That isn’t a GitHub username.');
  await ctx.github.invite(m.repo, login);
  if (!m.invited.includes(login) && !m.people.some((p) => p.id === login)) {
    m.invited.push(login);
    writeMembers(dir, m);
    await commit(dir, `Invited ${login}`, { 'InLoop-Event': 'joined' }, [MEMBERS]);
    await push(ctx, dir);
  }
}

async function setRemote(dir: string, url: string): Promise<void> {
  const has = await runGit(dir, ['remote', 'get-url', 'origin'], { allowFail: true });
  await runGit(
    dir,
    has.exitCode === 0 ? ['remote', 'set-url', 'origin', url] : ['remote', 'add', 'origin', url],
  );
}

const RESERVED = new Set(['brain', 'moodboard']);

/** A free folder name for a joined loop. */
function folderFor(home: string, repoName: string): string {
  let base =
    repoName
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50) || 'shared-loop';
  if (!/^[a-z0-9]/.test(base) || RESERVED.has(base)) base = `loop-${base}`.slice(0, 50);
  for (let n = 1; n < 100; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (!existsSync(join(home, name))) return name;
  }
  throw new Error('No free folder name for this loop.');
}

/**
 * Joins a shared loop: accepts the invitation (if there is one), clones the repo into
 * `<home>/<name>`, gives it this Mac's own private files, and adds this person to its members.
 * Returns the folder name. A half-cloned folder never shows on Home: it's cloned beside, then moved.
 */
export async function joinLoop(
  ctx: SharingCtx,
  from: { invitation?: string; repo?: string },
): Promise<string> {
  let fullName = from.repo;
  if (from.invitation) {
    const inv = (await ctx.github.invitations()).find((i) => i.id === from.invitation);
    if (!inv) throw new Error('That invitation is gone: it was taken back, or already accepted.');
    await ctx.github.accept(inv.id);
    fullName = inv.repo.fullName;
  }
  if (!fullName) throw new Error('Which loop?');
  const repo = await ctx.github.repo(fullName);
  for (const d of [ctx.home]) mkdirSync(d, { recursive: true });
  const name = folderFor(ctx.home, fullName.split('/')[1]!);
  const tmp = join(ctx.home, `.joining-${randomBytes(4).toString('hex')}`);
  try {
    await runGit(ctx.home, ['clone', '-q', '--', repo.cloneUrl, tmp], {
      env: await ctx.github.gitAuthEnv(),
    });
    if (!existsSync(join(tmp, 'plan.md')) || !existsSync(join(tmp, MEMBERS)))
      throw new Error('That repo isn’t a shared loop.');
    renameSync(tmp, join(ctx.home, name));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  const dir = join(ctx.home, name);
  // This Mac's own copies of what's never shared.
  const store = new ProjectStore(dir);
  if (!existsSync(store.path('memory.md')))
    store.write('memory.md', '# What I have learned about working with you\n');
  if (!existsSync(store.path('preferences.json'))) store.write('preferences.json', '{}\n');
  if (!existsSync(store.path('sessions.json')))
    store.write('sessions.json', `${JSON.stringify({ meetings: [] }, null, 2)}\n`);
  mkdirSync(join(dir, 'transcripts'), { recursive: true });
  if (upsertMember(dir, ctx.me, appearanceIn(ctx.home), nowOf(ctx))) {
    await commit(dir, `${ctx.me.person.name} joined`, { 'InLoop-Event': 'joined' }, [MEMBERS]);
    await push(ctx, dir);
  }
  writeLocal(dir, { seenHead: await head(dir), lastSync: nowOf(ctx).toISOString() });
  return name;
}

// ── pull and push ───────────────────────────────────────────────────────────────────────────

export interface PullResult {
  ok: boolean;
  /** GitHub couldn't be reached; nothing changed here. */
  offline?: boolean;
  /** Changes on this Mac (a build mid-task) are in the way: tried again later. */
  deferred?: boolean;
  from?: string;
  to?: string;
  changed: boolean;
  resolutions: Resolution[];
  /** Things kept both ways, in plain words, for the person. */
  attention: string[];
  error?: string;
}

/** Commits shared bookkeeping waiting on disk (the claim, presence, the picture). */
export async function commitLoose(dir: string, message = 'Sync'): Promise<string | undefined> {
  return commit(dir, message, { 'InLoop-Event': 'sync' }, existing(dir, LOOSE));
}

/** Shared bookkeeping the app writes outside a meeting or build. */
const LOOSE = ['.gitignore', SHARED_DIR, '.inloop/visual'];

/** Pathspecs that exist (git refuses one that matches nothing). */
const existing = (dir: string, paths: string[]) => {
  const have = paths.filter((p) => existsSync(join(dir, p)));
  return have.length ? have : ['.gitignore'];
};

/** Who made the incoming commits (`InLoop-By`), and that person's name. */
async function incomingBy(dir: string): Promise<{ id: string; name: string }> {
  const r = await runGit(
    dir,
    ['log', '--format=%(trailers:key=InLoop-By,valueonly)', 'HEAD..refs/remotes/origin/main'],
    { allowFail: true },
  );
  const id =
    r.stdout
      .split('\n')
      .map((s) => s.trim())
      .find(Boolean) ?? 'other';
  const m = readMembers(dir)?.people.find((p) => p.id === id);
  return { id, name: m?.name ?? id };
}

const ancestor = async (dir: string, a: string, b: string) =>
  (await runGit(dir, ['merge-base', '--is-ancestor', a, b], { allowFail: true })).exitCode === 0;

/**
 * Pulls: fetch, then fast-forward, or merge with the rules in merge.ts. Offline is not an error:
 * the loop keeps working here and catches up next time.
 */
export function pull(ctx: SharingCtx, dir: string): Promise<PullResult> {
  return withRepoLock(dir, () => pullNow(ctx, dir));
}

async function pullNow(ctx: SharingCtx, dir: string): Promise<PullResult> {
  const base: PullResult = { ok: true, changed: false, resolutions: [], attention: [] };
  const env = await ctx.github.gitAuthEnv().catch(() => undefined);
  if (!env) return { ...base, ok: false, offline: true, error: 'not signed in' };
  const fetched = await runGit(
    dir,
    ['fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main'],
    { env, allowFail: true },
  );
  if (fetched.exitCode !== 0) {
    // An empty repo (nothing pushed yet) has no main: that's fine.
    if (/couldn't find remote ref/i.test(fetched.stderr)) return base;
    return { ...base, ok: false, offline: true, error: fetched.stderr.trim().slice(0, 300) };
  }
  const from = await head(dir);
  const theirs = (await runGit(dir, ['rev-parse', 'refs/remotes/origin/main'])).stdout;
  if (!from || from === theirs || (await ancestor(dir, theirs, from)))
    return { ...base, from, to: from };
  if (await ancestor(dir, from, theirs)) {
    const ff = await runGit(dir, ['merge', '-q', '--ff-only', theirs], { allowFail: true });
    if (ff.exitCode !== 0)
      return { ...base, deferred: true, error: ff.stderr.trim().slice(0, 300) };
    return { ...base, from, to: theirs, changed: true };
  }
  const who = await incomingBy(dir);
  const merged = await runGit(dir, ['merge', '-q', '--no-ff', '--no-commit', theirs], {
    allowFail: true,
  });
  const unmerged = (
    await runGit(dir, ['diff', '--name-only', '--diff-filter=U', '-z'], { raw: true })
  ).stdout
    .split('\0')
    .filter(Boolean);
  if (merged.exitCode !== 0 && !unmerged.length) {
    // Refused before starting (changes on this Mac in the way): nothing changed. Try later.
    await runGit(dir, ['merge', '--abort'], { allowFail: true });
    return { ...base, deferred: true, error: merged.stderr.trim().slice(0, 300) };
  }
  const result: PullResult = { ...base, from, changed: true };
  try {
    await resolveAll(ctx, dir, unmerged, who, result);
  } catch (e) {
    // Couldn't finish: put everything back as it was. Nothing is lost; it's tried again later.
    await runGit(dir, ['merge', '--abort'], { allowFail: true });
    return { ...base, ok: false, deferred: true, error: (e as Error).message };
  }
  const notes = result.resolutions
    .map((r) =>
      r.how === 'kept-both'
        ? `${r.file}: kept both (theirs at ${r.keptAs})`
        : r.how === 'builder'
          ? `${r.file}: the builder's version (${r.side})`
          : `${r.file}: ${r.how}${'note' in r && r.note ? `, ${r.note}` : ''}`,
    )
    .join('\n');
  await runGit(dir, [
    'commit',
    '-q',
    '-m',
    `Merge work from ${who.name}${notes ? `\n\n${notes}` : ''}\n\nInLoop-Event: merge`,
  ]);
  result.to = await head(dir);
  return result;
}

async function stage(dir: string, n: 1 | 2 | 3, path: string): Promise<string | undefined> {
  const r = await runGit(dir, ['show', `:${n}:${path}`], { allowFail: true, raw: true });
  return r.exitCode === 0 ? r.stdout : undefined;
}

async function resolveAll(
  ctx: SharingCtx,
  dir: string,
  paths: string[],
  who: { id: string; name: string },
  out: PullResult,
): Promise<void> {
  const now = nowOf(ctx);
  // The claim first: the work's conflicts go the builder's way, and the claim says who that is.
  const ordered = [...paths].sort((a, b) => (a === CLAIM_FILE ? -1 : b === CLAIM_FILE ? 1 : 0));
  const write = (p: string, text: string) => {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  };
  const keepBoth = async (p: string, note: string) => {
    const ours = await stage(dir, 2, p);
    const theirs = await stage(dir, 3, p);
    const flat = p.replace(/[/\\]/g, '__');
    const keptAs = `${SHARED_DIR}/kept/${now.toISOString().slice(0, 10)}-${flat}-from-${who.id}`;
    if (ours !== undefined) {
      await runGit(dir, ['checkout', '--ours', '--', p]);
      if (theirs !== undefined) write(keptAs, theirs);
    } else if (theirs !== undefined) {
      // Deleted here, changed there: keep theirs in place. Nothing is lost.
      await runGit(dir, ['checkout', '--theirs', '--', p]);
    }
    if (ours !== undefined && theirs !== undefined) {
      await runGit(dir, ['add', '--', keptAs]);
      out.resolutions.push({ file: p, how: 'kept-both', keptAs, note });
      out.attention.push(
        `${p} was changed on both Macs; this Mac’s version stands, and ${who.name}’s is kept at ${keptAs}.`,
      );
    } else
      out.resolutions.push({ file: p, how: 'kept-both', keptAs: p, note: 'kept the changed side' });
    await runGit(dir, ['add', '-A', '--', p]);
  };

  for (const p of ordered) {
    const strategy = strategyFor(p);
    const b = (await stage(dir, 1, p)) ?? '';
    const o = await stage(dir, 2, p);
    const t = await stage(dir, 3, p);
    if (o === undefined || t === undefined) {
      // Deleted on one side, changed on the other: keep the changed one.
      await keepBoth(p, 'deleted on one Mac');
      continue;
    }
    switch (strategy) {
      case 'items':
        write(p, mergeItems(b, o, t));
        out.resolutions.push({ file: p, how: 'union' });
        break;
      case 'json': {
        const j = mergeJson(b, o, t);
        write(p, j.text);
        out.resolutions.push({
          file: p,
          how: 'json',
          ...(j.clash.length && { note: `both changed ${j.clash.join(', ')}; kept this Mac’s` }),
        });
        if (j.clash.length)
          out.attention.push(
            `${p}: ${j.clash.join(', ')} changed on both Macs; this Mac’s value stands.`,
          );
        break;
      }
      case 'claim': {
        const text = mergeClaimText(o, t, now);
        if (text === undefined) {
          await keepBoth(p, 'unreadable claim');
          continue;
        }
        write(p, text);
        out.resolutions.push({ file: p, how: 'claim' });
        break;
      }
      case 'members': {
        try {
          const mo = JSON.parse(o);
          const mt = JSON.parse(t);
          write(p, `${JSON.stringify(mergeMembers(mo, mt), null, 2)}\n`);
          out.resolutions.push({ file: p, how: 'members' });
        } catch {
          await keepBoth(p, 'unreadable members');
          continue;
        }
        break;
      }
      case 'presence': {
        // Each Mac writes only its own presence: the version from that Mac wins.
        const mine = p.endsWith(`/${ctx.me.mac.id}.json`);
        await runGit(dir, ['checkout', mine ? '--ours' : '--theirs', '--', p]);
        out.resolutions.push({ file: p, how: 'builder', side: mine ? 'ours' : 'theirs' });
        break;
      }
      case 'builder': {
        // The work goes the builder's way: it did the work after the meeting. The other version
        // stays in history (this merge's other parent).
        const claim = readClaim(dir);
        const side = claim && claim.holder.mac === ctx.me.mac.id ? 'ours' : 'theirs';
        await runGit(dir, ['checkout', `--${side}`, '--', p]);
        out.resolutions.push({ file: p, how: 'builder', side });
        break;
      }
      case 'claude': {
        let done = false;
        if (ctx.merge && CLAUDE_MERGED.has(p)) {
          try {
            const r = await ctx.merge({
              file: p,
              base: b,
              ours: o,
              theirs: t,
              oursBy: ctx.me.person.name,
              theirsBy: who.name,
            });
            const problems = checkMerged(p, o, t, r.merged);
            if (!problems.length) {
              write(p, r.merged.endsWith('\n') ? r.merged : `${r.merged}\n`);
              out.resolutions.push({ file: p, how: 'claude', note: r.note.slice(0, 300) });
              done = true;
            } else ctx.log?.(`[sharing] Claude's merge of ${p} refused: ${problems.join('; ')}`);
          } catch (e) {
            ctx.log?.(`[sharing] Claude couldn't merge ${p}: ${(e as Error).message}`);
          }
        }
        if (!done) {
          await keepBoth(p, 'Claude’s merge didn’t check out');
          continue;
        }
        break;
      }
      default:
        await keepBoth(p, 'changed on both Macs');
        continue;
    }
    await runGit(dir, ['add', '-A', '--', p]);
  }
  if (out.attention.length) {
    // Flagged where the person will see it: a question for the next meeting.
    const store = new ProjectStore(dir);
    for (const a of out.attention)
      store.addQuestion(`Both versions were kept: ${a} Which should stand?`, 'sharing');
    await runGit(dir, ['add', '--', 'questions.md']);
  }
}

export interface PushResult {
  ok: boolean;
  offline?: boolean;
  error?: string;
}

/**
 * Pushes this Mac's commits. Rejected because the other Mac pushed first: pull (merging) and
 * try again. Never force.
 */
export async function push(ctx: SharingCtx, dir: string): Promise<PushResult> {
  for (let attempt = 0; attempt < 3; attempt++) {
    await assertNothingPrivate(dir);
    const env = await ctx.github.gitAuthEnv().catch(() => undefined);
    if (!env) return { ok: false, offline: true, error: 'not signed in' };
    const r = await runGit(dir, ['push', '-q', 'origin', 'HEAD:refs/heads/main'], {
      env,
      allowFail: true,
    });
    if (r.exitCode === 0) {
      await runGit(dir, ['fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main'], {
        env,
        allowFail: true,
      });
      return { ok: true };
    }
    if (!/rejected|non-fast-forward|fetch first/i.test(r.stderr))
      return { ok: false, offline: true, error: r.stderr.trim().slice(0, 300) };
    const p = await pull(ctx, dir);
    if (!p.ok || p.deferred) return { ok: false, error: p.error ?? 'couldn’t merge yet' };
  }
  return { ok: false, error: 'GitHub kept moving; trying again later' };
}

/** Commits made here and not pushed yet. */
export async function aheadCount(dir: string): Promise<number> {
  const r = await runGit(dir, ['rev-list', '--count', 'refs/remotes/origin/main..HEAD'], {
    allowFail: true,
  });
  return r.exitCode === 0 ? Number(r.stdout) || 0 : 0;
}

/** Pull and push: what the app does on open, every few minutes, and around meetings and builds. */
export async function syncLoop(
  ctx: SharingCtx,
  dir: string,
): Promise<{ pull: PullResult; push?: PushResult }> {
  await commitLoose(dir).catch(() => undefined);
  const p = await pull(ctx, dir);
  const now = nowOf(ctx).toISOString();
  if (p.offline) {
    writeLocal(dir, { offline: true, lastError: p.error });
    return { pull: p };
  }
  const pushed = (await aheadCount(dir)) > 0 ? await push(ctx, dir) : { ok: true };
  writeLocal(dir, {
    offline: Boolean(pushed.offline),
    lastSync: now,
    lastError: pushed.error ?? p.error,
    ...(p.attention.length && { attention: p.attention.join(' ') }),
  });
  return { pull: p, push: pushed };
}

export { readMembers };
