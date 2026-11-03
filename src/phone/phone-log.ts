import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PhoneLogAck, PhoneLogBatch, PhoneLogLine } from './protocol.js';

/**
 * The iPhone's log, kept on the Mac (ADR-086). The phone sends its new lines with `log:append`;
 * they land in `phone.log` beside the Mac's own `shell.log`, one line each:
 *
 *   2026-11-01T18:02:11.204Z WARN  voice [dev=iPhone loop=crumb mtg=p1a2 run=run_… #812] msg
 *
 * Rotated at about 2 MB (`phone.1.log`, `phone.2.log`, …). The last `seq` kept per install is in
 * `phone-log.state.json`, so a resend after a lost answer, or a catch-up after reconnecting,
 * never writes a line twice. `inloop phone-log` reads them back, merged with shell.log.
 */

export const PHONE_LOG = 'phone.log';
export const SHELL_LOG = 'shell.log';
const STATE = 'phone-log.state.json';
export const PHONE_LOG_MAX_BYTES = 2 * 1024 * 1024;
export const PHONE_LOG_KEEP = 3;
const MAX_INSTALLS = 50;

/**
 * Where the logs are: `INLOOP_LOG_DIR`, else a throwaway `INLOOP_HOME`'s own `.inloop/logs` (so a
 * test or smoke run never writes into the owner's), else `~/Library/Logs/In the Loop`, where the
 * Mac app's shell.log is.
 */
export function logDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.INLOOP_LOG_DIR) return env.INLOOP_LOG_DIR;
  if (env.INLOOP_HOME) return join(env.INLOOP_HOME, '.inloop', 'logs');
  return macLogDir();
}

/** The Mac app's own log folder (shell.log is always here). */
export function macLogDir(): string {
  return join(homedir(), 'Library', 'Logs', 'In the Loop');
}

/** Which meeting a line belongs to, as the Mac knows it (its run trace's ids). */
export interface MeetingIds {
  run?: string;
  meeting?: string;
}

/**
 * The meetings this service has run, newest last, so a phone line (even one caught up after the
 * meeting ended) can carry the run id of the meeting it was in: matched by loop and time.
 */
export class MeetingBook {
  private meetings: {
    project: string;
    start: number;
    end?: number;
    run?: string;
    meeting?: string;
  }[] = [];

  /** The meeting on now (from `liveMeeting()`), noted or brought up to date. */
  live(m: { project: string; startedAt: string; runId?: string; meetingId?: string }): void {
    const start = Date.parse(m.startedAt);
    if (!Number.isFinite(start)) return;
    let rec = this.meetings.find((x) => x.project === m.project && x.start === start);
    if (!rec) {
      // A new one: whatever ran before it is over.
      for (const x of this.meetings) x.end ??= start;
      rec = { project: m.project, start };
      this.meetings.push(rec);
      if (this.meetings.length > 20) this.meetings.shift();
    }
    if (m.runId) rec.run = m.runId;
    if (m.meetingId) rec.meeting = m.meetingId;
  }

  /** The meeting ended (the `meeting-ended` event): its run id, if it came only now. */
  ended(at: number, ids: MeetingIds = {}): void {
    const rec = this.meetings.findLast((x) => x.end === undefined);
    if (!rec) return;
    rec.end = at;
    if (ids.run) rec.run ??= ids.run;
    if (ids.meeting) rec.meeting ??= ids.meeting;
  }

  /** The meeting a phone line from `t` in `loop` was in, if any. */
  find(t: number, loop?: string): MeetingIds | undefined {
    if (!loop) return undefined;
    const rec = this.meetings.findLast(
      (m) =>
        m.project === loop &&
        t >= m.start - 60_000 &&
        (m.end === undefined || t <= m.end + 120_000),
    );
    if (!rec) return undefined;
    return { ...(rec.run && { run: rec.run }), ...(rec.meeting && { meeting: rec.meeting }) };
  }
}

export interface SinkOptions {
  dir?: string;
  maxBytes?: number;
  keep?: number;
  now?: () => number;
}

interface SinkState {
  installs: Record<string, { seq: number; at: number }>;
}

/** Writes the phone's lines to phone.log: deduplicated by seq, rotated, never throwing a line twice. */
export class PhoneLogSink {
  readonly dir: string;
  readonly path: string;
  private maxBytes: number;
  private keep: number;
  private now: () => number;
  private state: SinkState | undefined;

  constructor(opts: SinkOptions = {}) {
    this.dir = opts.dir ?? logDir();
    this.path = join(this.dir, PHONE_LOG);
    this.maxBytes = opts.maxBytes ?? PHONE_LOG_MAX_BYTES;
    this.keep = Math.max(1, opts.keep ?? PHONE_LOG_KEEP);
    this.now = opts.now ?? Date.now;
  }

  /** The last seq kept from this install (0: none yet). */
  through(install: string): number {
    return this.load().installs[install]?.seq ?? 0;
  }

  /**
   * Keeps the lines this Mac doesn't have yet, in seq order. `device` is how the phone is known
   * here (its nickname); `meeting` finds the run a line belongs to.
   */
  append(
    batch: PhoneLogBatch,
    ctx: { device?: string; meeting?: (t: number, loop?: string) => MeetingIds | undefined } = {},
  ): PhoneLogAck {
    const state = this.load();
    const last = state.installs[batch.install]?.seq ?? 0;
    const fresh = [...batch.lines]
      .sort((a, b) => a.seq - b.seq)
      .filter((l, i, all) => l.seq > last && (i === 0 || all[i - 1]?.seq !== l.seq));
    if (!fresh.length) return { through: last, kept: 0 };
    const text = fresh
      .map((l) =>
        formatPhoneLine(l, {
          ...(ctx.device && { dev: ctx.device }),
          ...ctx.meeting?.(l.t, l.loop),
          ...(batch.detailed && { detailed: true }),
        }),
      )
      .join('');
    mkdirSync(this.dir, { recursive: true });
    this.rotateFor(Buffer.byteLength(text));
    appendFileSync(this.path, text, { mode: 0o600 });
    const through = fresh[fresh.length - 1]?.seq ?? last;
    state.installs[batch.install] = { seq: through, at: this.now() };
    this.save(state);
    return { through, kept: fresh.length };
  }

  /** phone.log → phone.1.log → … before it would pass the cap; the oldest goes. */
  private rotateFor(adding: number): void {
    const size = existsSync(this.path) ? statSync(this.path).size : 0;
    if (size === 0 || size + adding <= this.maxBytes) return;
    const nth = (n: number) => join(this.dir, `phone.${n}.log`);
    for (let n = this.keep - 1; n >= 1; n--) {
      if (existsSync(nth(n))) renameSync(nth(n), nth(n + 1));
    }
    // Each rename replaces what was there, so the oldest (phone.<keep>.log) is gone now.
    renameSync(this.path, nth(1));
  }

  private load(): SinkState {
    if (this.state) return this.state;
    try {
      const raw = JSON.parse(readFileSync(join(this.dir, STATE), 'utf8')) as SinkState;
      this.state = raw && typeof raw.installs === 'object' ? raw : { installs: {} };
    } catch {
      this.state = { installs: {} };
    }
    return this.state;
  }

  private save(state: SinkState): void {
    const entries = Object.entries(state.installs);
    if (entries.length > MAX_INSTALLS) {
      entries.sort((a, b) => b[1].at - a[1].at);
      state.installs = Object.fromEntries(entries.slice(0, MAX_INSTALLS));
    }
    const file = join(this.dir, STATE);
    writeFileSync(`${file}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }
}

const LEVELS: Record<string, string> = {
  debug: 'DEBUG',
  info: 'INFO',
  warn: 'WARN',
  warning: 'WARN',
  error: 'ERROR',
  fault: 'ERROR',
};

/** One phone line as it's written to phone.log (with its newline). */
export function formatPhoneLine(
  l: PhoneLogLine,
  extra: { dev?: string; run?: string; meeting?: string; detailed?: boolean } = {},
): string {
  const t = new Date(l.t).toISOString();
  const level = LEVELS[l.level.toLowerCase()] ?? 'INFO';
  const cat = word(l.cat) || 'app';
  const tags = [
    extra.dev && `dev=${word(extra.dev)}`,
    l.loop && `loop=${word(l.loop)}`,
    l.mtg && `mtg=${word(l.mtg)}`,
    extra.run && `run=${word(extra.run)}`,
    extra.meeting && `meeting=${word(extra.meeting)}`,
    extra.detailed && 'detailed',
    `#${l.seq}`,
  ].filter(Boolean);
  const msg = l.msg.replace(/[\r\n]+/g, ' ⏎ ');
  return `${t} ${level.padEnd(5)} ${cat} [${tags.join(' ')}] ${msg}\n`;
}

/** A tag's value: no spaces or brackets, so a line always parses back. */
function word(s: string): string {
  return s.replace(/[\s[\]]+/g, '_').slice(0, 80);
}

// ── reading ──────────────────────────────────────────────────────────────────────────────

export interface LogEntry {
  /** ms since the epoch. */
  t: number;
  source: 'phone' | 'mac';
  level: string;
  cat: string;
  tags: Record<string, string>;
  msg: string;
  /** The line as written. */
  raw: string;
}

const PHONE_LINE = /^(\S+) (DEBUG|INFO|WARN|ERROR) +(\S+) \[([^\]]*)\] ?(.*)$/;

/** A phone.log line read back, or undefined for one that isn't. */
export function parsePhoneLine(raw: string): LogEntry | undefined {
  const m = PHONE_LINE.exec(raw.trimEnd());
  if (!m) return undefined;
  const t = Date.parse(m[1] ?? '');
  if (!Number.isFinite(t)) return undefined;
  const tags: Record<string, string> = {};
  for (const part of (m[4] ?? '').split(' ')) {
    if (!part) continue;
    if (part.startsWith('#')) tags.seq = part.slice(1);
    else {
      const eq = part.indexOf('=');
      if (eq > 0) tags[part.slice(0, eq)] = part.slice(eq + 1);
      else tags[part] = 'true';
    }
  }
  return {
    t,
    source: 'phone',
    level: m[2] ?? 'INFO',
    cat: m[3] ?? 'app',
    tags,
    msg: m[5] ?? '',
    raw,
  };
}

const SHELL_TIME = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) (.*)$/;

/**
 * shell.log's lines start with a time (the service's own since ADR-090); a line that doesn't
 * (native output such as a crash's last words, or an older log) takes the time of the line
 * before it. `[voice] …` and `[phone] …` become the category.
 */
export function parseShellLog(text: string): LogEntry[] {
  const out: LogEntry[] = [];
  let t = 0;
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    const m = SHELL_TIME.exec(raw);
    let msg = raw;
    if (m) {
      t = Date.parse(m[1] ?? '') || t;
      msg = m[2] ?? '';
    }
    if (!t) continue;
    const cat = /^\[([\w-]{1,20})\]/.exec(msg)?.[1] ?? 'shell';
    const level = /\b(error|failed|crash|exception)\b/i.test(msg) ? 'ERROR' : 'INFO';
    out.push({ t, source: 'mac', level, cat, tags: {}, msg, raw });
  }
  return out;
}

/** phone.log and its rotations, oldest first. */
export function readPhoneLog(dir: string, keep = 9): LogEntry[] {
  const files = [
    ...Array.from({ length: keep }, (_, i) => join(dir, `phone.${keep - i}.log`)),
    join(dir, PHONE_LOG),
  ];
  const out: LogEntry[] = [];
  for (const f of files) {
    if (!existsSync(f)) continue;
    for (const raw of readFileSync(f, 'utf8').split('\n')) {
      const e = raw ? parsePhoneLine(raw) : undefined;
      if (e) out.push(e);
    }
  }
  return out;
}

export interface LogFilter {
  /** ms since the epoch. */
  since?: number;
  until?: number;
  /** Phone categories to keep (the Mac's lines are kept unless `phoneOnly`). */
  categories?: string[];
  /** A run id, the Mac's meeting id, or the phone's own meeting id. */
  meeting?: string;
  /** Lines from the Mac's shell.log are left out. */
  phoneOnly?: boolean;
  /** A loop: phone lines from other loops' meetings are left out. */
  loop?: string;
}

/**
 * The phone's lines and the Mac's, merged in time order (a stable sort: lines from one side keep
 * their own order when they share a millisecond).
 */
export function mergeLogs(phone: LogEntry[], mac: LogEntry[], f: LogFilter = {}): LogEntry[] {
  const cats = f.categories?.length ? new Set(f.categories) : undefined;
  const inTime = (e: LogEntry) =>
    (f.since === undefined || e.t >= f.since) && (f.until === undefined || e.t <= f.until);
  const p = phone.filter(
    (e) =>
      inTime(e) &&
      (!cats || cats.has(e.cat)) &&
      (!f.loop || !e.tags.loop || e.tags.loop === f.loop) &&
      (!f.meeting ||
        e.tags.run === f.meeting ||
        e.tags.meeting === f.meeting ||
        e.tags.mtg === f.meeting ||
        // A meeting found by its trace: its window (since/until), any line not from another one.
        (f.since !== undefined && !e.tags.run && !e.tags.meeting)),
  );
  const m = f.phoneOnly ? [] : mac.filter((e) => inTime(e) && (!cats || cats.has(e.cat)));
  return [...p, ...m].sort((a, b) => a.t - b.t);
}

/** One merged line for the terminal: time, side, level, category, then the message. */
export function formatEntry(e: LogEntry): string {
  const t = new Date(e.t).toISOString().slice(11, 23);
  const side = e.source === 'phone' ? 'phone' : 'mac  ';
  const tags = Object.entries(e.tags)
    .filter(([k]) => k === 'mtg' || k === 'loop')
    .map(([k, v]) => `${k}=${v}`)
    .join(' ');
  return `${t} ${side} ${e.level.padEnd(5)} ${e.cat.padEnd(10)} ${e.msg}${tags ? `  (${tags})` : ''}`;
}

/** "1h", "30m", "2d", "90s", or an ISO time → ms since the epoch. */
export function parseSince(s: string, now = Date.now()): number | undefined {
  const m = /^(\d+(?:\.\d+)?)\s*(s|m|h|d)$/.exec(s.trim());
  if (m) {
    const n = Number(m[1]);
    const unit = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as 's' | 'm' | 'h' | 'd'];
    return now - n * unit;
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : undefined;
}

/**
 * A meeting's window from its run trace, for `--meeting`: a run id (`run_…`) or the Mac's
 * meeting id (`mtg_…`), found under the In the Loop home. Its loop, its ids and its first and last
 * event's times; undefined when there's no such trace (a phone-side `mtg` tag still matches).
 */
export function meetingWindow(
  home: string,
  id: string,
): { project: string; run: string; meeting?: string; since: number; until: number } | undefined {
  if (!existsSync(home) || !/^[\w-]{1,80}$/.test(id)) return undefined;
  const projects = readdirSync(home, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => e.name);
  const window = (project: string, file: string) => {
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const first = safeJson(lines[0]);
    const last = safeJson(lines[lines.length - 1]);
    const since = Date.parse(String(first?.ts ?? ''));
    const until = Date.parse(String(last?.ts ?? ''));
    if (!first || !Number.isFinite(since)) return undefined;
    return {
      project,
      run: String(first.run_id ?? ''),
      ...(typeof first.meeting_id === 'string' && { meeting: first.meeting_id }),
      since: since - 60_000,
      until: (Number.isFinite(until) ? until : since) + 120_000,
    };
  };
  for (const project of projects) {
    const runs = join(home, project, 'runs');
    if (!existsSync(runs)) continue;
    const direct = join(runs, `${id}.jsonl`);
    if (existsSync(direct)) return window(project, direct);
    // A meeting id: its folder is in this loop, and one host run's first line names it.
    if (!existsSync(join(home, project, 'meetings', id))) continue;
    for (const f of readdirSync(runs)) {
      if (!f.endsWith('.jsonl')) continue;
      const file = join(runs, f);
      const head = readFileSync(file, 'utf8').slice(0, 4000).split('\n')[0];
      if (head && safeJson(head)?.meeting_id === id) return window(project, file);
    }
  }
  return undefined;
}

function safeJson(s: string | undefined): Record<string, unknown> | undefined {
  try {
    return s ? (JSON.parse(s) as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
