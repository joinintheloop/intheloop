import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElsewhereCard, Notice, ProjectSummary } from '../app/shared/ipc.js';
import { loopLink, projectLink, sessionLink } from '../core/links.js';

/**
 * What the Mac app puts in Notification Center, decided here (where the projects are) so the
 * shell only schedules, replaces and removes what it's told. Two kinds:
 *
 * - **Reminders**, five minutes before a booked meeting. The person asked for these by booking,
 *   so they always come. One per project and booking (`meeting:<project>:<booking>`), so a
 *   rebooked meeting replaces its reminder and one project's never replaces another's. The shell
 *   reconciles the whole set against `reminderPlan`, which drops reminders for meetings held
 *   early, cancelled or rebooked.
 * - **Build notices**, when Claude finishes or stops between meetings. These are the nudge, and
 *   the owner's limit is at most one a day per loop (docs/brain/ui-principles.md, rule 8): a
 *   project gets at most one a day, and none on a day its meeting is booked, because that day's
 *   reminder says whether Claude is ready.
 *
 * Copy is truthful: "Claude is ready" only when a build actually finished with something to show.
 */

export const REMINDER_LEAD_MS = 5 * 60_000;

export type { Notice };

export const reminderId = (project: string, bookingId: string): string =>
  `meeting:${project}:${bookingId}`;
export const buildNoticeId = (project: string): string => `build:${project}`;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A local calendar day, `YYYY-MM-DD`: the unit of the nudge limit. */
export function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** "Claude is ready: 3 changes to show, 1 question for you." */
function readyLine(changes: number, questions = 0): string {
  return `Claude is ready: ${plural(changes, 'change')} to show${questions ? `, ${plural(questions, 'question')} for you` : ''}.`;
}

/**
 * Every reminder that should be pending now: one per project with a future booking, unless
 * that project's meeting is already open. Says Claude is ready only when the project is.
 */
export function reminderPlan(projects: ProjectSummary[], now: Date): Notice[] {
  const out: Notice[] = [];
  for (const p of projects) {
    if (!p.nextMeeting || !p.nextMeetingId || p.status === 'in-meeting') continue;
    const at = Date.parse(p.nextMeeting) - REMINDER_LEAD_MS;
    if (Number.isNaN(at) || at <= now.getTime()) continue;
    const ready = p.status === 'ready' && p.changes > 0;
    out.push({
      id: reminderId(p.name, p.nextMeetingId),
      project: p.name,
      title: p.title || p.name,
      body: `Your meeting with Claude starts in 5 minutes.${ready ? ` ${readyLine(p.changes, p.openQuestions)}` : ''}`,
      link: sessionLink(p.name, p.nextMeetingId),
      at: new Date(at).toISOString(),
    });
  }
  return out;
}

export interface BuildOutcome {
  project: ProjectSummary;
  status: 'done' | 'failed';
  /** Changes this build made, and questions it left for the next meeting. */
  changes: number;
  questions: number;
}

export type BuildNoticeDecision =
  | { notice: Notice; day: string }
  | { notice?: undefined; reason: 'nothing-new' | 'already-today' | 'meeting-today' };

/**
 * Whether a finished build gets a notice, and what it says. `lastNudgeDay` is the local day this
 * project last got one.
 */
export function buildNotice(
  o: BuildOutcome,
  now: Date,
  lastNudgeDay?: string,
): BuildNoticeDecision {
  const p = o.project;
  // A build that finished with nothing to show isn't worth interrupting anyone for.
  if (o.status === 'done' && o.changes === 0) return { reason: 'nothing-new' };
  const today = localDay(now);
  if (lastNudgeDay === today) return { reason: 'already-today' };
  if (p.nextMeeting) {
    const next = new Date(p.nextMeeting);
    if (next.getTime() > now.getTime() && localDay(next) === today)
      return { reason: 'meeting-today' };
  }
  const title = p.title || p.name;
  const notice: Notice =
    o.status === 'done'
      ? {
          id: buildNoticeId(p.name),
          project: p.name,
          title,
          body: `${readyLine(o.changes, o.questions)} ${p.nextMeeting ? 'You can meet before the booked time.' : 'Meet whenever suits you.'}`,
          link: projectLink(p.name),
        }
      : {
          id: buildNoticeId(p.name),
          project: p.name,
          title,
          body: `Claude stopped before finishing the plan.${o.changes ? ` ${plural(o.changes, 'change')} made so far.` : ''}`,
          // Its page, not the pre-join: Try again is there (B12).
          link: loopLink(p.name),
        };
  return { notice, day: today };
}

/**
 * The local day each project last got a build notice, kept in the home folder so the limit
 * holds across restarts. Losing it only risks one extra notice, so failures are ignored.
 */
export class NudgeLedger {
  private days: Record<string, string> | undefined;
  constructor(private readonly home: string) {}

  private get file(): string {
    return join(this.home, '.notices.json');
  }

  last(project: string): string | undefined {
    this.days ??= this.load();
    return this.days[project];
  }

  record(project: string, day: string): void {
    this.days ??= this.load();
    this.days[project] = day;
    this.save();
  }

  /** The loop was deleted (ADR-145). */
  forget(project: string): void {
    this.days ??= this.load();
    if (!(project in this.days)) return;
    delete this.days[project];
    this.save();
  }

  private save(): void {
    try {
      writeFileSync(this.file, `${JSON.stringify({ lastNudge: this.days }, null, 2)}\n`);
    } catch {
      // Not worth failing a build over.
    }
  }

  private load(): Record<string, string> {
    try {
      if (!existsSync(this.file)) return {};
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as { lastNudge?: unknown };
      const days = raw.lastNudge;
      if (!days || typeof days !== 'object') return {};
      return Object.fromEntries(
        Object.entries(days).filter(
          ([, v]) => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v),
        ),
      ) as Record<string, string>;
    } catch {
      return {};
    }
  }
}

/**
 * Work done on another Mac came in (ADR-091): "Sam's Mac finished the work from Tuesday's
 * meeting". It's a nudge like a build notice, so the same limit holds: at most one a day per
 * loop, none on a day its meeting is booked, and it replaces that loop's build notice.
 */
export function elsewhereNotice(
  p: ProjectSummary,
  card: Pick<ElsewhereCard, 'headline' | 'summary'>,
  now: Date,
  lastNudgeDay?: string,
): BuildNoticeDecision {
  const today = localDay(now);
  if (lastNudgeDay === today) return { reason: 'already-today' };
  if (p.nextMeeting) {
    const next = new Date(p.nextMeeting);
    if (next.getTime() > now.getTime() && localDay(next) === today)
      return { reason: 'meeting-today' };
  }
  return {
    notice: {
      id: buildNoticeId(p.name),
      project: p.name,
      title: p.title || p.name,
      body: `${card.headline}: ${card.summary}. A quick catch-up shows you what changed.`,
      link: projectLink(p.name),
    },
    day: today,
  };
}

export const jobsNoticeId = (project: string): string => `jobs:${project}`;

/**
 * Claude finished looking into things after the meeting ended (ADR-093): one notice per meeting,
 * once nothing of it is still being looked into. It's the meeting's own follow-through, which the
 * person asked for in the meeting, so it isn't held to the build's once-a-day nudge limit; it has
 * its own id, so it never replaces a build notice, and a later meeting's replaces it.
 */
export function jobsNotice(project: string, title: string, filed: number): Notice {
  return {
    id: jobsNoticeId(project),
    project,
    title: title || project,
    body:
      filed === 1
        ? 'Claude finished looking into a question from your meeting. It’s in your notes for next time.'
        : `Claude finished looking into ${filed} questions from your meeting. They’re in your notes for next time.`,
    link: projectLink(project),
  };
}
