import { randomBytes } from 'node:crypto';
import { ulid } from 'ulid';

/**
 * Two kinds of id:
 * - Sortable ULIDs for things that happen in time (runs, meetings, inbox messages), so a directory
 *   listing of `runs/` is already chronological.
 * - Short ids for things people read and say aloud in markdown (feedback, tasks, questions,
 *   decisions): `fb_k3m9xq` is easy to scan in plan.md and quote in a meeting.
 */
export type TimeIdKind = 'run' | 'mtg' | 'msg' | 'edit';
export type ShortIdKind = 'fb' | 'task' | 'q' | 'dec' | 'mem' | 'note' | 'job';

export function timeId(kind: TimeIdKind): string {
  return `${kind}_${ulid().toLowerCase()}`;
}

// Crockford-ish alphabet without look-alikes (no 0/o, 1/l/i, u) so ids survive being read aloud.
const ALPHABET = '23456789abcdefghjkmnpqrstvwxyz';

export function shortId(kind: ShortIdKind, length = 6): string {
  const bytes = randomBytes(length);
  let out = '';
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return `${kind}_${out}`;
}

export const ID_PATTERN = /\b(?:run|mtg|msg|edit|fb|task|q|dec|mem|job)_[0-9a-z]{6,26}\b/g;
