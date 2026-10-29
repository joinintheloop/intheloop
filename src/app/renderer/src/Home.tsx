import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CalendarEvent, InLoopApi, ProjectStatus, ProjectSummary } from '../../shared/ipc';

/**
 * Home: what's coming up and where each project stands. The next meeting is the hero, and when
 * Claude has finished early you can meet now instead of at the booked time. The week below is a
 * calendar you can read at a glance: meetings by time of day, and the stretches Claude spent
 * building between them.
 */

const api = (): InLoopApi => window.inloop;
const DAY = 86_400_000;
const HOUR_PX = 48;

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** "Today 10:00", "Tomorrow 10:00", "Fri 31, 14:30". */
export function shortWhen(iso: string): string {
  const d = new Date(iso);
  const days = Math.round((startOfDay(d).getTime() - startOfDay(new Date()).getTime()) / DAY);
  const t = time(iso);
  if (days === 0) return `Today ${t}`;
  if (days === 1) return `Tomorrow ${t}`;
  if (days === -1) return `Yesterday ${t}`;
  return `${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}, ${t}`;
}

function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

/** `d` moved by whole calendar days, keeping local midnight across daylight saving changes. */
function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

function startOfWeek(d: Date): Date {
  const x = startOfDay(d);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); // Monday
  return x;
}

/** A plain line about where a project stands, and its tone. */
export function statusLine(p: ProjectSummary): { text: string; tone: Tone } {
  switch (p.status) {
    case 'ready':
      return { text: 'Claude is ready', tone: 'ready' };
    case 'building':
      return p.progress?.total
        ? { text: `Building, ${p.progress.done} of ${p.progress.total} done`, tone: 'busy' }
        : { text: 'Building', tone: 'busy' };
    case 'planning':
      return { text: 'Planning the meeting', tone: 'busy' };
    case 'in-meeting':
      return { text: 'In a meeting', tone: 'busy' };
    case 'waiting':
      return { text: 'Waiting to build', tone: 'quiet' };
    case 'new':
      return { text: 'First meeting not held', tone: 'quiet' };
    default:
      return { text: p.nextMeeting ? 'Booked' : 'No meeting booked', tone: 'quiet' };
  }
}
type Tone = 'ready' | 'busy' | 'quiet';

/** The project the hero is about: ready first, then busy, then the soonest booking. */
export function focusProject(projects: ProjectSummary[]): ProjectSummary | undefined {
  const rank: Record<ProjectStatus, number> = {
    'in-meeting': 0,
    ready: 1,
    building: 2,
    planning: 2,
    waiting: 3,
    idle: 4,
    new: 5,
  };
  const soon = (p: ProjectSummary) => (p.nextMeeting ? Date.parse(p.nextMeeting) : Infinity);
  return [...projects].sort((a, b) => rank[a.status] - rank[b.status] || soon(a) - soon(b))[0];
}

export function Home({
  onStart,
  onTrace,
  onAudio,
  onAccount,
}: {
  onStart: (p: ProjectSummary) => void;
  onTrace: () => void;
  onAudio?: () => void;
  onAccount?: () => void;
}) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [needsTools, setNeedsTools] = useState(false);
  const [week, setWeek] = useState(() => startOfWeek(new Date()));
  const [events, setEvents] = useState<CalendarEvent[]>([]);

  const refresh = useCallback(() => {
    void api().listProjects().then(setProjects);
  }, []);
  useEffect(() => {
    refresh();
    // A build starting, progressing or finishing changes what the home screen shows.
    return api().onEvent((e) => {
      if (e.type === 'projects-changed' || (e.type === 'build' && e.status !== 'progress'))
        refresh();
    });
  }, [refresh]);
  useEffect(() => {
    const load = () =>
      void api()
        .calendar(week.toISOString(), 7)
        .then(setEvents)
        .catch(() => setEvents([]));
    load();
    return api().onEvent((e) => {
      if (e.type === 'projects-changed') load();
    });
  }, [week]);
  useEffect(() => {
    const check = () =>
      void api()
        .app?.checks()
        .then((c) => setNeedsTools(!c.git));
    check();
    // Re-check when they come back from Apple's installer.
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, []);

  const focus = projects && focusProject(projects);
  const upcoming = useMemo(
    () =>
      (projects ?? [])
        .filter((p) => p.nextMeeting)
        .sort((a, b) => Date.parse(a.nextMeeting!) - Date.parse(b.nextMeeting!)),
    [projects],
  );

  return (
    <div className="home">
      <aside className="home-side" aria-label="Upcoming and projects">
        <p className="home-brand">In the Loop</p>
        <section>
          <h2 className="side-h">Upcoming</h2>
          {upcoming.length === 0 && <p className="side-empty">No meetings booked.</p>}
          <ol className="upcoming">
            {upcoming.map((p) => {
              const s = statusLine(p);
              const d = new Date(p.nextMeeting!);
              return (
                <li key={p.name}>
                  <button type="button" className="up-item" onClick={() => onStart(p)}>
                    <span className="up-date">
                      <span>{d.toLocaleDateString(undefined, { weekday: 'short' })}</span>
                      <b>{d.getDate()}</b>
                    </span>
                    <span className="up-body">
                      <span className="up-title">{p.title}</span>
                      <span className={`up-status ${s.tone}`}>
                        {time(p.nextMeeting!)} · {s.text}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
        <section>
          <h2 className="side-h">Projects</h2>
          <ul className="proj-list">
            {projects?.map((p) => {
              const s = statusLine(p);
              return (
                <li key={p.name}>
                  <button type="button" className="proj-item" onClick={() => onStart(p)}>
                    <span className={`dot ${s.tone}`} aria-hidden="true" />
                    <span className="proj-name">{p.title}</span>
                    <span className="proj-state">{s.text}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <NewProject onCreated={onStart} />
        </section>
        <footer className="side-links">
          {onAccount && (
            <button type="button" className="link" onClick={onAccount}>
              Claude account
            </button>
          )}
          {onAudio && (
            <button type="button" className="link" onClick={onAudio}>
              Audio and voice
            </button>
          )}
          {projects && projects.length > 0 && (
            <button type="button" className="link" onClick={onTrace}>
              Trace <kbd>⌘⇧D</kbd>
            </button>
          )}
        </footer>
      </aside>

      <main className="home-main">
        {needsTools && (
          <div className="lobby-banner" role="alert">
            <p className="lobby-banner-copy">
              <strong>One more thing this Mac needs.</strong> In the Loop keeps a history of every
              project with git, which comes with Apple's free command line tools.
            </p>
            <button type="button" onClick={() => void api().app?.installTools()}>
              Install command line tools
            </button>
          </div>
        )}
        {projects && projects.length === 0 && <FirstRun onCreated={onStart} />}
        {focus && <NextUp project={focus} onJoin={() => onStart(focus)} />}
        {projects && projects.length > 0 && (
          <WeekCalendar
            week={week}
            events={events}
            projects={projects}
            onWeek={setWeek}
            onPick={(name) => {
              const p = projects.find((x) => x.name === name);
              if (p) onStart(p);
            }}
          />
        )}
        <p className="footnote">
          Claude builds on this Mac while In the Loop is open (closing the window is fine). You get
          a notification when your next meeting is ready.
        </p>
      </main>
    </div>
  );
}

// ── The next meeting ─────────────────────────────────────────────────────────────────────────

function NextUp({ project: p, onJoin }: { project: ProjectSummary; onJoin: () => void }) {
  const booked = p.nextMeeting ? shortWhen(p.nextMeeting) : '';
  const early = p.nextMeeting && Date.parse(p.nextMeeting) - Date.now() > 15 * 60_000;
  const busy = p.status === 'building' || p.status === 'planning';
  const ready = p.status === 'ready';
  const pct = p.progress?.total ? Math.round((p.progress.done / p.progress.total) * 100) : 0;

  const chip = ready
    ? early
      ? { text: 'Ready early', tone: 'ready' }
      : { text: 'Ready', tone: 'ready' }
    : busy
      ? { text: p.status === 'planning' ? 'Planning' : 'Building', tone: 'busy' }
      : p.status === 'new'
        ? { text: 'New project', tone: 'quiet' }
        : { text: booked ? 'Booked' : 'Not booked', tone: 'quiet' };

  const heading = ready
    ? 'Your next meeting is ready'
    : busy
      ? p.status === 'planning'
        ? 'Claude is planning your next meeting'
        : 'Claude is working through the plan'
      : p.status === 'new'
        ? 'Your first meeting'
        : p.status === 'waiting'
          ? 'Waiting to build'
          : 'Nothing new yet';

  const story = ready
    ? (p.prepared?.story ??
      `${p.changes} change${p.changes === 1 ? '' : 's'} to show${p.openQuestions ? `, ${p.openQuestions} question${p.openQuestions === 1 ? '' : 's'} for you` : ''}.`)
    : busy
      ? p.progress?.current
        ? `Working on: ${p.progress.current}`
        : 'Writing the plan for your next meeting: what to show you, and what to ask.'
      : p.status === 'new'
        ? 'Claude asks what you want to build, who it’s for and what done looks like, then starts.'
        : p.status === 'waiting'
          ? `${p.openTasks} task${p.openTasks === 1 ? '' : 's'} planned. Claude builds while In the Loop is open.`
          : 'Everything planned is done. Meet to decide what’s next.';

  return (
    <section className="nextup" aria-label="Your next meeting">
      <div className="nextup-head">
        <span className={`chip ${chip.tone}`}>
          <i aria-hidden="true" />
          {chip.text}
        </span>
        <span className="nextup-when">
          {p.title}
          {booked && ` · ${booked}`}
        </span>
      </div>
      <h1>{heading}</h1>
      <p className="nextup-story">{story}</p>
      {busy && p.progress?.total ? (
        <div className="nextup-progress">
          <div
            className="progress"
            role="img"
            aria-label={`${p.progress.done} of ${p.progress.total} tasks done`}
          >
            <b style={{ width: `${pct}%` }} />
          </div>
          <span>
            {p.progress.done} of {p.progress.total} done
          </span>
        </div>
      ) : null}
      {ready && p.prepared && p.prepared.sections.length > 0 && (
        <ol className="nextup-sections" aria-label="What the meeting covers">
          {p.prepared.sections.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      )}
      <div className="nextup-actions">
        {busy ? (
          <>
            <button type="button" className="join" disabled>
              Join early when ready
            </button>
            <button type="button" className="quiet" onClick={onJoin}>
              Join anyway
            </button>
            <span className="nextup-note">
              Joining now pauses the build. It picks up afterwards.
            </span>
          </>
        ) : (
          <button type="button" className="join" onClick={onJoin}>
            {ready && early
              ? 'Join early'
              : p.status === 'new'
                ? 'Start first meeting'
                : 'Join now'}
          </button>
        )}
        {p.nextMeetingId && !busy && (
          <button
            type="button"
            className="quiet"
            onClick={() => void api().addToCalendar(p.name, p.nextMeetingId!, 'ics')}
          >
            Add to calendar
          </button>
        )}
      </div>
    </section>
  );
}

// ── The week ─────────────────────────────────────────────────────────────────────────────────

function WeekCalendar({
  week,
  events,
  projects,
  onWeek,
  onPick,
}: {
  week: Date;
  events: CalendarEvent[];
  projects: ProjectSummary[];
  onWeek: (d: Date) => void;
  onPick: (project: string) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  // Working hours by default, stretched to fit whatever is on the calendar.
  let from = 8;
  let to = 20;
  for (const e of events) {
    const s = new Date(e.start);
    const end = new Date(e.end);
    if (startOfDay(s).getTime() === startOfDay(end).getTime()) {
      from = Math.min(from, s.getHours());
      to = Math.max(to, end.getHours() + (end.getMinutes() ? 1 : 0));
    }
  }
  const hours = Array.from({ length: to - from }, (_, i) => from + i);
  const byName = new Map(projects.map((p) => [p.name, p]));
  const top = (d: Date) => ((d.getHours() - from) * 60 + d.getMinutes()) * (HOUR_PX / 60);
  const today = startOfDay(new Date(now)).getTime();
  const label = `${days[0]!.toLocaleDateString(undefined, { month: 'long', day: 'numeric' })} – ${days[6]!.toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}`;

  return (
    <section className="week" aria-label="This week">
      <header className="week-head">
        <h2>{label}</h2>
        <div className="week-nav">
          <button
            type="button"
            className="quiet"
            aria-label="Previous week"
            onClick={() => onWeek(addDays(week, -7))}
          >
            ‹
          </button>
          <button type="button" className="quiet" onClick={() => onWeek(startOfWeek(new Date()))}>
            Today
          </button>
          <button
            type="button"
            className="quiet"
            aria-label="Next week"
            onClick={() => onWeek(addDays(week, 7))}
          >
            ›
          </button>
        </div>
        <ul className="week-legend">
          <li>
            <i className="lg-ready" />
            Claude is ready
          </li>
          <li>
            <i className="lg-booked" />
            Booked
          </li>
          <li>
            <i className="lg-build" />
            Claude building
          </li>
        </ul>
      </header>
      <div className="week-grid" style={{ ['--rows' as string]: hours.length }}>
        <div className="week-corner" />
        {days.map((d) => (
          <div key={d.getTime()} className={`week-day${d.getTime() === today ? ' today' : ''}`}>
            <span>{d.toLocaleDateString(undefined, { weekday: 'short' })}</span>
            <b>{d.getDate()}</b>
          </div>
        ))}
        <div className="week-hours">
          {hours.map((h) => (
            <span key={h} style={{ height: HOUR_PX }}>
              {new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' })}
            </span>
          ))}
        </div>
        {days.map((d) => {
          const dayStart = d.getTime();
          const dayEnd = addDays(d, 1).getTime();
          const mine = events.filter((e) => {
            const s = Date.parse(e.start);
            return s >= dayStart && s < dayEnd;
          });
          return (
            <div key={dayStart} className="week-col" style={{ height: hours.length * HOUR_PX }}>
              {hours.map((h) => (
                <span key={h} className="week-line" style={{ top: (h - from) * HOUR_PX }} />
              ))}
              {mine.map((e) => {
                const s = new Date(e.start);
                const end = new Date(Math.min(Date.parse(e.end), dayEnd - 1));
                const y = Math.max(0, top(s));
                const h = Math.max(e.kind === 'build' ? 6 : 38, top(end) - top(s));
                const p = byName.get(e.project);
                const isNext = e.kind === 'meeting' && p?.nextMeetingId === e.meetingId;
                const ready = isNext && p?.status === 'ready';
                const building = isNext && (p?.status === 'building' || p?.status === 'planning');
                if (e.kind === 'build')
                  return (
                    <span
                      key={`${e.project}-${e.start}`}
                      className="ev build"
                      style={{ top: y, height: h }}
                      title={`Claude built ${e.title}, ${time(e.start)}–${time(e.end)}`}
                    />
                  );
                return (
                  <button
                    key={`${e.project}-${e.start}`}
                    type="button"
                    className={`ev ${e.kind}${ready ? ' ready' : ''}`}
                    style={{ top: y, height: h }}
                    onClick={() => onPick(e.project)}
                    disabled={e.kind === 'held'}
                  >
                    <b>{e.title}</b>
                    <span>
                      {time(e.start)}
                      {ready ? ' · Claude is ready' : building ? ' · building' : ''}
                    </span>
                  </button>
                );
              })}
              {dayStart === today && (
                <span className="now-line" style={{ top: top(new Date(now)) }} aria-hidden="true" />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ── New projects ─────────────────────────────────────────────────────────────────────────────

function useCreate(onCreated: (p: ProjectSummary) => void) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const create = async () => {
    setError('');
    try {
      const p = await api().createProject(
        name
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, ''),
      );
      onCreated(p);
    } catch (e) {
      setError(
        (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''),
      );
    }
  };
  return { name, setName, error, create };
}

function NewProject({ onCreated }: { onCreated: (p: ProjectSummary) => void }) {
  const [open, setOpen] = useState(false);
  const { name, setName, error, create } = useCreate(onCreated);
  if (!open)
    return (
      <button type="button" className="link new-link" onClick={() => setOpen(true)}>
        New project
      </button>
    );
  return (
    <form
      className="new-mini"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) void create();
      }}
    >
      <input
        // biome-ignore lint/a11y/noAutofocus: the person just asked for this field
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="bakery-site"
        aria-label="New project name"
      />
      <button type="submit" disabled={!name.trim()}>
        Start
      </button>
      {error && <p className="error small">{error}</p>}
    </form>
  );
}

function FirstRun({ onCreated }: { onCreated: (p: ProjectSummary) => void }) {
  const { name, setName, error, create } = useCreate(onCreated);
  return (
    <section className="nextup first">
      <h1>What should we build first?</h1>
      <p className="nextup-story">
        Name a project and your first meeting starts right away. Claude asks what you want, who it’s
        for and what done looks like, then builds before you meet again.
      </p>
      <form
        className="new-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void create();
        }}
      >
        <input
          id="new-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="bakery-site"
          aria-label="Project name"
        />
        <button type="submit" className="join" disabled={!name.trim()}>
          Start first meeting
        </button>
      </form>
      {error && <p className="error">{error}</p>}
    </section>
  );
}
