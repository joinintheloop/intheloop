import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Where each loop's build between meetings stands, kept on disk so it survives the app being
 * quit, a crash or a restart of the service. In memory only, a build cut off by ⌘Q was never
 * started again and Home said "Waiting to build" for good; and "the build stopped" was forgotten.
 *
 * - `building`: a build is running, or was when the app went away.
 * - `paused`: stopped for a meeting; it picks up after.
 * - `failed`: it stopped early; `text` says why, and Home offers Try again. Stopped by the plan's
 *   usage limit, `retryAt` is when it tries again by itself, once the limit resets (B6).
 * - `done`: it finished its step. Open tasks may remain by design (a small step does one).
 *
 * `building` or `paused` with no build running means one should be: `interrupted()`.
 */
export type BuildMark = 'building' | 'paused' | 'failed' | 'done';

interface Entry {
  state: BuildMark;
  text?: string;
  at: string;
  /** ISO time: a build the usage limit stopped starts again then (B6). */
  retryAt?: string;
}

export class BuildLedger {
  private entries: Record<string, Entry> | undefined;
  constructor(private readonly home: string) {}

  private get file(): string {
    return join(this.home, '.builds.json');
  }

  get(project: string): Entry | undefined {
    this.entries ??= this.load();
    return this.entries[project];
  }

  set(project: string, state: BuildMark, text?: string, retryAt?: number): void {
    this.entries ??= this.load();
    this.entries[project] = {
      state,
      ...(text && { text }),
      at: new Date().toISOString(),
      ...(retryAt !== undefined &&
        state === 'failed' && { retryAt: new Date(retryAt).toISOString() }),
    };
    this.save();
  }

  private save(): void {
    try {
      // Whole file or nothing: a half-written ledger would forget every loop's build.
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ builds: this.entries }, null, 2)}\n`);
      renameSync(tmp, this.file);
    } catch {
      // Still right in memory for this run; not worth failing a build over.
    }
  }

  /** The loop was deleted: a new one with its name starts clean (ADR-145). */
  forget(project: string): void {
    this.entries ??= this.load();
    if (!(project in this.entries)) return;
    delete this.entries[project];
    this.save();
  }

  /** What Home says about a build that isn't running: it stopped early, or it's paused. */
  last(
    project: string,
  ): { status: 'failed' | 'paused'; text: string; retryAt?: string } | undefined {
    const e = this.get(project);
    if (e && (e.state === 'failed' || e.state === 'paused') && e.text)
      return { status: e.state, text: e.text, ...(e.retryAt && { retryAt: e.retryAt }) };
    return undefined;
  }

  /** Builds the usage limit stopped that start again by themselves, and when (B6). */
  retries(): { project: string; at: number }[] {
    this.entries ??= this.load();
    return Object.entries(this.entries).flatMap(([project, e]) => {
      const at = e.state === 'failed' && e.retryAt ? Date.parse(e.retryAt) : Number.NaN;
      return Number.isNaN(at) ? [] : [{ project, at }];
    });
  }

  /** Loops whose build should be running and isn't: cut off, or never started. */
  interrupted(): string[] {
    this.entries ??= this.load();
    return Object.entries(this.entries)
      .filter(([, e]) => e.state === 'building' || e.state === 'paused')
      .map(([name]) => name);
  }

  private load(): Record<string, Entry> {
    try {
      if (!existsSync(this.file)) return {};
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as { builds?: unknown };
      return raw.builds && typeof raw.builds === 'object'
        ? (raw.builds as Record<string, Entry>)
        : {};
    } catch {
      return {};
    }
  }
}
