/**
 * Where a project's build stands, and the one way it's shown (Codex 23, 24): the end screen, the
 * Claude tile after a meeting and Home all read `presentBuild`, so a failed build never looks
 * alive and a paused one never looks successful.
 */
import type { ProjectSummary, UiEvent } from './ipc.js';

type BuildEvent = Extract<UiEvent, { type: 'build' }>;

export type BuildPhase =
  /** Nothing heard yet: the end screen asks the service for the project's state. */
  | 'unknown'
  | 'building'
  | 'planning'
  | 'paused'
  | 'failed'
  | 'done'
  /** Nothing left to build. */
  | 'idle';

export interface BuildState {
  phase: BuildPhase;
  /** This project's progress lines, oldest first. */
  lines: string[];
  /** Why it paused, or what stopped it. */
  reason?: string;
}

export const NO_BUILD: BuildState = { phase: 'unknown', lines: [] };

/**
 * A build event, applied only when it's this project's. Events always name their project (the
 * service runs one build per project); one that doesn't is not this meeting's to show.
 */
export function onBuildEvent(s: BuildState, e: BuildEvent, project: string): BuildState {
  if (e.project !== project) return s;
  // The list is what's done so far: "Working through the plan…" as a build starts isn't that
  // (it showed ticked on the end screen), and the heading already says it.
  const lines = e.text && e.status !== 'started' ? [...s.lines, e.text] : s.lines;
  switch (e.status) {
    case 'started':
      return { phase: 'building', lines };
    case 'progress':
      return {
        phase: /^Planning the next meeting/.test(e.text) ? 'planning' : 'building',
        lines,
      };
    case 'done':
      return { phase: 'done', lines };
    case 'paused':
    case 'failed':
      return { phase: e.status, lines, ...(e.text && { reason: e.text }) };
  }
}

/**
 * The project's state from the service's snapshot, used until the first event arrives (an event
 * is newer than any snapshot).
 */
export function fromSummary(s: BuildState, p: ProjectSummary): BuildState {
  if (s.phase !== 'unknown') return s;
  const phase: BuildPhase =
    p.status === 'building' || p.status === 'planning'
      ? p.status
      : p.lastBuild
        ? p.lastBuild.status
        : p.status === 'ready'
          ? 'done'
          : p.status === 'waiting' || p.status === 'in-meeting'
            ? 'unknown'
            : 'idle';
  return {
    ...s,
    phase,
    ...(phase === p.lastBuild?.status && p.lastBuild.text && { reason: p.lastBuild.text }),
  };
}

export interface BuildView {
  /** The end screen's heading. */
  heading: string;
  /** One plain line under it. */
  detail: string;
  /** Short, for the Claude tile and Home's status. */
  label: string;
  /** Claude's presence on its tile: working, or still. */
  presence: 'thinking' | 'idle';
  tone: 'busy' | 'ready' | 'quiet' | 'problem';
  /** Offer Try again. */
  retry: boolean;
}

const KEEPS_BUILDING =
  "Claude builds on this Mac while In the Loop is open; closing the window is fine. You'll get a notification when your next meeting is ready, and you can meet early.";

export function presentBuild(s: BuildState): BuildView {
  switch (s.phase) {
    case 'done':
      return {
        heading: 'Ready for your next meeting',
        detail: 'Everything planned for now is built. You can meet before the booked time.',
        label: 'Done for now',
        presence: 'idle',
        tone: 'ready',
        retry: false,
      };
    case 'idle':
      return {
        heading: 'Nothing left to build',
        detail: 'Everything planned is done. Meet to decide what’s next.',
        label: 'Done for now',
        presence: 'idle',
        tone: 'quiet',
        retry: false,
      };
    case 'paused':
      return {
        heading: 'Building is paused',
        detail: s.reason || 'It picks up again after your meeting.',
        label: 'Paused',
        presence: 'idle',
        tone: 'quiet',
        retry: false,
      };
    case 'failed':
      return {
        heading: 'The build stopped',
        detail:
          'Claude couldn’t finish this time. What it built so far is kept. Try again, or meet and decide what’s next.',
        label: 'Build stopped',
        presence: 'idle',
        tone: 'problem',
        retry: true,
      };
    case 'planning':
      return {
        heading: 'Planning your next meeting',
        detail: KEEPS_BUILDING,
        label: 'Planning',
        presence: 'thinking',
        tone: 'busy',
        retry: false,
      };
    default:
      return {
        heading: 'Building until your next meeting',
        detail: KEEPS_BUILDING,
        label: 'Building',
        presence: 'thinking',
        tone: 'busy',
        retry: false,
      };
  }
}
