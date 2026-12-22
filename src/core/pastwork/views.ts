import type { CharterField } from '../project/charter.js';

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
  /** Who it was for: the folder summary, the ideas, or a loop started from a folder (ADR-146). */
  for: 'summary' | 'ideas' | 'start';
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

// ── Start from a folder (ADR-146) ───────────────────────────────────────────────────────────

/** A folder the person picked with the Mac's own window, or why it can't be used. */
export type FolderPick =
  | {
      ok: true;
      /** What the window calls it from here on: it never sends a path. */
      id: string;
      name: string;
      /** As the person would say it: `~/Documents/Crumb`. */
      path: string;
      /** The whole Desktop, Documents or Downloads: more than one piece of work, most likely. */
      wide: boolean;
    }
  | { ok: false; reason: string };

export type FolderKind = 'document' | 'slides' | 'sheet' | 'page' | 'code' | 'picture' | 'other';

/** What's in the folder, from names and sizes alone. Nothing is opened to know this. */
export interface FolderLook {
  files: number;
  /** There is more than was counted: it's big, or the disk is slow. */
  more: boolean;
  kinds: { kind: FolderKind; n: number }[];
  /** How many Claude would open if they say yes. */
  willRead: number;
  /** Which ones, by their path in the folder, so the person sees them before saying yes. */
  reads: string[];
  /** Files that are only in iCloud or another cloud drive: left there, not downloaded. */
  cloud: number;
  /** Files and folders whose names say passwords or keys: left alone. */
  kept: number;
  /** macOS (or the folder's own permissions) said no to the folder itself. */
  denied: boolean;
}

export interface FolderDraft {
  title: string;
  /** The charter's parts, in order; what they're called on screen comes with them. */
  parts: { field: CharterField; heading: string; text: string }[];
  agenda: string[];
}

export interface FolderReadResult {
  /** Missing when there was nothing to go on, or Claude couldn't be asked. */
  draft?: FolderDraft;
  /** Why there's no draft: no words in it, Claude couldn't tell, or `failed` says. */
  none?: 'no-words' | 'unclear' | 'failed';
  /** What went wrong asking Claude, for the window's plain error line. */
  failed?: string;
  read: PastReadEntry[];
  hidden: number;
  /** Files left alone whole, because they hold or may hold passwords or keys. */
  kept?: number;
  usage?: PastUsage;
}

/** What the person agreed to on the draft; every part can be changed or left out. */
export interface FolderStartRequest {
  title: string;
  parts?: Partial<Record<CharterField, string>>;
  agenda?: string[];
}

export interface FolderProgress {
  id: string;
  step: 'looking' | 'reading' | 'drafting';
  /** Files counted so far, or files read. */
  n: number;
  of?: number;
}
