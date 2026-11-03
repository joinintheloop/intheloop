/**
 * The background-job chip (ADR-093), worked out from the `job` events: plain functions, tested
 * on their own (test/job-chip.test.ts). The phone does the same in InLoopKit.
 */
import type { JobView } from '../../core/meeting/job-view.js';

/** A newer revision of a job replaces the one held; an older one (a resend, late) is ignored. */
export function mergeJob(jobs: JobView[], next: JobView): JobView[] {
  const at = jobs.findIndex((j) => j.id === next.id);
  if (at < 0) return [...jobs, next];
  if (jobs[at]!.rev > next.rev) return jobs;
  return jobs.map((j, i) => (i === at ? next : j));
}

/** How long a failure stays on the chip before it goes. */
export const FAILED_SHOWN_MS = 4000;

export interface Chip {
  job: JobView;
  /** The first line: what Claude is doing. */
  title: string;
  /** The second: the question, the topic, or a note. */
  detail: string;
  /** Seconds counted on the chip while it works (from `since`). */
  elapsed?: string;
  tell: boolean;
  cancel: boolean;
  /** Other open jobs not on the chip. */
  more: number;
  tone: 'working' | 'ready' | 'saying' | 'failed';
}

const OPEN: JobView['state'][] = ['working', 'ready', 'saying'];

/** "0:42", "1:05". */
export function elapsed(since: number, now: number): string {
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * What the chip shows now: an answer being said first, then one that's ready, then the newest
 * still being looked into, then a failure for a few seconds. Nothing when nothing is open
 * (ui-principles rule 6: it shows only while there's something to show).
 */
export function chipFor(jobs: JobView[], now: number): Chip | undefined {
  const open = jobs.filter((j) => OPEN.includes(j.state));
  const pick =
    open.find((j) => j.state === 'saying') ??
    open.filter((j) => j.state === 'ready').at(-1) ??
    open.filter((j) => j.state === 'working').at(-1);
  if (pick) {
    const more = open.length - 1;
    if (pick.state === 'saying')
      return {
        job: pick,
        title: "Claude's answer",
        detail: pick.topic ?? pick.question,
        tell: false,
        cancel: false,
        more,
        tone: 'saying',
      };
    if (pick.state === 'ready')
      return {
        job: pick,
        title: "Claude's answer is ready",
        detail: pick.topic ?? pick.question,
        tell: true,
        cancel: false,
        more,
        tone: 'ready',
      };
    return {
      job: pick,
      title: 'Claude is looking into',
      detail: pick.question,
      elapsed: elapsed(pick.since, now),
      tell: true,
      cancel: true,
      more,
      tone: 'working',
    };
  }
  const failed = jobs
    .filter((j) => j.state === 'failed' && now - (j.endedAt ?? 0) < FAILED_SHOWN_MS)
    .at(-1);
  if (failed)
    return {
      job: failed,
      title: "Claude couldn't find that",
      detail: 'Noted for after the meeting',
      tell: false,
      cancel: false,
      more: 0,
      tone: 'failed',
    };
  return undefined;
}
