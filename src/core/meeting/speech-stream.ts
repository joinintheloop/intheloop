/**
 * Finished sentences out of text that arrives a few words at a time (the host's reply while
 * the model is still writing it), so the first can be spoken before the reply is done.
 *
 * A sentence is finished at `.`, `!`, `?` or `…` followed by a space, or at a line break. The
 * space matters: "3.5" and the last word of the stream aren't ends yet. Common abbreviations
 * ("e.g.", "Mr.") and a lone letter or number before a period ("1.", "U.S.") don't end one.
 */
export class SentenceStream {
  private buf = '';
  private sent = 0;
  private any = false;

  constructor(private onSentence: (sentence: string) => void) {}

  /** The text of the current block handed over so far, exactly as it streamed. */
  get handed(): string {
    return this.buf.slice(0, this.sent);
  }

  /** Whether anything of the current message was handed over (in any of its blocks). */
  get handedAny(): boolean {
    return this.any;
  }

  /** A new text block: forget the last one's unfinished tail. */
  reset(): void {
    this.buf = '';
    this.sent = 0;
  }

  /** The finished message arrived: start clean for the next. */
  endMessage(): void {
    this.reset();
    this.any = false;
  }

  push(delta: string): void {
    this.buf += delta;
    const end = /[.!?…]+["'”’)\]]*(?=\s)|\n/g;
    end.lastIndex = this.sent;
    for (let m = end.exec(this.buf); m; m = end.exec(this.buf)) {
      const stop = m.index + m[0].length;
      const sentence = this.buf.slice(this.sent, stop).trim();
      if (m[0] !== '\n' && !endsSentence(sentence)) continue;
      // Whitespace right after the end is part of no sentence; the next one starts after it.
      this.sent = stop;
      if (sentence) {
        this.any = true;
        this.onSentence(sentence);
      }
    }
  }
}

/**
 * A finished reply as the sentences it's spoken in, one caption each: the same rules as the
 * stream, so a sentence said ahead and the same sentence said whole are split alike (#38).
 */
export function speechSentences(text: string): string[] {
  const out: string[] = [];
  new SentenceStream((s) => out.push(s)).push(`${text}\n`);
  return out;
}

const ABBREVIATIONS = /(?:^|\s)(?:e\.g|i\.e|vs|mr|mrs|ms|dr|approx)\.$/i;

function endsSentence(s: string): boolean {
  if (!/\.$/.test(s)) return true;
  if (ABBREVIATIONS.test(s)) return false;
  // "1." or "U.S.": a lone letter or number before the period.
  return !/(?:^|[\s.])[A-Za-z0-9]\.$/.test(s);
}

/**
 * What's left to speak of a finished message whose start was handed over while it streamed:
 * the text after the handed characters. If the finished text doesn't continue exactly from
 * what was handed (it has several text blocks, or differs), nothing more is spoken: saying
 * part of a reply twice is worse than leaving its tail to the transcript. Undefined when
 * nothing was handed over, so all of it is spoken.
 */
export function unspoken(blocks: string[], handed: string, handedAny: boolean): string | undefined {
  if (!handedAny) return undefined;
  const [only, ...more] = blocks;
  if (only === undefined || more.length || !handed || !only.startsWith(handed)) return '';
  return only.slice(handed.length).trim();
}

/**
 * When `unspoken` can't say exactly what's left (the message came in several blocks, or its
 * text doesn't continue what was handed), the sentences after the first `handed` of the whole
 * message: the same splitter on the same words, so nothing is said twice and the tail isn't left
 * shown but never said.
 */
export function afterHanded(full: string, handed: number): string {
  return speechSentences(full).slice(handed).join(' ');
}

/**
 * What the host has said in its current response, so a decision it puts on stage in silence
 * gets its words said for it (once per response): the person never gets a card without a voice.
 * `say` records and speaks the line.
 */
export class ResponseVoice {
  private words = 0;
  private claimed = false;
  /** The host's last words were a question: a card's words after it would ask twice. */
  private asked = false;

  constructor(private say: (words: string) => void) {}

  /** The host began a new response. */
  start(): void {
    this.words = 0;
    this.claimed = false;
    this.asked = false;
  }

  /** The host said something (a streamed sentence or a finished message). */
  spoke(text = ''): void {
    this.words += Math.max(1, text.split(/\s+/).filter(Boolean).length);
    if (text.trim()) this.asked = /\?["'”’)\]]*$/.test(text.trim());
  }

  /**
   * Says `words` if the host has said at most `leadIn` words in this response, and they didn't
   * end with a question of its own. True when it spoke.
   */
  sayIfSilent(words: string, leadIn = 0): boolean {
    if (!words.trim() || !this.claim(leadIn)) return false;
    this.say(words.trim());
    return true;
  }

  /**
   * Takes the response's next words for the app (the orb presenting a segment, #38), once: true
   * if the host has said at most `leadIn` words so far (a short "Good, the hours stay." before
   * the next segment, ADR-049) and didn't end on a question, and from now on nothing else is
   * taken for the app.
   */
  claim(leadIn = 0): boolean {
    // After the host's own question, prepared words would ask a second one (Codex review).
    if (this.claimed || this.asked || this.words > leadIn) return false;
    this.claimed = true;
    return true;
  }
}
