/**
 * What the host is told when the person moves the meeting by click or key, stops it mid-reply,
 * or turns Claude's voice off or on (#25, #36). Code writes these, not the model, so a skip is
 * a signal the host acts on ("you skipped the pricing section"), never something it has to guess.
 */

import type { UserTurn } from './channels.js';
import { endsWithQuestion } from './repeats.js';

const quote = (s: string, max = 240) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/**
 * What the host may add after prepared words the app said for it (ADR-049): nothing when they
 * end with a question; otherwise at most one short question of its own.
 */
function afterWords(said: string): string {
  return endsWithQuestion(said)
    ? "They end with the question, so it's their turn: say nothing more (recording tools are fine)."
    : "Don't say them again or sum them up; at most one short question to hand it back.";
}

/** The person's turn as the transcript line: what they clicked, in words. */
export function goText(go: NonNullable<UserTurn['go']>): string {
  if (go.how === 'slide' && go.slide) return `(moved the deck to slide ${go.slide.n})`;
  const to = go.to?.title ?? 'the next section';
  if (go.how === 'jump') return `(jumped to ${to})`;
  return go.how === 'back' ? `(went back to ${to})` : `(clicked Next: ${to})`;
}

/** The app's note on a turn, appended in parentheses after what the person said. */
export function turnNote(
  turn: Pick<UserTurn, 'go' | 'cutOff' | 'reading' | 'putBack' | 'away' | 'sharing'>,
): string {
  const parts: string[] = [];
  if (turn.away) parts.push(awayText(turn.away.seconds));
  if (turn.sharing !== undefined) parts.push(sharingText(turn.sharing));
  if (turn.putBack) {
    const { label, sha, bringBack, note } = turn.putBack;
    parts.push(
      bringBack
        ? `The person clicked "Bring it back": the app brought back "${quote(label, 160)}", saved as a new version (${sha.slice(0, 7)}), and the page is on stage. Say so in one short sentence and go on.`
        : `The person clicked "Put it back": the app undid "${quote(label, 160)}" in the work, saved as a new version (${sha.slice(0, 7)}), and the page as it was is on stage. Say so in one short sentence; it can be brought back with put_back if they ask. Ask what they'd like instead only if it isn't obvious. Don't redo the change yourself.`,
    );
    if (note) parts.push(note);
  }
  const { go } = turn;
  if (go) {
    const verb =
      go.how === 'next'
        ? 'clicked Next'
        : go.how === 'back'
          ? 'clicked Back'
          : go.how === 'jump'
            ? 'picked a section on the agenda'
            : `moved the deck on stage to slide ${go.slide?.n ?? '?'} of ${go.slide?.total ?? '?'}`;
    if (go.how === 'slide') {
      parts.push(
        go.said
          ? `The person ${verb}${go.cutOff ? ', cutting you off' : ''}, and the app is saying that slide's prepared words for you: "${quote(go.said, 600)}" ${afterWords(go.said)} Don't go back to the slide before.`
          : `The person ${verb}${go.cutOff ? ', cutting you off' : ''}. Talk about that slide; don't go back to the one before.`,
      );
    } else if (go.to) {
      const from = go.from && go.from.id !== go.to.id ? ` from "${go.from.title}"` : '';
      const decision = go.said
        ? ` It is also saying the section's prepared words for you: "${quote(go.said, 600)}"${go.to.kind === 'decision' ? " Don't say them again. It is a decision: call ask_decision for it." : ` ${afterWords(go.said)}`}`
        : go.to.kind === 'decision'
          ? ' It is a decision: say its words, then call ask_decision for it.'
          : ' Present it now.';
      parts.push(
        `The person ${verb}${from} to "${go.to.title}" (segment ${go.to.id})${go.cutOff ? ', cutting you off' : ''}. The app has already put it on stage.${decision} Don't finish or repeat the section they left; treat the skip as a signal of what they care about, not an error.`,
      );
    }
    if (go.cutOff && go.heard)
      parts.push(`If they ask to go back, you were saying: "${quote(go.heard)}"`);
    if (go.skippedAsk)
      parts.push(
        `They moved on while you were asking "${quote(go.skippedAsk, 160)}", without answering.`,
      );
    if (go.open?.length)
      parts.push(
        `Still open, and still theirs to decide: ${go.open.map((o) => `"${o.title}" (${o.id})`).join(', ')}. Bring ${go.open.length === 1 ? 'it' : 'them'} back before next steps.`,
      );
  } else if (turn.cutOff) {
    parts.push(
      `The person stopped you mid-reply; the rest of it wasn't heard.${turn.cutOff.heard ? ` You had got to: "${quote(turn.cutOff.heard)}"` : ''}${turn.cutOff.unheard ? ` Of the prepared words the app was saying for you, they didn't hear: "${quote(turn.cutOff.unheard, 400)}" Bring up what matters in it only if it's still relevant.` : ''}${turn.cutOff.rest ? ` They didn't hear the rest of your reply: "${quote(turn.cutOff.rest, 400)}" Bring up what matters in it only if it's still relevant.` : ''} Answer what they say next; don't repeat what was cut.`,
    );
  }
  if (turn.reading === true)
    parts.push(
      "Claude's voice is off: they read your replies in a chat and type theirs. Write for reading, in complete sentences and short paragraphs.",
    );
  if (turn.reading === false)
    parts.push("Claude's voice is back on: your replies are spoken again, so write for the ear.");
  return parts.length ? ` (${parts.join(' ')})` : '';
}

/**
 * The person left the phone app and came back (ADR-083): the meeting paused, Claude stopped
 * mid-sentence, and nothing moved while they were gone.
 */
export function awayText(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.round(s / 60);
  const time = s < 60 ? 'under a minute' : `about ${m} minute${m === 1 ? '' : 's'}`;
  return `The person left the app on their phone mid-meeting, for ${time}; the meeting paused and you were stopped mid-sentence. They're back. Don't recap or repeat what you said before they left unless they ask; pick up where the stage is.`;
}

/** They started or stopped sharing their phone's screen live. */
export const sharingText = (on: boolean): string =>
  on
    ? "They started sharing their phone's screen live: you'll get frames when they talk, when it changes, or when you call look_at_screen."
    : 'They stopped sharing their screen.';

/** The transcript line for a put-back the person clicked. */
export function putBackText(p: NonNullable<UserTurn['putBack']>): string {
  return p.bringBack ? `(clicked Bring it back: ${p.label})` : `(clicked Put it back: ${p.label})`;
}
