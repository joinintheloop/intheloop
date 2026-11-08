/**
 * The orb's one window onto the meeting's position and stage (#38). The orb never keeps its own
 * idea of where the meeting is: everything it needs about position (which segment is up, what
 * kind of thing is on stage, whether a choice is open, Claude's highlight) and about the speech
 * (the beat being said) comes through here. The window's stage follows the meeting's one
 * position (`core/meeting/position.ts`, by the `gen` on every stage event), so what this reads is
 * that position as the window shows it.
 */
import type { StageItem } from '../../core/meeting/stage.js';
import { hasStageClient, type OrbBeat, type OrbStageKind } from './orb.js';

/** Where the meeting is, as far as the orb cares. */
export interface OrbPosition {
  /** The plan segment on stage, if the stage shows one. */
  segment?: string;
  stageKind: OrbStageKind;
  /** The charter's part in focus, on the kickoff's charter. */
  focus?: string;
  /** A decision card is up. */
  asking: boolean;
  /** Claude's highlight on the page (`show_on_stage` with a selector). */
  highlight?: string;
}

/** The stage as the window holds it today (App's stage state and the open ask). */
export interface StageSnapshot {
  stage: { item: StageItem; url?: string; segment?: string } | null;
  asking: boolean;
  after: boolean;
}

/** Boards the window draws with a title or a question at the top (App's `Board`). */
const TEXT_BOARDS = new Set<StageItem['kind']>(['text', 'question', 'agenda', 'slide', 'decision']);

export function orbPosition(s: StageSnapshot): OrbPosition {
  const item = s.stage?.item;
  let stageKind: OrbStageKind = 'none';
  if (s.after || !item) stageKind = 'none';
  else if (s.stage?.url) stageKind = hasStageClient(s.stage.url) ? 'page' : 'board';
  else if (item.kind === 'before_after') stageKind = 'before_after';
  else if (item.kind === 'changes') stageKind = 'changes';
  else if (item.kind === 'charter') stageKind = 'charter';
  else if (TEXT_BOARDS.has(item.kind)) stageKind = 'text';
  else stageKind = 'board';
  return {
    ...(s.stage?.segment && { segment: s.stage.segment }),
    stageKind,
    ...(!s.stage?.url && item?.kind === 'charter' && item.focus && { focus: item.focus }),
    asking: s.asking && !s.after,
    ...(item?.kind === 'site' && item.selector && { highlight: item.selector }),
  };
}

/**
 * A stage change: the beat being said belongs to the old stage, unless it's the arriving
 * segment's own (with the voice off it lands a moment before the stage does). Navigation that
 * arrives mid-beat (Next while a sentence plays) drops the old beat here, so the orb never points
 * at something on a page that has gone.
 */
export function beatAfterStage(
  beat: OrbBeat | null,
  arriving: { segment?: string },
): OrbBeat | null {
  return beat && arriving.segment && beat.segment === arriving.segment ? beat : null;
}

/** A spoken sentence, as the orb's beat (or none: improvised words get no pointing). */
export function beatFromSpoken(
  e: { beat?: { segment: string; id: string; at?: string; move?: OrbBeat['move'] }; ms?: number },
  n: number,
): OrbBeat | null {
  if (!e.beat) return null;
  return {
    key: `${e.beat.segment}/${e.beat.id}/${n}`,
    spot: `${e.beat.segment}/${e.beat.id}`,
    segment: e.beat.segment,
    ...(e.beat.at && { at: e.beat.at }),
    ...(e.beat.move && { move: e.beat.move }),
    ...(e.ms && { ms: e.ms }),
  };
}

/**
 * Whether a spoken sentence starts Claude speaking (a hop): the first sentence of a beat, or any
 * sentence after a pause of more than `gapMs`.
 */
export function startsSpeaking(
  e: { beat?: { first?: boolean } },
  sinceLastMs: number,
  gapMs = 1500,
): boolean {
  return Boolean(e.beat?.first) || sinceLastMs > gapMs;
}
