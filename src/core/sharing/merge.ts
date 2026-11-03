import { formatItem, type Item, parseItem } from '../project/items.js';
import { parsePlan } from '../project/plan.js';
import { mergeClaims, parseClaim } from './claim.js';
import type { Members } from './identity.js';

/**
 * Merging a shared loop when both Macs changed the same file (ADR-091). Never lose data: every
 * rule here either keeps both sides' content or picks a side whose other version stays in the
 * merge commit's history; anything in doubt is kept both ways and flagged.
 *
 * - Item files (decisions, feedback, questions, notes): every item has an id, so they merge
 *   exactly: the union, and an item both changed takes the further status and both attrs.
 * - plan.md and charter.md (and the loop's own loop and standard): Claude merges them in one short
 *   call, checked (no task or section lost); if the call fails or the check does, both are kept.
 * - project.json: per key; a key both changed keeps this Mac's and flags it.
 * - The builder claim and members: their own deterministic merges.
 * - The work (site/) and the picture: the builder's side, since it did the work after the
 *   meeting; the other version stays in history.
 */

export interface MergeRequest {
  file: string;
  base: string;
  ours: string;
  theirs: string;
  /** Who made each side, for Claude ("Jack", "Sam"). */
  oursBy: string;
  theirsBy: string;
}

/** Claude's merge of two versions of a text file. Stubbed in tests. */
export type MergeModel = (req: MergeRequest) => Promise<{ merged: string; note: string }>;

export type Resolution =
  | { file: string; how: 'union' | 'claim' | 'members' | 'json' | 'claude'; note?: string }
  | { file: string; how: 'builder'; side: 'ours' | 'theirs' }
  | { file: string; how: 'kept-both'; keptAs: string; note: string };

const RANK: Record<string, number> = { todo: 0, doing: 1, blocked: 2, done: 3, dropped: 4 };

/** Three-way union of an item file. Lines that aren't items come from ours. */
export function mergeItems(base: string, ours: string, theirs: string): string {
  const items = (t: string) => {
    const m = new Map<string, Item>();
    for (const l of t.split('\n')) {
      const i = parseItem(l);
      if (i) m.set(i.id, i);
    }
    return m;
  };
  const b = items(base);
  const o = items(ours);
  const t = items(theirs);
  const same = (x?: Item, y?: Item) => Boolean(x && y && formatItem(x) === formatItem(y));
  const pick = (id: string): Item | undefined => {
    const bo = b.get(id);
    const oo = o.get(id);
    const to = t.get(id);
    if (!to) return oo;
    if (!oo) return to;
    if (same(oo, to) || same(to, bo)) return oo;
    if (same(oo, bo)) return to;
    // Both changed it: the further status, everyone's attrs (theirs fill gaps), our text unless
    // only they changed it.
    const status = (RANK[to.status] ?? 0) > (RANK[oo.status] ?? 0) ? to.status : oo.status;
    const text = bo && oo.text === bo.text ? to.text : oo.text;
    return { id, status, text, attrs: { ...to.attrs, ...oo.attrs } };
  };
  const out: string[] = [];
  const seen = new Set<string>();
  for (const line of ours.split('\n')) {
    const i = parseItem(line);
    if (!i) {
      out.push(line);
      continue;
    }
    seen.add(i.id);
    const p = pick(i.id);
    if (p) out.push(formatItem(p));
  }
  // Theirs that we don't have: added after the last of ours, in their order.
  const added: string[] = [];
  for (const [id, item] of t) {
    if (seen.has(id) || o.has(id)) continue;
    // Deleted on our side since base? Items are never deleted by the app; keep it.
    added.push(formatItem(item));
  }
  if (!added.length) return out.join('\n');
  while (out.length && out[out.length - 1] === '') out.pop();
  return `${[...out, ...added].join('\n')}\n`;
}

/** The members file: everyone from both, each person's later record, invitations joined. */
export function mergeMembers(a: Members, b: Members): Members {
  const people = new Map(a.people.map((p) => [p.id, p]));
  for (const p of b.people) {
    const q = people.get(p.id);
    people.set(p.id, q ? { ...q, ...p, macs: { ...q.macs, ...p.macs } } : p);
  }
  const joined = new Set(people.keys());
  return {
    ...a,
    people: [...people.values()].sort((x, y) => x.joinedAt.localeCompare(y.joinedAt)),
    invited: [...new Set([...a.invited, ...b.invited])].filter((l) => !joined.has(l.toLowerCase())),
  };
}

/** project.json per key: a key changed on one side takes that side; on both, ours (flagged). */
export function mergeJson(
  base: string,
  ours: string,
  theirs: string,
): { text: string; clash: string[] } {
  const parse = (s: string) => {
    try {
      const v = JSON.parse(s || '{}') as unknown;
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };
  const b = parse(base);
  const o = parse(ours);
  const t = parse(theirs);
  const out: Record<string, unknown> = { ...o };
  const clash: string[] = [];
  for (const k of new Set([...Object.keys(o), ...Object.keys(t)])) {
    const eq = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
    if (eq(o[k], t[k])) continue;
    if (eq(o[k], b[k])) {
      if (t[k] === undefined) delete out[k];
      else out[k] = t[k];
    } else if (!eq(t[k], b[k])) clash.push(k);
  }
  return { text: `${JSON.stringify(out, null, 2)}\n`, clash };
}

/** Task ids in a plan, and `## ` sections in a charter: what a merge mustn't lose. */
function mustKeep(file: string, text: string): string[] {
  if (file === 'plan.md') {
    try {
      return parsePlan(text).phases.flatMap((p) => p.tasks.map((t) => t.id));
    } catch {
      return [];
    }
  }
  return text
    .split('\n')
    .filter((l) => /^##\s+\S/.test(l))
    .map((l) => l.trim());
}

/** Is Claude's merge safe to use: it parses, and nothing either side had is gone? */
export function checkMerged(file: string, ours: string, theirs: string, merged: string): string[] {
  if (!merged.trim()) return ['empty'];
  if (file === 'plan.md') {
    try {
      parsePlan(merged);
    } catch (e) {
      return [`doesn't parse: ${(e as Error).message}`];
    }
  }
  const have = new Set(mustKeep(file, merged));
  return [...new Set([...mustKeep(file, ours), ...mustKeep(file, theirs)])]
    .filter((k) => !have.has(k))
    .map((k) => `lost ${k}`);
}

/** Files Claude merges; the rest have rules of their own. */
export const CLAUDE_MERGED = new Set(['plan.md', 'charter.md', 'loop.md', 'standard.md']);
export const ITEM_FILES = new Set([
  'decisions.md',
  'feedback.md',
  'questions.md',
  'brain/notes.md',
]);

/** Which strategy a conflicted path gets. */
export function strategyFor(
  path: string,
): 'items' | 'claude' | 'json' | 'claim' | 'members' | 'presence' | 'builder' | 'keep-both' {
  if (ITEM_FILES.has(path)) return 'items';
  if (CLAUDE_MERGED.has(path)) return 'claude';
  if (path === 'project.json') return 'json';
  if (path === '.inloop-shared/builder.json') return 'claim';
  if (path === '.inloop-shared/members.json') return 'members';
  if (path.startsWith('.inloop-shared/presence/')) return 'presence';
  if (
    path.startsWith('site/') ||
    path.startsWith('.inloop/visual/') ||
    path.startsWith('feedback/shots/')
  )
    return 'builder';
  return 'keep-both';
}

export function mergeClaimText(ours: string, theirs: string, now: Date): string | undefined {
  const a = parseClaim(ours);
  const b = parseClaim(theirs);
  if (!a || !b) return a ? ours : b ? theirs : undefined;
  return `${JSON.stringify(mergeClaims(a, b, now), null, 2)}\n`;
}

/** A short prompt for the merge call. */
export function mergePrompt(r: MergeRequest): string {
  return [
    `Two people working on the same project each changed ${r.file} on their own computer. Merge their versions into one.`,
    'Keep everything from both unless one side clearly replaced the other. Keep every task id exactly as it is (ids like task_abc123), keep the file’s format and headings, and don’t add anything new. If they disagree, keep both points and say so in the note.',
    `Reply with the merged file and a one-sentence note on what you did.`,
    '',
    `## The version before either change\n${r.base || '(none)'}`,
    `## ${r.oursBy}'s version\n${r.ours}`,
    `## ${r.theirsBy}'s version\n${r.theirs}`,
  ].join('\n\n');
}

export const MERGE_SCHEMA = {
  type: 'object',
  properties: { merged: { type: 'string' }, note: { type: 'string' } },
  required: ['merged', 'note'],
  additionalProperties: false,
};
