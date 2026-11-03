import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { CalendarEvent, ProjectSummary } from '../app/shared/ipc.js';
import { colorOf } from '../core/appearance.js';
import { loadPrepared } from '../core/meeting/prepare.js';
import { commitLog, type LoggedCommit } from '../core/project/git.js';
import type { Item } from '../core/project/items.js';
import type { Meeting, ProjectStore } from '../core/project/store.js';
import { initialOf, type SharedLoopView, type SharedPerson } from '../core/sharing/shared.js';
import type { LoopVisual, VisualView } from '../core/visual/shared.js';
import { listWork } from '../core/work/list.js';
import type {
  CalendarEntry,
  HomeSnapshot,
  InboxItem,
  LoopSnapshot,
  LoopSummary,
  MeetingRecord,
  PhonePerson,
  PhoneShared,
  PhoneVisual,
  PhoneVisualView,
  WorkPiece,
} from './protocol.js';

/**
 * What the phone's Today and Loop screens show, built from a project's own files (ADR-040).
 * Plain functions over a `ProjectStore` and what the service already reports, so they're tested
 * on a scratch project without a running service. Every string and list is clipped to the
 * protocol's limits here, so a long goal or a busy loop never makes a snapshot the phone can't
 * read.
 */

const clip = (s: string | undefined, max: number) => (s ?? '').slice(0, max);
/** Feedback notes on Today, per loop: enough to see whether the last few landed. */
const FEEDBACK_PER_LOOP = 5;
/** Commits read for a loop's minutes. */
const COMMITS = 300;

export interface HomeInputs {
  mac: string;
  now: Date;
  loops: ProjectSummary[];
  calendar: CalendarEvent[];
  /** The project's files, by name; a project that can't be opened is skipped. */
  open: (name: string) => ProjectStore;
  live?: { project: string; startedAt: string; channel?: string };
}

export async function homeSnapshot(inp: HomeInputs): Promise<HomeSnapshot> {
  const inbox: InboxItem[] = [];
  for (const loop of inp.loops) {
    let store: ProjectStore;
    try {
      store = inp.open(loop.name);
    } catch {
      continue;
    }
    inbox.push(...openQuestions(store, loop.name), ...(await queuedDecisions(store, loop.name)));
    inbox.push(...recentFeedback(store, loop.name));
  }
  const live = inp.live && inp.loops.find((l) => l.name === inp.live?.project);
  return {
    mac: { name: clip(inp.mac, 80), awake: true, at: inp.now.toISOString() },
    loops: inp.loops.slice(0, 200).map(loopSummary),
    calendar: inp.calendar.slice(0, 500).map(calendarEntry),
    // What needs the person first: questions, then decisions, then notes they sent.
    inbox: inbox.slice(0, 100),
    ...(inp.live && {
      live: {
        project: inp.live.project,
        title: clip(live?.title || inp.live.project, 200),
        startedAt: inp.live.startedAt,
        // Where it runs now ("phone", or "mac" after Take over), so the phone's Leave and voice
        // follow it (Codex review).
        ...((inp.live.channel === 'phone' || inp.live.channel === 'mac') && {
          channel: inp.live.channel,
        }),
      },
    }),
  };
}

export async function loopSnapshot(
  store: ProjectStore,
  summary: ProjectSummary,
): Promise<LoopSnapshot> {
  return {
    loop: loopSummary(summary),
    work: listWork(join(store.dir, 'site')).slice(0, 60).map(workPiece),
    meetings: await meetingRecords(store),
    questions: [
      ...openQuestions(store, summary.name),
      ...(await queuedDecisions(store, summary.name)),
    ].slice(0, 50),
  };
}

// ── pieces ──────────────────────────────────────────────────────────────────────────────

export function loopSummary(s: ProjectSummary): LoopSummary {
  const { visual, shared, ...rest } = s;
  return {
    ...rest,
    ...(visual && { visual: phoneVisual(visual) }),
    ...(shared && { shared: phoneShared(shared) }),
    name: clip(s.name, 80),
    title: clip(s.title, 200),
    goal: clip(s.goal, 2000),
    status: clip(s.status, 20),
    ...(s.progress && {
      progress: {
        done: s.progress.done,
        total: s.progress.total,
        ...(s.progress.current && { current: clip(s.progress.current, 200) }),
      },
    }),
    ...(s.prepared && {
      prepared: {
        ...(s.prepared.story && { story: clip(s.prepared.story, 2000) }),
        segments: s.prepared.segments,
        sections: s.prepared.sections.slice(0, 30).map((x) => clip(x, 120)),
      },
    }),
  };
}

/** A loop's picture for the phone (ADR-080): no SVG, and a JPEG only when it's small. */
export function phoneVisual(v: LoopVisual): PhoneVisual {
  return {
    version: clip(v.version, 40),
    color: /^#[0-9a-f]{6}$/i.test(v.color) ? v.color : '#2f6f62',
    kind: v.kind,
    source: v.source,
    locked: v.locked,
    ...(v.drawing && { drawing: true }),
    ...(v.jpeg && v.jpeg.length <= 32_000 && { jpeg: v.jpeg }),
    ...(v.idea && { idea: clip(v.idea, 200) }),
    ...(v.emoji && { emoji: v.emoji.slice(0, 16) }),
  };
}

/** The picture sheet for the phone. Through Connect, ideas past what a receipt holds go bare. */
export function phoneVisualView(v: VisualView, budget = Number.POSITIVE_INFINITY): PhoneVisualView {
  let left = budget - (v.current.jpeg?.length ?? 0);
  return {
    project: v.project,
    current: phoneVisual(v.current),
    variants: v.variants.slice(0, 4).map((x) => {
      const fits = !!x.jpeg && x.jpeg.length <= 32_000 && x.jpeg.length <= left;
      if (fits) left -= x.jpeg!.length;
      return { id: x.id, idea: clip(x.idea, 200), ...(fits && { jpeg: x.jpeg }), chosen: x.chosen };
    }),
    colors: v.colors.slice(0, 12),
    colorId: v.colorId,
    ...(v.problem && { problem: clip(v.problem, 300) }),
    ...(v.asked && { asked: clip(v.asked, 300) }),
  };
}

function calendarEntry(e: CalendarEvent): CalendarEntry {
  return {
    project: e.project,
    title: clip(e.title, 200),
    kind: e.kind,
    start: e.start,
    end: e.end,
    ...(e.meetingId && { meetingId: e.meetingId }),
  };
}

function workPiece(w: ReturnType<typeof listWork>[number]): WorkPiece {
  return {
    path: clip(w.path, 300),
    kind: clip(w.kind, 20),
    title: clip(w.title, 200),
    ...(w.count !== undefined && { count: w.count }),
    updatedAt: w.updatedAt,
  };
}

/** Questions Claude queued that nobody has answered yet. */
export function openQuestions(store: ProjectStore, project: string): InboxItem[] {
  return store
    .questions()
    .filter((q) => q.status === 'todo')
    .map((q) => ({ kind: 'question', project, id: q.id, text: clip(q.text, 2000), state: 'open' }));
}

/** The decisions the next meeting's plan will put on stage (only from a current plan). */
export async function queuedDecisions(store: ProjectStore, project: string): Promise<InboxItem[]> {
  const prepared = await loadPrepared(store).catch(() => undefined);
  if (!prepared) return [];
  return prepared.script.segments.flatMap((s) =>
    s.stage.kind === 'decision'
      ? [
          {
            kind: 'decision' as const,
            project,
            id: clip(s.id, 80) || 'decision',
            text: clip(s.stage.question, 2000),
            state: 'open' as const,
          },
        ]
      : [],
  );
}

const FEEDBACK_STATE: Record<Item['status'], InboxItem['state']> = {
  todo: 'queued',
  doing: 'queued',
  blocked: 'queued',
  done: 'done',
  dropped: 'dropped',
};

/** The last few notes left between meetings (the window's or the phone's), and whether they landed. */
export function recentFeedback(store: ProjectStore, project: string): InboxItem[] {
  return store
    .feedback()
    .filter((f) => f.attrs.mtg === 'between-meetings')
    .slice(-FEEDBACK_PER_LOOP)
    .reverse()
    .map((f) => ({
      kind: 'feedback',
      project,
      id: f.id,
      text: clip(f.text, 2000),
      state: FEEDBACK_STATE[f.status],
    }));
}

/**
 * Held meetings as minutes, newest first: what was decided (decisions.md, by meeting id), what
 * Claude built after it (builder commits between its end and the next meeting), and the last
 * lines of its transcript.
 */
export async function meetingRecords(store: ProjectStore): Promise<MeetingRecord[]> {
  const held = store
    .meetings()
    .filter((m) => m.status === 'held' && m.ended_at)
    .sort((a, b) => Date.parse(a.ended_at!) - Date.parse(b.ended_at!));
  if (!held.length) return [];
  const decisions = store.decisions();
  const commits = await commitLog(store.dir, COMMITS);
  return held
    .map((m, i) => {
      const ended = Date.parse(m.ended_at!);
      const next = held[i + 1]?.started_at;
      const until = next ? Date.parse(next) : Number.POSITIVE_INFINITY;
      const started = m.started_at ? Date.parse(m.started_at) : Number.NaN;
      return {
        id: m.id,
        endedAt: m.ended_at!,
        ...(Number.isFinite(started) &&
          ended >= started && { minutes: Math.round((ended - started) / 60_000) }),
        decisions: decisions
          .filter((d) => d.attrs.mtg === m.id)
          .slice(0, 30)
          .map((d) => clip(d.text, 500)),
        built: builtBetween(commits, ended, until),
        excerpt: excerpt(store, m),
      };
    })
    .reverse()
    .slice(0, 30);
}

/** Builder commits (not meetings' own, not notes) made in [from, until), oldest first. */
function builtBetween(commits: LoggedCommit[], from: number, until: number): string[] {
  return commits
    .filter((c) => c.run && !c.meeting && c.at >= from - 1000 && c.at < until)
    .reverse()
    .slice(0, 50)
    .map((c) => clip(c.subject, 300));
}

const TRANSCRIPT = /^transcripts\/[\w.-]+\.md$/;

/** The last lines of a meeting's transcript, who said each. Nothing if the file is gone. */
export function excerpt(store: ProjectStore, m: Meeting, lines = 12): MeetingRecord['excerpt'] {
  // sessions.json can be hand-edited: only a transcript inside the project's transcripts/.
  if (!m.transcript || !TRANSCRIPT.test(m.transcript)) return [];
  if (!existsSync(store.path(m.transcript))) return [];
  const out: MeetingRecord['excerpt'] = [];
  for (const line of store.read(m.transcript).split('\n')) {
    // A live meeting writes "Host: …" and "[L3] You: …"; an imported transcript "[L3] Name: …".
    const m = line.match(/^(?:\[L\d+\]\s*)?([^:\n]{1,40}):\s*(.+)$/);
    if (!m) continue;
    const who = /^(host|claude|assistant)$/i.test(m[1]!.trim()) ? 'claude' : 'you';
    out.push({ who, text: clip(m[2], 1000) });
  }
  return out.slice(-lines);
}

/** A person in a shared loop as the phone draws them: a name, a colour and an initial. */
export function phonePerson(p: SharedPerson): PhonePerson {
  return {
    id: clip(p.id, 80),
    name: clip(p.name, 80),
    color: colorOf(p.appearance.color).hex,
    initial: initialOf(p),
    ...(p.you && { you: true }),
  };
}

/** A shared loop (ADR-091), sized for the phone. */
export function phoneShared(v: SharedLoopView): PhoneShared {
  const e = v.elsewhere;
  return {
    repo: clip(v.repo, 200),
    members: v.members.slice(0, 12).map(phonePerson),
    ...(v.meeting && {
      meeting: { person: phonePerson(v.meeting.person), since: v.meeting.since },
    }),
    ...(v.building && {
      building: {
        person: phonePerson(v.building.person),
        mac: clip(v.building.mac, 80),
        since: v.building.since,
        ...(v.building.quiet && { quiet: true }),
      },
    }),
    ...(v.queued && { queued: true }),
    ...(e && {
      elsewhere: {
        id: clip(e.id, 80),
        person: phonePerson(e.person),
        mac: clip(e.mac, 80),
        finished: e.finished,
        headline: clip(e.headline, 200),
        summary: clip(e.summary, 300),
        built: e.built.slice(0, 8).map((x) => clip(x, 200)),
        decisions: e.decisions.slice(0, 6).map((x) => clip(x, 300)),
        work: e.work.slice(0, 20).map((x) => clip(x, 300)),
        ...(e.meetingAt && { meetingAt: e.meetingAt }),
        at: e.at,
      },
    }),
    sync: { state: v.sync.state, ...(v.sync.note && { note: clip(v.sync.note, 300) }) },
  };
}
