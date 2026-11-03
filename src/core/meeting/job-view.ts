/**
 * A background job as the window and the phone show it (ADR-093, ADR-095): the chip ("Claude is
 * looking into: …", then "Claude's answer is ready"), and once said, the answer in the chat. The
 * phone acknowledges each `rev` it showed (`meeting:job` seen). No imports: the window's code
 * reads this type too.
 */
export interface JobView {
  id: string;
  question: string;
  state: 'working' | 'ready' | 'saying' | 'said' | 'failed' | 'cancelled' | 'filed';
  /** When it was asked (ms since the epoch): screens count the time themselves. */
  since: number;
  endedAt?: number;
  topic?: string;
  /** A status line: "Still looking" after a while, "Waiting its turn" while queued. */
  note?: string;
  /** While being said: the exact line, so a phone that says it can acknowledge hearing it. */
  line?: string;
  spoken?: string;
  detail?: string;
  sources?: { kind: string; ref: string }[];
  confidence?: string;
  /** The decision it holds up, in a few words. */
  holds?: string;
  rev: number;
}
