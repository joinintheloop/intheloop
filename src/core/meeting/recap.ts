import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { clockPoint, OPEN_O, openODash, openOGeom, WORDMARK } from '../../app/shared/open-o.js';
import { screenshotSite } from '../builder/screenshot.js';
import type { Item } from '../project/items.js';
import type { Meeting, ProjectStore } from '../project/store.js';
import { fontFace } from '../work/theme.js';
import { type Change, changesSince, shotAt } from './changes.js';

/**
 * The recap card (B31): one picture to share after a meeting. What changed this round, the page
 * before and after, and what was decided, with the mark. Built from what the project already
 * records (the builder's commits, `decisions.md` and `feedback.md` tagged with the meeting), never
 * from anything the model says, so the card can't claim more than happened. Rendered as a page
 * through the same screenshot path as the before/afters (headless Chromium, or the Mac app's own
 * WebKit), and kept in `.inloop/recaps/`; the shell asks where to save a copy.
 */

export interface RecapItem {
  text: string;
  /** For a decision: the question it answered. */
  question?: string;
}

export interface Recap {
  meetingId: string;
  title: string;
  /** The day of the meeting, `YYYY-MM-DD`. */
  date: string;
  changed: RecapItem[];
  decided: RecapItem[];
  next: RecapItem[];
  /** The page the before/after shows, and the two revisions (no `before`: a new page, "Now"). */
  shot?: { page: string; before?: string; after: string };
}

/** At most this many lines in a section, so the card stays one glance. */
export const RECAP_MAX = 4;
const LINE_MAX = 120;

/** The first sentence, cut at a word under `max` (builder commit subjects run to a paragraph). */
export function firstSentence(text: string, max = LINE_MAX): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  // A sentence ends where the next one starts with a capital: "e.g. the sign" doesn't.
  const one = flat.match(/^.+?[.!?](?=\s+[A-Z"“‘'(]|$)/)?.[0] ?? flat;
  if (one.length <= max) return one;
  const cut = one.slice(0, max - 1);
  const at = cut.lastIndexOf(' ');
  return `${(at > max / 2 ? cut.slice(0, at) : cut).replace(/[\s,;:–—-]+$/, '')}…`;
}

/**
 * `question → choice`. A clicked option is recorded as `id: label` (`day: A day’s work`): its id
 * is dropped. A spoken or typed choice is kept as said.
 */
export function splitDecision(text: string, via?: string): RecapItem {
  const i = text.indexOf(' → ');
  if (i < 0) return { text: firstSentence(text) };
  const said = text.slice(i + 3);
  const choice = via === 'click' ? said.replace(/^[^\s:]{1,40}: /, '') : said;
  return { text: firstSentence(choice), question: firstSentence(text.slice(0, i)) };
}

const ofMeeting = (items: Item[], id: string) =>
  items.filter((i) => i.attrs.mtg === id && i.status !== 'dropped' && !i.attrs.replaced_by);

/** The page most of the changes touched (ties: the first). */
function mainPage(changes: Change[]): string {
  const count = new Map<string, number>();
  for (const c of changes) count.set(c.page, (count.get(c.page) ?? 0) + 1);
  let best = changes[0]?.page ?? 'index.html';
  for (const [p, n] of count) if (n > (count.get(best) ?? 0)) best = p;
  return best;
}

/**
 * What the last held meeting (or `meetingId`) has to show. "What changed" is the round the
 * meeting opened on: the builder's commits since the meeting before it, up to this one's start.
 * The before is the page as it was before the first of those (else as this meeting started); the
 * after is the page now, live edits made in the meeting included.
 */
export async function gatherRecap(store: ProjectStore, meetingId?: string): Promise<Recap> {
  const held = store.meetings().filter((m) => m.status === 'held');
  const at = meetingId ? held.findIndex((m) => m.id === meetingId) : held.length - 1;
  const meeting: Meeting | undefined = held[at];
  if (!meeting) throw new Error('No meeting to recap yet.');
  const prev = at > 0 ? held[at - 1] : undefined;
  const changes =
    prev?.base_commit && meeting.base_commit
      ? await changesSince(store.dir, prev, meeting.base_commit).catch(() => [])
      : [];
  let title = store.dir.split('/').pop() ?? 'Project';
  try {
    title = store.readPlan().title || title;
  } catch {}
  const page = mainPage(changes);
  const first = changes.find((c) => c.page === page);
  const before = first ? `${first.sha}^` : meeting.base_commit;
  return {
    meetingId: meeting.id,
    title,
    date: localDay(meeting.ended_at ?? meeting.started_at),
    changed: changes.slice(0, RECAP_MAX).map((c) => ({ text: firstSentence(c.subject) })),
    decided: ofMeeting(store.decisions(), meeting.id)
      .slice(-RECAP_MAX)
      .map((d) => splitDecision(d.text, d.attrs.via)),
    // Asked for and not built yet: the build after the meeting marks what it's done.
    next: ofMeeting(store.feedback(), meeting.id)
      .filter((f) => f.status !== 'done')
      .slice(0, RECAP_MAX)
      .map((f) => ({ text: firstSentence(f.text) })),
    shot: { page, after: 'HEAD', ...(before && { before }) },
  };
}

/** The day a meeting happened, on this Mac's clock (`YYYY-MM-DD`): an evening meeting west of
 * UTC is stored as the next day in UTC. */
export function localDay(iso?: string): string {
  const d = iso ? new Date(iso) : new Date();
  const t = Number.isNaN(d.getTime()) ? new Date() : d;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
}

/**
 * True when the card would say nothing new: no words, and no before and after (a picture of the
 * page as it was all along isn't a recap).
 */
export function recapIsEmpty(r: Recap, hasBeforeAfter: boolean): boolean {
  return !hasBeforeAfter && !r.changed.length && !r.decided.length && !r.next.length;
}

// ── the card ──────────────────────────────────────────────────────────────────────────────

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

const PINE = '#2f6f62';
const AMBER = '#e0a422';
const INK = '#17201d';

/** The Open O, closed (the meeting's done: the arc swept shut round the dot), as in brand.tsx. */
export function markSvg(size: number, arc = PINE, dot = AMBER, cls = 'mark'): string {
  const D = 84;
  const C = 50;
  const g = openOGeom(D, OPEN_O.clearClosed);
  const dash = openODash(g);
  const [dx, dy] = clockPoint(OPEN_O.theta, openOGeom(D).rc, C, C);
  return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true"><circle cx="${C}" cy="${C}" r="${g.rc.toFixed(2)}" fill="none" stroke="${arc}" stroke-width="${g.sw.toFixed(2)}" stroke-linecap="round" stroke-dasharray="${dash.dash.toFixed(2)} ${dash.circ.toFixed(2)}" transform="rotate(${dash.rotate.toFixed(2)} ${C} ${C})"/><circle cx="${dx.toFixed(2)}" cy="${dy.toFixed(2)}" r="${g.rd.toFixed(2)}" fill="${dot}"/></svg>`;
}

/** The wordmark, "in the loop", as brand.tsx draws it. */
export function wordmarkSvg(height: number): string {
  const g = openOGeom(WORDMARK.outer, OPEN_O.wordClear, WORDMARK.stroke, OPEN_O.wordDot);
  const r1 = (WORDMARK.outer - WORDMARK.stroke) / 2;
  const [x0, y0] = clockPoint(OPEN_O.theta + g.half, g.rc, WORDMARK.o2, WORDMARK.cy);
  const [x1, y1] = clockPoint(OPEN_O.theta - g.half + 360, g.rc, WORDMARK.o2, WORDMARK.cy);
  const [dx, dy] = clockPoint(OPEN_O.theta, g.rc, WORDMARK.o2, WORDMARK.cy);
  const f = (n: number) => n.toFixed(1);
  const width = (height * WORDMARK.w) / WORDMARK.h;
  const glyphs = WORDMARK.glyphs
    .map((gl) => `<path d="${gl.d}" transform="translate(${gl.x} ${WORDMARK.base}) scale(1 -1)"/>`)
    .join('');
  return `<svg class="wordmark" width="${f(width)}" height="${height}" viewBox="0 0 ${WORDMARK.w} ${WORDMARK.h}" role="img" aria-label="In the Loop"><g fill="${INK}">${glyphs}<circle cx="${WORDMARK.o1}" cy="${WORDMARK.cy}" r="${r1}" fill="none" stroke="${INK}" stroke-width="${WORDMARK.stroke}"/></g><path d="M${f(x0)} ${f(y0)}A${f(g.rc)} ${f(g.rc)} 0 1 1 ${f(x1)} ${f(y1)}" fill="none" stroke="${PINE}" stroke-width="${WORDMARK.stroke}" stroke-linecap="round"/><circle cx="${f(dx)}" cy="${f(dy)}" r="${f(g.rd)}" fill="${AMBER}"/></svg>`;
}

/** "11 November 2026", without the time zone moving the day. */
export function recapDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * The card as a page, 1280 wide. `pictures` names the image files beside it: both for a
 * before/after, `after` alone for a page that's new (or unchanged): "Now".
 */
export function recapHtml(r: Recap, pictures: { before?: string; after?: string } = {}): string {
  const list = (items: RecapItem[]) =>
    `<ul>${items
      .map(
        (i) =>
          `<li>${i.question ? `<span class="q">${esc(i.question)}</span>` : ''}<span class="t">${esc(i.text)}</span></li>`,
      )
      .join('')}</ul>`;
  const sections = [
    r.changed.length && `<section><h2>What changed</h2>${list(r.changed)}</section>`,
    r.decided.length &&
      `<section class="decided"><h2>What we decided</h2>${list(r.decided)}</section>`,
    r.next.length && `<section><h2>Next</h2>${list(r.next)}</section>`,
  ].filter(Boolean);
  const fig = (src: string, tag: string, cls: string) =>
    `<figure><img src="${esc(src)}" alt=""><figcaption class="tag ${cls}">${tag}</figcaption></figure>`;
  const shots =
    pictures.before && pictures.after
      ? `<div class="shots two">${fig(pictures.before, 'Before', 'before')}${fig(pictures.after, 'After', 'after')}</div>`
      : pictures.after
        ? `<div class="shots one">${fig(pictures.after, 'Now', 'after')}</div>`
        : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(r.title)}</title><style>
${fontFace('Fraunces')}${fontFace('Figtree')}
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:#eef3ef}
body{width:1280px;font-family:Figtree,-apple-system,system-ui,sans-serif;color:${INK};-webkit-font-smoothing:antialiased}
.card{position:relative;overflow:hidden;margin:40px;padding:64px 72px 48px;background:#fcfdfb;border-radius:32px;box-shadow:0 1px 0 rgb(23 32 29/.06),0 24px 60px -24px rgb(23 32 29/.22)}
header{position:relative;display:flex;align-items:center;gap:20px;margin-bottom:40px}
header .mark{flex:none}
.eyebrow{font-size:17px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:${PINE}}
h1{font-family:Fraunces,Georgia,serif;font-variation-settings:"SOFT" 50,"WONK" 0;font-weight:560;font-size:60px;line-height:1.05;letter-spacing:-.015em;margin-top:6px;max-width:960px}
.shots{position:relative;display:grid;gap:24px;margin-bottom:44px}
.shots.two{grid-template-columns:1fr 1fr}
figure{position:relative;border-radius:18px;overflow:hidden;background:#eef3ef;box-shadow:0 0 0 1px rgb(23 32 29/.08),0 10px 30px -18px rgb(23 32 29/.35)}
.two figure{aspect-ratio:16/10}
.one figure{aspect-ratio:2/1}
figure img{display:block;width:100%;height:100%;object-fit:cover;object-position:top}
.tag{position:absolute;left:16px;top:16px;padding:6px 14px;border-radius:999px;font-size:16px;font-weight:650;letter-spacing:.02em}
.tag.before{background:rgb(252 253 251/.94);color:#5a6661;box-shadow:0 0 0 1px rgb(23 32 29/.1)}
.tag.after{background:${PINE};color:#fff}
.cols{position:relative;display:grid;grid-template-columns:repeat(${Math.max(1, sections.length)},1fr);gap:40px}
h2{font-size:15px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#5a6661;margin-bottom:14px}
ul{list-style:none;display:grid;gap:14px}
li{position:relative;padding-left:22px;font-size:21px;line-height:1.35}
li::before{content:"";position:absolute;left:0;top:.5em;width:9px;height:9px;border-radius:50%;background:${PINE}}
.decided li::before{background:${AMBER}}
.q{display:block;font-size:16px;color:#5a6661;margin-bottom:2px}
.decided .t{font-weight:650}
footer{position:relative;display:flex;align-items:center;justify-content:space-between;margin-top:48px;padding-top:24px;border-top:1px solid #e3e7e1;font-size:17px;color:#5a6661}
</style></head><body><main class="card">
<header>${markSvg(64)}<div><p class="eyebrow">Meeting recap</p><h1>${esc(r.title)}</h1></div></header>
${shots}
${sections.length ? `<div class="cols">${sections.join('')}</div>` : ''}
<footer>${wordmarkSvg(34)}<span>${esc(recapDate(r.date))}</span></footer>
</main></body></html>`;
}

/** Where a meeting's card is kept. */
export const recapPath = (dir: string, meetingId: string) =>
  join(dir, '.inloop', 'recaps', `${meetingId}.png`);

/** A file name for the saved copy: "Crumb recap 11 November 2026.png". */
export function recapFileName(r: Recap): string {
  const title = r.title
    .replace(/[/\\:*?"<>|\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `${title.slice(0, 60) || 'Meeting'} recap ${recapDate(r.date)}.png`;
}

/**
 * Renders the card for the last held meeting (or `meetingId`) and returns where it is, or
 * `empty` when the meeting left nothing to show. Made fresh each time: a build that finished
 * after the meeting changes the page's "after".
 */
export async function makeRecap(
  store: ProjectStore,
  meetingId?: string,
): Promise<{ path: string; name: string } | { empty: true }> {
  const r = await gatherRecap(store, meetingId);
  const tmp = mkdtempSync(join(tmpdir(), 'inloop-recap-'));
  try {
    const site = join(tmp, 'site');
    mkdirSync(site, { recursive: true });
    const pictures: { before?: string; after?: string } = {};
    if (r.shot) {
      // A page that doesn't exist has no shot (undefined); a renderer that failed throws, and the
      // end screen says so rather than saving a card without its picture.
      const after = await shotAt(store.dir, r.shot.after, r.shot.page);
      const before = r.shot.before
        ? await shotAt(store.dir, r.shot.before, r.shot.page)
        : undefined;
      if (after) {
        copyFileSync(after, join(site, 'after.png'));
        pictures.after = 'after.png';
        // Same picture both sides (the shots are keyed by commit, so compare what they show):
        // nothing changed on the page, so just "Now".
        if (before && !readFileSync(before).equals(readFileSync(after))) {
          copyFileSync(before, join(site, 'before.png'));
          pictures.before = 'before.png';
        }
      }
    }
    if (recapIsEmpty(r, Boolean(pictures.before))) return { empty: true };
    writeFileSync(join(site, 'recap.html'), recapHtml(r, pictures));
    const [shot] = await screenshotSite({
      projectDir: tmp,
      page: 'recap.html',
      viewports: ['desktop'],
      outDir: join(tmp, 'out'),
      label: 'recap',
    });
    const path = recapPath(store.dir, r.meetingId);
    mkdirSync(dirname(path), { recursive: true });
    const staged = `${path}.${process.pid}.tmp`;
    copyFileSync(shot!.path, staged);
    renameSync(staged, path);
    return { path, name: recapFileName(r) };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
