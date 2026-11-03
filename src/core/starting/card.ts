/**
 * The review card's data (ADR-065): what the person sees before a starting point becomes a
 * loop. No imports with file access, so the window draws it from the same types.
 */

/** Featured: on the list shipped with the app, pinned and reviewed by us. Link: anyone's. */
export type Tier = 'featured' | 'link';

export interface ReviewWarning {
  /** stop: it can't be used. warn: read before starting. note: worth knowing. */
  level: 'stop' | 'warn' | 'note';
  title: string;
  detail: string;
  /** Where, when it's in particular files: "README.md, line 12: …". */
  where?: string[];
}

export interface StartingReview {
  /** The quarantine it waits in. */
  id: string;
  tier: Tier;
  source: {
    owner: string;
    repo: string;
    /** The commit it's pinned to (a bundled featured one: its content hash). */
    sha: string;
    url: string;
    stars?: number;
    updatedAt?: string;
    description?: string;
    /** A featured one shipped inside the app rather than downloaded. */
    bundled?: boolean;
  };
  /** Featured: who reviewed it, and when. */
  reviewed?: { by: string; date: string };
  name: string;
  promise: string;
  after?: string;
  for?: string;
  author?: string;
  /** Where the card's words came from: the manifest, Claude's reading of the README, or neither. */
  summary: 'manifest' | 'readme' | 'none';
  license: { id?: string; name: string; kind: string };
  /** The role it suggests, for the card: "An employee, a day's work at a time". */
  role?: { id: string; label: string; step: string };
  kept: { files: number; work: string[]; pictures: number };
  /** What was taken out, by reason: a few names, how many files in all, and how many unnamed. */
  removed: { why: string; paths: string[]; count: number; more: number }[];
  warnings: ReviewWarning[];
  charter: Record<string, string>;
  kickoff: string[];
  moodboard: { prompt?: string; images: number };
  /** Set when it can't be used at all: why, plainly. */
  refused?: string;
}

/** A featured starting point on the gallery, before anything is downloaded. */
export interface FeaturedCard {
  id: string;
  repo: string;
  name: string;
  promise: string;
  after?: string;
  /** A picture for the tile, as a data URL. */
  picture?: string;
  reviewed: { by: string; date: string };
}
