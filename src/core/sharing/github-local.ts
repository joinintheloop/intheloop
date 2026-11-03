import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGit } from '../project/git.js';
import { type GitHubPort, type Invitation, REPO_NAME, type RepoRef } from './github.js';

/**
 * A stand-in for GitHub on one machine (ADR-091): bare repos in a folder, with who owns each,
 * who's invited and who's a collaborator in `github.json`. Tests simulate two Macs with it, and
 * `INLOOP_GITHUB_LOCAL=<folder>` (with `INLOOP_GITHUB_LOGIN`) lets a person try sharing between
 * two homes on one Mac without a GitHub account. Never talks to the network.
 */

interface State {
  repos: Record<string, { owner: string; description: string; collaborators: string[] }>;
  invitations: { id: string; repo: string; to: string; from: string; at: string }[];
  next: number;
}

export class LocalGitHub implements GitHubPort {
  constructor(
    readonly root: string,
    readonly login: string,
    readonly name?: string,
  ) {
    mkdirSync(join(root, 'repos'), { recursive: true });
  }

  private read(): State {
    const f = join(this.root, 'github.json');
    return existsSync(f)
      ? (JSON.parse(readFileSync(f, 'utf8')) as State)
      : { repos: {}, invitations: [], next: 1 };
  }

  private write(s: State): void {
    const f = join(this.root, 'github.json');
    writeFileSync(`${f}.tmp`, JSON.stringify(s, null, 2));
    renameSync(`${f}.tmp`, f);
  }

  private path(fullName: string) {
    return join(this.root, 'repos', `${fullName}.git`);
  }

  private ref(fullName: string, s = this.read()): RepoRef {
    const r = s.repos[fullName];
    if (!r) throw new Error(`no repo ${fullName}`);
    return {
      fullName,
      cloneUrl: this.path(fullName),
      owner: r.owner,
      description: r.description,
    };
  }

  private canReach(fullName: string, s = this.read()): boolean {
    const r = s.repos[fullName];
    return Boolean(r && (r.owner === this.login || r.collaborators.includes(this.login)));
  }

  async user() {
    return { login: this.login, ...(this.name && { name: this.name }) };
  }

  async createRepo(name: string, description: string): Promise<RepoRef> {
    const fullName = `${this.login}/${name}`;
    if (!REPO_NAME.test(fullName)) throw new Error('not a repo name');
    const s = this.read();
    if (s.repos[fullName]) throw new Error(`GitHub said 422: name already exists on this account`);
    mkdirSync(this.path(fullName), { recursive: true });
    await runGit(this.path(fullName), ['init', '-q', '--bare']);
    s.repos[fullName] = { owner: this.login, description, collaborators: [] };
    this.write(s);
    return this.ref(fullName, s);
  }

  async invite(repo: string, login: string): Promise<void> {
    const s = this.read();
    if (s.repos[repo]?.owner !== this.login) throw new Error('GitHub said 403: not the owner');
    s.invitations.push({
      id: String(s.next++),
      repo,
      to: login.toLowerCase(),
      from: this.login,
      at: new Date().toISOString(),
    });
    this.write(s);
  }

  async invitations(): Promise<Invitation[]> {
    const s = this.read();
    return s.invitations
      .filter((i) => i.to === this.login)
      .map((i) => ({ id: i.id, repo: this.ref(i.repo, s), from: { login: i.from }, at: i.at }));
  }

  async accept(id: string): Promise<void> {
    const s = this.read();
    const i = s.invitations.find((x) => x.id === id && x.to === this.login);
    if (!i) throw new Error('GitHub said 404: no such invitation');
    s.repos[i.repo]!.collaborators.push(this.login);
    s.invitations = s.invitations.filter((x) => x !== i);
    this.write(s);
  }

  async repos(): Promise<RepoRef[]> {
    const s = this.read();
    return Object.keys(s.repos)
      .filter((r) => this.canReach(r, s))
      .map((r) => this.ref(r, s));
  }

  async repo(fullName: string): Promise<RepoRef> {
    if (!this.canReach(fullName)) throw new Error('GitHub said 404: Not Found');
    return this.ref(fullName);
  }

  async gitAuthEnv() {
    return {};
  }
}
