import type { DecisionOptionT } from './stage.js';

/**
 * One gentle nudge after a quiet stretch (ADR-102). The owner's first "Learn something" meeting
 * (2026-11-08): the host welcomed him, asked what he wanted to learn, and then sat silent for
 * about two minutes until he clicked Next. A host leads: when a question has gone unanswered for
 * a while, it asks it again more simply or offers the options, once, and then waits.
 *
 * The rules are the app's, not the prompt's: the timer, "once until they speak", and what
 * counts as quiet. The words of a nudge after the host's own question are the host's (it knows
 * what it asked); after a decision or confirmation card, the host is waiting inside the card's
 * tool, so the app says a fixed line itself.
 *
 * No Node imports: pure text and timing, tested on its own.
 */

/** How long the floor stays open and quiet after a question before the one nudge. */
export const NUDGE_MS = 20_000;
/** While the person is muted or typing, the nudge waits and looks again this much later. */
export const NUDGE_RECHECK_MS = 5_000;

/** What the person is quiet after. */
export type NudgeAfter =
  | { kind: 'question'; asked: string }
  | { kind: 'choice'; options: Pick<DecisionOptionT, 'label'>[] }
  | { kind: 'confirm' };

/**
 * The note the host gets when the person has been quiet after its question: one short re-ask or
 * a few example answers, never a scolding, and no second nudge.
 */
export function nudgeNote(asked: string, quietMs: number): string {
  const s = Math.round(quietMs / 1000);
  const q = asked.replace(/\s+/g, ' ').trim().slice(0, 240);
  return `The person has said nothing for ${s} seconds since you asked "${q}". Nudge once, gently, in one or two short sentences: ask it again more simply, or offer two or three example answers they could pick from, or offer to move on to the next part. Don't say they've been quiet, don't apologise, and don't change the stage. Then wait: the app won't prompt you again until they speak.`;
}

/**
 * The line the app says itself when a card has waited quietly: no new question, just how to
 * answer it. The options named are the card's own labels (two at most, so it stays short).
 */
export function cardNudgeLine(after: Exclude<NudgeAfter, { kind: 'question' }>): string {
  if (after.kind === 'confirm') return 'No rush. Say yes, or tell me what to change.';
  const labels = after.options
    .map((o) => o.label.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 2);
  if (!labels.length) return 'No rush. Say one, or pick it on the card.';
  const like = labels.length === 2 ? `${labels[0]} or ${labels[1]}` : labels[0];
  return `No rush. You can say one, like ${like}, or pick it on the card.`;
}

/**
 * The question a line Claude said leaves waiting: its last question, within its last two
 * sentences ("What do you want to learn? The card fills in as we go." still waits for an answer;
 * the owner's welcome ended just like that).
 */
export function lastQuestion(sentences: string[]): string | undefined {
  return sentences
    .slice(-2)
    .map((x) => x.trim())
    .filter((x) => /\?["'”’)\]]*$/.test(x))
    .at(-1);
}
