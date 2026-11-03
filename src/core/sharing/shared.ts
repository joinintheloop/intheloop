/**
 * Shared loops (ADR-091): the shapes the window, the phone and core share. Plain data with no
 * Node imports: the window imports it too.
 *
 * Two people, each on their own Mac, work on one loop. The loop's folder is pushed to a private
 * GitHub repo the sharer owns; the other person clones it. Whichever Mac took the meeting does the
 * work after it; the other Mac only pulls, and shows what came in ("done on Sam's Mac") with a
 * short catch-up meeting to see it.
 */

import type { Appearance } from '../appearance.js';

/** One person in a shared loop, as every screen shows them: a name and their look's disc. */
export interface SharedPerson {
  /** Stable id: their GitHub login, lowercased (or a local id in tests). */
  id: string;
  /** "Sam": their first name, as they're called in the loop. */
  name: string;
  appearance: Appearance;
  /** GitHub login, when signed in with GitHub. */
  github?: string;
  /** It's the person at this Mac. */
  you?: boolean;
}

/**
 * The card a loop shows when a pull brought in another Mac's work: "Sam's Mac finished the work
 * from Tuesday's meeting", what changed in one line, and a quick catch-up meeting to see it. It
 * stays until this person has a catch-up meeting, any meeting, or dismisses it.
 */
export interface ElsewhereCard {
  /** The newest commit it covers: dismissing it marks everything up to here seen. */
  id: string;
  person: SharedPerson;
  /** "Sam's MacBook Air". */
  mac: string;
  /** The other person's meeting the work came from, and when it was. */
  meetingId?: string;
  meetingAt?: string;
  /** The build for that meeting is done (not still going on Sam's Mac). */
  finished: boolean;
  /** "Sam's Mac finished the work from Tuesday's meeting". */
  headline: string;
  /** "3 pages changed, a logo, the plan updated". */
  summary: string;
  /** What was built, newest last: commit subjects, at most 8. */
  built: string[];
  /** Decisions from the other person's meeting, at most 6. */
  decisions: string[];
  /** Work that's new or changed (paths under site/): these get the work library's New badge. */
  work: string[];
  counts: { pages: number; work: number; decisions: number; feedback: number; plan: boolean };
  at: string;
}

/** How this Mac's copy of a shared loop stands against GitHub. */
export interface SharedSync {
  /**
   * ok: up to date. offline: GitHub can't be reached (work goes on; it catches up later).
   * signed-out: no GitHub sign-in on this Mac. attention: something was kept both ways and needs
   * a look (see `note`). paused: shared loops (a beta) are off in Settings, so nothing syncs; the
   * loop says "Shared loop: sync is off (Beta in Settings)" and nothing else shared shows.
   */
  state: 'ok' | 'offline' | 'signed-out' | 'attention' | 'paused';
  /** Last time it reached GitHub (ISO). */
  at?: string;
  /** Commits made here and not pushed yet. */
  ahead?: number;
  note?: string;
}

/** A shared loop, on its `ProjectSummary`. Absent for a loop that isn't shared. */
export interface SharedLoopView {
  /** "owner/name" on GitHub. */
  repo: string;
  url?: string;
  /** This person shared it (owns the repo). */
  owner: boolean;
  members: SharedPerson[];
  /** GitHub usernames invited who haven't joined yet. */
  invited?: string[];
  /** Someone else is in a meeting on this loop now. */
  meeting?: { person: SharedPerson; since: string };
  /** Another Mac has the builder: it took the meeting, so it does the work. */
  building?: {
    person: SharedPerson;
    mac: string;
    since: string;
    meetingId?: string;
    /** No word from it (no heartbeat or push) for two hours: offer to take over. */
    quiet?: boolean;
    lastHeard?: string;
  };
  /**
   * This Mac met while another one was still building; its work starts here when that one is done.
   */
  queued?: boolean;
  elsewhere?: ElsewhereCard;
  sync: SharedSync;
}

/**
 * Features in beta (Settings › Beta), off by default (ADR-091): "Let's have shared loops be a beta
 * feature. Toggle on in settings. Want to launch without it probably" (the owner, 2026-11-02).
 * Kept in `config.json` as `beta`.
 */
export interface BetaSettings {
  sharedLoops: boolean;
}

/** The GitHub account this Mac uses for shared loops. */
export interface SharingAccount {
  signedIn: boolean;
  login?: string;
  name?: string;
  /** device: signed in here with a code; gh: the GitHub CLI's login, reused. */
  via?: 'device' | 'gh';
  /** This build can sign in with a code (an app client id is configured). */
  deviceFlow: boolean;
  /** The GitHub CLI is installed and signed in, so its login can be reused. */
  gh: boolean;
  /** This person, as shared loops show them. */
  me: SharedPerson;
}

/** A code to type at github.com/login/device. */
export interface DeviceCode {
  userCode: string;
  verificationUri: string;
  expiresAt: string;
}

/** Something this person can join: an invitation waiting, or a repo they can already reach. */
export interface Joinable {
  /** The invitation's id, to accept it; absent for a repo already reachable. */
  invitation?: string;
  repo: string;
  from: { login: string; name?: string };
  /** The loop's title, when the repo says it (its description). */
  title?: string;
  at?: string;
}

/** The person said yes or no to a takeover question. */
export interface TakeoverAnswer {
  project: string;
  yes: boolean;
}

/** The kinds of meeting the window and phone can start. */
export type MeetingKind = 'regular' | 'catch-up';

/** How long a catch-up meeting runs: a few minutes. */
export const CATCH_UP_MINUTES = 5;

/** Two hours with no word from the builder's Mac: the other Mac may offer to take over. */
export const QUIET_MS = 2 * 60 * 60_000;

/** Initials for a person's disc. */
export const initialOf = (p: Pick<SharedPerson, 'name'>): string =>
  (p.name.trim()[0] ?? '?').toUpperCase();
