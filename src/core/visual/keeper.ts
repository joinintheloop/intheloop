import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { MoodModel } from '../moodboard/model.js';
import { readItems, writeAtomic } from '../moodboard/store.js';
import { readSummary } from '../moodboard/summary.js';
import type { ProjectStore } from '../project/store.js';
import { DRAW_SCHEMA, type DrawInput, drawPrompt, parseDrawing } from './draw.js';
import type { Rasterize } from './raster.js';
import {
  colorHex,
  type LoopVisual,
  oneEmoji,
  type VisualChange,
  type VisualView,
} from './shared.js';
import {
  basisOf,
  composeSvg,
  drawDue,
  findLogos,
  freshState,
  isDrawing,
  loopVisual,
  readFileIn,
  readState,
  tidy,
  VISUAL_PX,
  type VisualState,
  visualView,
  writeState,
} from './store.js';
import { sanitizeSvg } from './svg.js';

/**
 * Keeps each loop's picture (ADR-080): Claude draws one when a loop is new, draws again when the
 * loop has moved on (after a build or a meeting, when its goal, charter or own logo changed), and
 * does what the person asks, from the picture sheet on the Mac or the phone or by saying so in a
 * meeting. One drawing at a time across all loops, each a single short turn of the small model.
 */

export interface VisualKeeperOptions {
  /** Claude, one turn, JSON out (`claudeModel` with the `visual` role). */
  model: () => MoodModel;
  /** Pictures for the phone; tests pass a stub. */
  raster?: Rasterize;
  open: (name: string) => ProjectStore;
  /** Something about a loop's picture changed: Home and the phone refresh. */
  onChange: (name: string) => void;
  log?: (line: string) => void;
  now?: () => Date;
}

/** Why a drawing was started, for the trace and the log. */
export type DrawReason = 'first' | 'asked' | 'moved-on';

/** Who asked for a change. */
export type AskedFrom = 'meeting' | 'mac' | 'phone';

/** A photo for the picture: at most this big, decoded. */
export const PHOTO_MAX = 1_500_000;

/**
 * The person asked for a different picture (`note`, possibly empty: "draw it again"), or said to
 * keep it. A plain file change, so the meeting's host tool can make it without the keeper; the
 * service draws after the meeting.
 */
export function askForVisual(
  store: ProjectStore,
  input: { note?: string; keep?: boolean; from: AskedFrom },
  now = new Date(),
): VisualState {
  const s = readState(store) ?? freshState(now);
  const note = (input.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const next: VisualState = {
    ...s,
    rev: s.rev + 1,
    updatedAt: now.toISOString(),
    ...(input.keep !== undefined && { locked: input.keep }),
  };
  if (input.keep === undefined || note)
    next.asked = { note, from: input.from, at: now.toISOString() };
  writeState(store, next);
  return next;
}

export class VisualKeeper {
  private queue: Promise<void> = Promise.resolve();
  private queued = new Set<string>();
  private readonly now: () => Date;

  constructor(private opts: VisualKeeperOptions) {
    this.now = opts.now ?? (() => new Date());
  }

  /** The picture for Home and the phone. Cheap: a few small files. */
  summary(name: string): LoopVisual {
    return loopVisual(this.opts.open(name), name, this.now());
  }

  view(name: string): VisualView {
    return visualView(this.opts.open(name), name, this.now());
  }

  /**
   * Draws if it's due (drawDue): call it when a loop is made, after a meeting and after a build.
   * `onlyFirst`: just loops with no picture at all (Home's list, so older loops get one).
   */
  kick(name: string, onlyFirst = false): void {
    if (this.queued.has(name)) return;
    let store: ProjectStore;
    try {
      store = this.opts.open(name);
    } catch {
      return;
    }
    const s = readState(store);
    if (onlyFirst && s) return;
    const why = drawDue(s, basisOf(store), this.now());
    if (!why) return;
    this.queued.add(name);
    this.queue = this.queue
      .then(() => this.draw(name, why))
      .catch((err: Error) => this.opts.log?.(`[visual] ${name}: ${err.message}`))
      .finally(() => this.queued.delete(name));
  }

  /** Waits for every drawing queued so far (tests, scripts). */
  idle(): Promise<void> {
    return this.queue;
  }

  /** A change from the picture sheet. Returns the sheet as it is after. */
  async change(name: string, change: VisualChange, from: AskedFrom): Promise<VisualView> {
    const store = this.opts.open(name);
    const now = this.now();
    const s = readState(store) ?? freshState(now);
    const next: VisualState = { ...s, rev: s.rev + 1, updatedAt: now.toISOString() };
    switch (change.op) {
      case 'pick': {
        if (!s.variants.some((v) => v.id === change.id))
          throw new Error('That idea isn’t there any more.');
        Object.assign(next, { kind: 'drawn', chosen: change.id, source: 'you' });
        delete next.emoji;
        break;
      }
      case 'color': {
        const hex = colorHex(change.color);
        if (!hex) throw new Error('Pick one of the colours.');
        Object.assign(next, { color: hex, source: 'you' });
        break;
      }
      case 'emoji': {
        const e = oneEmoji(change.emoji);
        if (!e) throw new Error('Use one emoji.');
        // Your own picture: Claude leaves it alone until you say otherwise.
        Object.assign(next, { kind: 'emoji', emoji: e, source: 'you', locked: true });
        break;
      }
      case 'photo': {
        const b64 = change.image.replace(/^data:image\/[a-z]+;base64,/, '');
        if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) throw new Error('That picture couldn’t be read.');
        const bytes = Buffer.from(b64, 'base64');
        if (bytes.length > PHOTO_MAX) throw new Error('That picture is over 1.5 MB.');
        const square = this.opts.raster
          ? await this.opts.raster({ jpeg: bytes }, 256).catch(() => undefined)
          : undefined;
        if (!square) throw new Error('That picture couldn’t be used.');
        writeAtomic(join(store.dir, '.inloop', 'visual', 'photo.jpg'), square);
        Object.assign(next, { kind: 'photo', source: 'you', locked: true });
        delete next.emoji;
        break;
      }
      case 'lock':
        next.locked = change.locked;
        break;
      case 'redo':
        askForVisual(store, { note: change.note ?? '', from }, now);
        this.kick(name);
        return this.view(name);
      case 'claude': {
        // Back to Claude's: its first idea, its colours, and it may draw again as the loop grows.
        Object.assign(next, {
          kind: 'drawn',
          source: 'claude',
          locked: false,
          chosen: s.variants[0]?.id,
        });
        delete next.emoji;
        delete next.color;
        writeState(store, next);
        tidy(store, next);
        await this.renderCurrent(store, name, next);
        this.opts.onChange(name);
        this.kick(name);
        return this.view(name);
      }
    }
    writeState(store, next);
    tidy(store, next);
    await this.renderCurrent(store, name, next);
    this.opts.onChange(name);
    return this.view(name);
  }

  /** What Claude is told about the loop. */
  private input(store: ProjectStore, name: string, s: VisualState | undefined): DrawInput {
    const plan = store.readPlan();
    const goal = /^_.*_$/.test(plan.goal.trim()) ? '' : plan.goal;
    const info = store.info();
    const charter = store.charter();
    const boards = dirname(store.dir);
    let moodboard = '';
    let colors: string[] = [];
    try {
      const sum = readSummary(name, boards);
      if (sum)
        moodboard = [
          sum.oneLine,
          sum.style,
          sum.palette.length ? `Palette: ${sum.palette.join(', ')}` : '',
          sum.avoid ? `Avoid: ${sum.avoid}` : '',
        ]
          .filter(Boolean)
          .join(' ');
      colors = readItems(name, boards)
        .filter((i) => i.kind === 'color' && typeof i.color === 'string')
        .map((i) => i.color as string)
        .slice(0, 8);
    } catch {}
    let logo: string | undefined;
    for (const f of findLogos(store, 3)) {
      const clean = sanitizeSvg(readFileSync(f, 'utf8'));
      if (clean.ok && clean.svg.length < 6000) {
        logo = clean.svg;
        break;
      }
    }
    const previousSvg = s?.chosen
      ? readFileIn(store, `variant-${s.chosen}.svg`)?.toString('utf8')
      : undefined;
    const previousIdea = s?.variants.find((v) => v.id === s.chosen)?.idea;
    return {
      title: plan.title || name,
      ...(goal && { goal }),
      ...(info.description && { description: info.description }),
      ...(charter.what && { what: charter.what }),
      ...(charter.look && { look: charter.look }),
      kind: info.loop,
      ...(moodboard && { moodboard }),
      ...(colors.length && { colors }),
      ...(logo && { logo }),
      decisions: store
        .decisions()
        .map((d) => d.text)
        .slice(-6),
      ...(previousSvg && previousIdea && { previous: { idea: previousIdea, svg: previousSvg } }),
      ...(s?.asked?.note && { note: s.asked.note }),
    };
  }

  private async draw(name: string, why: DrawReason): Promise<void> {
    const store = this.opts.open(name);
    const started = this.now();
    const before = readState(store);
    const basis = basisOf(store);
    const s0 = before ?? freshState(started);
    writeState(store, { ...s0, drawing: started.toISOString() });
    this.opts.onChange(name);
    const input = this.input(store, name, before);
    let drawing: ReturnType<typeof parseDrawing>;
    let cost = 0;
    try {
      const r = await this.opts.model()({
        purpose: `visual:${why}`,
        text: drawPrompt(input),
        schema: DRAW_SCHEMA,
      });
      cost = r.costUsd;
      drawing = parseDrawing(r.json);
    } catch (err) {
      drawing = { error: (err as Error).message };
    }
    // The loop was deleted while Claude drew: don't make its folder again (ADR-145).
    if (!existsSync(store.dir)) return;
    // Whatever happened meanwhile (a pick on the phone) is kept: read again before writing.
    const now = this.now();
    const s = readState(store) ?? s0;
    delete s.drawing;
    if ('error' in drawing) {
      s.problem = { text: drawing.error.slice(0, 300), at: now.toISOString() };
      // A request stays asked only once: the sheet says it didn't work, and Redo tries again.
      delete s.asked;
      writeState(store, s);
      this.opts.log?.(`[visual] ${name}: ${drawing.error}`);
      this.opts.onChange(name);
      return;
    }
    const ids = ['a', 'b', 'c'];
    const variants = drawing.variants.map((v, i) => ({ id: ids[i]!, idea: v.idea }));
    for (const [i, v] of drawing.variants.entries())
      writeAtomic(join(store.dir, '.inloop', 'visual', `variant-${ids[i]}.svg`), v.svg);
    const asked = !!s.asked;
    const next: VisualState = {
      ...s,
      rev: s.rev + 1,
      updatedAt: now.toISOString(),
      variants,
      palette: drawing.palette,
      drawnAt: now.toISOString(),
      basis: basis.basis,
      thin: basis.thin,
    };
    delete next.problem;
    delete next.asked;
    // A person's emoji or photo stays unless they asked for a drawing; otherwise Claude's first.
    if (asked || next.source === 'claude' || next.kind === 'drawn') {
      Object.assign(next, { kind: 'drawn', chosen: 'a' });
      if (asked) {
        next.source = 'claude';
        delete next.emoji;
        delete next.color;
      }
    }
    writeState(store, next);
    tidy(store, next);
    await this.renderCurrent(store, name, next);
    for (const [i, v] of drawing.variants.entries()) {
      const svg =
        composeSvg(store, { ...next, kind: 'drawn', chosen: ids[i], color: undefined }, name) ??
        v.svg;
      const jpeg = await this.opts.raster?.({ svg }, VISUAL_PX).catch(() => undefined);
      if (jpeg && existsSync(store.dir))
        writeAtomic(join(store.dir, '.inloop', 'visual', `variant-${ids[i]}.jpg`), jpeg);
    }
    this.opts.log?.(
      `[visual] ${name}: drew ${variants.length} (${why}${drawing.dropped.length ? `, dropped ${drawing.dropped.length}` : ''}; est. $${cost.toFixed(3)} at API prices)`,
    );
    this.opts.onChange(name);
  }

  /** current.svg and the phone's current.jpg, for what's shown now. */
  private async renderCurrent(store: ProjectStore, name: string, s: VisualState): Promise<void> {
    const dir = join(store.dir, '.inloop', 'visual');
    const svg = composeSvg(store, s, name);
    if (svg) writeAtomic(join(dir, 'current.svg'), svg);
    const photo = s.kind === 'photo' ? readFileIn(store, 'photo.jpg') : undefined;
    if (!svg && !photo) {
      rmSync(join(dir, 'current.jpg'), { force: true });
      return;
    }
    const jpeg = await this.opts
      .raster?.(svg ? { svg } : { jpeg: photo! }, VISUAL_PX)
      .catch(() => undefined);
    // No picture this time: better the pattern on the phone than the last one.
    if (jpeg && existsSync(store.dir)) writeAtomic(join(dir, 'current.jpg'), jpeg);
    else rmSync(join(dir, 'current.jpg'), { force: true });
  }

  /** True while Claude is drawing this loop's picture. */
  drawing(name: string): boolean {
    try {
      return isDrawing(readState(this.opts.open(name)), this.now());
    } catch {
      return false;
    }
  }
}
