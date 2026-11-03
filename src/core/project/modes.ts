import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROMPTS_DIR } from '../trace/prompt-version.js';

/**
 * How Claude works with the person on a project: who is the expert in the room (ADR-042). The
 * loop says what the work is; the mode says how Claude treats the person while doing it.
 *
 * - report: Claude does the work and reports back, like a capable employee. The person decides
 *   goals and taste; Claude decides the craft and brings receipts.
 * - pair: alongside the person; they decide often, Claude thinks aloud and disagrees once.
 * - coach: the person does the work; Claude asks, reflects, and holds them to the standard.
 * - advise: the person presents; Claude (or a small board) challenges, recommends and records
 *   what they commit to.
 *
 * The mode is guidance, never permission: it reaches the host, the planner and the builder as
 * labelled text (from `prompts/mode-<id>.md`, so it's versioned like every prompt), and nothing in
 * `src/core/guards/` reads it.
 */

export const MODES = ['report', 'pair', 'coach', 'advise'] as const;
export type Mode = (typeof MODES)[number];

/** When neither the person nor the loop says otherwise: the product's own rhythm. */
export const DEFAULT_MODE: Mode = 'report';

export const isMode = (v: unknown): v is Mode =>
  typeof v === 'string' && (MODES as readonly string[]).includes(v);

/** The one question the first meeting asks, word for word. */
export const MODE_QUESTION =
  'How do you want me to work on this: doing the work and reporting back, alongside you, coaching you, or advising you?';

export interface ModeInfo {
  /** The answer it matches, in the question's own words. */
  answer: string;
  /** The chip in the meeting header and on Home: who is the expert, in two or three words. */
  chip: string;
  /** One line for a tooltip or the CLI. */
  blurb: string;
  /** The agenda a regular meeting in this mode follows, in the person's words. */
  agenda: { opening: string; middle: string; close: string };
}

export const MODE_INFO: Record<Mode, ModeInfo> = {
  report: {
    answer: 'doing the work and reporting back',
    chip: 'Reporting to you',
    blurb: 'Claude does the work between meetings and reports back with proof; you decide.',
    agenda: {
      opening: 'What I did',
      middle: 'What I need from you',
      close: 'What’s next',
    },
  },
  pair: {
    answer: 'alongside you',
    chip: 'Working alongside you',
    blurb: 'Claude works alongside you: thinks aloud, asks your view, and you decide often.',
    agenda: {
      opening: 'Where we are',
      middle: 'Let’s look together',
      close: 'What we pick',
    },
  },
  coach: {
    answer: 'coaching you',
    chip: 'Coaching you',
    blurb: 'You do the work; Claude coaches you and holds you to the standard you set.',
    agenda: {
      opening: 'How it went',
      middle: 'What helped, what got in the way',
      close: 'Your next small step',
    },
  },
  advise: {
    answer: 'advising you',
    chip: 'Advising you',
    blurb: 'You present; Claude advises and challenges like an expert, and you commit.',
    agenda: {
      opening: 'Your update',
      middle: 'Questions and challenges',
      close: 'What you commit to',
    },
  },
};

/** The chip's words. The advisory panel loop (id `board`) says so: the advisors there are a panel. */
export function modeChip(mode: Mode, loopId?: string): string {
  return mode === 'advise' && loopId === 'board' ? 'Your advisory panel' : MODE_INFO[mode].chip;
}

/** Who reads which part of a mode's prompt file. */
export type ModePart = 'Host' | 'Planner' | 'Builder';

/**
 * One part of `prompts/mode-<id>.md`: the text under its `## Host`, `## Planner` or `## Builder`
 * heading. Read from disk like every prompt, so a run's prompt hash covers it.
 */
export function modeGuidance(mode: Mode, part: ModePart, dir = PROMPTS_DIR): string {
  const file = join(dir, `mode-${mode}.md`);
  if (!existsSync(file)) return '';
  const sections = readFileSync(file, 'utf8').split(/^## /m);
  const hit = sections.find((s) => s.startsWith(`${part}\n`));
  return hit ? hit.slice(part.length + 1).trim() : '';
}
