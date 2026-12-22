/**
 * Home's logic, without React, so it's tested on its own: which project the hero is about, the one
 * status vocabulary every part of Home uses (H4), and the words the hero says about it.
 */
import { fromSummary, NO_BUILD, presentBuild } from '../../shared/build-state.js';
import type { ProjectStatus, ProjectSummary } from '../../shared/ipc.js';

/**
 * One vocabulary for where a project stands (H4), used by the hero's chip, the sidebar's dot and
 * the calendar's events alike: amber is ready for you, pine is Claude working, grey is nothing yet.
 */
export type Tone = 'ready' | 'busy' | 'quiet';

/** A plain line about where a project stands, and its tone. */
export function statusLine(p: ProjectSummary): { text: string; tone: Tone } {
  if (p.unreadable) return { text: 'Couldn’t read this loop', tone: 'quiet' };
  // A build that stopped says so, in the end screen's words (build-state.ts, Codex 24).
  if (waitsForLimit(p) && (p.status === 'waiting' || p.status === 'idle'))
    return { text: 'Waiting for the usage limit', tone: 'quiet' };
  if (p.lastBuild?.status === 'failed' && (p.status === 'waiting' || p.status === 'idle'))
    return { text: presentBuild(fromSummary(NO_BUILD, p)).label, tone: 'quiet' };
  switch (p.status) {
    case 'ready':
      return { text: 'Claude is ready', tone: 'ready' };
    case 'building':
      return p.progress?.total
        ? { text: `Building, ${p.progress.done} of ${p.progress.total} done`, tone: 'busy' }
        : { text: 'Building', tone: 'busy' };
    case 'planning':
      return { text: 'Planning the meeting', tone: 'busy' };
    case 'in-meeting':
      return { text: 'In a meeting', tone: 'busy' };
    case 'waiting':
      return { text: 'More planned', tone: 'quiet' };
    case 'new':
      return { text: 'First meeting not held', tone: 'quiet' };
    default:
      return { text: p.nextMeeting ? 'Booked' : 'No meeting booked', tone: 'quiet' };
  }
}

/** A booking this close takes the hero, whatever else is ready. */
export const SOON_MS = 3 * 60 * 60_000;

/**
 * The project the hero is about (Codex 39, the owner's "hero" call): a meeting already going
 * first, then the soonest booking in the next three hours, and otherwise whatever is readiest
 * (ready, then busy, then the soonest booking).
 */
export function focusProject(all: ProjectSummary[], now = Date.now()): ProjectSummary | undefined {
  // A loop that couldn't be read (B5) is listed, never offered as the one to join.
  const projects = all.filter((p) => !p.unreadable);
  const live = projects.find((p) => p.status === 'in-meeting');
  if (live) return live;
  const at = (p: ProjectSummary) => (p.nextMeeting ? Date.parse(p.nextMeeting) : Infinity);
  // A booking that has just started still counts: it's the one to join.
  const soon = projects
    .filter((p) => at(p) - now < SOON_MS && at(p) - now > -30 * 60_000)
    .sort((a, b) => at(a) - at(b))[0];
  if (soon) return soon;
  const rank: Record<ProjectStatus, number> = {
    'in-meeting': 0,
    ready: 1,
    building: 2,
    planning: 2,
    waiting: 3,
    idle: 4,
    new: 5,
  };
  return [...projects].sort((a, b) => rank[a.status] - rank[b.status] || at(a) - at(b))[0];
}

/** Projects in sidebar order: each top-level project followed by its sub-projects. */
export function nested(projects: ProjectSummary[]): ProjectSummary[] {
  const byName = new Map(projects.map((p) => [p.name, p]));
  // Top level: no parent, a missing parent, or a parent that is itself a sub-project (hand
  // edits can make cycles; nothing may vanish from the list).
  const isTop = (p: ProjectSummary) => {
    const parent = p.parent ? byName.get(p.parent) : undefined;
    return !parent || parent === p || Boolean(parent.parent);
  };
  const tops = projects.filter(isTop);
  return tops.flatMap((t) => [t, ...projects.filter((p) => !isTop(p) && p.parent === t.name)]);
}

/** How the hero lists what the meeting covers (H2): plain words, nothing shaped like a button. */
export const agendaLine = (sections: readonly string[]): string =>
  sections
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' · ');

// ── About me (S3) ────────────────────────────────────────────────────────────────────────────

const ABOUT_HEADING = /^#[ \t]+About me[ \t]*(?:\r?\n|$)/i;
/** The starter text a new brain/about-me.md holds (core/project/brain.ts), said as a hint. */
export const ABOUT_ME_HINT =
  "Anything Claude should know in every loop: who you are, how you like to work, what you're good at, what to avoid.";
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * What the About me box shows of the file: no markdown heading, and nothing at all while the file
 * still holds only its starter instructions (they show as the box's hint instead).
 */
export function aboutMeBody(file: string): string {
  const body = file
    .replace(ABOUT_HEADING, '')
    .replace(/^\s*\n/, '')
    .trimEnd();
  const plain = squash(body);
  return plain === `${ABOUT_ME_HINT} Edit freely.` || plain === ABOUT_ME_HINT ? '' : body;
}

/** The file for what's in the box: the heading the file has always had, then their words. */
export const aboutMeFile = (body: string): string => `# About me\n\n${body.trim()}\n`;

/** The longest file the service saves (`brain:set` in service.ts). */
export const ABOUT_ME_FILE_MAX = 20_000;
/** The most the box takes, so whatever fits in it also saves once the heading is added. */
export const ABOUT_ME_MAX = ABOUT_ME_FILE_MAX - aboutMeFile('').length;

/**
 * A loop's first meeting (ADR-055, ADR-107), said the same way everywhere it's about to start (the
 * new-loop sheet, the loop's hero, the pre-join), so the kickoff isn't a surprise: how long, what
 * it's for, and the parts it walks. The agenda uses the kickoff's own segment titles
 * (`onboardingScript`), so what the pre-join lists is what the meeting's agenda shows.
 */
export const FIRST_MEETING_NOTE =
  'Your first meeting takes about ten minutes and sets up how you’ll work together.';
export const FIRST_MEETING_AGENDA = [
  'Your role',
  'Goals, and when it’s done',
  'What you like the look of',
  'How we’ll work',
  'First plan',
] as const;

export interface FirstMeeting {
  /** Where a booking's time would go. */
  when: string;
  /** What happens in it, in a sentence or two. */
  story: string;
  agenda: readonly string[];
}

/** What a loop's first meeting is, or nothing once it has met (or it isn't new). */
export function firstMeeting(p: ProjectSummary): FirstMeeting | undefined {
  if (p.status !== 'new' || p.lastMeeting) return undefined;
  const when = 'First meeting · about ten minutes';
  if (p.startedFrom) {
    const from = p.startedFrom.name ? `“${p.startedFrom.name}”` : 'the starting point';
    return {
      when,
      story: `You go through the charter from ${from} with Claude, keep what fits and make it yours.`,
      agenda: FIRST_MEETING_AGENDA,
    };
  }
  // The kickoff opens on the folder (ADR-146), then takes the agenda they kept, in this order.
  if (p.startedFolder) {
    const { name, read, agenda } = p.startedFolder;
    const [involved, what, ...rest] = FIRST_MEETING_AGENDA;
    return {
      when,
      story: read
        ? `Claude has read some of “${name}”. It says what it found and asks what you want to do with it next.`
        : `You start from your folder, “${name}”. Claude asks what it is and what you want to do with it next.`,
      agenda: [...agenda, involved, read ? 'When it’s done' : what, ...rest],
    };
  }
  return {
    when,
    story:
      'You and Claude set this loop up: how involved you want to be, what done looks like and how often you meet. A one-page charter fills in as you talk.',
    agenda: FIRST_MEETING_AGENDA,
  };
}

/** What the hero shows about its project: the chip, the action and the story under the title. */
export interface Hero {
  chip: { text: string; tone: Tone };
  /** Where a booking's time goes when there isn't one: a new loop's first meeting says how long. */
  when?: string;
  /** The primary button, or none while Claude is still busy (Join anyway is quiet, H9). */
  join?: string;
  story: string;
  /** The build stopped early: the hero offers Try again (the same one the end screen has). */
  retry?: boolean;
  /** The booked time has passed without the meeting: said as missed, not as what's next. */
  missed?: boolean;
}

/** A booking this far past, never joined, was missed. */
export const MISSED_MS = 30 * 60_000;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function heroFor(p: ProjectSummary, now = Date.now()): Hero {
  const hero = heroOf(p, now);
  const missed =
    p.status !== 'in-meeting' &&
    Boolean(p.nextMeeting && now - Date.parse(p.nextMeeting) > MISSED_MS);
  return missed ? { ...hero, missed, ...(hero.join && { join: 'Meet now' }) } : hero;
}

/** The plan's usage limit stopped the last build, and it tries again by itself at the reset (B6). */
function waitsForLimit(p: ProjectSummary, now = Date.now()): boolean {
  return (
    p.lastBuild?.status === 'failed' &&
    Boolean(p.lastBuild.retryAt) &&
    Date.parse(p.lastBuild.retryAt ?? '') > now - 5 * 60_000
  );
}

function heroOf(p: ProjectSummary, now: number): Hero {
  const early = Boolean(p.nextMeeting && Date.parse(p.nextMeeting) - now > 15 * 60_000);
  // Stopped by the usage limit, with a try again booked for the reset: Try again now would only
  // fail, so the story says when it goes on by itself.
  if (waitsForLimit(p, now) && (p.status === 'waiting' || p.status === 'idle'))
    return {
      chip: { text: 'Waiting for the limit', tone: 'quiet' },
      join: 'Join now',
      story: p.lastBuild?.text ?? '',
    };
  // Nothing is running, and the last build stopped early: say that, with a way to start it again.
  if (p.lastBuild?.status === 'failed' && (p.status === 'waiting' || p.status === 'idle'))
    return {
      chip: { text: 'Build stopped', tone: 'quiet' },
      join: 'Join now',
      story: p.lastBuild.text,
      retry: true,
    };
  // Claude can't go on until they answer: that's theirs to act on, not "everything is done".
  if (p.openQuestions > 0 && (p.status === 'waiting' || p.status === 'idle'))
    return {
      chip: { text: 'Waiting on you', tone: 'ready' },
      join: 'Join now',
      story: `Claude has ${plural(p.openQuestions, 'question')} for you before it can go on. Meet to answer ${p.openQuestions === 1 ? 'it' : 'them'}.`,
    };
  switch (p.status) {
    case 'in-meeting':
      return {
        chip: { text: 'In a meeting', tone: 'busy' },
        join: 'Return to meeting',
        story: 'Your meeting is still going. Pick up where you left off.',
      };
    case 'ready':
      return {
        chip: { text: early ? 'Ready early' : 'Ready', tone: 'ready' },
        join: early ? 'Join early' : 'Join now',
        story:
          (p.prepared?.story ??
            `${plural(p.changes, 'change')} to show${p.openQuestions ? `, ${plural(p.openQuestions, 'question')} for you` : ''}.`) +
          // There's work to show, but the build stopped before the end of it.
          (p.lastBuild?.status === 'failed' ? ' The build stopped before it finished.' : ''),
        ...(p.lastBuild?.status === 'failed' && { retry: true }),
      };
    case 'building':
    case 'planning':
      return {
        chip: {
          text:
            p.status === 'planning'
              ? 'Planning'
              : p.progress?.total
                ? `Building, ${p.progress.done} of ${p.progress.total} done`
                : 'Building',
          tone: 'busy',
        },
        story: p.progress?.current
          ? `Working on: ${p.progress.current}`
          : p.status === 'building'
            ? 'Getting started on what you agreed in your last meeting.'
            : 'Writing the plan for your next meeting: what to show you, and what to ask.',
      };
    case 'new': {
      const first = firstMeeting(p);
      return {
        chip: { text: 'New loop', tone: 'quiet' },
        join: 'Start first meeting',
        ...(first && { when: first.when }),
        story:
          first?.story ??
          'Claude asks what you want to make, who it’s for and what done looks like, then starts.',
      };
    }
    case 'waiting':
      return {
        chip: { text: 'More planned', tone: 'quiet' },
        join: 'Join now',
        story: `${plural(p.openTasks, 'task')} planned for after your next meeting. Meet whenever you like.`,
      };
    default:
      return {
        chip: { text: p.nextMeeting ? 'Booked' : 'Nothing new yet', tone: 'quiet' },
        join: 'Join now',
        story: 'Everything planned is done. Meet to decide what’s next.',
      };
  }
}
