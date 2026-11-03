/**
 * The meeting chat's lines and how a typed message is sent (Codex 06, 27), as pure functions the
 * window and the tests share.
 *
 * A message shows at once as "Sending…", with its own request id. It becomes an ordinary line
 * when the service echoes it back (`you` with that id) or acknowledges the send, and on failure
 * it stays with "Couldn't send. Retry", keeping its words and what was pointed at. The id makes a
 * retry safe: the service takes each id once.
 */

export type Line = {
  who: 'host' | 'you' | 'note';
  text: string;
  target?: string;
  /** Your typed messages: the request id they were sent with. */
  id?: string;
  /** Not yet confirmed by the service, or failed to send. Absent: sent. */
  status?: 'sending' | 'failed';
  /** What was pointed at when it was written, so a retry sends it with the same context. */
  anchor?: string;
  /**
   * Claude's line, cut off (`host-cut`): `said` is what was said of it, `unsaid` what never was.
   * Shown as said, then "you cut in", then the rest dimmed.
   */
  cut?: { said: string; unsaid: string };
};

/**
 * The person cut Claude off: the latest of Claude's lines with these words is marked with what
 * was said of it. A line already marked keeps its first mark (the cut that really happened).
 */
export function cutLine(lines: Line[], e: { text: string; said: string; unsaid: string }): Line[] {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (l.who !== 'host' || l.text !== e.text) continue;
    if (l.cut) return lines;
    return lines.map((x, j) => (j === i ? { ...x, cut: { said: e.said, unsaid: e.unsaid } } : x));
  }
  return lines;
}

/** A message you just sent: shown now, before the service has it. */
export function addPending(
  lines: Line[],
  m: { id: string; text: string; anchor?: string; target?: string },
): Line[] {
  return [
    ...lines,
    {
      who: 'you',
      text: m.text.trim(),
      id: m.id,
      status: 'sending',
      ...(m.target && { target: m.target }),
      ...(m.anchor && { anchor: m.anchor }),
    },
  ];
}

/** The send settled: sent (if nothing confirmed it yet), or failed. A confirmed line stays sent. */
export function settle(lines: Line[], id: string, ok: boolean): Line[] {
  return lines.map((l) =>
    l.id === id && l.status === 'sending'
      ? ok
        ? { who: l.who, text: l.text, id, ...(l.target && { target: l.target }) }
        : { ...l, status: 'failed' }
      : l,
  );
}

/** A failed message going out again. */
export function retrying(lines: Line[], id: string): Line[] {
  return lines.map((l) => (l.id === id && l.status === 'failed' ? { ...l, status: 'sending' } : l));
}

/**
 * The service's echo of a turn (`you`): the pending message with its id becomes the sent line, in
 * place; a spoken turn (no id) is added. An id seen before (a retry that had in fact arrived) is
 * not added twice.
 */
export function echo(lines: Line[], e: { text: string; target?: string; id?: string }): Line[] {
  const line: Line = {
    who: 'you',
    text: e.text,
    ...(e.target && { target: e.target }),
    ...(e.id && { id: e.id }),
  };
  if (e.id && lines.some((l) => l.id === e.id)) return lines.map((l) => (l.id === e.id ? line : l));
  return [...lines, line];
}

/** Chat follows new lines only while you're this close to the bottom (Codex 27). */
export const FOLLOW_PX = 48;

export function nearBottom(
  el: { scrollTop: number; scrollHeight: number; clientHeight: number },
  px = FOLLOW_PX,
): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= px;
}

let n = 0;
/** A request id for one send: unique in this window, short, and safe to log. */
export function requestId(now = Date.now()): string {
  n = (n + 1) % 1_000_000;
  return `r${now.toString(36)}${n.toString(36)}`;
}

/** What the service accepts as a request id. */
export const REQUEST_ID = /^r[0-9a-z]{1,24}$/;
