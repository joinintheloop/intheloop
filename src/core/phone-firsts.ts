import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inloopHome } from './config.js';
import { readFiled } from './moodboard/filing.js';

/**
 * The first time the phone did each thing that the Mac's tips and the iPhone guide care about
 * (ADR-066): a save through the iPhone share sheet, a save from inside the app, a meeting taken
 * on the phone. Only when, never what. The tips use it so they never suggest something you've
 * already done, and the guide ticks its steps off with it.
 *
 *   ~/InTheLoop/phone-firsts.json   { "share": "<ISO>", "save": "<ISO>", "meeting": "<ISO>" }
 *
 * Its own file, not phone.json: that one holds secrets and is rewritten whole by pairing.
 */
export interface PhoneFirsts {
  /** A save came in through the iPhone share sheet (`from: 'share'`). */
  share?: string;
  /** A save came in from inside the iPhone app (`from: 'phone'`). */
  save?: string;
  /** A meeting was started or taken on the phone. */
  meeting?: string;
}

export type PhoneFirst = keyof PhoneFirsts;

const KEYS: PhoneFirst[] = ['share', 'save', 'meeting'];

const file = (home: string) => join(home, 'phone-firsts.json');

/** Only what the file itself says (no filing log). */
function readFile(home: string): PhoneFirsts {
  const out: PhoneFirsts = {};
  try {
    const raw = JSON.parse(readFileSync(file(home), 'utf8')) as Record<string, unknown>;
    for (const k of KEYS) {
      const v = raw[k];
      if (typeof v === 'string' && !Number.isNaN(Date.parse(v))) out[k] = v;
    }
  } catch {
    // None noted yet.
  }
  return out;
}

export function readPhoneFirsts(home = inloopHome()): PhoneFirsts {
  const out = readFile(home);
  // Saves from before this file existed still count: the moodboards' filing log says where
  // recent saves came from. The next note writes them into the file, since that log rotates.
  if (!out.share || !out.save) {
    for (const r of readFiled(home)) {
      if (r.from === 'share' && !out.share) out.share = r.at;
      if (r.from === 'phone' && !out.save) out.save = r.at;
    }
  }
  return out;
}

/**
 * Notes the first time of `what`, and keeps any first recovered from the filing log. Returns
 * true when `what` was new (so the window should hear), false when it had happened before. A write that fails is only logged by the caller: a tip shown once
 * too often is better than a save or a meeting that fails over it.
 */
export function notePhoneFirst(what: PhoneFirst, home = inloopHome(), now = new Date()): boolean {
  const kept = readFile(home);
  const seen = readPhoneFirsts(home);
  const isNew = !seen[what];
  const next: PhoneFirsts = { ...seen, ...(isNew && { [what]: now.toISOString() }) };
  // Nothing new, and nothing from the filing log to keep before it rotates out.
  if (KEYS.every((k) => kept[k] === next[k])) return false;
  if (!existsSync(home)) mkdirSync(home, { recursive: true });
  const tmp = `${file(home)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, file(home));
  return isNew;
}
