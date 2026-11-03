/**
 * Shared loops' words and choices (ADR-091), without React, so they're tested on their own: what
 * a loop shows about being shared, given its summary and whether the beta is on; who it's shared
 * with, in a line; and which ways in (Share, Join) the window offers.
 *
 * Shared loops are a beta, off by default (the owner, 2026-11-02: "Let's have shared loops be a
 * beta feature. Toggle on in settings."). With it off there is no Share, no Join and no GitHub
 * sign-in anywhere; a loop shared before it was turned off says one quiet line and nothing else.
 */
import type {
  ElsewhereCard,
  ProjectSummary,
  SharedLoopView,
  SharedPerson,
} from '../../shared/ipc.js';

/** The one line a shared loop says while the beta is off (or its sync is paused). */
export const PAUSED_LINE = 'Shared loop: sync is off (Beta in Settings)';

/** The rule, in one line, wherever a shared loop explains itself. */
export const SHARED_RULE = 'Whoever meets does the work; the other Mac pulls it in.';

/** The ways into shared loops the window offers: none at all while the beta is off. */
export function sharingEntries(
  beta: boolean,
  hasBridge: boolean,
): { share: boolean; join: boolean } {
  const on = beta && hasBridge;
  return { share: on, join: on };
}

/** "Sam’s", "James’s". */
export const possessive = (name: string): string => `${name}’s`;

/** Everyone in the loop but the person at this Mac. */
export const othersOf = (s: Pick<SharedLoopView, 'members'>): SharedPerson[] =>
  s.members.filter((m) => !m.you);

/** "Shared with Sam", "Shared with Sam and Ana", "Shared with Sam and 2 others". */
export function withLine(s: Pick<SharedLoopView, 'members' | 'invited'>): string {
  const names = othersOf(s).map((p) => p.name);
  if (!names.length) {
    const inv = s.invited ?? [];
    return inv.length ? `Invited ${inv.map((g) => `@${g}`).join(', ')}` : 'Shared';
  }
  if (names.length === 1) return `Shared with ${names[0]}`;
  if (names.length === 2) return `Shared with ${names[0]} and ${names[1]}`;
  return `Shared with ${names[0]} and ${names.length - 1} others`;
}

export type SharedTone = 'busy' | 'ready' | 'quiet' | 'warn';

/** Where a shared loop stands because of the other Mac, or its sync; none when nothing's going on. */
export function sharedState(s: SharedLoopView): { text: string; tone: SharedTone } | undefined {
  if (s.meeting)
    return { text: `${s.meeting.person.name} is in a meeting on this loop now`, tone: 'busy' };
  if (s.building?.quiet)
    return { text: `${possessive(s.building.person.name)} Mac hasn’t finished`, tone: 'warn' };
  if (s.queued && s.building)
    return {
      text: `Your meeting’s work starts when ${possessive(s.building.person.name)} Mac is done`,
      tone: 'quiet',
    };
  if (s.building)
    return { text: `${possessive(s.building.person.name)} Mac is building`, tone: 'busy' };
  if (s.queued)
    return { text: 'Your meeting’s work starts when the other Mac is done', tone: 'quiet' };
  return syncLine(s);
}

/** The sync, in one quiet line, only when it isn't simply up to date. */
export function syncLine(s: SharedLoopView): { text: string; tone: SharedTone } | undefined {
  switch (s.sync.state) {
    case 'offline':
      return { text: 'Can’t reach GitHub right now; it catches up by itself', tone: 'quiet' };
    case 'signed-out':
      return { text: 'Sign in to GitHub on this Mac to keep it in sync', tone: 'warn' };
    case 'attention':
      return { text: s.sync.note || 'Something needs a look before it can sync', tone: 'warn' };
    default:
      return undefined;
  }
}

/** What a loop shows about being shared. */
export type SharedShow =
  | { kind: 'none' }
  /** The beta is off (or the service paused it): one quiet line, nothing else. */
  | { kind: 'paused'; line: string }
  | {
      kind: 'live';
      view: SharedLoopView;
      others: SharedPerson[];
      line: string;
      state?: { text: string; tone: SharedTone };
      /** Ask whether to take the work over from a Mac that went quiet. */
      takeover?: { person: SharedPerson; mac: string };
      elsewhere?: ElsewhereCard;
    };

export function sharedShow(p: Pick<ProjectSummary, 'shared'>, beta: boolean): SharedShow {
  const s = p.shared;
  if (!s) return { kind: 'none' };
  if (!beta || s.sync.state === 'paused') return { kind: 'paused', line: PAUSED_LINE };
  const state = sharedState(s);
  return {
    kind: 'live',
    view: s,
    others: othersOf(s),
    line: withLine(s),
    ...(state && { state }),
    ...(s.building?.quiet && { takeover: { person: s.building.person, mac: s.building.mac } }),
    ...(s.elsewhere && { elsewhere: s.elsewhere }),
  };
}

/** The sidebar's line for a loop, when being shared says more than its own status. */
export function sharedSideLine(
  p: Pick<ProjectSummary, 'shared'>,
  beta: boolean,
): { text: string; tone: SharedTone } | undefined {
  const show = sharedShow(p, beta);
  if (show.kind === 'paused') return { text: 'Shared · sync is off', tone: 'quiet' };
  if (show.kind !== 'live') return undefined;
  if (show.state) return show.state;
  if (show.elsewhere)
    return { text: `New from ${possessive(show.elsewhere.person.name)} Mac`, tone: 'ready' };
  return undefined;
}

/** What a pasted invite looks like: a GitHub repo link, "owner/name", or an inloop:// link. */
export function joinFrom(text: string): { repo: string } | { link: string } | null {
  const t = text.trim();
  if (!t) return null;
  const bare = /^([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(t);
  if (bare) return { repo: `${bare[1]}/${bare[2]}` };
  if (/^(https?:\/\/|inloop:\/\/)/i.test(t)) return { link: t };
  return null;
}

/** A GitHub username as typed: an @ is fine; anything else GitHub wouldn't allow isn't. */
export function cleanLogin(text: string): string | null {
  const t = text.trim().replace(/^@/, '');
  return /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(t) ? t : null;
}

/**
 * The new work's paths as the Work view names them: relative to the loop's site folder (the card
 * may give them with `site/` in front).
 */
export const workPaths = (paths: readonly string[]): string[] =>
  paths.map((p) => p.replace(/^\.?\/?site\//, ''));
