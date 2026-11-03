/**
 * Put it back (#29, trust on the stage): a change shown in a meeting, or made live during it, can
 * be undone with one chip or by saying so. It's undone in git the way a person would want: the
 * difference is applied in reverse on top of the work as it is now and saved as a new version,
 * so history is never rewritten and putting it back can itself be put back ("Bring it back").
 * Only the work (`site/`) moves; the plan, feedback and records stay as they are.
 */

/** Something on stage, or just made, that can be put back: the work went from `before` to `after`. */
export interface PutBackChange {
  /** A sha, `sha^` or `HEAD` (or `HEAD^`). */
  before: string;
  after: string;
  /** The page it's best seen on, under site/ (default index.html). */
  page?: string;
  /** In the person's words: the change's title or the live edit's instruction. */
  label: string;
  /** This undoes an earlier put-back: it brings the change back. */
  bringBack?: boolean;
  /** The plan tasks the change finished, which putting it back reopens (and bringing it back closes). */
  tasks?: string[];
}

export type PutBackResult =
  | {
      ok: true;
      /** The new version. */
      sha: string;
      files: string[];
      /** How to undo this one in turn. */
      undo: PutBackChange;
      /** One line for the host about the plan: a task open again, or done again. */
      note?: string;
    }
  | {
      ok: false;
      why: 'busy' | 'nothing' | 'changed' | 'unknown';
      /** One plain sentence for the person (and the host). */
      message: string;
    };

const LABEL_MAX = 120;

/** The trailer that marks a put-back, naming the version it undid. */
export const PUT_BACK_TRAILER = 'InLoop-Put-Back';

export function cleanLabel(label: string): string {
  const t = label.replace(/\s+/g, ' ').trim();
  return (t.length > LABEL_MAX ? `${t.slice(0, LABEL_MAX - 1)}…` : t) || 'that change';
}
