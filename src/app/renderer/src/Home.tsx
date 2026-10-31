import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  CalendarEvent,
  InLoopApi,
  ProjectStatus,
  ProjectSummary,
  Starter,
} from '../../shared/ipc';
import { startOfDay, startOfWeek } from './calendar-layout';
import { LoadError, Pending, Skeleton, useLoad, Waiting } from './Loading';
import { WeekCalendar } from './WeekCalendar';

/**
 * Home: what's coming up and where each project stands. The next meeting is the hero, and when
 * Claude has finished early you can meet now instead of at the booked time. The week below is a
 * calendar you can read at a glance: meetings by time of day, and the stretches Claude spent
 * building between them.
 */

const api = (): InLoopApi => window.inloop;
const DAY = 86_400_000;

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

/** Projects in sidebar order: each top-level project followed by its sub-projects. */
function nested(projects: ProjectSummary[]): ProjectSummary[] {
  const byName = new Map(projects.map((p) => [p.name, p]));
  // Top level: no parent, a missing parent, or a parent that is itself a sub-project (hand
  // edits can make cycles; nothing may vanish from the list).
  const isTop = (p: ProjectSummary) => {
    const parent = p.parent ? byName.get(p.parent) : undefined;
    return !parent || parent === p || Boolean(parent.parent);
  };
  const tops = projects.filter(isTop);
  return tops.flatMap((t) => [t, ...projects.filter((p) => !isTop(p) && p.parent === t.name)]);
}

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
  onWork,
}: {
  onStart: (p: ProjectSummary) => void;
  onTrace: () => void;
  onAudio?: () => void;
  onAccount?: () => void;
  onWork?: (p: ProjectSummary) => void;
}) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [needsTools, setNeedsTools] = useState(false);
  const [week, setWeek] = useState(() => startOfWeek(new Date()));
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [sheet, setSheet] = useState<'start' | 'brain' | 'tools' | null>(null);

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
        <p className="home-brand" data-drag-region>
          In the Loop
        </p>
        <section>
          <h2 className="side-h">Upcoming</h2>
          {projects && upcoming.length === 0 && <p className="side-empty">No meetings booked.</p>}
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
            {nested(projects ?? []).map((p) => {
              const s = statusLine(p);
              return (
                <li key={p.name} className={p.parent ? 'sub' : undefined}>
                  <button type="button" className="proj-item" onClick={() => onStart(p)}>
                    <span className={`dot ${s.tone}`} aria-hidden="true" />
                    <span className="proj-name">{p.title}</span>
                    <span className="proj-state">{s.text}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <button type="button" className="link new-link" onClick={() => setSheet('start')}>
            Start something new
          </button>
        </section>
        <footer className="side-links">
          <button type="button" className="link" onClick={() => setSheet('brain')}>
            About me
          </button>
          {onAccount && (
            <button type="button" className="link" onClick={onAccount}>
              Claude account
            </button>
          )}
          <button type="button" className="link" onClick={() => setSheet('tools')}>
            Connected tools
          </button>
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
        {projects === null && (
          <Waiting message="Your projects didn't load." onRetry={refresh}>
            <Skeleton lines={3} className="home-skel" label="Loading your projects" />
            <Skeleton lines={1} className="home-skel home-skel-week" label="Loading your week" />
          </Waiting>
        )}
        {projects && projects.length === 0 && <FirstRun projects={[]} onCreated={onStart} />}
        {focus && (
          <NextUp
            project={focus}
            onJoin={() => onStart(focus)}
            {...(onWork && focus.workCount > 0 && { onWork: () => onWork(focus) })}
          />
        )}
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
      {sheet === 'start' && (
        <Sheet title="Start something new" onClose={() => setSheet(null)}>
          <StartProject
            projects={projects ?? []}
            onCreated={onStart}
            onCancel={() => setSheet(null)}
          />
        </Sheet>
      )}
      {sheet === 'brain' && (
        <Sheet title="About me" onClose={() => setSheet(null)}>
          <AboutMe onClose={() => setSheet(null)} />
        </Sheet>
      )}
      {sheet === 'tools' && (
        <Sheet title="Connected tools" onClose={() => setSheet(null)}>
          <ConnectedTools onClose={() => setSheet(null)} />
        </Sheet>
      )}
    </div>
  );
}

// ── The next meeting ─────────────────────────────────────────────────────────────────────────

function NextUp({
  project: p,
  onJoin,
  onWork,
}: {
  project: ProjectSummary;
  onJoin: () => void;
  onWork?: () => void;
}) {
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
        {onWork && (
          <button type="button" className="quiet" onClick={onWork}>
            See the work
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

// ── Starting something ───────────────────────────────────────────────────────────────────────

const slug = (t: string) =>
  t
    .trim()
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 63);

/**
 * Pick what you're starting (a website, an event, a business, a hobby, a goal), name it, and
 * optionally make it part of another project so it shares that project's brain.
 */
function StartProject({
  projects,
  onCreated,
  onCancel,
}: {
  projects: ProjectSummary[];
  onCreated: (p: ProjectSummary) => void;
  onCancel?: () => void;
}) {
  const [starters, setStarters] = useState<Starter[]>([]);
  const [loop, setLoop] = useState('website');
  const [title, setTitle] = useState('');
  const [parent, setParent] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    void api()
      .starters()
      .then(setStarters)
      .catch(() => setStarters([]));
  }, []);
  const parents = projects.filter((p) => !p.parent);
  const chosen = starters.find((x) => x.id === loop);
  const create = async () => {
    setError('');
    try {
      onCreated(await api().createProject(slug(title), { loop, ...(parent && { parent }) }));
    } catch (e) {
      setError(
        (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''),
      );
    }
  };
  return (
    <form
      className="start"
      onSubmit={(e) => {
        e.preventDefault();
        if (slug(title)) void create();
      }}
    >
      <fieldset className="starters">
        <legend className="sr-only">What are you starting?</legend>
        {starters.map((x) => (
          <label key={x.id} className={`starter${x.id === loop ? ' on' : ''}`}>
            <input
              type="radio"
              name="loop"
              value={x.id}
              checked={x.id === loop}
              onChange={() => setLoop(x.id)}
              className="sr-only"
            />
            <span className="starter-label">{x.label}</span>
            <span className="starter-blurb">{x.blurb}</span>
            {(x.author || x.source === 'personal') && (
              <span className="starter-by">
                {x.author ? `by ${x.author}` : 'yours'}
                {x.author && x.source === 'personal' ? ' · yours' : ''}
              </span>
            )}
          </label>
        ))}
      </fieldset>
      {chosen && (
        <p className="start-defaults">
          Suggested: {chosen.lengthMinutes}-minute meetings, {chosen.frequency}. You can change this
          in any meeting.
        </p>
      )}
      <div className="start-row">
        <input
          id="new-name"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={
            loop === 'event' ? 'Mia’s 40th' : loop === 'business' ? 'Dog walking' : 'Bakery site'
          }
          aria-label="Name"
        />
        {parents.length > 0 && (
          <select
            value={parent}
            onChange={(e) => setParent(e.target.value)}
            aria-label="Part of another project"
          >
            <option value="">On its own</option>
            {parents.map((p) => (
              <option key={p.name} value={p.name}>
                Part of {p.title}
              </option>
            ))}
          </select>
        )}
        <button type="submit" className="join" disabled={!slug(title)}>
          Start first meeting
        </button>
        {onCancel && (
          <button type="button" className="quiet" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

function FirstRun({
  projects,
  onCreated,
}: {
  projects: ProjectSummary[];
  onCreated: (p: ProjectSummary) => void;
}) {
  return (
    <section className="nextup first">
      <h1>What should we start?</h1>
      <p className="nextup-story">
        Pick one and your first meeting starts right away. Claude asks a few questions, then gets to
        work before you meet again.
      </p>
      <StartProject projects={projects} onCreated={onCreated} />
    </section>
  );
}

/** A sheet over home, for starting something or editing the brain. */
function Sheet({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    // Clicking the dimmed backdrop closes the sheet; Escape does too, for keyboards.
    // biome-ignore lint/a11y/noStaticElementInteractions: the backdrop is a mouse convenience
    <div className="sheet-back" role="presentation" onClick={onClose}>
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
      >
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

/**
 * The connectors the person has in Claude (ADR-022). In the Loop adds none of its own: what's
 * connected in Claude is what it can use, through their Claude Code.
 */
function ConnectedTools({ onClose }: { onClose: () => void }) {
  // Asking Claude Code starts a session and waits for claude.ai's connectors to settle (up to
  // 15s in core), so it gets longer than most waits. Try again asks for a fresh answer.
  const tools = useLoad((attempt) => api().connectors(attempt > 0), 'tools', {
    timeoutMs: 30_000,
    timeoutMessage:
      "Claude Code didn't answer in 30 seconds. Check it's installed and signed in, then try again.",
  });
  return (
    <div className="tools-sheet">
      <p className="start-defaults">
        In the Loop uses the tools you've connected in Claude, through your Claude Code. Right now
        that's copying documents, sheets and decks to Google. Add or remove tools at claude.ai, in
        Settings → Connectors.
      </p>
      <div className="tools-body">
        {tools.status === 'loading' && (
          <Skeleton rows={4} className="tools-skel" label="Asking Claude Code for your tools" />
        )}
        {tools.status === 'error' && <LoadError message={tools.error} onRetry={tools.retry} />}
        {tools.status === 'ready' &&
          (tools.data.length ? (
            <ul className="tools-list">
              {tools.data.map((c) => (
                <li key={c.name}>
                  <span className="tools-name">{c.label}</span>
                  <span className={`tools-state ${c.status === 'connected' ? 'ok' : ''}`}>
                    {c.status === 'connected'
                      ? 'Connected'
                      : c.status === 'needs-auth'
                        ? 'Needs sign-in in Claude'
                        : c.status}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="start-defaults">
              No tools found. Connect some at claude.ai, and check Claude Code is signed in to the
              same Claude account.
            </p>
          ))}
      </div>
      <div className="start-row">
        {tools.status === 'loading' && <Pending label="Asking Claude Code" />}
        {tools.status === 'ready' && (
          <button type="button" className="quiet" onClick={tools.retry}>
            Check again
          </button>
        )}
        <button type="button" className="quiet" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}

/** About me: what Claude should know in every project. Plain text, saved to ~/InTheLoop/brain. */
function AboutMe({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    void api()
      .getAboutMe()
      .then(setText)
      .catch(() => setText(''));
  }, []);
  return (
    <div className="about-me">
      <p className="start-defaults">
        Claude reads this before every meeting and every build, in all your projects. Things it
        learns along the way are kept too, in <code>~/InTheLoop/brain/</code>.
      </p>
      <textarea
        value={text ?? ''}
        onChange={(e) => {
          setText(e.target.value);
          setSaved(false);
        }}
        rows={14}
        maxLength={20_000}
        aria-label="About me"
        disabled={text === null}
      />
      <div className="start-row">
        <button
          type="button"
          className="join"
          disabled={text === null}
          onClick={() =>
            void api()
              .setAboutMe(text ?? '')
              .then(() => {
                setSaved(true);
                setError('');
              })
              .catch((e: Error) =>
                setError(
                  e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''),
                ),
              )
          }
        >
          {saved ? 'Saved' : 'Save'}
        </button>
        <button type="button" className="quiet" onClick={onClose}>
          Close
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
