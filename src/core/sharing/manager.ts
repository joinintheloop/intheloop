import { join } from 'node:path';
import { loadConfig } from '../config.js';
import type { MeetingScript } from '../meeting/stage.js';
import { claudeModel } from '../moodboard/model.js';
import { commit, head, setCommitIdentity } from '../project/git.js';
import { type ArchivedLoops, isArchived, loopFolders } from '../project/loop-folders.js';
import { catchUpAgenda, catchUpScript } from './catch-up.js';
import {
  buildDone,
  claimForMeeting,
  heartbeat,
  isMine,
  isQuiet,
  mayBuild,
  meetingEnded,
  othersMeeting,
  readClaim,
  setPresence,
  takeOver,
} from './claim.js';
import { elsewhereCard } from './elsewhere.js';
import {
  DeviceFlow,
  type GitHubPort,
  ghToken,
  KeychainTokenStore,
  RestGitHub,
  repoFromLink,
  type TokenStore,
} from './github.js';
import { LocalGitHub } from './github-local.js';
import {
  appearanceIn,
  commitIdentityFor,
  type Identity,
  isSharedLoop,
  personView,
  readIdentity,
  readMembers,
  saveIdentity,
} from './identity.js';
import { MERGE_SCHEMA, type MergeModel, mergePrompt } from './merge.js';
import type {
  DeviceCode,
  ElsewhereCard,
  Joinable,
  SharedLoopView,
  SharingAccount,
} from './shared.js';
import { CATCH_UP_MINUTES } from './shared.js';
import {
  aheadCount,
  commitLoose,
  inviteMore,
  joinLoop,
  push,
  readLocal,
  type SharingCtx,
  shareLoop,
  syncLoop,
  writeLocal,
} from './sync.js';

/**
 * Shared loops while the app runs (ADR-091): the GitHub account, sharing and joining, the sync
 * timer, and the builder rule around meetings and builds. The service makes one only when the
 * beta is on (Settings › Beta) and stops it when it's turned off; nothing here runs otherwise.
 */

export interface SharedLoopsOptions {
  home: string;
  /** Tests: a stand-in GitHub per Mac. Default: `INLOOP_GITHUB_LOCAL`, else the real one. */
  github?: GitHubPort;
  tokens?: TokenStore;
  merge?: MergeModel;
  /** A shared loop changed from another Mac: the window reloads; a card may earn a notice. */
  onChange: (project: string, card?: ElsewhereCard) => void;
  /** The claim passed to this Mac while it wasn't building: start the build. */
  startBuild: (project: string) => void;
  /** Is this loop building on this Mac now (so a pull waits, and a passed claim doesn't restart it). */
  isBuilding: (project: string) => boolean;
  /** Is a meeting open on this loop here now. */
  inMeeting: (project: string) => boolean;
  /** GitHub App client id for signing in with a code. */
  clientId?: string;
  now?: () => Date;
  log?: (line: string) => void;
  /** How often to sync while open (default every three minutes). */
  intervalMs?: number;
}

export const SYNC_EVERY_MS = 3 * 60_000;
/** A heartbeat while building, when nothing was pushed for this long. */
export const HEARTBEAT_MS = 10 * 60_000;

export class SharedLoops {
  private timer?: NodeJS.Timeout;
  private chains = new Map<string, Promise<unknown>>();
  private signin?: AbortController;
  private lastCard = new Map<string, string>();
  private lastPush = new Map<string, number>();
  private beats = new Map<string, NodeJS.Timeout>();
  private tokens: TokenStore;

  constructor(private o: SharedLoopsOptions) {
    this.tokens = o.tokens ?? new KeychainTokenStore();
  }

  private now = () => this.o.now?.() ?? new Date();

  // ── on and off ──────────────────────────────────────────────────────────────────────────

  /** Starts syncing: once now, then every few minutes. Commits in shared loops say who. */
  start(): void {
    setCommitIdentity(commitIdentityFor);
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.o.intervalMs ?? SYNC_EVERY_MS);
    this.timer.unref?.();
  }

  /** Stops everything (the beta was turned off): no timers, no network. Nothing is lost. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    for (const t of this.beats.values()) clearInterval(t);
    this.beats.clear();
    this.signin?.abort();
    setCommitIdentity(undefined);
  }

  get running(): boolean {
    return Boolean(this.timer);
  }

  /** One loop at a time: syncs, meetings and builds of the same loop never interleave here. */
  private serial<T>(project: string, job: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(project) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(job);
    this.chains.set(project, next);
    return next;
  }

  /** Waits for this loop's queued sharing work (a background push) to finish. */
  async idle(project: string): Promise<void> {
    await this.chains.get(project)?.catch(() => undefined);
  }

  private dir(project: string) {
    return join(this.o.home, project);
  }

  /** The shared loops here. An archived one stops syncing on this Mac until it's restored. */
  sharedNames(archived: ArchivedLoops = 'skip'): string[] {
    return loopFolders(this.o.home, archived).filter((n) => isSharedLoop(this.dir(n)));
  }

  isShared(project: string): boolean {
    return isSharedLoop(this.dir(project));
  }

  // ── GitHub ──────────────────────────────────────────────────────────────────────────────

  private localGitHub(): GitHubPort | undefined {
    const root = process.env.INLOOP_GITHUB_LOCAL;
    const login = process.env.INLOOP_GITHUB_LOGIN;
    return root && login ? new LocalGitHub(root, login.toLowerCase()) : undefined;
  }

  /** The token: a fresh one from the Keychain (refreshed when it's about to expire), or gh's. */
  private async token(): Promise<string> {
    const t = await this.tokens.get();
    if (!t) throw new Error('not signed in');
    if (t.via === 'gh') {
      const g = await ghToken();
      if (!g) throw new Error('The GitHub CLI isn’t signed in any more.');
      return g;
    }
    if (
      t.expiresAt &&
      Date.parse(t.expiresAt) - Date.now() < 5 * 60_000 &&
      t.refresh &&
      this.o.clientId
    ) {
      const fresh = await new DeviceFlow(this.o.clientId).refresh(t);
      await this.tokens.set(fresh);
      return fresh.access;
    }
    return t.access;
  }

  github(): GitHubPort {
    return this.o.github ?? this.localGitHub() ?? new RestGitHub(() => this.token());
  }

  identity(): Identity | undefined {
    return readIdentity(this.o.home);
  }

  private ctx(): SharingCtx {
    const me = this.identity();
    if (!me) throw new Error('Sign in to GitHub first.');
    return {
      home: this.o.home,
      me,
      github: this.github(),
      merge: this.o.merge ?? claudeMerge(this.o.home),
      now: this.now,
      log: this.o.log,
    };
  }

  async account(): Promise<SharingAccount> {
    const me = this.identity();
    const t =
      this.o.github || this.localGitHub() ? { via: 'device' as const } : await this.tokens.get();
    const signedIn = Boolean(me && t);
    return {
      signedIn,
      ...(signedIn && me?.person.github && { login: me.person.github }),
      ...(signedIn && me && { name: me.person.name }),
      ...(signedIn && t && { via: t.via }),
      deviceFlow: Boolean(this.o.clientId),
      gh: this.o.github || this.localGitHub() ? false : Boolean(await ghToken()),
      me: personView(
        me && {
          id: me.person.id,
          name: me.person.name,
          appearance: appearanceIn(this.o.home),
          ...(me.person.github && { github: me.person.github }),
          joinedAt: '',
          macs: {},
        },
        me?.person.id ?? 'you',
        me?.person.id ?? 'you',
      ),
    };
  }

  /** Signed in: who this is from now on (their login is their id in every shared loop). */
  private async signedIn(): Promise<SharingAccount> {
    const u = await this.github().user();
    const prev = this.identity();
    saveIdentity(this.o.home, {
      id: u.login.toLowerCase(),
      github: u.login,
      ...(prev?.person.name
        ? { name: prev.person.name }
        : u.name
          ? { name: u.name.split(/\s+/)[0] }
          : {}),
    });
    return this.account();
  }

  /**
   * `gh`: reuse the GitHub CLI's login (nothing stored but that choice). `device`: a code for
   * github.com/login/device; `done` reports when the person approved it (or it failed).
   */
  async signIn(
    how: 'device' | 'gh',
    done: (r: { status: 'done' | 'failed' | 'expired'; login?: string; message?: string }) => void,
  ): Promise<DeviceCode | SharingAccount> {
    if (this.o.github || this.localGitHub()) return this.signedIn();
    if (how === 'gh') {
      if (!(await ghToken())) throw new Error('The GitHub CLI isn’t signed in on this Mac.');
      await this.tokens.set({ access: '', via: 'gh' });
      return this.signedIn();
    }
    if (!this.o.clientId) throw new Error('Signing in with a code isn’t set up in this build.');
    const flow = new DeviceFlow(this.o.clientId);
    const start = await flow.start();
    this.signin?.abort();
    const abort = new AbortController();
    this.signin = abort;
    void flow
      .poll(start, abort.signal)
      .then(async (t) => {
        await this.tokens.set(t);
        const a = await this.signedIn();
        done({ status: 'done', ...(a.login && { login: a.login }) });
      })
      .catch((e: Error) => {
        if (abort.signal.aborted) return;
        done({ status: e.message === 'expired' ? 'expired' : 'failed', message: e.message });
      });
    return {
      userCode: start.userCode,
      verificationUri: start.verificationUri,
      expiresAt: new Date(Date.now() + start.expiresIn * 1000).toISOString(),
    };
  }

  cancelSignIn(): void {
    this.signin?.abort();
    this.signin = undefined;
  }

  async signOut(): Promise<SharingAccount> {
    this.cancelSignIn();
    await this.tokens.clear();
    return this.account();
  }

  // ── share, join ─────────────────────────────────────────────────────────────────────────

  async share(project: string, invite: string, title: string): Promise<void> {
    await this.serial(project, () => shareLoop(this.ctx(), this.dir(project), { invite, title }));
    this.o.onChange(project);
  }

  async invite(project: string, login: string): Promise<void> {
    await this.serial(project, () => inviteMore(this.ctx(), this.dir(project), login));
    this.o.onChange(project);
  }

  async joinable(): Promise<Joinable[]> {
    const gh = this.github();
    const [invs, repos] = await Promise.all([gh.invitations(), gh.repos()]);
    const have = new Set(
      // An archived one is still here: it's restored, not joined again.
      this.sharedNames('include')
        .map((n) => readMembers(this.dir(n))?.repo)
        .filter(Boolean),
    );
    const titleOf = (d?: string) => d?.replace(/^In the Loop:\s*/, '').slice(0, 200) || undefined;
    return [
      ...invs.map((i) => ({
        invitation: i.id,
        repo: i.repo.fullName,
        from: i.from,
        ...(titleOf(i.repo.description) && { title: titleOf(i.repo.description) }),
        ...(i.at && { at: i.at }),
      })),
      ...repos
        .filter((r) => !have.has(r.fullName))
        .map((r) => ({
          repo: r.fullName,
          from: { login: r.owner },
          ...(titleOf(r.description) && { title: titleOf(r.description) }),
        })),
    ];
  }

  async join(from: { invitation?: string; repo?: string; link?: string }): Promise<string> {
    let repo = from.repo;
    if (from.link) {
      repo = repoFromLink(from.link);
      if (!repo) throw new Error('That isn’t a link to a shared loop.');
    }
    if (from.invitation === undefined && repo) {
      // A pasted link to a repo with an invitation waiting: accept that invitation.
      const inv = (await this.github().invitations()).find((i) => i.repo.fullName === repo);
      if (inv) return joinLoop(this.ctx(), { invitation: inv.id });
    }
    return joinLoop(this.ctx(), {
      ...(from.invitation && { invitation: from.invitation }),
      ...(repo && { repo }),
    });
  }

  // ── what a loop shows ───────────────────────────────────────────────────────────────────

  /** The shared loop's view for its summary; `paused` when the beta is off (see `pausedView`). */
  async view(project: string): Promise<SharedLoopView | undefined> {
    const dir = this.dir(project);
    const m = readMembers(dir);
    if (!m) return undefined;
    const me = this.identity();
    const you = me?.person.id ?? '';
    const now = this.now();
    const person = (id: string) =>
      personView(
        m.people.find((p) => p.id === id),
        id,
        you,
      );
    const claim = readClaim(dir);
    const local = readLocal(dir);
    const meeting = me ? othersMeeting(dir, me, now)[0] : undefined;
    const building =
      claim && me && !isMine(claim, me) && claim.state !== 'done' ? claim : undefined;
    const card = me ? await elsewhereCard(dir, me, now).catch(() => undefined) : undefined;
    const ahead = await aheadCount(dir);
    return {
      repo: m.repo,
      ...(m.url && { url: m.url }),
      owner: m.owner === you,
      members: m.people.map((p) => person(p.id)),
      ...(m.invited.length && { invited: m.invited }),
      ...(meeting && { meeting: { person: person(meeting.person), since: meeting.since } }),
      ...(building && {
        building: {
          person: person(building.holder.person),
          mac: building.holder.macName,
          since: building.since,
          ...(building.meetingId && { meetingId: building.meetingId }),
          ...(isQuiet(building, now) && { quiet: true }),
          lastHeard: building.heartbeat,
        },
      }),
      ...(me &&
        claim &&
        !isMine(claim, me) &&
        claim.next.some((n) => n.mac === me.mac.id) && { queued: true }),
      ...(card && { elsewhere: card }),
      sync: !me
        ? { state: 'signed-out' }
        : {
            state: local.attention ? 'attention' : local.offline ? 'offline' : 'ok',
            ...(local.lastSync && { at: local.lastSync }),
            ...(ahead && { ahead }),
            ...(local.attention
              ? { note: local.attention }
              : local.offline && { note: 'GitHub can’t be reached; it catches up when it can.' }),
          },
    };
  }

  async seen(project: string): Promise<void> {
    const dir = this.dir(project);
    writeLocal(dir, { seenHead: await head(dir), attention: undefined });
    this.lastCard.delete(project);
    this.o.onChange(project);
  }

  async syncNow(project: string): Promise<void> {
    await this.syncOne(project);
  }

  // ── the timer ───────────────────────────────────────────────────────────────────────────

  private ticking = false;

  /** Every shared loop: pull and push, then act on what came in. */
  async tick(): Promise<void> {
    if (this.ticking || !this.identity()) return;
    this.ticking = true;
    try {
      for (const n of this.sharedNames())
        await this.syncOne(n).catch((e: Error) => this.o.log?.(`[sharing] ${n}: ${e.message}`));
    } finally {
      this.ticking = false;
    }
  }

  private async syncOne(project: string): Promise<void> {
    // A meeting here is mid-way: its own start and end sync.
    if (this.o.inMeeting(project)) return;
    const dir = this.dir(project);
    // Archived or deleted while it waited its turn: leave its folder alone (ADR-145).
    const here = () => isSharedLoop(dir) && !isArchived(project, this.o.home);
    const r = await this.serial(project, async () =>
      here() ? syncLoop(this.ctx(), dir) : undefined,
    );
    if (!r || !here()) return;
    const me = this.identity()!;
    // The claim passed to this Mac (a meeting here queued behind another): build now.
    const claim = readClaim(dir);
    if (claim && isMine(claim, me) && claim.state === 'building' && !this.o.isBuilding(project))
      this.o.startBuild(project);
    const card = await elsewhereCard(dir, me, this.now()).catch(() => undefined);
    const key = card ? `${card.id}:${card.finished}` : '';
    const fresh = card && this.lastCard.get(project) !== key;
    if (card) this.lastCard.set(project, key);
    if (r.pull.changed || fresh) this.o.onChange(project, fresh ? card : undefined);
  }

  // ── around meetings and builds (the builder rule) ───────────────────────────────────────

  /**
   * A meeting is starting here: pull first (briefly; offline it goes ahead), claim the builder
   * unless another Mac is working, and say this Mac is meeting. Returns what the host should
   * know.
   */
  async beforeMeeting(project: string, meetingKey: string): Promise<string[]> {
    const dir = this.dir(project);
    const ctx = this.ctx();
    const now = this.now();
    await Promise.race([
      this.serial(project, () => syncLoop(ctx, dir)).catch(() => undefined),
      new Promise((r) => setTimeout(r, 8000)),
    ]);
    const notes: string[] = [];
    await this.serial(project, async () => {
      const m = readMembers(dir);
      const names = m?.people.filter((p) => p.id !== ctx.me.person.id).map((p) => p.name) ?? [];
      if (names.length)
        notes.push(
          `You're meeting with ${ctx.me.person.name}. ${names.join(' and ')} also work${names.length === 1 ? 's' : ''} on this loop from their own Mac; decisions and feedback here are recorded as ${ctx.me.person.name}'s.`,
        );
      for (const p of othersMeeting(dir, ctx.me, now)) {
        const who = m?.people.find((x) => x.id === p.person)?.name ?? p.person;
        notes.push(
          `${who} is in a meeting on this loop now, on their own Mac. Tell ${ctx.me.person.name} that in a sentence near the start. Decisions from both meetings are kept, each with who made it.`,
        );
      }
      const claimed = claimForMeeting(dir, ctx.me, meetingKey, now);
      if (claimed === 'behind') {
        const c = readClaim(dir)!;
        const who = m?.people.find((x) => x.id === c.holder.person)?.name ?? c.holder.person;
        notes.push(
          isQuiet(c, now)
            ? `${who}'s Mac hasn't finished the work from its own meeting and hasn't been heard from for a while. Whatever is agreed here is built on this Mac after that, or sooner if ${ctx.me.person.name} takes the work over.`
            : `${who}'s Mac is still working on its own meeting. Whatever is agreed here is built on this Mac after that.`,
        );
      }
      setPresence(dir, ctx.me, 'meeting', now, meetingKey);
      await commitLoose(dir, 'In a meeting');
    });
    void this.serial(project, () => push(ctx, dir)).catch(() => undefined);
    return notes;
  }

  /**
   * The meeting here ended (its commit is made). It's no longer meeting; it builds now, or later
   * (queued behind another Mac). Everything is pushed. Returns whether this Mac may build now.
   */
  async afterMeeting(project: string, meetingKey: string): Promise<boolean> {
    const dir = this.dir(project);
    const ctx = this.ctx();
    const now = this.now();
    const r = await this.serial(project, async () => {
      setPresence(dir, ctx.me, 'idle', now);
      const r = meetingEnded(dir, ctx.me, meetingKey, now);
      await commitLoose(
        dir,
        r === 'building' ? 'Building after the meeting' : 'Queued behind the other Mac',
      );
      // The meeting covered everything that came in before it.
      writeLocal(dir, { seenHead: await head(dir) });
      await push(ctx, dir);
      return r;
    });
    this.lastCard.delete(project);
    return r === 'building';
  }

  /** Before a build here: pull, then build only if this Mac holds the builder. */
  async beforeBuild(project: string): Promise<boolean> {
    const dir = this.dir(project);
    const ctx = this.ctx();
    await this.serial(project, () => syncLoop(ctx, dir)).catch(() => undefined);
    const ok = mayBuild(readClaim(dir), ctx.me);
    if (ok) this.startHeartbeat(project);
    return ok;
  }

  /** A builder commit landed: push it (in the background, in order). */
  afterCommit(project: string): void {
    const dir = this.dir(project);
    const ctx = this.ctx();
    void this.serial(project, async () => {
      const r = await push(ctx, dir);
      if (r.ok) this.lastPush.set(project, Date.now());
      // Taken over while this Mac was quiet: the service stops the build when told.
      return r;
    }).catch(() => undefined);
  }

  /** A heartbeat commit: still building, though nothing was committed for a while. */
  async beat(project: string): Promise<void> {
    const dir = this.dir(project);
    const ctx = this.ctx();
    await this.serial(project, async () => {
      if (!heartbeat(dir, ctx.me, this.now())) return;
      await commit(dir, 'Still building', { 'InLoop-Event': 'heartbeat' }, ['.inloop-shared']);
      const r = await push(ctx, dir);
      if (r.ok) this.lastPush.set(project, Date.now());
    }).catch(() => undefined);
  }

  /** Is this Mac still the builder (it may have been taken over while it was away)? */
  stillBuilder(project: string): boolean {
    const me = this.identity();
    return Boolean(me && mayBuild(readClaim(this.dir(project)), me));
  }

  private startHeartbeat(project: string): void {
    if (this.beats.has(project)) return;
    const t = setInterval(() => {
      if (Date.now() - (this.lastPush.get(project) ?? 0) < HEARTBEAT_MS) return;
      void this.beat(project);
    }, HEARTBEAT_MS);
    t.unref?.();
    this.beats.set(project, t);
  }

  /** The build here is done (finished, failed or stopped): the claim passes on, and it's pushed. */
  async afterBuild(project: string): Promise<void> {
    const t = this.beats.get(project);
    if (t) clearInterval(t);
    this.beats.delete(project);
    const dir = this.dir(project);
    const ctx = this.ctx();
    await this.serial(project, async () => {
      buildDone(dir, ctx.me, this.now());
      await commitLoose(dir, 'Done building');
      await push(ctx, dir);
    }).catch((e: Error) => this.o.log?.(`[sharing] ${project}: ${e.message}`));
    this.o.onChange(project);
  }

  /** The person said yes to taking over from a quiet Mac. */
  async takeOver(project: string): Promise<void> {
    const dir = this.dir(project);
    const ctx = this.ctx();
    await this.serial(project, async () => {
      takeOver(dir, ctx.me, this.now());
      await commitLoose(dir, 'Took the work over');
      await push(ctx, dir);
    });
    this.o.onChange(project);
    this.o.startBuild(project);
  }

  // ── the catch-up meeting ────────────────────────────────────────────────────────────────

  async catchUp(
    project: string,
  ): Promise<{ script: MeetingScript; card: ElsewhereCard; agenda: string[] } | undefined> {
    const me = this.identity();
    if (!me) return undefined;
    const dir = this.dir(project);
    const card = await elsewhereCard(dir, me, this.now());
    if (!card) return undefined;
    const script = await catchUpScript(dir, 'pending', card);
    return { script, card, agenda: catchUpAgenda(card) };
  }

  static readonly CATCH_UP_MINUTES = CATCH_UP_MINUTES;
}

/** Claude merges a plan or charter both Macs changed: the cheap model, one turn, on the plan. */
export function claudeMerge(home: string): MergeModel {
  return async (req) => {
    const config = loadConfig();
    const ask = claudeModel(config, home, { role: 'merge', model: config.models.moodboard });
    const r = await ask({
      purpose: `merge ${req.file}`,
      text: mergePrompt(req),
      schema: MERGE_SCHEMA,
    });
    const j = r.json as { merged?: unknown; note?: unknown };
    if (typeof j.merged !== 'string') throw new Error('no merged text');
    return { merged: j.merged, note: typeof j.note === 'string' ? j.note : '' };
  };
}

/** The view of a shared loop while the beta is off: only the quiet line. */
export function pausedView(dir: string): SharedLoopView | undefined {
  const m = readMembers(dir);
  if (!m) return undefined;
  return {
    repo: m.repo,
    owner: false,
    members: [],
    sync: { state: 'paused', note: 'Shared loop: sync is off (Beta in Settings)' },
  };
}
