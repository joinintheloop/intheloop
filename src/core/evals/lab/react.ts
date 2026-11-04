/**
 * The scoped instant reaction, as an experiment (scripts/host-lab-react.ts): Apple's on-device
 * model only classifies the turn and copies a few of the person's words; this builds the line,
 * and anything it can't vouch for falls back to the bridge's fixed phrase (ADR-078).
 *
 * The rules, each from a way the model's own sentences went wrong on Nov 1 and Nov 3 ("Yes,
 * the gallery page is complete."): the subject must be the person's words verbatim, short,
 * and claim nothing (no yes/no, numbers, questions); an answer or instruction ("heard") never
 * gets its words echoed back, since "Okay, the round one." sounds like agreeing.
 */
import { claimsNothing } from '../../meeting/bridge.js';

export type ReactKind = 'look' | 'think' | 'heard';

export interface Reaction {
  line: string;
  /** 'topic' when the person's words were used, else why it fell back. */
  used: 'topic' | 'no-topic' | 'heard' | 'not-verbatim' | 'too-long' | 'claims';
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function buildReaction(
  kind: ReactKind,
  topic: string,
  personText: string,
  fixed: string,
): Reaction {
  const t = topic
    .trim()
    .replace(/^["'“”]+|["'“”.,!?]+$/g, '')
    .trim();
  if (kind === 'heard') return { line: fixed, used: 'heard' };
  if (!t) return { line: fixed, used: 'no-topic' };
  if (t.split(/\s+/).length > 4) return { line: fixed, used: 'too-long' };
  if (!` ${norm(personText)} `.includes(` ${norm(t)} `))
    return { line: fixed, used: 'not-verbatim' };
  if (!claimsNothing(t) || /\b(i|me|my|we|our|you|your)\b/i.test(t))
    return { line: fixed, used: 'claims' };
  const subject = t.replace(/^(a|an)\s+/i, 'the ');
  const cap = subject.charAt(0).toUpperCase() + subject.slice(1);
  return {
    line: kind === 'look' ? `${cap}, let me look.` : `Hmm, ${subject}. Let me think.`,
    used: 'topic',
  };
}
