import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inloopHome } from '../core/config.js';

/**
 * The phone's command ledger (ADR-040): every command the Mac applies, by its envelope id, so a
 * retry (a dropped Wi-Fi answer, the cloud mailbox delivering twice) gets the first answer back
 * instead of a second note. Kept at `~/InTheLoop/phone-ledger.json` (mode 600), shared by every
 * transport, bounded to 30 days and 5,000 commands.
 *
 * A command is written as `pending` before it runs and `done` after. One still pending when the
 * service starts was cut off by a crash or quit: it may or may not have happened, so a retry is
 * told so rather than run again (at most once, never twice).
 */

export const LEDGER_MAX_ENTRIES = 5000;
export const LEDGER_MAX_AGE_MS = 30 * 86_400_000;
/** A stored answer bigger than this is kept as "done" without its body. */
const MAX_RESULT_CHARS = 16_000;

export interface LedgerEntry {
  id: string;
  method: string;
  /** The envelope's own time (the phone's clock). */
  ts?: number;
  /** When the Mac first saw it (ms since the epoch). */
  at: number;
  state: 'pending' | 'done' | 'interrupted';
  ok?: boolean;
  result?: unknown;
  error?: string;
}

export class CommandLedger {
  private entries = new Map<string, LedgerEntry>();
  /**
   * The newest phone time among commands dropped to keep the ledger small. A command from then or
   * before can't be recognized as a retry any more, so it's refused (Codex review).
   */
  private floor = 0;

  constructor(
    readonly file = join(inloopHome(), 'phone-ledger.json'),
    private now: () => number = Date.now,
    private limits = { maxEntries: LEDGER_MAX_ENTRIES, maxAgeMs: LEDGER_MAX_AGE_MS },
  ) {
    for (const e of this.readFile()) {
      // Left pending by an earlier run: that run ended mid-command.
      this.entries.set(e.id, e.state === 'pending' ? { ...e, state: 'interrupted' } : e);
    }
    this.prune();
  }

  /** A ledger that keeps nothing on disk (the demo, which must not touch the person's files). */
  static inMemory(): CommandLedger {
    return new CommandLedger('');
  }

  get(id: string): LedgerEntry | undefined {
    return this.entries.get(id);
  }

  /** Whether a command sent at `ts` is older than what this ledger can still recognize. */
  forgotten(ts: number): boolean {
    return ts <= this.floor;
  }

  /** Records that a command is about to run. Written before any effect. */
  begin(id: string, method: string, ts?: number): void {
    this.entries.set(id, {
      id,
      method,
      at: this.now(),
      state: 'pending',
      ...(ts !== undefined && { ts }),
    });
    this.prune();
    this.save();
  }

  finish(id: string, outcome: { ok: true; result?: unknown } | { ok: false; error: string }): void {
    const e = this.entries.get(id);
    if (!e) return;
    const next: LedgerEntry = { ...e, state: 'done', ok: outcome.ok };
    if (outcome.ok) {
      const json = outcome.result === undefined ? undefined : JSON.stringify(outcome.result);
      if (json !== undefined && json.length <= MAX_RESULT_CHARS) next.result = JSON.parse(json);
    } else {
      next.error = outcome.error.slice(0, 500);
    }
    this.entries.set(id, next);
    this.save();
  }

  get size(): number {
    return this.entries.size;
  }

  /** Oldest out first: past 30 days, or past 5,000 commands. */
  private prune(): void {
    const { maxEntries, maxAgeMs } = this.limits;
    const cutoff = this.now() - maxAgeMs;
    for (const [id, e] of this.entries) if (e.at < cutoff) this.entries.delete(id);
    if (this.entries.size <= maxEntries) return;
    const oldest = [...this.entries.values()].sort((a, b) => a.at - b.at);
    for (const e of oldest.slice(0, this.entries.size - maxEntries)) {
      this.entries.delete(e.id);
      this.floor = Math.max(this.floor, e.ts ?? 0);
    }
  }

  private readFile(): LedgerEntry[] {
    if (!this.file) return [];
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as {
        commands?: unknown;
        floor?: unknown;
      };
      if (typeof raw.floor === 'number') this.floor = raw.floor;
      if (!Array.isArray(raw.commands)) return [];
      return raw.commands.filter(
        (e): e is LedgerEntry =>
          Boolean(e) &&
          typeof (e as LedgerEntry).id === 'string' &&
          typeof (e as LedgerEntry).at === 'number' &&
          ['pending', 'done', 'interrupted'].includes((e as LedgerEntry).state),
      );
    } catch {
      return [];
    }
  }

  /** Atomic (temp file, then rename), and private to the person's account. */
  private save(): void {
    if (!this.file) return;
    const dir = dirname(this.file);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    const body = { floor: this.floor, commands: [...this.entries.values()] };
    writeFileSync(tmp, `${JSON.stringify(body)}\n`, {
      mode: 0o600,
    });
    renameSync(tmp, this.file);
  }
}
