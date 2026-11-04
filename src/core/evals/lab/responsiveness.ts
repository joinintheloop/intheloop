/**
 * How quick a lab meeting felt, from the turn timings it already recorded (ADR-099 amendment).
 * The judge scores what was said, never timing (machine load makes the lab's times noisy), so
 * this is the separate, mechanical half: when the person first heard anything, when Claude's
 * own answer started, and how many turns were slow or got nothing at all.
 *
 * The bridge (ADR-078) is modelled, not run: it never reaches Claude's context, so it can't
 * change what Claude says, only fill the wait. Its line starts `ackMs` after the turn reaches
 * Claude (its sound is made ahead), and Claude's first sentence waits for it to finish.
 *
 * Times compare runs made side by side on the same machine; they aren't the app's absolute
 * numbers (a busy Mac adds seconds).
 */
import { BRIDGE_TIMING, isShortTurn } from '../../meeting/bridge.js';
import { QUIET_SCREEN_TEXT } from '../../meeting/screens.js';
import type { LabMeeting } from './types.js';

export interface SpeedModel {
  /** End of speech → the words reaching Claude. */
  recognitionMs: number;
  /** Claude's first sentence handed to the voice → its first sound. */
  voiceStartMs: number;
  /** A prepared bridge line's start → its sound. */
  bridgeSoundMs: number;
  /** Whether the bridge is on (the app's default). */
  bridge: boolean;
}

export const LAB_SPEED: SpeedModel = {
  recognitionMs: 1100,
  voiceStartMs: 600,
  bridgeSoundMs: 100,
  bridge: true,
};

/** An answer starting this long after the end of speech counts as slow. */
export const SLOW_MS = 6000;
/** Claude's first sound by this time scores 10 for the turn, and 0 by `ZERO_MS`. */
const FULL_MS = 2000;
const ZERO_MS = 10000;

export interface TurnSpeed {
  /** End of speech → the first sound of anything: the bridge or Claude. */
  heardMs: number;
  /** End of speech → Claude's own first sound (after any bridge line it waited for). */
  answerMs: number;
  /** Which bridge lines would have been said. */
  bridge: ('ack' | 'still')[];
}

/** The bridge line's length: about 0.3 s a word, plus its start and end. */
function lineMs(short: boolean): number {
  return short ? 450 : 850;
}

/** One turn: `firstWordsMs` is the turn reaching Claude → its first sentence handed to voice. */
export function turnSpeed(
  firstWordsMs: number,
  personText: string,
  m: SpeedModel = LAB_SPEED,
): TurnSpeed {
  const t = BRIDGE_TIMING;
  let claude = m.recognitionMs + firstWordsMs + m.voiceStartMs;
  const bridge: TurnSpeed['bridge'] = [];
  let heard = claude;
  // A line not yet sounding when Claude's first words arrive is dropped (AppChannel.claudeStarts).
  if (m.bridge && firstWordsMs > t.ackMs + m.bridgeSoundMs) {
    const start = m.recognitionMs + t.ackMs + m.bridgeSoundMs;
    bridge.push('ack');
    heard = Math.min(heard, start);
    claude = Math.max(claude, start + lineMs(isShortTurn(personText)));
    if (firstWordsMs > t.stillMs + m.bridgeSoundMs) {
      const still = m.recognitionMs + t.stillMs + m.bridgeSoundMs;
      bridge.push('still');
      claude = Math.max(claude, still + lineMs(false));
    }
  }
  return { heardMs: heard, answerMs: claude, bridge };
}

export interface Responsiveness {
  /** The person's turns that wanted a reply: they said something (spoke, cut in, or after a wait). */
  turns: number;
  /** Turns where nothing at all was said back: no host words, no app line. */
  silent: number;
  /** Turns whose answer started after `SLOW_MS`. */
  slow: number;
  heardP50?: number;
  answerP50?: number;
  answerP90?: number;
  /** 0–10: per turn, 10 for an answer by 2 s, falling to 0 at 10 s; a silent turn is 0. */
  score: number;
}

function pct(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
}

export function responsiveness(
  meetings: Pick<LabMeeting, 'turns' | 'ok'>[],
  m: SpeedModel = LAB_SPEED,
): Responsiveness {
  const heard: number[] = [];
  const answer: number[] = [];
  const perTurn: number[] = [];
  let silent = 0;
  let turns = 0;
  for (const mt of meetings) {
    if (!mt.ok) continue;
    for (const t of mt.turns) {
      // Turns where the person said something: a wait ends in words too. A leave needs no
      // reply, and a quiet screen update expects none.
      if (t.action === 'leave' || !t.person.trim() || t.person === QUIET_SCREEN_TEXT) continue;
      turns++;
      if (t.firstWordsMs === undefined) {
        // An app line (a finished answer, "Claude's back on …") can be the reply: that's a
        // response, just not one we can time. Nothing heard at all is a silent turn.
        if (!t.heard.length) {
          silent++;
          perTurn.push(0);
        }
        continue;
      }
      const s = turnSpeed(t.firstWordsMs, t.person, m);
      heard.push(s.heardMs);
      answer.push(s.answerMs);
      perTurn.push(Math.max(0, Math.min(10, (10 * (ZERO_MS - s.answerMs)) / (ZERO_MS - FULL_MS))));
    }
  }
  return {
    turns,
    silent,
    slow: answer.filter((x) => x > SLOW_MS).length,
    ...(heard.length && { heardP50: pct(heard, 50) }),
    ...(answer.length && { answerP50: pct(answer, 50), answerP90: pct(answer, 90) }),
    score: perTurn.length ? perTurn.reduce((a, b) => a + b, 0) / perTurn.length : 0,
  };
}
