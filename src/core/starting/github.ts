import { LIMITS } from './quarantine.js';
import { isSha, type RepoRef } from './source.js';

/**
 * The only network a starting point uses (ADR-065): GitHub's API for the repo's facts and the
 * commit a branch points at, and codeload for the snapshot itself, over HTTPS. No git clone, so
 * no submodules, no LFS, no hooks and no credentials; redirects are followed by hand and only to
 * these hosts; every body is read with a byte cap.
 */

export const ALLOWED_HOSTS = new Set(['api.github.com', 'github.com', 'codeload.github.com']);

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export class FetchProblem extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

const UA = 'InTheLoop-StartingPoints';

/** GETs an allowed URL, following up to three redirects that stay on allowed hosts. */
async function get(
  url: string,
  fetcher: Fetcher,
  opts: { accept: string; maxBytes: number; timeoutMs?: number },
): Promise<{ body: Uint8Array; status: number; headers: Headers }> {
  let at = url;
  for (let hop = 0; hop < 4; hop++) {
    const u = new URL(at);
    if (
      u.protocol !== 'https:' ||
      !ALLOWED_HOSTS.has(u.hostname) ||
      u.username ||
      u.password ||
      u.port
    )
      throw new FetchProblem(`refused to fetch from ${u.hostname}: only GitHub is allowed`);
    const res = await fetcher(u.toString(), {
      redirect: 'manual',
      headers: { Accept: opts.accept, 'User-Agent': UA },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new FetchProblem('GitHub redirected nowhere', res.status);
      at = new URL(loc, u).toString();
      continue;
    }
    const body = await readCapped(res, opts.maxBytes);
    return { body, status: res.status, headers: res.headers };
  }
  throw new FetchProblem('too many redirects');
}

async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > max)
    throw new FetchProblem(`it’s over ${Math.round(max / 1024 / 1024)} MB`);
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      throw new FetchProblem(`it’s over ${Math.round(max / 1024 / 1024)} MB`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

/** What GitHub says about a repo, for the review card. */
export interface RepoFacts {
  description?: string;
  stars?: number;
  /** Last push, ISO. */
  updatedAt?: string;
  defaultBranch?: string;
  /** GitHub's SPDX label for the license. */
  license?: string;
  archived?: boolean;
  /** GitHub's size, in KB. */
  sizeKb?: number;
}

/** The repo's facts, or undefined when GitHub won't say (rate limits): the card does without. */
export async function repoFacts(r: RepoRef, fetcher: Fetcher): Promise<RepoFacts | undefined> {
  const res = await get(`https://api.github.com/repos/${r.owner}/${r.repo}`, fetcher, {
    accept: 'application/vnd.github+json',
    maxBytes: 256 * 1024,
  });
  if (res.status === 404)
    throw new FetchProblem(
      `GitHub has no public repo called ${r.owner}/${r.repo}. Check the link; private repos can’t be used.`,
      404,
    );
  if (res.status !== 200) return undefined;
  const j = JSON.parse(new TextDecoder().decode(res.body)) as Record<string, unknown>;
  if (j.private === true)
    throw new FetchProblem('That repo is private; starting points are public.');
  const lic = (j.license as { spdx_id?: unknown } | null)?.spdx_id;
  const s = (v: unknown, max = 300) => (typeof v === 'string' ? v.slice(0, max) : undefined);
  const out: RepoFacts = {};
  const description = s(j.description);
  if (description) out.description = description;
  if (typeof j.stargazers_count === 'number') out.stars = j.stargazers_count;
  const updatedAt = s(j.pushed_at, 40);
  if (updatedAt) out.updatedAt = updatedAt;
  const branch = s(j.default_branch, 100);
  if (branch) out.defaultBranch = branch;
  const license = s(lic, 40);
  if (license) out.license = license;
  if (j.archived === true) out.archived = true;
  if (typeof j.size === 'number') out.sizeKb = j.size;
  return out;
}

/**
 * The snapshot, pinned: codeload's tarball for a commit SHA (or a branch, whose SHA comes back
 * in the archive's pax comment, so the copy is pinned either way).
 */
export async function downloadSnapshot(
  r: RepoRef,
  ref: string,
  fetcher: Fetcher,
): Promise<Uint8Array> {
  const path = isSha(ref) ? ref : ref.split('/').map(encodeURIComponent).join('/');
  const res = await get(
    `https://codeload.github.com/${r.owner}/${r.repo}/tar.gz/${path}`,
    fetcher,
    {
      accept: 'application/x-gzip, application/octet-stream',
      maxBytes: LIMITS.maxDownloadBytes,
      timeoutMs: 60_000,
    },
  );
  if (res.status === 404)
    throw new FetchProblem(`GitHub has no ${ref} in ${r.owner}/${r.repo}.`, 404);
  if (res.status !== 200)
    throw new FetchProblem(`GitHub answered ${res.status}; try again in a minute.`, res.status);
  return res.body;
}
