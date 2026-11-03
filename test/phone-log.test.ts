import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProjectSummary } from '../src/app/shared/ipc.js';
import { PhoneHub, type PhoneService } from '../src/phone/hub.js';
import { CommandLedger } from '../src/phone/ledger.js';
import {
  formatPhoneLine,
  logDir,
  MeetingBook,
  meetingWindow,
  mergeLogs,
  PhoneLogSink,
  parsePhoneLine,
  parseShellLog,
  parseSince,
  readPhoneLog,
} from '../src/phone/phone-log.js';
import {
  envelope,
  PHONE_METHODS,
  type PhoneEnvelope,
  type PhoneLogBatch,
  type PhoneLogLine,
  parseEnvelope,
} from '../src/phone/protocol.js';
import { tmp } from './helpers.js';

const T0 = Date.parse('2026-11-01T18:00:00.000Z');
const line = (seq: number, extra: Partial<PhoneLogLine> = {}): PhoneLogLine => ({
  seq,
  t: T0 + seq * 1000,
  level: 'info',
  cat: 'voice',
  msg: `line ${seq}`,
  ...extra,
});
const batch = (lines: PhoneLogLine[], install = 'install-aaaa'): PhoneLogBatch => ({
  install,
  lines,
});

function service(live?: ReturnType<PhoneService['liveMeeting']>): PhoneService & {
  live: ReturnType<PhoneService['liveMeeting']>;
} {
  return {
    live,
    inMeeting: false,
    liveMeeting() {
      return this.live;
    },
    summary: async (name) => ({ name }) as ProjectSummary,
    call: async () => null,
  };
}

const call = (method: string, args: unknown[]) =>
  envelope('phone', { kind: 'call', method, args } as PhoneEnvelope['body']);

describe("the phone's log on the Mac (ADR-086)", () => {
  it('is an additive protocol method and a hello capability', () => {
    expect(PHONE_METHODS).toContain('log:append');
    const hub = new PhoneHub({ service: service(), ledger: CommandLedger.inMemory() });
    const hello = hub.hello().body;
    expect(hello.kind === 'hello' && hello.capabilities).toContain('logs');
    // Still protocol 2: an envelope with the new method parses like any call.
    expect(parseEnvelope(call('log:append', [batch([line(1)])]))).not.toBeNull();
  });

  it('keeps each line once: a resend and a catch-up after reconnecting add only what is new', () => {
    const dir = tmp();
    const sink = new PhoneLogSink({ dir });
    expect(sink.append(batch([line(1), line(2), line(3)]))).toEqual({ through: 3, kept: 3 });
    // The answer was lost: the same batch again keeps nothing.
    expect(sink.append(batch([line(1), line(2), line(3)]))).toEqual({ through: 3, kept: 0 });
    // Reconnected: the phone sends from its last acknowledged line, overlapping, out of order.
    expect(sink.append(batch([line(5), line(3), line(4), line(4)]))).toEqual({
      through: 5,
      kept: 2,
    });
    // A new Mac service (the state is on disk) still knows.
    const again = new PhoneLogSink({ dir });
    expect(again.through('install-aaaa')).toBe(5);
    expect(again.append(batch([line(5)])).kept).toBe(0);
    // A reinstalled app starts from 1 again under a new install id.
    expect(again.append(batch([line(1)], 'install-bbbb')).kept).toBe(1);
    const seqs = readPhoneLog(dir).map((e) => Number(e.tags.seq));
    expect(seqs).toEqual([1, 2, 3, 4, 5, 1]);
  });

  it('rotates phone.log at its cap and keeps a few old ones', () => {
    const dir = tmp();
    const sink = new PhoneLogSink({ dir, maxBytes: 2000, keep: 2 });
    let seq = 0;
    for (let round = 0; round < 12; round++) {
      const lines = Array.from({ length: 10 }, () => line(++seq, { msg: 'x'.repeat(60) }));
      sink.append(batch(lines));
    }
    expect(existsSync(join(dir, 'phone.log'))).toBe(true);
    expect(existsSync(join(dir, 'phone.1.log'))).toBe(true);
    expect(existsSync(join(dir, 'phone.2.log'))).toBe(true);
    expect(existsSync(join(dir, 'phone.3.log'))).toBe(false);
    for (const f of ['phone.log', 'phone.1.log', 'phone.2.log'])
      expect(readFileSync(join(dir, f)).length).toBeLessThanOrEqual(2000);
    // What's left reads back in order, ending with the newest line.
    const seqs = readPhoneLog(dir).map((e) => Number(e.tags.seq));
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(seqs.at(-1)).toBe(120);
  });

  it('writes a line that reads back: time, level, category, tags, one line even with newlines', () => {
    const text = formatPhoneLine(
      line(7, {
        level: 'warn',
        cat: 'voice',
        msg: 'switched\nto the iPhone',
        loop: 'crumb',
        mtg: 'p1',
      }),
      { dev: "Jack's iPhone", run: 'run_x', meeting: 'mtg_y' },
    );
    expect(text.endsWith('\n')).toBe(true);
    expect(text.trimEnd().includes('\n')).toBe(false);
    const e = parsePhoneLine(text.trimEnd());
    expect(e).toMatchObject({
      t: T0 + 7000,
      level: 'WARN',
      cat: 'voice',
      msg: 'switched ⏎ to the iPhone',
      tags: {
        dev: "Jack's_iPhone",
        loop: 'crumb',
        mtg: 'p1',
        run: 'run_x',
        meeting: 'mtg_y',
        seq: '7',
      },
    });
    expect(parsePhoneLine(formatPhoneLine(line(1, { level: 'fault' })))?.level).toBe('ERROR');
  });

  it('stamps lines with the run they belong to, even when they arrive after the meeting', async () => {
    const dir = tmp();
    const svc = service({
      project: 'crumb',
      startedAt: new Date(T0).toISOString(),
      channel: 'phone',
      runId: 'run_abc',
      meetingId: 'mtg_abc',
    });
    const hub = new PhoneHub({
      service: svc,
      ledger: CommandLedger.inMemory(),
      phoneLog: new PhoneLogSink({ dir }),
    });
    hub.onPhoneName(() => 'Test iPhone');
    const first = await hub.handle(
      call('log:append', [batch([line(1, { loop: 'crumb', mtg: 'p1' }), line(2)])]),
      { lan: 'phone-1' },
    );
    expect(first.body).toMatchObject({ kind: 'result', ok: true, result: { through: 2, kept: 2 } });
    // The meeting ends; the phone catches up a minute later.
    hub.publish({ type: 'meeting-ended', meetingId: 'mtg_abc', endedIn: 'done' });
    svc.live = undefined;
    await hub.handle(
      call('log:append', [batch([line(3, { loop: 'crumb', mtg: 'p1', t: T0 + 30_000 })])]),
      { connect: 'uid-1' },
    );
    const lines = readPhoneLog(dir);
    expect(lines.map((l) => l.tags.run)).toEqual(['run_abc', undefined, 'run_abc']);
    expect(lines[0]?.tags.dev).toBe('Test_iPhone');
    // Only a paired phone (a caller the transport let in) can send, and junk is refused.
    const anon = await hub.handle(call('log:append', [batch([line(4)])]));
    expect(anon.body).toMatchObject({ ok: false });
    const junk = await hub.handle(call('log:append', [{ install: 'x', lines: 'no' }]), {
      lan: 'phone-1',
    });
    expect(junk.body).toMatchObject({ ok: false });
  });

  it('a meeting book finds the meeting by loop and time', () => {
    const book = new MeetingBook();
    book.live({ project: 'a', startedAt: new Date(T0).toISOString(), runId: 'run_1' });
    book.ended(T0 + 600_000);
    book.live({ project: 'a', startedAt: new Date(T0 + 3_600_000).toISOString() });
    book.live({ project: 'a', startedAt: new Date(T0 + 3_600_000).toISOString(), runId: 'run_2' });
    expect(book.find(T0 + 1000, 'a')).toEqual({ run: 'run_1' });
    expect(book.find(T0 + 3_700_000, 'a')).toEqual({ run: 'run_2' });
    expect(book.find(T0 + 1000, 'b')).toBeUndefined();
    expect(book.find(T0 + 1000)).toBeUndefined();
    expect(book.find(T0 + 2_000_000, 'a')).toBeUndefined();
  });

  it("merges the phone's lines with shell.log in time order, and filters them", () => {
    const dir = tmp();
    new PhoneLogSink({ dir }).append(
      batch([
        line(1, { cat: 'voice', loop: 'crumb', mtg: 'p1' }),
        line(3, { cat: 'recognizer', loop: 'crumb', mtg: 'p1' }),
        line(5, { cat: 'transport' }),
      ]),
    );
    const shell = [
      `${new Date(T0 + 2000).toISOString()} --- In the Loop shell starting`,
      '[phone] listening on 0.0.0.0:47930',
      `${new Date(T0 + 4000).toISOString()} [voice] kokoro: sentence failed`,
    ].join('\n');
    const mac = parseShellLog(shell);
    // The service's line has no time of its own: it takes the line before's.
    expect(mac.map((e) => [e.t - T0, e.cat])).toEqual([
      [2000, 'shell'],
      [2000, 'phone'],
      [4000, 'voice'],
    ]);
    const all = mergeLogs(readPhoneLog(dir), mac);
    expect(all.map((e) => `${e.source}:${(e.t - T0) / 1000}`)).toEqual([
      'phone:1',
      'mac:2',
      'mac:2',
      'phone:3',
      'mac:4',
      'phone:5',
    ]);
    expect(mergeLogs(readPhoneLog(dir), mac, { categories: ['voice'] }).length).toBe(2);
    expect(mergeLogs(readPhoneLog(dir), mac, { meeting: 'p1', phoneOnly: true }).length).toBe(2);
    expect(mergeLogs(readPhoneLog(dir), mac, { since: T0 + 3500 }).length).toBe(2);
    expect(mac.at(-1)?.level).toBe('ERROR');
  });

  it('finds a meeting window from its run trace, by run id or meeting id', () => {
    const home = tmp();
    const runs = join(home, 'crumb', 'runs');
    mkdirSync(runs, { recursive: true });
    mkdirSync(join(home, 'crumb', 'meetings', 'mtg_9'), { recursive: true });
    const ev = (ts: number, type: string) =>
      JSON.stringify({
        v: 1,
        seq: 0,
        ts: new Date(ts).toISOString(),
        run_id: 'run_9',
        meeting_id: 'mtg_9',
        role: 'host',
        type,
        data: {},
      });
    writeFileSync(
      join(runs, 'run_9.jsonl'),
      `${ev(T0, 'run.start')}\n${ev(T0 + 600_000, 'run.end')}\n`,
    );
    writeFileSync(
      join(runs, 'run_other.jsonl'),
      `${JSON.stringify({ ts: new Date(T0).toISOString(), run_id: 'run_other' })}\n`,
    );
    const byRun = meetingWindow(home, 'run_9');
    expect(byRun).toEqual({
      project: 'crumb',
      run: 'run_9',
      meeting: 'mtg_9',
      since: T0 - 60_000,
      until: T0 + 720_000,
    });
    expect(meetingWindow(home, 'mtg_9')).toEqual(byRun);
    expect(meetingWindow(home, 'run_nope')).toBeUndefined();
    expect(meetingWindow(home, '../etc')).toBeUndefined();
  });

  it('puts the logs in a throwaway home when there is one, and reads "1h"', () => {
    expect(logDir({ INLOOP_LOG_DIR: '/x' })).toBe('/x');
    expect(logDir({ INLOOP_HOME: '/h' })).toBe('/h/.inloop/logs');
    expect(logDir({})).toMatch(/Library\/Logs\/In the Loop$/);
    expect(parseSince('1h', T0)).toBe(T0 - 3_600_000);
    expect(parseSince('90s', T0)).toBe(T0 - 90_000);
    expect(parseSince('2026-11-01T18:00:00Z')).toBe(T0);
    expect(parseSince('soon')).toBeUndefined();
  });
});
