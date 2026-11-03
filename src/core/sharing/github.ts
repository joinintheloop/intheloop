import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/**
 * GitHub, as shared loops use it (ADR-091): who's signed in, a private repo for a loop, an
 * invitation for the other person, accepting one, and the auth that git pushes and pulls with.
 * `RestGitHub` is the real one over the REST API; `LocalGitHub` (github-local.ts) keeps bare repos
 * in a folder, for tests and for trying sharing on one machine.
 */

export interface RepoRef {
  /** "owner/name". */
  fullName: string;
  /** What git clones from and pushes to (no credentials in it). */
  cloneUrl: string;
  htmlUrl?: string;
  description?: string;
  owner: string;
}

export interface Invitation {
  id: string;
  repo: RepoRef;
  from: { login: string; name?: string };
  at?: string;
}

export interface GitHubPort {
  /** The signed-in account. */
  user(): Promise<{ login: string; name?: string }>;
  /** A new private repo owned by the signed-in account. */
  createRepo(name: string, description: string): Promise<RepoRef>;
  /** Invites `login` to push to `repo` ("owner/name"). */
  invite(repo: string, login: string): Promise<void>;
  /** Invitations waiting for the signed-in account. */
  invitations(): Promise<Invitation[]>;
  accept(invitationId: string): Promise<void>;
  /** Shared loops the account can already reach (their description starts "In the Loop:"). */
  repos(): Promise<RepoRef[]>;
  repo(fullName: string): Promise<RepoRef>;
  /** Env for git to authenticate with, as env-only config (never in argv, so never in `ps`). */
  gitAuthEnv(): Promise<Record<string, string>>;
}

/** Shared loops' repos say what they are in their description. */
export const REPO_MARK = 'In the Loop:';

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** A git URL or "owner/name" for a repo; anything else is refused. */
export const REPO_NAME = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

/**
 * "owner/name" from what a person pastes: GitHub's invitation link
 * (github.com/owner/name/invitations), the repo's page, its clone URL, an `inloop://join?repo=`
 * link, or "owner/name" itself.
 */
export function repoFromLink(link: string): string | undefined {
  const t = link.trim();
  if (REPO_NAME.test(t)) return t;
  const app = t.match(/^inloop:\/\/join\?repo=([A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100})$/);
  if (app) return app[1];
  const m = t.match(
    /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?(?:\/invitations)?\/?$/,
  );
  return m ? `${m[1]}/${m[2]}` : undefined;
}

/** The token as git's env-only config: an HTTP header for github.com only. */
export function tokenGitEnv(token: string): Record<string, string> {
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return {
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
    // Never fall back to a credential helper or a prompt.
    GIT_CONFIG_KEY_1: 'credential.helper',
    GIT_CONFIG_VALUE_1: '',
  };
}

const API = 'https://api.github.com';

/** The real GitHub, with a token from the Keychain or the GitHub CLI. */
export class RestGitHub implements GitHubPort {
  constructor(
    private token: () => Promise<string>,
    private fetcher: typeof fetch = fetch,
  ) {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetcher(`${API}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${await this.token()}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'In-the-Loop',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    if (res.status === 204) return undefined as T;
    const json = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok)
      throw new GitHubError(
        `GitHub said ${res.status}: ${json.message ?? res.statusText}`,
        res.status,
      );
    return json as T;
  }

  async user() {
    const u = await this.call<{ login: string; name?: string | null }>('GET', '/user');
    return { login: u.login, ...(u.name && { name: u.name }) };
  }

  async createRepo(name: string, description: string): Promise<RepoRef> {
    const r = await this.call<GhRepo>('POST', '/user/repos', {
      name,
      description,
      private: true,
      has_issues: false,
      has_projects: false,
      has_wiki: false,
      auto_init: false,
    });
    // A GitHub App installed on chosen repositories only reaches the new one once it's added to
    // the installation. Best effort: an app installed on every repository needs nothing.
    await this.addToInstallation(r.id).catch(() => undefined);
    return ref(r);
  }

  private async addToInstallation(repoId: number): Promise<void> {
    const list = await this.call<{
      installations?: { id: number; repository_selection: string }[];
    }>('GET', '/user/installations');
    for (const i of list.installations ?? []) {
      if (i.repository_selection !== 'selected') continue;
      await this.call('PUT', `/user/installations/${i.id}/repositories/${repoId}`);
    }
  }

  async invite(repo: string, login: string): Promise<void> {
    if (!REPO_NAME.test(repo)) throw new Error('not a repo');
    if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) throw new Error('not a GitHub username');
    await this.call('PUT', `/repos/${repo}/collaborators/${login}`, { permission: 'push' });
  }

  async invitations(): Promise<Invitation[]> {
    const list = await this.call<
      { id: number; repository: GhRepo; inviter?: { login: string }; created_at?: string }[]
    >('GET', '/user/repository_invitations');
    return list.map((i) => ({
      id: String(i.id),
      repo: ref(i.repository),
      from: { login: i.inviter?.login ?? i.repository.owner.login },
      ...(i.created_at && { at: i.created_at }),
    }));
  }

  async accept(id: string): Promise<void> {
    if (!/^\d{1,20}$/.test(id)) throw new Error('not an invitation');
    await this.call('PATCH', `/user/repository_invitations/${id}`);
  }

  async repos(): Promise<RepoRef[]> {
    const list = await this.call<GhRepo[]>(
      'GET',
      '/user/repos?affiliation=owner,collaborator&per_page=100&sort=updated',
    );
    return list.filter((r) => r.private && r.description?.startsWith(REPO_MARK)).map(ref);
  }

  async repo(fullName: string): Promise<RepoRef> {
    if (!REPO_NAME.test(fullName)) throw new Error('not a repo');
    return ref(await this.call<GhRepo>('GET', `/repos/${fullName}`));
  }

  async gitAuthEnv() {
    return tokenGitEnv(await this.token());
  }
}

interface GhRepo {
  id: number;
  full_name: string;
  clone_url: string;
  html_url: string;
  description?: string | null;
  private: boolean;
  owner: { login: string };
}

const ref = (r: GhRepo): RepoRef => ({
  fullName: r.full_name,
  cloneUrl: r.clone_url,
  htmlUrl: r.html_url,
  owner: r.owner.login,
  ...(r.description && { description: r.description }),
});

// ── signing in ──────────────────────────────────────────────────────────────────────────────

const pexec = promisify(execFile);

/** The GitHub CLI's token, if it's installed and signed in to github.com. */
export async function ghToken(): Promise<string | undefined> {
  for (const bin of ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', 'gh']) {
    try {
      const { stdout } = await pexec(bin, ['auth', 'token', '--hostname', 'github.com'], {
        timeout: 5000,
      });
      const t = stdout.trim();
      if (t) return t;
    } catch {
      // try the next place
    }
  }
  return undefined;
}

export interface StoredToken {
  access: string;
  refresh?: string;
  /** When `access` expires (ISO); GitHub App user tokens last eight hours. */
  expiresAt?: string;
  via: 'device' | 'gh';
}

/** Where the token lives: the macOS Keychain in the app; memory in tests. */
export interface TokenStore {
  get(): Promise<StoredToken | undefined>;
  set(t: StoredToken): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryTokenStore implements TokenStore {
  constructor(private t?: StoredToken) {}
  async get() {
    return this.t;
  }
  async set(t: StoredToken) {
    this.t = t;
  }
  async clear() {
    this.t = undefined;
  }
}

const KEYCHAIN_SERVICE = 'In the Loop GitHub';
const KEYCHAIN_ACCOUNT = 'shared-loops';

/**
 * The macOS Keychain, through `security`. The token never goes in argv: writes go through
 * `security -i` on stdin, so it never shows in `ps`.
 */
export class KeychainTokenStore implements TokenStore {
  async get(): Promise<StoredToken | undefined> {
    try {
      const { stdout } = await pexec(
        '/usr/bin/security',
        ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT, '-w'],
        { timeout: 10_000 },
      );
      const t = JSON.parse(Buffer.from(stdout.trim(), 'base64').toString('utf8')) as StoredToken;
      return typeof t.access === 'string' ? t : undefined;
    } catch {
      return undefined;
    }
  }

  async set(t: StoredToken): Promise<void> {
    // Base64 so the value is one safe word for security's command line parser.
    const value = Buffer.from(JSON.stringify(t)).toString('base64');
    await new Promise<void>((resolve, reject) => {
      const child = execFile('/usr/bin/security', ['-i'], { timeout: 10_000 }, (err) =>
        err ? reject(err) : resolve(),
      );
      child.stdin?.end(
        `add-generic-password -U -s "${KEYCHAIN_SERVICE}" -a ${KEYCHAIN_ACCOUNT} -w ${value}\n`,
      );
    });
  }

  async clear(): Promise<void> {
    await pexec(
      '/usr/bin/security',
      ['delete-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT],
      { timeout: 10_000 },
    ).catch(() => undefined);
  }
}

export interface DeviceStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

/**
 * GitHub's device flow (no client secret: a desktop app can't keep one). `start` gets the code
 * the person types at github.com/login/device; `poll` waits for them. Works for a GitHub App with
 * device flow turned on, whose user tokens expire and are refreshed without a secret.
 */
export class DeviceFlow {
  constructor(
    private clientId: string,
    private fetcher: typeof fetch = fetch,
  ) {}

  private async post(path: string, body: Record<string, string>) {
    const res = await this.fetcher(`https://github.com${path}`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return (await res.json()) as Record<string, unknown>;
  }

  async start(): Promise<DeviceStart> {
    const r = await this.post('/login/device/code', { client_id: this.clientId });
    if (typeof r.device_code !== 'string')
      throw new GitHubError(String(r.error_description ?? r.error ?? 'GitHub gave no code'));
    return {
      deviceCode: r.device_code,
      userCode: String(r.user_code),
      verificationUri: String(r.verification_uri ?? 'https://github.com/login/device'),
      expiresIn: Number(r.expires_in ?? 900),
      interval: Number(r.interval ?? 5),
    };
  }

  /** Polls until the person approves, declines, or the code expires. */
  async poll(
    start: DeviceStart,
    signal: AbortSignal,
    wait = (ms: number) => new Promise((r) => setTimeout(r, ms)),
  ): Promise<StoredToken> {
    let interval = start.interval;
    const deadline = Date.now() + start.expiresIn * 1000;
    while (Date.now() < deadline) {
      await wait(interval * 1000);
      if (signal.aborted) throw new GitHubError('cancelled');
      const r = await this.post('/login/oauth/access_token', {
        client_id: this.clientId,
        device_code: start.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      });
      if (typeof r.access_token === 'string') return tokenFrom(r, 'device');
      if (r.error === 'authorization_pending') continue;
      if (r.error === 'slow_down') {
        interval = Number(r.interval ?? interval + 5);
        continue;
      }
      if (r.error === 'expired_token') throw new GitHubError('expired');
      throw new GitHubError(String(r.error_description ?? r.error ?? 'sign-in failed'));
    }
    throw new GitHubError('expired');
  }

  async refresh(t: StoredToken): Promise<StoredToken> {
    if (!t.refresh) throw new GitHubError('no refresh token');
    const r = await this.post('/login/oauth/access_token', {
      client_id: this.clientId,
      grant_type: 'refresh_token',
      refresh_token: t.refresh,
    });
    if (typeof r.access_token !== 'string')
      throw new GitHubError(String(r.error_description ?? r.error ?? 'refresh failed'));
    return tokenFrom(r, 'device');
  }
}

function tokenFrom(r: Record<string, unknown>, via: 'device'): StoredToken {
  const expires = Number(r.expires_in);
  return {
    access: String(r.access_token),
    ...(typeof r.refresh_token === 'string' && { refresh: r.refresh_token }),
    ...(expires > 0 && { expiresAt: new Date(Date.now() + expires * 1000).toISOString() }),
    via,
  };
}
