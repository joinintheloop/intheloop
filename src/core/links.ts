/**
 * `inloop://` links. A calendar invite carries one, and clicking it opens the app on that
 * meeting's pre-join screen. A notification about a project carries a project link, which opens
 * that project's pre-join screen (its due booking, else a meeting now). Everything in a link is
 * untrusted input (any web page or calendar entry can contain one), so parsing is strict and
 * returns nothing for anything unexpected.
 */

export const SCHEME = 'inloop';

// Matched against the raw string: URL parsing would quietly normalize `..`, `%2e` and the like.
const SESSION = /^inloop:\/\/session\/([a-z0-9][a-z0-9-]{0,62})\/(mtg_[0-9a-z_]{6,60})\/?$/;
const PROJECT = /^inloop:\/\/project\/([a-z0-9][a-z0-9-]{0,62})\/?$/;

export type InLoopLink =
  | { kind: 'session'; project: string; meetingId: string }
  | { kind: 'project'; project: string };

export function sessionLink(project: string, meetingId: string): string {
  return `${SCHEME}://session/${project}/${meetingId}`;
}

export function projectLink(project: string): string {
  return `${SCHEME}://project/${project}`;
}

export function parseLink(raw: string): InLoopLink | undefined {
  if (typeof raw !== 'string' || raw.length > 200) return undefined;
  const m = SESSION.exec(raw);
  if (m) return { kind: 'session', project: m[1]!, meetingId: m[2]! };
  const p = PROJECT.exec(raw);
  return p ? { kind: 'project', project: p[1]! } : undefined;
}

/** The first `inloop://` link in a process's argv (how a cold start receives one off macOS). */
export function linkFromArgv(argv: string[]): InLoopLink | undefined {
  for (const a of argv) {
    if (a.startsWith(`${SCHEME}://`)) return parseLink(a);
  }
  return undefined;
}
