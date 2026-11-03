import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { type Appearance, DEFAULT_APPEARANCE, toAppearance } from '../appearance.js';
import type { CommitIdentity } from '../project/git.js';
import { SHARED_DIR } from './files.js';
import type { SharedPerson } from './shared.js';

/**
 * Who is at this Mac, for shared loops (ADR-091): the person (their GitHub login as id, and the
 * name the loop calls them) and the Mac (a random id and its name, "Jack's MacBook Pro"). Kept in
 * the home's own `.inloop/sharing/me.json`, never in a loop, so it's never pushed. Their look
 * (colour, style) is the one they chose for meetings (`config.json` `me.appearance`).
 */

export interface Identity {
  person: { id: string; name: string; github?: string };
  mac: { id: string; name: string };
}

export const meFile = (home: string) => join(home, '.inloop', 'sharing', 'me.json');

/** The person's id: a GitHub login, lowercased; or a local id (tests, the local remote). */
export const PERSON_ID = /^[a-z0-9][a-z0-9-]{0,38}$/;
export const MAC_ID = /^m_[0-9a-f]{8,32}$/;

function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

export function readIdentity(home: string): Identity | undefined {
  try {
    const raw = JSON.parse(readFileSync(meFile(home), 'utf8')) as Identity;
    if (!PERSON_ID.test(raw.person?.id ?? '') || !MAC_ID.test(raw.mac?.id ?? '')) return undefined;
    return {
      person: {
        id: raw.person.id,
        name: String(raw.person.name || raw.person.id).slice(0, 80),
        ...(raw.person.github && { github: String(raw.person.github).slice(0, 39) }),
      },
      mac: { id: raw.mac.id, name: String(raw.mac.name || 'Mac').slice(0, 80) },
    };
  } catch {
    return undefined;
  }
}

/** This Mac's name as the person sees it ("Jack's MacBook Pro"). */
export function macName(): string {
  try {
    const n = execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], {
      encoding: 'utf8',
      timeout: 2000,
    }).trim();
    if (n) return n.slice(0, 80);
  } catch {
    // not a Mac, or no name
  }
  return (
    hostname()
      .replace(/\.local$/, '')
      .slice(0, 80) || 'Mac'
  );
}

/** The person's first name from the Mac account ("Jack Smith" → "Jack"). */
export function firstName(): string {
  try {
    const full = execFileSync('/usr/bin/id', ['-F'], { encoding: 'utf8', timeout: 2000 }).trim();
    if (full) return full.split(/\s+/)[0]!.slice(0, 40);
  } catch {
    // fall through
  }
  return userInfo().username.slice(0, 40);
}

/**
 * Saves who's at this Mac once they've signed in to GitHub: their login is their id from now on.
 * The Mac's id is kept across sign-ins.
 */
export function saveIdentity(
  home: string,
  person: { id: string; name?: string; github?: string },
  mac: { name?: string } = {},
): Identity {
  const id = person.id.toLowerCase();
  if (!PERSON_ID.test(id)) throw new Error(`not a person id: ${person.id}`);
  const prev = readIdentity(home);
  const me: Identity = {
    person: {
      id,
      name: (person.name?.trim() || prev?.person.name || firstName()).slice(0, 80),
      ...(person.github && { github: person.github }),
    },
    mac: {
      id: prev?.mac.id ?? `m_${randomBytes(8).toString('hex')}`,
      name: mac.name ?? prev?.mac.name ?? macName(),
    },
  };
  writeJson(meFile(home), me);
  return me;
}

/** The person's look, from the home's config (forgiving, like `loadConfig`). */
export function appearanceIn(home: string): Appearance {
  try {
    const raw = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as {
      me?: { appearance?: unknown };
    };
    return toAppearance(raw.me?.appearance);
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

// ── members ─────────────────────────────────────────────────────────────────────────────────

export interface Member {
  id: string;
  name: string;
  appearance: Appearance;
  github?: string;
  joinedAt: string;
  /** The Macs they've worked from, by id, with each one's name. */
  macs: Record<string, string>;
}

export interface Members {
  v: 1;
  /** "owner/name" on GitHub (or the local remote's name). */
  repo: string;
  url?: string;
  /** The person who shared it; they own the repo. */
  owner: string;
  people: Member[];
  /** GitHub logins invited who haven't joined yet. */
  invited: string[];
}

export const MEMBERS = `${SHARED_DIR}/members.json`;

export function readMembers(dir: string): Members | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(dir, MEMBERS), 'utf8')) as Members;
    if (raw.v !== 1 || !Array.isArray(raw.people)) return undefined;
    return {
      v: 1,
      repo: String(raw.repo ?? ''),
      ...(raw.url && { url: String(raw.url) }),
      owner: String(raw.owner ?? ''),
      people: raw.people
        .filter((p) => p && PERSON_ID.test(p.id))
        .map((p) => ({
          id: p.id,
          name: String(p.name || p.id).slice(0, 80),
          appearance: toAppearance(p.appearance),
          ...(p.github && { github: String(p.github) }),
          joinedAt: String(p.joinedAt ?? ''),
          macs: p.macs && typeof p.macs === 'object' ? p.macs : {},
        })),
      invited: Array.isArray(raw.invited) ? raw.invited.map(String) : [],
    };
  } catch {
    return undefined;
  }
}

export function writeMembers(dir: string, m: Members): void {
  writeJson(join(dir, MEMBERS), m);
}

/** Is this loop folder a shared loop? (Its members file is there.) */
export const isSharedLoop = (dir: string): boolean => existsSync(join(dir, MEMBERS));

/** Adds (or refreshes) the person at this Mac in the members file. Returns true if it changed. */
export function upsertMember(
  dir: string,
  me: Identity,
  appearance: Appearance,
  now: Date,
): boolean {
  const m = readMembers(dir);
  if (!m) return false;
  const before = JSON.stringify(m);
  const i = m.people.findIndex((p) => p.id === me.person.id);
  const prev = m.people[i];
  const next: Member = {
    id: me.person.id,
    name: me.person.name,
    appearance,
    ...(me.person.github && { github: me.person.github }),
    joinedAt: prev?.joinedAt || now.toISOString(),
    macs: { ...prev?.macs, [me.mac.id]: me.mac.name },
  };
  if (i >= 0) m.people[i] = next;
  else m.people.push(next);
  m.invited = m.invited.filter((l) => l.toLowerCase() !== (me.person.github ?? me.person.id));
  if (JSON.stringify(m) === before) return false;
  writeMembers(dir, m);
  return true;
}

/** A member as the screens show them. */
export function personView(m: Member | undefined, id: string, you: string): SharedPerson {
  return {
    id,
    name: m?.name ?? id,
    appearance: m?.appearance ?? DEFAULT_APPEARANCE,
    ...(m?.github && { github: m.github }),
    ...(id === you && { you: true }),
  };
}

/**
 * The commit identity for a loop folder: the person at this Mac in a shared loop, else none (the
 * app's builder identity stays). Loops live at `<home>/<name>`, so the home is the folder's parent.
 */
export function commitIdentityFor(dir: string): CommitIdentity | undefined {
  if (!isSharedLoop(dir)) return undefined;
  const me = readIdentity(dirname(dir));
  if (!me) return undefined;
  const email = me.person.github
    ? `${me.person.github}@users.noreply.github.com`
    : `${me.person.id}@people.intheloop.local`;
  return {
    name: `${me.person.name} (via In the Loop)`,
    email,
    trailers: { 'InLoop-By': me.person.id, 'InLoop-Mac': me.mac.id },
  };
}

/** The loop's folder name, for messages. */
export const loopName = (dir: string) => basename(dir);
