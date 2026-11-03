/**
 * Where a starting point comes from: a public GitHub repo, named the ways people paste it
 * ("github.com/owner/repo", a full https URL, a /tree/<branch> URL, "owner/repo@sha"). Anything
 * else is refused here, before any network: only GitHub, only a repo, no credentials, no other
 * host (ADR-065).
 */

export interface RepoRef {
  owner: string;
  repo: string;
  /** A branch, tag or commit, when the link named one. */
  ref?: string;
}

/** GitHub's own rules: owner up to 39 letters, digits and single dashes; repo names are wider. */
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
/** A branch or tag as a link can carry it; a full SHA is 40 hex. */
const REF = /^[A-Za-z0-9._/-]{1,100}$/;
export const SHA = /^[0-9a-f]{40}$/;

export const isSha = (s: string | undefined): boolean => typeof s === 'string' && SHA.test(s);

/** "owner/repo" for display and for ids. */
export const repoName = (r: RepoRef): string => `${r.owner}/${r.repo}`;

/**
 * Reads what a person pasted or a link carried. Returns undefined for anything that isn't
 * plainly a public GitHub repo.
 */
export function parseRepoRef(input: unknown): RepoRef | undefined {
  if (typeof input !== 'string') return undefined;
  let s = input.trim();
  if (!s || s.length > 300 || /\s/.test(s)) return undefined;
  let ref: string | undefined;
  // owner/repo@ref
  const at = /^([^/@:]+\/[^/@:]+)@([^@]+)$/.exec(s);
  if (at) {
    s = at[1]!;
    ref = at[2];
  }
  s = s.replace(/^https:\/\//i, '');
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return undefined; // http:, git:, ssh:, file: …
  s = s.replace(/^(?:www\.)?github\.com\//i, '');
  if (s.includes('@') || s.includes('?') || s.includes('#') || s.includes('\\')) return undefined;
  const parts = s.split('/').filter((p, i, all) => p !== '' || i < all.length - 1);
  if (parts.length < 2) return undefined;
  const owner = parts[0]!;
  const repo = parts[1]!.replace(/\.git$/i, '');
  if (!OWNER.test(owner) || !REPO.test(repo) || repo === '.' || repo === '..') return undefined;
  const rest = parts.slice(2).filter(Boolean);
  if (rest.length) {
    // github.com/owner/repo/tree/<ref> or /commit/<sha>; anything else isn't the repo itself.
    if ((rest[0] === 'tree' || rest[0] === 'commit') && rest.length >= 2 && !ref)
      ref = rest.slice(1).join('/');
    else return undefined;
  }
  if (ref !== undefined && (!REF.test(ref) || ref.split('/').includes('..') || ref.startsWith('/')))
    return undefined;
  return { owner, repo, ...(ref && { ref }) };
}

/** True when a pasted line looks like a GitHub repo link (the start sheet offers to review it). */
export const looksLikeRepo = (text: string): boolean =>
  /^\s*(?:https:\/\/)?(?:www\.)?github\.com\/[^\s]+\s*$/i.test(text) &&
  parseRepoRef(text.trim()) !== undefined;
