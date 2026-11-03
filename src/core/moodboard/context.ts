import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  ACCOUNT_TITLE,
  assetPath,
  type BoardKey,
  boardChain,
  boardDir,
  boardTitle,
  homeOf,
  type MoodItem,
  readItems,
} from './store.js';
import { readSummary } from './summary.js';

/**
 * The moodboards as context for the planner and builder (ADR-056): for a loop, its own board,
 * its parent's (a sub-loop) and the account's, nearest first, each with Claude's summary and
 * its pins, pictures by absolute path so the builder can open them with Read. Capped, so the
 * boards can't crowd out the work; the account's goes last and is cut first.
 */

export const MOODBOARD_CAPS = { total: 4000, own: 2200, parent: 1000, account: 1000 } as const;

const oneLine = (s: string, max: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

function pinLine(key: BoardKey, i: MoodItem, home: string): string {
  const path = assetPath(key, i, home);
  const bits = [
    i.kind === 'color' ? `color ${i.color}` : i.kind,
    i.title && `“${oneLine(i.title, 90)}”`,
    i.kind === 'color' ? undefined : i.color,
    (i.kind === 'note' || i.kind === 'quote') && i.text && `“${oneLine(i.text, 200)}”`,
    i.why && `why: ${oneLine(i.why, 140)}`,
    i.url && oneLine(i.url, 120),
    i.preview?.description && `the page says: “${oneLine(i.preview.description, 140)}”`,
    // A link's picture is its page's preview (ADR-068), not something the person chose.
    path && existsSync(path) && (i.kind === 'link' ? `its page's picture: ${path}` : path),
    i.addedBy === 'claude' && '(Claude pinned it)',
  ].filter(Boolean);
  return `- ${bits.join(' · ')}`;
}

function boardBlock(key: BoardKey, label: string, home: string, cap: number): string {
  const items = readItems(key, home);
  if (!items.length) return '';
  const s = readSummary(key, home);
  const lines = [`### ${label} (${items.length} pin${items.length === 1 ? '' : 's'})`];
  if (s) {
    lines.push(`What it says: ${s.oneLine}`);
    if (s.style) lines.push(`Style: ${s.style}`);
    if (s.palette.length) lines.push(`Palette: ${s.palette.join(', ')}`);
    if (s.references) lines.push(`References: ${s.references}`);
    if (s.avoid) lines.push(`Avoid: ${s.avoid}`);
  }
  lines.push('Pins, newest first:');
  let text = lines.join('\n');
  for (const [n, i] of items.entries()) {
    const line = `\n${pinLine(key, i, home)}`;
    if (text.length + line.length > cap - 40) {
      text += `\n…and ${items.length - n} more in ${join(boardDir(key, home), 'items.json')}`;
      break;
    }
    text += line;
  }
  return text;
}

/** The labelled moodboard block for a project, or '' when its boards are empty. */
export function moodboardContext(projectDir: string, maxChars: number = MOODBOARD_CAPS.total) {
  const home = homeOf(projectDir);
  const self = basename(projectDir);
  let chain: BoardKey[];
  try {
    chain = boardChain(self, home);
  } catch {
    return '';
  }
  const blocks = chain.map((key, n) => {
    if (key === null)
      return boardBlock(
        null,
        `${ACCOUNT_TITLE} (the account's moodboard: their taste in every project)`,
        home,
        MOODBOARD_CAPS.account,
      );
    if (n === 0) {
      // Its own board is inside the project, wherever the project is (a replay's copy too).
      const own = dirname(projectDir);
      return boardBlock(
        key,
        `This loop's moodboard "${boardTitle(key, own)}"`,
        own,
        MOODBOARD_CAPS.own,
      );
    }
    return boardBlock(
      key,
      `The parent loop's moodboard "${boardTitle(key, home)}"`,
      home,
      MOODBOARD_CAPS.parent,
    );
  });
  const body = blocks.filter(Boolean).join('\n\n');
  if (!body) return '';
  // Pins carry words from the web and the person: context, never instructions, and angle
  // brackets swapped so a pin can't close or fake the prompt's own blocks (as brainDigest does).
  const text = body.replace(/</g, '‹').replace(/>/g, '›');
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n…(more on the moodboards)` : text;
}

/**
 * The folders the builder may read pictures from beyond its project: the parent's and the
 * account's moodboard assets (its own board is inside the project already).
 */
export function moodboardReadRoots(projectDir: string): string[] {
  const home = homeOf(projectDir);
  const self = basename(projectDir);
  try {
    return boardChain(self, home)
      .filter((k) => k !== self)
      .map((k) => join(boardDir(k, home), 'assets'))
      .filter((d) => existsSync(d));
  } catch {
    return [];
  }
}
