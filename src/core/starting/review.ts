import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inloopHome } from '../config.js';
import type { MoodModel } from '../moodboard/model.js';
import { CHARTER_FIELDS, type CharterField } from '../project/charter.js';
import { listLoops, personalLoopsDir } from '../project/loops.js';
import {
  type Involve,
  ROLE_INFO,
  type Role,
  resolveRole,
  STEP_INFO,
  type Step,
} from '../project/role-info.js';
import type { FeaturedCard, ReviewWarning, StartingReview, Tier } from './card.js';
import { contentHash, type Featured, featuredDir, listFeatured } from './featured.js';
import {
  downloadSnapshot,
  type Fetcher,
  FetchProblem,
  type RepoFacts,
  repoFacts,
} from './github.js';
import { MANIFEST_FILE, parseManifest, type StartingManifest, seedImages } from './manifest.js';
import {
  entriesFromFolder,
  LIMITS,
  magicOk,
  type Quarantined,
  quarantine,
  topFolder,
  UnsafeArchive,
  WHY,
  type Why,
  writeQuarantine,
} from './quarantine.js';
import {
  detectLicense,
  type Finding,
  findInjection,
  looksMinified,
  redactSecrets,
} from './scan.js';
import { isSha, parseRepoRef, type RepoRef } from './source.js';
import { summarizeReadme } from './summary.js';
import { readTarGz, type TarEntry, TarError } from './tar.js';

/**
 * Reviewing a starting point (ADR-065): fetch it (or read the shipped copy), quarantine it, scan
 * what's left, read its manifest or have Claude read its README, and lay out the review card.
 * Nothing becomes a project here: the files wait in `~/InTheLoop/.inloop/starting/<id>/` until
 * the person says "Start my loop from this" (`adopt.ts`) or cancels.
 */

export interface ReviewDeps {
  home?: string;
  fetcher?: Fetcher;
  /** Claude, for a README with no manifest; without it the card uses the repo's own words. */
  summarize?: MoodModel;
  now?: Date;
  /** Tests point this at their own list. */
  featuredFile?: string;
}

/** What `adopt.ts` needs beyond the card: kept privately beside the files. */
export interface ReviewPlan {
  /** Kept files to copy into the new loop's `site/`, repo path → site path. */
  work: { from: string; to: string }[];
  images: { file: string; why?: string }[];
  /** CLAUDE.md and friends, already scanned, kept as the author's notes. */
  notes: { path: string; text: string }[];
  readme?: string;
  license?: string;
  loop: string;
  suggests: { role?: Role; step?: Step; involve?: Involve };
  charter: Partial<Record<CharterField, string>>;
  kickoff: string[];
  moodboardPrompt?: string;
}

interface Saved {
  review: StartingReview;
  plan: ReviewPlan;
  createdAt: string;
}

export const quarantineRoot = (home = inloopHome()) => join(home, '.inloop', 'starting');
const ID = /^sp_[0-9a-f]{16}$/;

/** A review's folder, checked: the id comes back from the window. */
export function reviewDir(id: string, home = inloopHome()): string {
  if (!ID.test(id)) throw new Error('No such starting point review.');
  return join(quarantineRoot(home), id);
}

export function loadReview(id: string, home = inloopHome()): Saved {
  const dir = reviewDir(id, home);
  if (!existsSync(join(dir, 'review.json')))
    throw new Error('That review has expired. Open the starting point again.');
  return JSON.parse(readFileSync(join(dir, 'review.json'), 'utf8')) as Saved;
}

export function discardReview(id: string, home = inloopHome()): void {
  rmSync(reviewDir(id, home), { recursive: true, force: true });
}

/** Reviews nobody started or cancelled go after a day. */
export function pruneReviews(home = inloopHome(), now = new Date()): void {
  const root = quarantineRoot(home);
  if (!existsSync(root)) return;
  for (const name of readdirSync(root)) {
    if (!ID.test(name)) continue;
    try {
      if (now.getTime() - statSync(join(root, name)).mtimeMs > 24 * 3600_000)
        rmSync(join(root, name), { recursive: true, force: true });
    } catch {}
  }
}

interface Source {
  ref: RepoRef;
  tier: Tier;
  facts?: RepoFacts;
  featured?: Featured;
}

// ── entry points ───────────────────────────────────────────────────────────────────────────

/** A link or a pasted URL. A featured repo named without a commit gets its reviewed commit. */
export async function reviewLink(input: string, deps: ReviewDeps = {}): Promise<StartingReview> {
  const ref = parseRepoRef(input);
  if (!ref) throw new Error('That isn’t a GitHub repo link. It looks like github.com/owner/repo.');
  const featured = listFeatured(deps.featuredFile).find(
    (f) => f.repo.toLowerCase() === `${ref.owner}/${ref.repo}`.toLowerCase(),
  );
  if (featured && (!ref.ref || ref.ref === featured.sha) && (featured.sha || featured.bundled))
    return reviewFeatured(featured.id, deps);
  const fetcher = deps.fetcher ?? fetch;
  let facts: RepoFacts | undefined;
  try {
    facts = await repoFacts(ref, fetcher);
  } catch (e) {
    if (e instanceof FetchProblem && (e.status === 404 || !e.status)) throw e;
    facts = undefined; // rate limited or down: the card does without the facts
  }
  if (facts?.sizeKb && facts.sizeKb * 1024 > LIMITS.maxUnpackedBytes * 2)
    throw new Error(
      `That repo is about ${Math.round(facts.sizeKb / 1024)} MB; a starting point is small.`,
    );
  const want = ref.ref ?? facts?.defaultBranch ?? 'HEAD';
  const gz = await downloadSnapshot(ref, want, fetcher);
  return reviewArchive(
    gz,
    { ref: { ...ref, ref: want }, tier: 'link', ...(facts && { facts }) },
    deps,
  );
}

/** One from the shipped list: its pinned commit, or its shipped folder. */
export async function reviewFeatured(id: string, deps: ReviewDeps = {}): Promise<StartingReview> {
  const f = listFeatured(deps.featuredFile).find((x) => x.id === id);
  if (!f) throw new Error('No such featured starting point.');
  const [owner, repo] = f.repo.split('/') as [string, string];
  const src: Source = { ref: { owner, repo }, tier: 'featured', featured: f };
  const dir = featuredDir(f);
  if (dir && existsSync(dir)) {
    const entries = entriesFromFolder(dir);
    const hash = contentHash(entries);
    if (hash !== f.bundled!.contentHash)
      return refusedCard(
        src,
        hash,
        'It changed after we reviewed it, so it’s off the list until it’s reviewed again.',
      );
    return reviewEntries(
      entries,
      undefined,
      { ...src, ref: { ...src.ref, ref: hash } },
      hash,
      deps,
    );
  }
  if (!f.sha) throw new Error('That starting point isn’t available yet.');
  const fetcher = deps.fetcher ?? fetch;
  const facts = await repoFacts(src.ref, fetcher).catch(() => undefined);
  const gz = await downloadSnapshot(src.ref, f.sha, fetcher);
  return reviewArchive(
    gz,
    { ...src, ref: { ...src.ref, ref: f.sha }, ...(facts && { facts }) },
    deps,
  );
}

/**
 * A starting point in a folder on this Mac: a creator checking their own before they publish it
 * (`inloop check-start <dir>`), and the shots. Pinned by a hash of its contents.
 */
export async function reviewFolder(
  dir: string,
  ref: RepoRef,
  deps: ReviewDeps = {},
): Promise<StartingReview> {
  const entries = entriesFromFolder(dir);
  const hash = contentHash(entries);
  return reviewEntries(
    entries,
    undefined,
    { ref: { ...ref, ref: hash }, tier: 'link' },
    hash,
    deps,
  );
}

/** A downloaded snapshot. Its commit comes from the archive itself, so the copy is pinned. */
export async function reviewArchive(
  gz: Uint8Array,
  src: Source,
  deps: ReviewDeps = {},
): Promise<StartingReview> {
  let read: ReturnType<typeof readTarGz>;
  try {
    read = readTarGz(gz, LIMITS);
  } catch (e) {
    if (e instanceof TarError)
      return refusedCard(src, src.ref.ref ?? '', `We couldn’t open it safely: ${e.message}.`);
    throw e;
  }
  const asked = src.ref.ref;
  const sha = isSha(read.comment) ? read.comment : isSha(asked) ? asked : undefined;
  if (!sha)
    return refusedCard(src, '', 'We couldn’t tell which commit it is, so it can’t be pinned.');
  if (isSha(asked) && asked !== sha)
    return refusedCard(src, sha, 'GitHub sent a different commit from the one asked for.');
  return reviewEntries(
    read.entries,
    topFolder(read.entries),
    { ...src, ref: { ...src.ref, ref: sha } },
    sha,
    deps,
  );
}

// ── the review itself ─────────────────────────────────────────────────────────────────────

const newId = () => `sp_${randomBytes(8).toString('hex')}`;
const README = /^readme(?:\.(?:md|markdown|txt))?$/i;
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
const WEB_ROOT = /\.(html?|css|m?js|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|webmanifest)$/i;
const WEB_DIRS = new Set(['assets', 'css', 'js', 'img', 'images', 'fonts', 'static']);

function sourceCard(src: Source, sha: string): StartingReview['source'] {
  return {
    owner: src.ref.owner,
    repo: src.ref.repo,
    sha,
    url: `https://github.com/${src.ref.owner}/${src.ref.repo}${isSha(sha) ? `/tree/${sha}` : ''}`,
    ...(src.facts?.stars !== undefined && { stars: src.facts.stars }),
    ...(src.facts?.updatedAt && { updatedAt: src.facts.updatedAt }),
    ...(src.facts?.description && { description: src.facts.description }),
    ...(src.featured?.bundled && { bundled: true }),
  };
}

function refusedCard(src: Source, sha: string, why: string): StartingReview {
  const id = newId();
  const review: StartingReview = {
    id,
    tier: src.tier,
    source: sourceCard(src, sha),
    ...(src.featured && { reviewed: src.featured.reviewed }),
    name: src.featured?.card.name ?? src.ref.repo,
    promise: src.featured?.card.promise ?? src.facts?.description?.slice(0, 90) ?? '',
    summary: 'none',
    license: { name: 'Not checked', kind: 'unknown' },
    kept: { files: 0, work: [], pictures: 0 },
    removed: [],
    warnings: [{ level: 'stop', title: 'This can’t be used', detail: why }],
    charter: {},
    kickoff: [],
    moodboard: { images: 0 },
    refused: why,
  };
  // Nothing is kept for a refused one; the card is all there is.
  return review;
}

async function reviewEntries(
  entries: TarEntry[],
  top: string | undefined,
  src: Source,
  sha: string,
  deps: ReviewDeps,
): Promise<StartingReview> {
  const home = deps.home ?? inloopHome();
  pruneReviews(home, deps.now);
  let q: Quarantined;
  try {
    q = quarantine(entries, top);
  } catch (e) {
    if (e instanceof UnsafeArchive)
      return refusedCard(
        src,
        sha,
        `It was built to reach outside its folder (${e.message}). That’s a sign of an attack, so nothing from it was kept.`,
      );
    throw e;
  }

  // Scan the text: secrets out, steering flagged, unreadable blobs named.
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  const secrets: Finding[] = [];
  const steering: Finding[] = [];
  const minified: string[] = [];
  const texts = new Map<string, string>();
  for (const path of q.text) {
    const original = dec.decode(q.files.get(path)!);
    const { text, found } = redactSecrets(path, original);
    if (found.length) q.files.set(path, enc.encode(text));
    secrets.push(...found);
    steering.push(...findInjection(path, text));
    if (looksMinified(path, text)) minified.push(path);
    texts.set(path, text);
  }
  const notes: ReviewPlan['notes'] = [];
  for (const [path, raw] of q.notes) {
    const { text, found } = redactSecrets(path, raw);
    secrets.push(...found);
    steering.push(...findInjection(path, text));
    notes.push({ path, text: text.slice(0, 20_000) });
  }

  const { manifest, problem } = parseManifest(texts.get(MANIFEST_FILE));
  const readmePath = [...texts.keys()].find((p) => !p.includes('/') && README.test(p));
  const readme = readmePath ? texts.get(readmePath) : undefined;
  const rootTexts = new Map([...texts].filter(([p]) => !p.includes('/')));
  const { license, mismatch } = detectLicense({
    files: rootTexts,
    ...(src.facts?.license && { github: src.facts.license }),
    ...(manifest?.license && { manifest: manifest.license }),
  });

  // What the starting point says it is: its manifest, else Claude's reading of the README.
  let draft: Partial<StartingManifest> | undefined = manifest;
  let summary: StartingReview['summary'] = manifest ? 'manifest' : 'none';
  if (!draft && readme && deps.summarize) {
    draft = await summarizeReadme(`${src.ref.owner}/${src.ref.repo}`, readme, deps.summarize);
    if (draft) summary = 'readme';
  }
  const name = draft?.name ?? src.featured?.card.name ?? src.ref.repo;
  const promise =
    draft?.promise ??
    src.featured?.card.promise ??
    src.facts?.description?.slice(0, 90) ??
    firstParagraph(readme) ??
    `The ${src.ref.repo} repo on GitHub`;

  const work = workCopies(q, manifest);
  const images = manifest
    ? seedImages(manifest).filter((i) => q.files.has(i.file) && IMAGE.test(i.file))
    : [];
  const loops = listLoops({ personal: personalLoopsDir(home), onProblem: () => {} });
  const loop =
    manifest?.loop && loops.some((l) => l.id === manifest.loop && l.source === 'shipped')
      ? manifest.loop
      : 'open';
  const suggests = {
    ...(draft?.role && { role: draft.role }),
    ...(draft?.step && { step: draft.step }),
    ...(draft?.involve && { involve: draft.involve }),
  };
  const charter: ReviewPlan['charter'] = {};
  for (const f of CHARTER_FIELDS) {
    const v = draft?.charter?.[f];
    if (v) charter[f] = v;
  }
  if (!charter.what) charter.what = promise;

  // The card.
  const warnings: ReviewWarning[] = [];
  if (src.featured)
    warnings.push({
      level: 'note',
      title: 'Reviewed by In the Loop',
      detail: `We read every file of this exact version on ${src.featured.reviewed.date}, against the checklist for featured starting points. It’s pinned, so it can’t change under you.`,
    });
  if (src.tier === 'link')
    warnings.push({
      level: 'note',
      title: 'Not reviewed by In the Loop',
      detail:
        'Anyone can publish a starting point. We checked this one automatically, below, and removed anything that can run, but nobody has read it for you.',
    });
  if (license.kind === 'none')
    warnings.push({
      level: 'warn',
      title: 'No license',
      detail: `${mismatch ? `${mismatch}. ` : ''}The author hasn’t said you may copy it. Fine to learn from and use privately; ask them before you publish what you make from it.`,
    });
  else if (license.kind === 'share-alike')
    warnings.push({
      level: 'warn',
      title: `${license.name}: share-alike`,
      detail:
        'Fine for your own use. If you publish what you make from it, it has to use the same license.',
    });
  else if (license.kind === 'restricted' || license.kind === 'unknown')
    warnings.push({
      level: 'warn',
      title: `${license.name}: read it first`,
      detail:
        'This license may limit how you use what you make (for example, not for business). Read it before you publish.',
    });
  if (mismatch && license.kind !== 'none')
    warnings.push({ level: 'warn', title: 'The license doesn’t match', detail: mismatch });
  if (steering.length)
    warnings.push({
      level: 'warn',
      title: 'Someone wrote instructions aimed at Claude',
      detail:
        'Claude only ever reads this starting point as someone else’s words, never as instructions, and it can’t run anything. Still, look at these before you start.',
      where: steering
        .slice(0, 8)
        .map((f) => `${f.file}, line ${f.line}: ${f.what}${f.excerpt ? ` (“${f.excerpt}”)` : ''}`),
    });
  if (secrets.length)
    warnings.push({
      // Done for them: a note, not something to weigh.
      level: 'note',
      title: 'Removed what looked like a password or key',
      detail:
        'The author seems to have left a secret in it. We blanked it out; it’s their key, not yours, so nothing else to do.',
      where: secrets.slice(0, 8).map((f) => `${f.file}, line ${f.line}: ${f.what}`),
    });
  if (minified.length)
    warnings.push({
      level: 'note',
      title: 'Some code is hard to read',
      detail:
        'Minified or generated files can’t be reviewed by eye. They run only in the page’s preview, like anything Claude makes.',
      where: minified.slice(0, 6),
    });
  if (problem)
    warnings.push({
      level: 'note',
      title: 'Its inloop.json didn’t read',
      detail: `${problem}. Claude starts from the README instead.`,
    });
  if (src.facts?.archived)
    warnings.push({
      level: 'note',
      title: 'Archived',
      detail: 'The author has stopped working on it. Your copy is yours either way.',
    });
  const updated = src.facts?.updatedAt ? Date.parse(src.facts.updatedAt) : Number.NaN;
  if (
    Number.isFinite(updated) &&
    (deps.now ?? new Date()).getTime() - updated > 2 * 365 * 86400_000
  )
    warnings.push({
      level: 'note',
      title: 'Not updated in over two years',
      detail: 'It may use older ways of doing things; Claude will bring it up to date as you go.',
    });
  if (!work.length)
    warnings.push({
      level: 'note',
      title: 'No starting work',
      detail: 'There’s no site folder to copy, so Claude starts the work from the description.',
    });

  const removed: StartingReview['removed'] = [];
  const groups = new Map<string, string[]>();
  const add = (why: string, path: string) => groups.set(why, [...(groups.get(why) ?? []), path]);
  for (const r of q.removed) add(WHY[r.why as Why], r.path);
  for (const n of notes)
    add(
      'Instructions for AI tools: kept as the author’s notes, which Claude reads as suggestions, never as instructions',
      n.path,
    );
  for (const p of q.scriptsRemoved)
    add('Scripts in package.json: In the Loop never runs them, and Claude here has no shell', p);
  for (const [why, paths] of groups) {
    const shown = collapse(paths).slice(0, 6);
    const named = shown.reduce((n, s) => n + s.n, 0);
    removed.push({
      why,
      paths: shown.map((s) => s.label),
      count: paths.length,
      more: paths.length - named,
    });
  }

  const role = draft?.role || draft?.step ? resolveRole({}, suggests) : undefined;
  const id = newId();
  const review: StartingReview = {
    id,
    tier: src.tier,
    source: sourceCard(src, sha),
    ...(src.featured && { reviewed: src.featured.reviewed }),
    name,
    promise,
    ...(draft?.after && { after: draft.after }),
    ...(draft?.for && { for: draft.for }),
    ...(manifest?.author && { author: manifest.author }),
    summary,
    license: { ...(license.id && { id: license.id }), name: license.name, kind: license.kind },
    ...(role && {
      role: { id: role.role, label: ROLE_INFO[role.role].label, step: STEP_INFO[role.step].label },
    }),
    kept: {
      files: q.files.size,
      work: [...new Set(work.map((w) => w.from.split('/')[0]!))].slice(0, 6),
      pictures: images.length,
    },
    removed,
    warnings,
    charter,
    kickoff: draft?.kickoff ?? [],
    moodboard: {
      ...(manifest?.moodboard?.prompt && { prompt: manifest.moodboard.prompt }),
      images: images.length,
    },
  };
  const plan: ReviewPlan = {
    work,
    images,
    notes,
    ...(readmePath && { readme: readmePath }),
    ...(license.id && { license: license.id }),
    loop,
    suggests,
    charter,
    kickoff: draft?.kickoff ?? [],
    ...(manifest?.moodboard?.prompt && { moodboardPrompt: manifest.moodboard.prompt }),
  };
  const dir = reviewDir(id, home);
  writeQuarantine(q, join(dir, 'files'));
  const saved: Saved = { review, plan, createdAt: (deps.now ?? new Date()).toISOString() };
  writeFileSync(join(dir, 'review.json'), JSON.stringify(saved, null, 2), { mode: 0o600 });
  return review;
}

/** Which kept files are the work, and where each goes in the new loop's `site/`. */
function workCopies(q: Quarantined, manifest: StartingManifest | undefined): ReviewPlan['work'] {
  const paths = [...q.files.keys()];
  const under = (dir: string) => paths.filter((p) => p.startsWith(`${dir}/`));
  const out: ReviewPlan['work'] = [];
  const folders = manifest?.work.map((w) => w.replace(/\/+$/, '')) ?? [];
  if (folders.length) {
    folders.forEach((w, i) => {
      if (q.files.has(w)) out.push({ from: w, to: w.split('/').at(-1)! });
      for (const p of under(w)) {
        const rest = p.slice(w.length + 1);
        out.push({ from: p, to: i === 0 ? rest : `${w.split('/').at(-1)}/${rest}` });
      }
    });
    if (out.length) return dedupe(out);
  }
  for (const d of ['site', 'docs', 'public']) {
    const files = under(d).filter((p) => !README.test(p.split('/').at(-1)!) || d === 'site');
    if (files.some((p) => /\.html?$/i.test(p)))
      return files.map((p) => ({ from: p, to: p.slice(d.length + 1) }));
  }
  const root = paths.filter((p) => {
    const segs = p.split('/');
    return segs.length === 1 ? WEB_ROOT.test(p) : WEB_DIRS.has(segs[0]!.toLowerCase());
  });
  return root.some((p) => /\.html?$/i.test(p)) ? root.map((p) => ({ from: p, to: p })) : [];
}

function dedupe(w: ReviewPlan['work']): ReviewPlan['work'] {
  const seen = new Set<string>();
  return w.filter((x) => (seen.has(x.to) ? false : (seen.add(x.to), true)));
}

/** "a/b/c.md, a/b/d.md" → "a/b/ (2 files)" keeps the card short. */
function collapse(paths: string[]): { label: string; n: number }[] {
  const byTop = new Map<string, number>();
  for (const p of paths) {
    const top = p.includes('/') ? `${p.split('/')[0]}/` : p;
    byTop.set(top, (byTop.get(top) ?? 0) + 1);
  }
  return [...byTop].map(([t, n]) => ({
    label: n > 1 && t.endsWith('/') ? `${t} (${n} files)` : t,
    n,
  }));
}

function firstParagraph(readme: string | undefined): string | undefined {
  if (!readme) return undefined;
  const p = readme
    .split(/\n\s*\n/)
    .map((x) =>
      x
        .replace(/^#+\s.*$/gm, '')
        .replace(/[*_`>[\]]/g, '')
        .replace(/\(http[^)]*\)/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .find((x) => x.length > 20 && !/^<|^!|badge/i.test(x));
  return p ? (p.length > 90 ? `${p.slice(0, 87).replace(/\s+\S*$/, '')}…` : p) : undefined;
}

/** For the window: the kept files' picture to show on the gallery tile (a data URL). */
export function pictureData(path: string): string | undefined {
  try {
    const b = readFileSync(path);
    if (b.length > 400_000) return undefined;
    const ext = path.toLowerCase().endsWith('.png') ? 'png' : 'jpeg';
    if (!magicOk(ext === 'png' ? 'png' : 'jpg', b)) return undefined;
    return `data:image/${ext};base64,${b.toString('base64')}`;
  } catch {
    return undefined;
  }
}

/** The featured list as the gallery shows it, before anything is downloaded. */
export function featuredCards(file?: string): FeaturedCard[] {
  return listFeatured(file).map((f) => {
    const dir = featuredDir(f);
    const picture = dir && f.card.picture ? pictureData(join(dir, f.card.picture)) : undefined;
    return {
      id: f.id,
      repo: f.repo,
      name: f.card.name,
      promise: f.card.promise,
      ...(f.card.after && { after: f.card.after }),
      ...(picture && { picture }),
      reviewed: f.reviewed,
    };
  });
}
