import type { Beat } from './stage.js';

/**
 * The spotlight walk (#38): when Claude walks through a page, its beats go in reading order, top
 * to bottom and left to right, so the orb's travel reads like a guided tour instead of a pinball.
 *
 * Reading order is the order the parts appear in the work: `anchorInventory` lists a page's
 * anchors as they come in its HTML, or a slide's as they come in its Markdown, which is the order
 * a reader (and a screen reader) meets them.
 *
 * Words come first: only beats that stand on their own move. Within a segment,
 * - a beat with no anchor on this page (an intro, a question at the end) stays where it is, and
 *   splits the beats into runs that are sorted separately;
 * - a beat that leans on the one before it ("It…", "That…", "And…", "Below it…") moves with it.
 *   "This…" and "Here…" don't lean: with the orb pointing, they mean the thing it's on;
 * - a run that counts ("First…", "Then…", "Finally…") keeps the planner's order, since the words
 *   would no longer match.
 */

/** Openers that lean on the beat before: it moves with that one. */
const LEANS =
  /^(and|but|or|so|also|plus|that|those|it|its|it's|they|their|them|there|which|here's how|both|either|neither|too|again|instead|still|meanwhile|as well|below it|above it|under it|next to it|beside it|right below|right above|underneath)\b/i;
/** Openers that count: the planner's order is the story, so the run stays as it is. */
const COUNTS =
  /^(first|firstly|second|secondly|third|thirdly|last|lastly|finally|next|then|after that|to start|to begin|to finish|one|two|three|another)\b/i;

const opener = (say: string) => say.trim().replace(/^["“'‘(]+/, '');

export interface Walk {
  beats: Beat[];
  /** Whether anything moved. */
  reordered: boolean;
}

export function walkOrder(beats: Beat[], anchors: readonly string[]): Walk {
  const rank = new Map(anchors.map((a, i) => [a, i]));
  const placed = (b: Beat) => (b.at !== undefined ? rank.get(b.at) : undefined);
  const out: Beat[] = [];
  let run: Beat[] = [];
  const flush = () => {
    out.push(...sortRun(run, placed));
    run = [];
  };
  for (const b of beats) {
    if (placed(b) === undefined) {
      flush();
      out.push(b);
    } else run.push(b);
  }
  flush();
  return { beats: out, reordered: out.some((b, i) => b !== beats[i]) };
}

function sortRun(run: Beat[], placed: (b: Beat) => number | undefined): Beat[] {
  if (run.length < 2) return run;
  if (run.some((b) => COUNTS.test(opener(b.say)))) return run;
  // Groups: a beat that leans on the one before joins its group, and the group goes where its
  // first beat's anchor is.
  const groups: Beat[][] = [];
  for (const b of run) {
    const last = groups.at(-1);
    if (last && LEANS.test(opener(b.say))) last.push(b);
    else groups.push([b]);
  }
  if (groups.length < 2) return run;
  const key = (g: Beat[]) => placed(g[0]!) ?? 0;
  // Stable: two groups on the same anchor keep their order.
  return groups
    .map((g, i) => ({ g, i }))
    .sort((a, b) => key(a.g) - key(b.g) || a.i - b.i)
    .flatMap((x) => x.g);
}
