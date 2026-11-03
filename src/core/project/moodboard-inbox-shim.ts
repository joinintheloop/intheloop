import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inloopHome } from '../config.js';
import { saveToInbox as writeInbox } from '../moodboard/inbox.js';
import { readItems } from '../moodboard/store.js';

/**
 * The kickoff's side of the moodboard inbox. It was a stand-in for the moodboard track's writer (`src/core/moodboard/inbox.ts`, ADR-056),
 * so the kickoff's drop zone works before that lands (ADR-055). It writes the round-3 save-inbox
 * contract exactly: `~/InTheLoop/moodboard/inbox/<id>.json`, with an optional `<id>.<ext>` asset
 * written first, and the same `saveToInbox(input, home, now)` signature. When the moodboard
 * track merges, delete this file and import `saveToInbox` from `../moodboard/inbox.js` instead.
 */

export interface DropTarget {
  project: string;
  sub?: string;
}

export interface SaveInput {
  from: 'phone' | 'share' | 'mac';
  target?: DropTarget | { account: true } | null;
  kind: 'image' | 'link' | 'text';
  url?: string;
  title?: string;
  text?: string;
  note?: string;
  /** The asset's bytes (a picture or a PDF); its kind is read from them, not trusted. */
  bytes?: Uint8Array;
}

export interface InboxItem {
  v: 1;
  id: string;
  savedAt: string;
  from: SaveInput['from'];
  target: SaveInput['target'] | null;
  kind: SaveInput['kind'];
  url?: string;
  title?: string;
  text?: string;
  asset?: string;
  note?: string;
}

/** The largest picture a drop may carry, like a phone save. */
export const MAX_DROP_BYTES = 1_572_864 * 2;

export const inboxDir = (home = inloopHome()): string => join(home, 'moodboard', 'inbox');

/** Writes one save to the inbox: the moodboard track's writer (ADR-056), one format for every save. */
export function saveToInbox(input: SaveInput, home = inloopHome(), now = new Date()): InboxItem {
  return writeInbox(input, home, now) as InboxItem;
}

/**
 * Where a project's drops go: its own moodboard, or for a sub-loop (a project with a parent),
 * the sub-loop's board under its parent.
 */
export const dropTarget = (name: string, parent?: string): DropTarget =>
  parent ? { project: parent, sub: name } : { project: name };

/**
 * What the person dropped for this project since `since` and is still in the inbox (not filed
 * yet), oldest first: what the kickoff's host is told about. Unreadable entries are skipped.
 */
export function dropsFor(target: DropTarget, since: Date, home = inloopHome()): InboxItem[] {
  let names: string[];
  try {
    names = readdirSync(inboxDir(home)).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const out: InboxItem[] = [];
  for (const n of names) {
    try {
      const item = JSON.parse(readFileSync(join(inboxDir(home), n), 'utf8')) as InboxItem;
      const t = item.target as DropTarget | null;
      if (
        t?.project === target.project &&
        t.sub === target.sub &&
        Date.parse(item.savedAt) >= since.getTime()
      )
        out.push(item);
    } catch {
      // Half-written or not JSON: someone else's problem.
    }
  }
  // The inbox is filed as soon as the app sees it, so a drop may already be on the board.
  try {
    for (const m of readItems(target.sub ?? target.project, home)) {
      const at = m.filed?.at ?? m.addedAt;
      if (m.addedBy === 'claude' || Date.parse(at) < since.getTime()) continue;
      out.push({
        v: 1,
        id: m.id,
        savedAt: at,
        from: m.addedBy === 'phone' ? 'phone' : 'mac',
        target,
        kind: m.kind === 'image' ? 'image' : m.kind === 'link' ? 'link' : 'text',
        ...(m.url && { url: m.url }),
        ...((m.title ?? m.name) && { title: m.title ?? m.name }),
        ...(m.text && { text: m.text }),
        ...(m.asset && { asset: m.asset }),
        ...(m.why && { note: m.why }),
      });
    }
  } catch {
    // No board yet.
  }
  return out.sort((a, b) => a.savedAt.localeCompare(b.savedAt));
}

/** One drop in a few words, for the host: "image: a.png" / "link: https://…" / "note: …". */
export function describeDrop(d: InboxItem): string {
  const what = d.title ?? d.url ?? d.text?.slice(0, 120) ?? d.asset ?? '';
  return `${d.kind}: ${what.replace(/[<>]/g, '')}${d.note ? ` (${d.note.replace(/[<>]/g, '')})` : ''}`;
}
