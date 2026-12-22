import { useEffect, useState } from 'react';
import type {
  CalendarEvent,
  CharterView,
  InLoopApi,
  LoopDetail,
  MoodboardView,
  MoodPin,
  ProjectSummary,
  SharedFolderView,
  WorkItem,
} from '../../shared/ipc';
import { formatDay, formatTime, formatWhen } from '../../shared/when';
import { useBeta } from './beta';
import { OpenO } from './brand';
import { Glyph } from './glyphs';
import { ChevronIcon } from './icons';
import { cleanError } from './Loading';
import { minutesLine, moodIdeas, planGlance, upcoming } from './landing-logic';
import { usePicture } from './Moodboard';
import { ElsewhereCardView, ShareButton, ShareSheet } from './Sharing';
import { sharedShow, workPaths } from './sharing-logic';
import { ClaudeTip, useTip } from './Tips';
import { KIND_LABEL } from './Work';

/**
 * A loop's page (ADR-087), in Home's main pane when you pick the loop in the sidebar. The hero
 * (the same field card Home leads with) carries the next meeting and Join; under it, the loop as
 * cards: its work, its meetings (coming up, and the minutes of the last ones), the plan, the
 * charter and the moodboard, each opening the place it lives. The iPhone's loop page (ADR-067
 * phase C) shows the same things as one scrolling column.
 */

const api = (): InLoopApi => window.inloop;

/** Loads one thing for the page; `undefined` while it comes, `null` when it can't. */
function useOne<T>(
  load: (() => Promise<T>) | undefined,
  key: string,
  again = 0,
): T | null | undefined {
  const [v, setV] = useState<T | null | undefined>(load ? undefined : null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` and `again` are the triggers
  useEffect(() => {
    if (!load) {
      setV(null);
      return;
    }
    let alive = true;
    setV((was) => (was === null ? undefined : was));
    load().then(
      (x) => alive && setV(x),
      () => alive && setV(null),
    );
    return () => {
      alive = false;
    };
  }, [key, again]);
  return v;
}

export function LoopLanding({
  project: p,
  hero,
  onBack,
  onWork,
  onCharter,
  onMoodboard,
  onCatchUp,
  onPicture,
  menu,
  onChangeTime,
  onCancelMeeting,
  covered = false,
}: {
  project: ProjectSummary;
  /** The field card on top: Home's hero for this loop. */
  hero: React.ReactNode;
  onBack: () => void;
  /** Opens the Work view, on one piece if given. */
  onWork?: ((path?: string) => void) | undefined;
  onCharter?: (() => void) | undefined;
  onMoodboard?: (() => void) | undefined;
  /** Starts the catch-up on work done on another Mac (ADR-091): its pre-join screen. */
  onCatchUp?: (() => void) | undefined;
  /** Opens the loop's picture sheet (ADR-080); the hero's picture does too. */
  onPicture?: (() => void) | undefined;
  /** The loop's own menu, at the end of the bar (ADR-145). */
  menu?: React.ReactNode;
  /** Moves the next meeting, or cancels it (ADR-145). */
  onChangeTime?: (() => void) | undefined;
  onCancelMeeting?: (() => void) | undefined;
  /** A sheet is over the page, so its tip waits. */
  covered?: boolean;
}) {
  // A build finishing or a meeting ending changes what the page shows: read it all again.
  const [again, setAgain] = useState(0);
  useEffect(
    () =>
      api().onEvent((e) => {
        if (
          e.type === 'projects-changed' ||
          e.type === 'moodboard-changed' ||
          (e.type === 'shared' && e.project === p.name) ||
          (e.type === 'build' && e.status !== 'progress')
        )
          setAgain((n) => n + 1);
      }),
    [p.name],
  );
  const name = p.name;
  // Shared loops (ADR-091), a beta: nothing about sharing shows while it's off.
  const beta = useBeta().sharedLoops;
  const shared = sharedShow(p, beta);
  const [sharing, setSharing] = useState(false);
  const elsewhere = shared.kind === 'live' ? shared.elsewhere : undefined;
  const a = api();
  const work = useOne(() => a.workList(name), name, again);
  const detail = useOne(a.loopDetail && (() => a.loopDetail!(name)), name, again);
  const charter = useOne(a.charter && (() => a.charter!(name)), name, again);
  const board = useOne(a.moodboard && (() => a.moodboard!(name)), name, again);
  // The page's one tip (ADR-092): sharing (the beta, once turned on), the picture, the moodboard.
  const tip = useTip(covered || sharing ? null : 'loop', {
    canShare: Boolean(beta && api().sharing && shared.kind === 'none'),
    picture: Boolean(onPicture),
    loopBoard: Boolean(board !== null && onMoodboard),
  });
  const tipShow =
    tip?.def.id === 'loop-share'
      ? () => setSharing(true)
      : tip?.def.id === 'loop-picture'
        ? onPicture
        : tip?.def.id === 'loop-moodboard'
          ? onMoodboard
          : undefined;
  const events = useOne(
    () => a.calendar(new Date(Date.now() - 86_400_000).toISOString(), 35),
    name,
    again,
  );

  return (
    <div className="landing">
      <header className="landing-bar" data-drag-region>
        <button type="button" className="quiet small landing-back" onClick={onBack}>
          <ChevronIcon dir="left" size={12} />
          Home
        </button>
        <span className="landing-crumb">{p.title}</span>
        {beta && api().sharing && (
          <span className="landing-share" data-tip-anchor="loop-share">
            <ShareButton project={p} show={shared} onOpen={() => setSharing(true)} />
          </span>
        )}
        {menu}
      </header>
      {hero}
      {elsewhere && (
        <ElsewhereCardView
          key={elsewhere.id}
          project={name}
          card={elsewhere}
          work={work}
          onCatchUp={onCatchUp}
          onWork={onWork}
        />
      )}
      <div className="landing-grid">
        <div className="landing-col">
          <WorkCard items={work} onWork={onWork} fresh={elsewhere && workPaths(elsewhere.work)} />
          <MeetingsCard
            project={p}
            events={events}
            detail={detail}
            onChangeTime={onChangeTime}
            onCancel={onCancelMeeting}
          />
          <FoldersCard project={name} />
        </div>
        <div className="landing-col">
          <PlanCard project={p} detail={detail} />
          {charter !== null && (
            <CharterGlance view={charter} onCharter={onCharter} fresh={p.status === 'new'} />
          )}
          {board !== null && onMoodboard && (
            <MoodGlance board={board} project={p} onMoodboard={onMoodboard} />
          )}
        </div>
      </div>
      {sharing && <ShareSheet project={p} onClose={() => setSharing(false)} />}
      {tip && <ClaudeTip tip={tip} onShowMe={tipShow} />}
    </div>
  );
}

// ── The cards ──────────────────────────────────────────────────────────────────────────────

function Card({
  title,
  action,
  className = '',
  anchor,
  children,
}: {
  title: string;
  /** What a tip about this card points at (ADR-092). */
  anchor?: string;
  action?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      className={`landing-card ${className}`}
      aria-label={title}
      {...(anchor && { 'data-tip-anchor': anchor })}
    >
      <div className="landing-card-head">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

const Loading = () => (
  <div className="landing-loading" role="status" aria-busy="true" aria-label="Loading">
    <i />
    <i />
  </div>
);

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <p className="landing-empty">
      <OpenO size={20} tone="mono" />
      <span>{children}</span>
    </p>
  );
}

const metaOf = (i: WorkItem) =>
  i.kind === 'slides' && i.count
    ? `${i.count} slides`
    : i.kind === 'sheet' && i.count !== undefined
      ? `${i.count} rows`
      : KIND_LABEL[i.kind];

/** The work: the newest pieces as tiles, each opening the Work view on it. */
function WorkCard({
  items,
  onWork,
  fresh,
}: {
  items: WorkItem[] | null | undefined;
  onWork?: ((path?: string) => void) | undefined;
  /** Paths that came in from another Mac (ADR-091): marked New. */
  fresh?: string[] | undefined;
}) {
  const newest = [...(items ?? [])]
    .sort((x, y) => Date.parse(y.updatedAt) - Date.parse(x.updatedAt))
    .slice(0, 6);
  // Nothing sits there empty (UI principle 6): no work yet, no card. The meetings card says
  // what shows up after the first meeting.
  if (items !== undefined && !newest.length) return null;
  return (
    <Card
      title="The work"
      className="landing-work"
      action={
        onWork && newest.length > 0 ? (
          <button type="button" className="quiet small" onClick={() => onWork()}>
            Open the work
          </button>
        ) : undefined
      }
    >
      {items === undefined ? (
        <Loading />
      ) : (
        <ul className="landing-tiles">
          {newest.map((i) => (
            <li key={i.path}>
              <button
                type="button"
                className="landing-tile"
                onClick={() => onWork?.(i.path)}
                disabled={!onWork}
              >
                <span className="landing-thumb" aria-hidden="true">
                  <span className={`shelf-kind k-${i.kind}`} />
                </span>
                <span className="landing-tile-title">
                  {i.title}
                  {fresh?.includes(i.path) && <span className="new-pill">New</span>}
                </span>
                <span className="landing-tile-meta">
                  {metaOf(i)} · {formatDay(i.updatedAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Meetings: what's booked from now on, then the last ones as minutes. */
function MeetingsCard({
  project: p,
  events,
  detail,
  onChangeTime,
  onCancel,
}: {
  project: ProjectSummary;
  events: CalendarEvent[] | null | undefined;
  detail: LoopDetail | null | undefined;
  onChangeTime?: (() => void) | undefined;
  onCancel?: (() => void) | undefined;
}) {
  const soon = upcoming(events ?? [], p.name);
  const past = detail?.meetings.slice(0, 3) ?? [];
  const loading = events === undefined || detail === undefined;
  return (
    <Card title="Meetings" className="landing-meetings">
      {loading && !soon.length && !past.length ? (
        <Loading />
      ) : (
        <>
          {soon.length > 0 && (
            <ul className="landing-soon" aria-label="Coming up">
              {soon.map((e, i) => (
                <li key={e.meetingId ?? e.start}>
                  <span className="landing-date" aria-hidden="true">
                    <b>{new Date(e.start).getDate()}</b>
                    {new Date(e.start).toLocaleDateString(undefined, { month: 'short' })}
                  </span>
                  <span className="landing-soon-when">
                    {formatWhen(e.start)}
                    <small>
                      {i === 0 ? 'Next meeting' : 'Booked'} · until {formatTime(e.end)}
                    </small>
                  </span>
                  {onChangeTime && e.meetingId === p.nextMeetingId && (
                    <span className="landing-soon-acts">
                      <button type="button" className="quiet small" onClick={onChangeTime}>
                        Change time
                      </button>
                      <button type="button" className="quiet small" onClick={onCancel}>
                        Cancel meeting
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {!soon.length && !p.nextMeeting && past.length > 0 && (
            <p className="landing-note">
              Nothing booked. Meet now, or say when in a meeting and Claude books it.
            </p>
          )}
          {past.length > 0 ? (
            <div className="landing-minutes">
              <h3>Last time</h3>
              {past.map((m) => (
                <article key={m.id} className="landing-minute">
                  <p className="landing-minute-head">
                    <b>{formatWhen(m.endedAt)}</b>
                    {minutesLine(m) && <span>{minutesLine(m)}</span>}
                  </p>
                  {m.decisions.length > 0 && (
                    <ul className="landing-decided">
                      {m.decisions.slice(0, 3).map((d) => (
                        <li key={d}>{d}</li>
                      ))}
                    </ul>
                  )}
                  {m.built.length > 0 && (
                    <p className="landing-built">
                      Claude built after: {m.built.slice(0, 2).join('; ')}
                      {m.built.length > 2 && `, and ${m.built.length - 2} more`}
                    </p>
                  )}
                </article>
              ))}
            </div>
          ) : (
            // Only when the service said so: an older shell, or a failed read, isn't "none".
            detail && (
              <Empty>
                No meetings yet. The first one sets this loop up with you; after it, Claude’s work,
                the plan and the minutes show up here.
              </Empty>
            )
          )}
        </>
      )}
    </Card>
  );
}

/** The plan: how far along, what Claude is on, what's next and what was just done. */
function PlanCard({
  project: p,
  detail,
}: {
  project: ProjectSummary;
  detail: LoopDetail | null | undefined;
}) {
  if (detail === undefined)
    return (
      <Card title="The plan" className="landing-plan">
        <Loading />
      </Card>
    );
  const g = detail ? planGlance(detail.plan) : null;
  const total = g?.total ?? p.openTasks + p.doneTasks;
  const done = g?.done ?? p.doneTasks;
  const pct = total ? Math.round((done / total) * 100) : 0;
  // While it builds, the hero already says what Claude is on.
  const busy = p.status === 'building' || p.status === 'planning';
  const current = busy ? undefined : g?.doing?.text;
  // No plan yet (a new loop): no card, as with the work.
  if (total === 0) return null;
  return (
    <Card title="The plan" className="landing-plan">
      <div className="landing-progress">
        <div className="progress" role="img" aria-label={`${done} of ${total} tasks done`}>
          <b style={{ width: `${pct}%` }} />
        </div>
        <span>
          {done} of {total} done
        </span>
      </div>
      {current && (
        <p className="landing-doing">
          <OpenO size={15} />
          <span>{current}</span>
        </p>
      )}
      {g && g.next.length > 0 && (
        <>
          <h3>{g.phase ? `Next, in ${g.phase}` : 'Next'}</h3>
          <ul className="landing-tasks">
            {g.next.map((t) => (
              <li key={t.id} className={`t-${t.status}`}>
                <i aria-hidden="true" />
                {t.text}
                {t.status === 'blocked' && <small> · waiting on you</small>}
              </li>
            ))}
          </ul>
        </>
      )}
      {g && g.recent.length > 0 && (
        <>
          <h3>Just done</h3>
          <ul className="landing-tasks done">
            {g.recent.slice(0, 3).map((t) => (
              <li key={t.id} className="t-done">
                <i aria-hidden="true" />
                {t.text}
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

/** The charter at a glance: the role Claude plays, the goals and what done means. */
function CharterGlance({
  view,
  onCharter,
  fresh,
}: {
  view: CharterView | undefined;
  onCharter?: (() => void) | undefined;
  /** A new loop, before its first meeting. */
  fresh?: boolean;
}) {
  const open = onCharter && (
    <button type="button" className="quiet small" onClick={onCharter}>
      Open the charter
    </button>
  );
  if (!view)
    return (
      <Card title="Charter" className="landing-charter">
        <Loading />
      </Card>
    );
  // Until it's picked (on the kickoff's role card), the role is only a suggestion: showing it here
  // read as already decided, then the first meeting asked (ADR-107).
  const role =
    view.roleChosen || !fresh ? view.choices.roles.find((r) => r.id === view.role) : undefined;
  const step = view.choices.steps.find((s) => s.id === view.step);
  const text = (f: string) => view.parts.find((x) => x.field === f)?.text.trim() ?? '';
  const parts = (['goals', 'done'] as const)
    .map((f) => ({
      f,
      heading: view.parts.find((x) => x.field === f)?.heading ?? f,
      text: text(f),
    }))
    .filter((x) => x.text);
  return (
    <Card title="Charter" className="landing-charter" action={open}>
      {role && (
        <div className="landing-role">
          <Glyph kind="role" id={view.role} size={40} />
          <span>
            <b>{role.label}</b>
            {step && <small>{step.label}</small>}
          </span>
        </div>
      )}
      {parts.length ? (
        <dl className="landing-parts">
          {parts.map((x) => (
            <div key={x.f}>
              <dt>{x.heading}</dt>
              <dd>{x.text}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <Empty>
          {role
            ? 'The goals and what done looks like get written in your first meeting.'
            : 'Your role, the goals and what done looks like get written in your first meeting.'}
        </Empty>
      )}
    </Card>
  );
}

/**
 * Folders of existing work the person lets this loop's Claude read (ADR-110): one button opens
 * the Mac's folder picker, and each shared folder can be taken back. Hidden where there's no
 * picker (the older Electron shell).
 */
export function FoldersCard({ project }: { project: string }) {
  const folders = api().folders;
  const [list, setList] = useState<SharedFolderView[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  useEffect(() => {
    if (!folders) return;
    let alive = true;
    const load = () => {
      folders.list(project).then(
        (l) => alive && setList(l),
        () => alive && setList([]),
      );
    };
    load();
    // Shared from a meeting's card while this page is open.
    const off = api().onEvent((e) => {
      if (e.type === 'loop-changed' && e.project === project) load();
    });
    return () => {
      alive = false;
      off();
    };
  }, [folders, project]);
  if (!folders) return null;
  const add = async () => {
    setBusy(true);
    setNote(null);
    try {
      const r = await folders.choose(project, 'picker');
      if (r) {
        setList(r.folders);
        if (r.refused) setNote({ text: r.refused, bad: true });
        else if (r.added)
          setNote({ text: 'Shared. Claude can read it from the next build or meeting.' });
      }
    } catch (e) {
      setNote({ text: cleanError(e), bad: true });
    } finally {
      setBusy(false);
    }
  };
  // A shared folder that moved (B21): the picker finds it where it is now, and the old place
  // stops being shared once the new one is.
  const find = async (path: string) => {
    setBusy(true);
    setNote(null);
    try {
      const r = await folders.choose(project, 'picker');
      if (!r) return;
      setList(r.folders);
      if (r.refused) setNote({ text: r.refused, bad: true });
      else if (r.added) {
        if (r.added !== path) setList(await folders.remove(project, path));
        setNote({ text: 'Found. Claude can read it from the next build or meeting.' });
      }
    } catch (e) {
      setNote({ text: cleanError(e), bad: true });
    } finally {
      setBusy(false);
    }
  };
  const remove = async (path: string) => {
    setNote(null);
    try {
      setList(await folders.remove(project, path));
    } catch (e) {
      setNote({ text: cleanError(e), bad: true });
    }
  };
  return (
    <Card
      title="Your folders"
      className="landing-folders"
      action={
        <button type="button" className="quiet small" disabled={busy} onClick={add}>
          Add a folder…
        </button>
      }
    >
      {list === null ? (
        <Loading />
      ) : list.length ? (
        <ul className="landing-folder-list">
          {list.map((f) => (
            <li key={f.path} className={f.missing ? 'missing' : ''}>
              <span>
                <b>{f.name}</b>
                <small title={f.path}>
                  {f.missing ? 'Can’t be found right now. ' : ''}
                  {f.where}
                </small>
              </span>
              {f.missing && (
                <button
                  type="button"
                  className="link"
                  disabled={busy}
                  aria-label={`Find ${f.name} where it is now`}
                  onClick={() => find(f.path)}
                >
                  Find it…
                </button>
              )}
              <button
                type="button"
                className="link"
                aria-label={`Stop sharing ${f.name}`}
                onClick={() => remove(f.path)}
              >
                Stop sharing
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Empty>
          Already have work for this? Add its folder and Claude can read it and build from it.
        </Empty>
      )}
      {note ? (
        <p className={`landing-note${note.bad ? ' bad' : ''}`} role={note.bad ? 'alert' : 'status'}>
          {note.text}
        </p>
      ) : (
        list !== null &&
        list.length > 0 && (
          <p className="landing-note">Claude can read these, and never changes anything in them.</p>
        )
      )}
    </Card>
  );
}

/**
 * The moodboard: a few pins, Claude's one line on it, and what it's for (the look of the work).
 * Empty, it suggests what to pin first from the loop's type or goal, as the iPhone's page does.
 */
function MoodGlance({
  board,
  project: p,
  onMoodboard,
}: {
  board: MoodboardView | undefined;
  project: ProjectSummary;
  onMoodboard: () => void;
}) {
  const name = p.name;
  const pins = (board?.pins ?? []).slice(0, 6);
  return (
    <Card
      title="Moodboard"
      className="landing-mood"
      anchor="loop-moodboard"
      action={
        <button type="button" className="quiet small" onClick={onMoodboard}>
          Open the moodboard
        </button>
      }
    >
      {!board ? (
        <Loading />
      ) : pins.length === 0 ? (
        <div className="landing-mood-empty">
          <Empty>
            Claude goes by what’s pinned here for the look of the work. Drop or paste pictures and
            links on the moodboard. To start:
          </Empty>
          <ul className="landing-mood-ideas">
            {moodIdeas(p.loop, p.goal, p.title).map((idea) => (
              <li key={idea}>{idea}</li>
            ))}
          </ul>
        </div>
      ) : (
        <>
          <button
            type="button"
            className="landing-pins"
            onClick={onMoodboard}
            aria-label={`${board.pins.length} pins. Open the moodboard`}
          >
            {pins.map((pin) => (
              <MiniPin key={pin.id} name={name} pin={pin} />
            ))}
          </button>
          {board.summary?.oneLine && <p className="landing-mood-line">{board.summary.oneLine}</p>}
          <p className="landing-note">
            Claude uses these for the look, with the charter’s Look and feel.
          </p>
        </>
      )}
    </Card>
  );
}

function MiniPin({ name, pin }: { name: string; pin: MoodPin }) {
  const src = usePicture(name, pin.id, false, Boolean(pin.picture));
  if (src) return <img className="mini-pin" src={src} alt="" draggable={false} />;
  if (pin.kind === 'color' && pin.color)
    return <span className="mini-pin mini-swatch" style={{ background: pin.color }} />;
  return (
    <span className={`mini-pin mini-words k-${pin.kind}`}>
      {pin.text ?? pin.title ?? pin.name ?? pin.url ?? ''}
    </span>
  );
}
