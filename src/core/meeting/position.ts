/**
 * Where the meeting is: the one owner of what's on stage, which plan segment that is, and, for
 * the site, which page and which slide of a deck. Before this, the window's `current`, the app
 * channel's `currentSegment` and the session's `state.stage` each kept their own copy, and a
 * slide move changed none of them (Codex 04, 22).
 *
 * The contract:
 * - Every change goes through `move`, and gets the next `gen`. Whoever starts a move (the host's
 *   tools, the app opening the meeting, the person's Next/Back/jump, a slide move, a link
 *   followed inside the work) calls `move` first, then presents the result tagged with its gen.
 * - Presenting is asynchronous (a preview server, screenshots). A presenter checks
 *   `current(gen)` before it shows anything, so a newer move always wins and a late one never
 *   lands.
 * - The person outranks the host. A host move is refused (`move` returns null) while the guard
 *   says no: the app channel holds it from the moment the person moves the meeting or stops a
 *   reply until their move has reached the host, so a cut-off reply can't pull the stage back.
 *   The person's moves are never refused.
 * - The window follows the gen on every `stage` event (`UiEvent.stage.gen`); a slide move is a
 *   `stage` event too, with `slide`, which the window applies without reloading the deck.
 * - The session reads `get()` for what the host is told is on stage.
 */
import type { StageItem } from './stage.js';

export type Mover = 'host' | 'person' | 'app';

export interface Position {
  /** Bumped by every change. 0: nothing has been on stage yet. */
  gen: number;
  item?: StageItem;
  /** The plan segment on stage. A host show without one leaves the last segment in place. */
  segment?: string;
  /** With the site up: the page showing (`menu.html`), as the window reports it. */
  page?: string;
  /** With a deck up: its slide. */
  slide?: { n: number; total: number };
  by: Mover;
}

export type Move =
  | { kind: 'show'; item: StageItem; segment?: string }
  /** `segment`: the slide is its own plan section (the orb presents decks slide by slide). */
  | { kind: 'slide'; n: number; total: number; segment?: string }
  | { kind: 'page'; page: string };

const fileOf = (page: string) => page.split('#')[0] ?? '';

/** The page a stage item opens, for the site (a deck's slide in its hash). */
export const pageOfItem = (item: StageItem): string | undefined =>
  item.kind === 'site' ? (item.page ?? 'index.html').replace(/^\/+/, '') : undefined;

export class MeetingPosition {
  private at: Position = { gen: 0, by: 'app' };
  private guard: () => boolean = () => true;
  private listeners = new Set<(p: Position, m: Move) => void>();

  get(): Position {
    return this.at;
  }

  /** Whether `gen` is still the latest move: a presenter shows nothing for a stale one. */
  current(gen: number): boolean {
    return gen === this.at.gen;
  }

  /** While this returns false, host moves are refused (the person has the floor). */
  setGuard(fn: () => boolean): void {
    this.guard = fn;
  }

  /**
   * Applies a move and returns the new position, or null when it's refused (a host move while
   * the person has the floor) or changes nothing (the slide or page already showing).
   */
  move(m: Move, by: Mover): Position | null {
    if (by === 'host' && !this.guard()) return null;
    const was = this.at;
    let next: Omit<Position, 'gen' | 'by'>;
    if (m.kind === 'show') {
      // A new item starts without a slide: a deck reports where it is once it has loaded.
      const page = pageOfItem(m.item);
      const segment = m.segment ?? was.segment;
      next = { item: m.item, ...(segment && { segment }), ...(page && { page }) };
    } else if (m.kind === 'slide') {
      if (was.item?.kind !== 'site') return null;
      if (!Number.isInteger(m.n) || !Number.isInteger(m.total) || m.n < 1 || m.n > m.total)
        return null;
      if (was.slide?.n === m.n && was.slide.total === m.total) return null;
      next = {
        ...was,
        slide: { n: m.n, total: m.total },
        ...(m.segment && { segment: m.segment }),
      };
    } else {
      if (!m.page || (was.item?.kind === 'site' && m.page === was.page)) return null;
      const sameFile = was.page !== undefined && fileOf(was.page) === fileOf(m.page);
      const { slide, ...rest } = was;
      next = {
        ...rest,
        // Opening a piece of work from the stage's menu puts the site up, whatever was there.
        item: was.item?.kind === 'site' ? was.item : { kind: 'site', page: m.page },
        page: m.page,
        ...(sameFile && slide && { slide }),
      };
    }
    const { gen: _g, by: _b, ...plain } = next as Position;
    this.at = { ...plain, gen: was.gen + 1, by };
    for (const fn of this.listeners) fn(this.at, m);
    return this.at;
  }

  /** Called after every applied move, in order. Returns a function that stops it. */
  onChange(fn: (p: Position, m: Move) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** What the host is told is on stage: the item, plus where the person went within the site. */
  describe(): string {
    const { item, page, slide } = this.at;
    if (!item) return 'nothing';
    const opened = pageOfItem(item);
    const moved = page && opened && fileOf(page) !== fileOf(opened) ? { page_now: page } : {};
    return JSON.stringify({
      ...item,
      ...moved,
      ...(slide && { slide: `${slide.n}/${slide.total}` }),
    });
  }
}
