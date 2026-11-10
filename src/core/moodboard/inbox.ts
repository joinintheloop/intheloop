import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { ulid } from 'ulid';
import { inloopHome } from '../config.js';
import {
  INBOX_VERSION,
  InboxEntry,
  MAX_SAVE_IMAGE_BYTES,
  PhoneSave,
  type SaveTarget,
} from './contract.js';

export * from './contract.js';

/**
 * The save inbox (ADR-056): anything saved without being filed yet, from the phone, the iPhone
 * share sheet or a drop on the Mac, waits here as `<id>.json` with an optional `<id>.<ext>` asset
 * beside it, until the filer (filing.ts) puts it on a moodboard.
 *
 *   ~/InTheLoop/moodboard/inbox/<id>.json
 *   ~/InTheLoop/moodboard/inbox/<id>.jpg|png|pdf
 *
 * The JSON is the shared contract with the phone and loop-setup tracks (round 3 BRIEF):
 *
 *   { v: 1, id, savedAt, from: 'phone' | 'share' | 'mac' | 'brain',
 *     target: { project, sub? } | { account: true } | null,   // null: "sort it for me"
 *     kind: 'image' | 'link' | 'text', url?, title?, text?, asset?, note? }
 *
 * Brain, the person's notes app, writes here too (ADR-108): `from: 'brain'`, always with a target,
 * and `brainNote`, the note's id.
 *
 * Anyone may write here (another process, a kickoff meeting); the asset goes first and the JSON
 * last, in one rename, so a reader that sees the JSON sees the whole item.
 */

export function moodboardRoot(home = inloopHome()): string {
  return join(home, 'moodboard');
}

export function inboxDir(home = inloopHome()): string {
  return join(moodboardRoot(home), 'inbox');
}

/** A fresh, time-ordered item id: `mb_` and a ULID, so a folder listing is already in order. */
export function moodId(): string {
  return `mb_${ulid().toLowerCase()}`;
}

/** What a file's first bytes say it is, among the kinds the inbox keeps. */
export function sniff(bytes: Uint8Array): 'jpg' | 'png' | 'pdf' | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
    return 'png';
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)
    return 'pdf';
  return undefined;
}

const clean = (s: string | undefined, max: number) => {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what's removed
  const t = s?.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  return t ? t.slice(0, max) : undefined;
};

/** Only web links are kept; anything else (file:, javascript:, a path) is dropped. */
export function webUrl(s: string | undefined): string | undefined {
  const t = s?.trim();
  if (!t) return undefined;
  try {
    const u = new URL(t);
    return u.protocol === 'https:' || u.protocol === 'http:'
      ? u.toString().slice(0, 2000)
      : undefined;
  } catch {
    return undefined;
  }
}

export interface SaveInput {
  from: InboxEntry['from'];
  target?: SaveTarget;
  kind: InboxEntry['kind'];
  url?: string;
  title?: string;
  text?: string;
  note?: string;
  /** The asset's bytes (a picture or a PDF); its kind is read from them, not trusted. */
  bytes?: Uint8Array;
  by?: InboxEntry['by'];
  source?: string;
}

/**
 * Writes one save to the inbox and returns its entry. The asset goes first, the JSON last (in
 * one rename), so the filer never sees an entry without its file.
 */
export function saveToInbox(input: SaveInput, home = inloopHome(), now = new Date()): InboxEntry {
  const dir = inboxDir(home);
  mkdirSync(dir, { recursive: true });
  const id = moodId();
  let asset: string | undefined;
  if (input.bytes?.length) {
    if (input.bytes.length > MAX_SAVE_IMAGE_BYTES * 2) throw new Error('That file is too large.');
    const ext = sniff(input.bytes);
    if (!ext) throw new Error('Only JPEG, PNG or PDF files can be saved.');
    asset = `${id}.${ext}`;
    writeAtomic(join(dir, asset), input.bytes);
  }
  const url = webUrl(input.url);
  const entry: InboxEntry = {
    v: INBOX_VERSION,
    id,
    savedAt: now.toISOString(),
    from: input.from,
    target: input.target ?? null,
    kind: input.kind,
    ...(url && { url }),
    ...(clean(input.title, 300) && { title: clean(input.title, 300) }),
    ...(clean(input.text, 5000) && { text: clean(input.text, 5000) }),
    ...(asset && { asset }),
    ...(clean(input.note, 500) && { note: clean(input.note, 500) }),
    ...(input.by && { by: input.by }),
    ...(clean(input.source, 200) && { source: clean(input.source, 200) }),
  };
  if (entry.kind === 'link' && !entry.url) throw new Error('That link isn’t a web address.');
  if (entry.kind === 'image' && !entry.asset && !entry.url)
    throw new Error('An image save needs the picture or its link.');
  if (entry.kind === 'text' && !entry.text && !entry.title)
    throw new Error('Write something first.');
  writeAtomic(join(dir, `${id}.json`), `${JSON.stringify(entry, null, 2)}\n`);
  return entry;
}

/**
 * A phone's `moodboard:save`, checked and written to the inbox. Untrusted: anything malformed is
 * an error for the phone, never a half-written file.
 */
export function savePhoneItem(raw: unknown, home = inloopHome(), now = new Date()): InboxEntry {
  const r = PhoneSave.safeParse(raw);
  if (!r.success) throw new Error(r.error.issues[0]?.message ?? 'That save couldn’t be read.');
  const s = r.data;
  let bytes: Uint8Array | undefined;
  if (s.image) {
    const b64 = s.image.replace(/^data:image\/[a-z]+;base64,/, '');
    if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) throw new Error('That picture couldn’t be read.');
    bytes = Buffer.from(b64, 'base64');
    if (bytes.length > MAX_SAVE_IMAGE_BYTES) throw new Error('That picture is over 1.5 MB.');
    const ext = sniff(bytes);
    if (ext !== 'jpg' && ext !== 'png') throw new Error('Send the picture as a JPEG.');
  }
  return saveToInbox(
    {
      from: s.from,
      target: s.target,
      kind: s.kind,
      ...(s.url !== undefined && { url: s.url }),
      ...(s.title !== undefined && { title: s.title }),
      ...(s.text !== undefined && { text: s.text }),
      ...(s.note !== undefined && { note: s.note }),
      ...(bytes && { bytes }),
    },
    home,
    now,
  );
}

/** Everything waiting in the inbox, oldest first. Unreadable entries are skipped, not thrown. */
export function readInbox(home = inloopHome()): InboxEntry[] {
  const dir = inboxDir(home);
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const out: InboxEntry[] = [];
  for (const n of names.sort()) {
    try {
      const r = InboxEntry.safeParse(JSON.parse(readFileSync(join(dir, n), 'utf8')));
      if (!r.success || `${r.data.id}.json` !== n) continue;
      // An asset named but missing (still being written, or lost) waits for the next pass.
      if (r.data.asset && !existsSync(join(dir, r.data.asset))) continue;
      out.push(r.data);
    } catch {
      // Half-written by another writer, or not JSON: left for a person to see.
    }
  }
  return out.sort((a, b) => (a.savedAt < b.savedAt ? -1 : a.savedAt > b.savedAt ? 1 : 0));
}

/** The asset's path in the inbox, if it has one. */
export function inboxAsset(entry: InboxEntry, home = inloopHome()): string | undefined {
  return entry.asset ? join(inboxDir(home), entry.asset) : undefined;
}

/** Takes an entry out of the inbox, once it's filed. */
export function removeFromInbox(entry: InboxEntry, home = inloopHome()): void {
  const dir = inboxDir(home);
  rmSync(join(dir, `${entry.id}.json`), { force: true });
  if (entry.asset) rmSync(join(dir, entry.asset), { force: true });
}

function writeAtomic(file: string, data: string | Uint8Array): void {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}
