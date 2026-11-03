/**
 * What the window sees of past work (ADR-064). Types only, no file access, so the renderer and
 * the service share them. Folders travel by id: the window never sends a path to be read.
 */

export interface PastFolderView {
  id: string;
  name: string;
  /** As the person would say it: `~/Documents/crumb`. */
  path: string;
  /** Milliseconds since the epoch. */
  lastUsed: number;
  sessions: number;
  /** Claude Code memory files for it. */
  notes: number;
}

export interface PastWorkList {
  folders: PastFolderView[];
}

/** One file read, or skipped, for the log the person can see. */
export interface PastReadEntry {
  at: string;
  path: string;
  what: string;
  /** The folder it was about, by name. */
  folder?: string;
  chars: number;
  hidden: number;
  skipped?: string;
  /** Who it was for: the folder summary, or the ideas. */
  for: 'summary' | 'ideas';
}

export interface PastSuggestionView {
  id: string;
  kind: 'folder' | 'idea';
  title: string;
  what: string;
  lastOn?: string;
  followUp: string;
  why?: string;
  loop: string;
  loopLabel: string;
  role: string;
  /** "Claude as your coworker". */
  roleLabel: string;
  folder?: { name: string; path: string };
  /** The charter it would start with, part by part. */
  charter: { heading: string; text: string }[];
  /** It has notes that could go on the new loop's moodboard. */
  canPin: boolean;
  /** Added already: the project's folder name. */
  added?: string;
}

/** What a run cost: dollars on an API key, or a little of the plan on a subscription. */
export interface PastUsage {
  costUsd: number;
  billed: 'api' | 'plan';
}

export interface PastWorkFound {
  suggestions: PastSuggestionView[];
  /** Folders Claude found nothing to follow up in. */
  nothing: string[];
  /** Folders it couldn't summarise this time. */
  failed: string[];
  read: PastReadEntry[];
  hidden: number;
  usage: PastUsage;
}

/** What the ideas step could use, each shown with a tick before anything is read. */
export interface PastSources {
  aboutMe: boolean;
  memory: boolean;
  /** `~/.claude/CLAUDE.md` exists. */
  claudeMd: boolean;
  claudeMdPath: string;
  /** Folders read in this run that had Claude Code memory notes. */
  folderNotes: number;
}

export interface PastIdeasRequest {
  aboutMe: boolean;
  memory: boolean;
  claudeMd: boolean;
  folderNotes: boolean;
  /** What they pasted from claude.ai. */
  pasted?: string;
  /** Also keep what they pasted in About me, so every loop reads it. */
  keepInAboutMe?: boolean;
}

export interface PastIdeas {
  ideas: PastSuggestionView[];
  /** How keeping the pasted profile in About me went, when they asked for it. */
  aboutMe?: 'kept' | 'shortened' | 'no-room';
  read: PastReadEntry[];
  usage: PastUsage;
}
