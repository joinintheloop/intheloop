/**
 * Keeping the host from saying things twice (ADR-049). When the orb presents a segment, the app
 * says its prepared words; a fast host model then often says them again in its own words, asks a
 * second question after the one the words already asked, or adds filler after them ("Next, the
 * loaves."), which buries the question. The judge marks all three as muddled. After prepared
 * words, the host's reply may add one question that hands it back, when the words didn't ask
 * one, and nothing else. The app drops the rest from what is said and records it
 * (`host.unsaid`), so the scorecard reads what the person heard.
 */
import type { EventData, TraceEvent } from '../trace/events.js';
import { speechSentences } from './speech-stream.js';
import type { Beat, MeetingScript, ScriptSegment } from './stage.js';

/** The segment presented by the app in the host's current response. */
export interface Presented {
  segment: string;
  title: string;
  /** The words the app said for it. */
  words: string;
  /** They end with a question (or the host has since asked one): the turn is the person's. */
  asks: boolean;
  /**
   * Mid-way through a deck: the plan's next segment is another slide of it, so these words
   * aren't followed by a question (`deckGoesOn`).
   */
  goesOn?: boolean;
}

export type UnsaidWhy =
  | 'repeat'
  | 'second_ask'
  | 'after_words'
  | 'cut_words'
  | 'after_asking'
  /** A question already asked earlier in the kickoff: they're still answering it (B24). */
  | 'reasked'
  /** A stage move was refused because the person had moved on: the rest of the reply ends. */
  | 'moved_on';

const STOP = new Set(
  (
    "a an the is are was were be been it its it’s it's this that these those and or but of to in on at " +
    'for with as by from up now here there what which who how do does did you your we our i me my ' +
    'so if then than just also can will would should could any anything all has have had not no ' +
    "yes about into out them they their let let’s let's me us one ones is’s there’s here’s that’s " +
    'okay ok well right next'
  ).split(/\s+/),
);

/** The words of a sentence that carry its meaning, lowercased. */
export function contentWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9'’-]*/g) ?? []).filter(
    (w) => w.length > 2 && !STOP.has(w),
  );
}

export function isQuestion(sentence: string): boolean {
  return /\?["'”’)\]]*\s*$/.test(sentence.trim());
}

/** The words end with a question to the person. */
export function endsWithQuestion(words: string): boolean {
  const last = speechSentences(words).at(-1);
  return last ? isQuestion(last) : false;
}

/**
 * The beats to say for a segment: with its planned question (`prompt`) added at the end when the
 * words don't already end with a question, so the question is asked once, in the prepared words,
 * and the host has nothing to add.
 */
export function beatsWithPrompt(seg: Pick<ScriptSegment, 'beats' | 'prompt'>): Beat[] {
  const beats = seg.beats ?? [];
  const prompt = seg.prompt?.trim();
  const last = beats.at(-1);
  if (!last || !prompt || endsWithQuestion(beats.map((b) => b.say).join(' '))) return beats;
  return [...beats.slice(0, -1), { ...last, say: `${last.say.trim()} ${prompt}` }];
}

/**
 * The plan's next segment shows another slide of the same deck as `segment`: the walk goes on
 * (ADR-054). In a deck walkthrough the host followed nearly every slide's words with a question
 * of its own: a menu ("the morning plan, what we bake, or who does what first?", then walking
 * them in order anyway), or the same "Anything to change there?" after each slide. The judge
 * marked both as muddled asks. Mid-deck the next step is the next slide; the person says "next"
 * or asks about this one, and the question comes where the planner put one, or after the last
 * slide.
 */
export function deckGoesOn(
  script: Pick<MeetingScript, 'segments'> | undefined,
  segment: string,
): boolean {
  const segs = script?.segments ?? [];
  const i = segs.findIndex((s) => s.id === segment);
  const here = segs[i]?.stage;
  const next = segs[i + 1]?.stage;
  if (i < 0 || here?.kind !== 'site' || next?.kind !== 'site') return false;
  const deck = (page?: string) => (page ?? '').replace(/^\/+/, '').split('#')[0] ?? '';
  return /\.slides\.md$/i.test(deck(here.page)) && deck(here.page) === deck(next.page);
}

/** Most of a sentence's meaning words were just said. */
function repeats(sentence: string, words: string): boolean {
  const mine = contentWords(sentence);
  if (mine.length < 2) return false;
  const said = new Set(contentWords(words));
  return mine.filter((w) => said.has(w)).length / mine.length >= 0.75;
}

/**
 * For each sentence the host wrote after the app presented a segment, why it shouldn't be said
 * (undefined: say it). A repeat of the prepared words never is; a question is, once, when nothing
 * has asked one yet; anything else is filler after the presentation.
 */
export function unsaidWhys(sentences: string[], p: Presented): (UnsaidWhy | undefined)[] {
  let asked = p.asks;
  return sentences.map((s) => {
    if (repeats(s, p.words)) return 'repeat';
    if (!isQuestion(s) || p.goesOn) return 'after_words';
    if (asked) return 'second_ask';
    asked = true;
    return undefined;
  });
}

/**
 * The person asked to hear the last thing again ("sorry, what was the question?"): a question
 * asked before may be asked again in answer.
 */
export function asksToHearAgain(said: string): boolean {
  return /\b(again|repeat|pardon|sorry|what was (that|the question)|what did you (say|ask)|didn['’]?t (catch|hear|get)|come again)\b/i.test(
    said,
  );
}

/**
 * The questions among what was said, kept across a meeting's responses so a later one isn't
 * asked again (`responseWhys`' `before`).
 */
export function questionsIn(text: string): string[] {
  return speechSentences(text).filter(isQuestion);
}

/** The numbers in a text: "20 loaves" and "30 loaves" are different sentences. */
const numbers = (text: string) => text.match(/\d+(?:[.:]\d+)?/g) ?? [];

/**
 * `s` says again what `text` already said: most of its meaning words, every number in it, and,
 * for a question, only against the questions in `text` (a statement followed by its own question,
 * "The hours stay at the top. Should they?", is a new thing to say). Stricter than the check
 * after prepared words, because here the host's own new facts are at stake (Codex review).
 */
function restates(s: string, text: string): boolean {
  const pool = isQuestion(s) ? speechSentences(text).filter(isQuestion).join(' ') : text;
  if (!pool || !repeats(s, pool)) return false;
  const have = new Set(numbers(pool));
  return numbers(s).every((n) => have.has(n));
}

/** The person's interruption: what they didn't hear, and what they asked. */
export interface CutOff {
  unheard: string;
  asked: string;
}

/**
 * Why each of a message's sentences shouldn't be said: the rule after prepared words (when the
 * app presented a segment in this response), and, always, a sentence that says again what the
 * host already said in this response (`earlier`, or a sentence before it in the message). A host
 * that writes before and after a tool call often says the same thing twice: "The deck doesn't
 * say. … I'll queue that." then, after `queue_question`, "The deck doesn't say, and I don't have
 * a rule for it yet."
 */
export function responseWhys(
  sentences: string[],
  p: Presented | undefined,
  earlier: string,
  /**
   * When this reply answers an interruption: it doesn't carry on with the prepared words the
   * person cut off (ADR-043's interruption measure). Answering, then saying the cut opening's
   * "Where would you like to start?" anyway, read as carrying on. A sentence about what they
   * asked is an answer, even when it's in the cut words ("Which three loaves?") (Codex review).
   */
  cut?: CutOff,
  /**
   * Questions heard in earlier responses of this meeting (the kickoff passes them, `askedBefore`):
   * one asked again is dropped. On Nov 10 the kickoff asked "Any constraints, dates or budget?"
   * four times while the person kept adding to the look: each reply saved the addition and then
   * asked the question again. A question asked once still stands; the person answers it when
   * they're done adding.
   */
  before = '',
): (UnsaidWhy | undefined)[] {
  const base = p ? unsaidWhys(sentences, p) : sentences.map(() => undefined);
  const asked = new Set(contentWords(cut?.asked ?? ''));
  const answers = (s: string) => contentWords(s).some((w) => asked.has(w));
  let said = earlier;
  return sentences.map((s, i) => {
    if (base[i]) return base[i];
    if (said && restates(s, said)) return 'repeat';
    if (before && isQuestion(s) && restates(s, before)) return 'reasked';
    if (cut && !answers(s) && restates(s, cut.unheard)) return 'cut_words';
    said = `${said} ${s}`;
    return undefined;
  });
}

/** Tools that only record or show something: what they return gives the host nothing to say. */
const QUIET_TOOLS = new Set([
  'advance_phase',
  'answer_question',
  'capture_feedback',
  'forget',
  'queue_question',
  'remember',
  'save_charter',
  'save_loop',
  'save_note',
  'save_standard',
  'show_on_stage',
  'show_segment',
  'update_plan',
]);

function isQuiet(tool: string, args: unknown): boolean {
  const name = tool.replace(/^mcp__host__/, '');
  // Ending the meeting asks for a goodbye.
  return QUIET_TOOLS.has(name) && (args as { to?: string } | undefined)?.to !== 'ended';
}

/**
 * Whether the person has the floor in this response. The host speaks before its tools; after
 * them a fast model feels it must say something, so a question it has already asked was followed
 * by "The agenda is up." (the owner's line against narrating the screen). The prompt asked it not
 * to and it did anyway. Once its words end on a question and only quiet tools have run, what it
 * writes next isn't said. A tool that refused, or one with news, gives it the floor back.
 */
export class Floor {
  private asked = false;
  private closed = false;
  private movedOnBy = false;

  /** The host finished a message whose said words were `text`. */
  spoke(text: string): void {
    if (!text.trim()) return;
    this.asked = endsWithQuestion(text);
    if (!this.asked) this.closed = false;
  }

  tool(name: string, args: unknown): void {
    if (!isQuiet(name, args)) this.open();
    else if (this.asked) this.closed = true;
  }

  /** A tool refused: the host has something to tell them. */
  refused(): void {
    this.open();
  }

  /**
   * A stage move was refused because the person had already moved the meeting on (they clicked
   * Next, or stopped the reply). The tool's result tells the host to end its reply there, but a
   * fast model still adds "Sorry, I couldn't show that": nothing more of this response is said,
   * whatever runs after it, until the response ends.
   */
  movedOn(): void {
    this.movedOnBy = true;
  }

  get silenced(): boolean {
    return this.movedOnBy;
  }

  open(): void {
    this.asked = false;
    this.closed = false;
  }

  /** The response ended: the next one starts with the floor open. */
  end(): void {
    this.open();
    this.movedOnBy = false;
  }

  /** What the host writes now isn't said. */
  get theirs(): boolean {
    return this.closed || this.movedOnBy;
  }
}

/** A reply's text without the sentences that shouldn't be said, and those sentences. */
export function keepNew(
  text: string,
  p: Presented | undefined,
): { kept: string; unsaid: { text: string; why: UnsaidWhy }[] } {
  if (!p) return { kept: text, unsaid: [] };
  const sentences = speechSentences(text);
  const whys = unsaidWhys(sentences, p);
  const unsaid = sentences.flatMap((s, i) => (whys[i] ? [{ text: s, why: whys[i] }] : []));
  return { kept: sentences.filter((_, i) => !whys[i]).join(' '), unsaid };
}

/**
 * The trace with the host's lines as heard: sentences the app didn't say (`host.unsaid`, recorded
 * just before the message they came from) are taken out of its `assistant.text`, and a message
 * left with nothing is dropped. The judge and the pacing read this.
 */
export function withoutUnsaid(events: TraceEvent[]): TraceEvent[] {
  const pending: string[] = [];
  const out: TraceEvent[] = [];
  for (const e of events) {
    if (e.type === 'host.unsaid') {
      for (const s of (e.data as EventData<'host.unsaid'>).sentences) pending.push(s.text);
      continue;
    }
    if (e.type !== 'assistant.text' || e.role !== 'host' || !pending.length) {
      out.push(e);
      continue;
    }
    const kept = speechSentences((e.data as EventData<'assistant.text'>).text).filter((s) => {
      const i = pending.indexOf(s);
      if (i < 0) return true;
      pending.splice(i, 1);
      return false;
    });
    if (kept.length) out.push({ ...e, data: { text: kept.join(' ') } });
  }
  return out;
}
