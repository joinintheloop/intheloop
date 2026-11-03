/**
 * What "next" and "back" do in a meeting (#36), as pure functions the window and the tests share.
 * A deck on stage moves a slide at a time; at either end of the deck, or with anything else on
 * stage, they move a section of the meeting plan.
 */
import type { MeetingPlanView } from './ipc.js';

type Segment = MeetingPlanView['segments'][number];

export type Step =
  | { kind: 'slide'; go: 'next' | 'prev' }
  | { kind: 'segment'; id: string; title: string }
  | null;

export interface Where {
  segments: Segment[];
  /** The plan segment on stage now ('' before the first one). */
  current: string;
  /** The deck on stage and its slide, if a deck is up. */
  slide: { n: number; total: number } | null;
}

export function step(dir: 'next' | 'back', at: Where): Step {
  const { slide } = at;
  if (slide) {
    if (dir === 'next' && slide.n < slide.total) return { kind: 'slide', go: 'next' };
    if (dir === 'back' && slide.n > 1) return { kind: 'slide', go: 'prev' };
  }
  const i = at.segments.findIndex((s) => s.id === at.current);
  if (i === -1 && dir === 'back') return null;
  const s = at.segments[dir === 'next' ? i + 1 : i - 1];
  return s ? { kind: 'segment', id: s.id, title: s.title } : null;
}

/**
 * The words on the next button: what it will do, so it's never a guess. With a choice up, moving
 * on leaves the decision for later (it waits as "Still your call"), so it says that.
 */
export function nextLabel(s: Step, deciding = false): string {
  if (!s) return 'End of agenda';
  if (deciding && s.kind === 'segment') return 'Decide later';
  return s.kind === 'slide' ? 'Next slide' : `Next: ${s.title}`;
}

export function backLabel(s: Step): string {
  if (!s) return 'This is the first section';
  return s.kind === 'slide' ? 'Previous slide' : `Back: ${s.title}`;
}

/**
 * Decisions the person has moved past without deciding: leaving a decision section that hasn't
 * been answered adds it; answering one removes it.
 */
export function stillOpen(
  open: string[],
  leaving: string,
  segments: Segment[],
  decided: ReadonlySet<string>,
): string[] {
  const seg = segments.find((s) => s.id === leaving);
  if (seg?.kind !== 'decision' || decided.has(seg.id) || open.includes(seg.id)) return open;
  return [...open, seg.id];
}

/**
 * Keys that move the meeting. PageUp/PageDown (presentation clickers) work even while typing;
 * ⌘←/⌘→ when not typing (in a text field they move the caret). Plain ←/→ stay for moving focus,
 * so ← on a focused agenda item doesn't jump a section (Fable K2).
 */
export function navKey(
  e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean },
  typing: boolean,
): 'next' | 'back' | null {
  if (e.ctrlKey || e.altKey || e.shiftKey) return null;
  if (!e.metaKey) {
    if (e.key === 'PageDown') return 'next';
    if (e.key === 'PageUp') return 'back';
    return null;
  }
  if (typing) return null;
  if (e.key === 'ArrowRight') return 'next';
  if (e.key === 'ArrowLeft') return 'back';
  return null;
}
