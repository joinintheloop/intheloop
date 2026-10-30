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
 * Whether the host has said anything in its current response, so a decision it puts on stage
 * in silence gets its words said for it (once per response): the person never gets a card
 * without a voice. `say` records and speaks the line.
 */
export class ResponseVoice {
  private spoken = false;

  constructor(private say: (words: string) => void) {}

  /** The host began a new response. */
  start(): void {
    this.spoken = false;
  }

  /** The host said something (a streamed sentence or a finished message). */
  spoke(): void {
    this.spoken = true;
  }

  /** Says `words` if nothing was said yet in this response. True when it spoke. */
  sayIfSilent(words: string): boolean {
    if (this.spoken || !words.trim()) return false;
    this.spoken = true;
    this.say(words.trim());
    return true;
  }
}
