import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { SCREEN_ID } from './stage.js';

/** The id of the Mac's request for a live frame (`screen-wanted`), echoed as `ask`. */
export const ASK_ID = /^[A-Za-z0-9_-]{4,40}$/;
/** Why the phone picked a live frame. */
export type ScreenWhy = 'speech-start' | 'turn-end' | 'changed' | 'asked';
/** The person's line for a live frame sent alone: the screen changed and they said nothing. */
export const QUIET_SCREEN_TEXT = "(Their screen changed; they didn't say anything.)";

/**
 * A screenshot the person sends from their phone into the live meeting (ADR-081): one tap, on
 * their trigger only. Over the Wi-Fi it comes in one part; through Connect, whose sealed
 * commands are at most 64 KB, in up to twelve, each a command of its own (`meeting:screen`).
 * The parts may arrive in any order and a retry may repeat one; the picture is whole when every
 * part is in, and is then saved to the loop's ignored `.inloop/screens/`.
 */
export const ScreenPart = z.object({
  id: z.string().regex(SCREEN_ID),
  part: z.number().int().min(1),
  of: z.number().int().min(1).max(12),
  /** This part's bytes, standard base64. */
  data: z
    .string()
    .max(2_000_000)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/),
  /** The whole JPEG's pixels. */
  width: z.number().int().min(1).max(10_000).optional(),
  height: z.number().int().min(1).max(10_000).optional(),
  /** `live`: a frame the phone picked from a live screen share (its ReplayKit broadcast). */
  from: z.enum(['shortcut', 'share', 'meeting', 'live']),
  /** What the person said with it, if anything. */
  note: z.string().max(500).optional(),
  /**
   * Live frames: why the phone picked this one. `speech-start` / `turn-end`: as the person began
   * and finished a line; `changed`: the screen changed while they were quiet; `asked`: the Mac
   * asked for it (`screen-wanted`), and `ask` is that request's id.
   */
  why: z.enum(['speech-start', 'turn-end', 'changed', 'asked']).optional(),
  /** True: it goes with the person's next line, which the phone sends right after (`meeting:say`). */
  hold: z.boolean().optional(),
  ask: z.string().regex(ASK_ID).optional(),
});
export type ScreenPart = z.infer<typeof ScreenPart>;

/** The largest whole screenshot taken: a 1600 px JPEG is far smaller. */
export const MAX_SCREEN_BYTES = 1_600_000;
/** How long a screenshot's parts wait for the rest. */
export const SCREEN_PARTS_TTL_MS = 5 * 60_000;

export interface Screen {
  id: string;
  jpeg: Buffer;
  width?: number;
  height?: number;
  note?: string;
  from: ScreenPart['from'];
  why?: ScreenWhy;
  hold?: boolean;
  ask?: string;
}

interface Pending {
  of: number;
  parts: Map<number, Buffer>;
  first: ScreenPart;
  at: number;
}

/** Puts a screenshot's parts together. One per service; in memory only. */
export class ScreenAssembler {
  private pending = new Map<string, Pending>();
  /** Ids already put together, so a late retry of a part doesn't start the picture again. */
  private done = new Map<string, number>();

  constructor(private now: () => number = Date.now) {}

  /**
   * Takes one part (checked against `ScreenPart`). Returns the whole screenshot when this was
   * the last part missing, `complete: false` while parts are still to come, and `repeat` for a
   * part of a screenshot already whole. Throws a plain-English error for anything wrong.
   */
  add(raw: unknown): { complete: false; repeat?: boolean } | { complete: true; screen: Screen } {
    const parsed = ScreenPart.safeParse(raw);
    if (!parsed.success) throw new Error("That screenshot didn't come through whole.");
    const p = parsed.data;
    if (p.part > p.of) throw new Error("That screenshot didn't come through whole.");
    const now = this.now();
    this.expire(now);
    if (this.done.has(p.id)) return { complete: false, repeat: true };
    let entry = this.pending.get(p.id);
    if (entry && entry.of !== p.of) throw new Error("That screenshot didn't come through whole.");
    if (!entry) {
      entry = { of: p.of, parts: new Map(), first: p, at: now };
      this.pending.set(p.id, entry);
    }
    if (p.part === 1) entry.first = p;
    entry.parts.set(p.part, Buffer.from(p.data, 'base64'));
    let size = 0;
    for (const b of entry.parts.values()) size += b.length;
    if (size > MAX_SCREEN_BYTES) {
      this.pending.delete(p.id);
      throw new Error('That screenshot is too big to show. Try again.');
    }
    if (entry.parts.size < entry.of) return { complete: false };
    this.pending.delete(p.id);
    const jpeg = Buffer.concat(
      Array.from({ length: entry.of }, (_, i) => entry.parts.get(i + 1) ?? Buffer.alloc(0)),
    );
    if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8)
      throw new Error("That isn't a picture the meeting can show.");
    this.done.set(p.id, now);
    const f = entry.first;
    return {
      complete: true,
      screen: {
        id: p.id,
        jpeg,
        ...(f.width && { width: f.width }),
        ...(f.height && { height: f.height }),
        ...(f.note?.trim() && { note: f.note.trim() }),
        from: f.from,
        ...(f.why && { why: f.why }),
        ...(f.hold && { hold: true }),
        ...(f.ask && { ask: f.ask }),
      },
    };
  }

  private expire(now: number): void {
    for (const [id, e] of this.pending)
      if (now - e.at > SCREEN_PARTS_TTL_MS) this.pending.delete(id);
    for (const [id, at] of this.done) if (now - at > SCREEN_PARTS_TTL_MS) this.done.delete(id);
  }
}

/** Where a screenshot is kept in its loop: ignored by git, never committed. */
export function screenPath(projectDir: string, id: string): string {
  if (!SCREEN_ID.test(id)) throw new Error('not a screenshot id');
  return join(projectDir, '.inloop', 'screens', `${id}.jpg`);
}

/** Saves a screenshot into its loop and returns the path. */
export function saveScreen(projectDir: string, screen: Pick<Screen, 'id' | 'jpeg'>): string {
  const path = screenPath(projectDir, screen.id);
  mkdirSync(join(projectDir, '.inloop', 'screens'), { recursive: true });
  writeFileSync(path, screen.jpeg, { mode: 0o600 });
  return path;
}
