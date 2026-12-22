import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { isRole, ROLE_INFO, ROLES } from '../../../core/project/role-info';
import { looksLikeRepo } from '../../../core/starting/source';
import type {
  ArchivedLoop,
  CalendarEvent,
  InLoopApi,
  ProjectSummary,
  Starter,
} from '../../shared/ipc';
import { formatWhen } from '../../shared/when';
import { cancelMeeting, TimeSheet } from './Booking';
import { useBeta } from './beta';
import { OpenO, Wordmark } from './brand';
import { CharterEditor } from './Charter';
import { startOfWeek } from './calendar-layout';
import { ErrorNote, messageOf } from './ErrorNote';
import { Glyph } from './glyphs';
import {
  agendaLine,
  FIRST_MEETING_NOTE,
  focusProject,
  heroFor,
  nested,
  statusLine,
} from './home-logic';
import { ArchiveIcon, GearIcon, PinIcon, PlusIcon, WorkIcon } from './icons';
import { cleanError, Skeleton, Waiting } from './Loading';
import { LoopLanding } from './LoopLanding';
import { LoopTile, PictureSheet } from './LoopPicture';
import { MenuButton } from './MenuButton';
import { OuterCard } from './OuterLoop';
import {
  ArchivedSheet,
  archiveLoop,
  DeleteSheet,
  HomeNote,
  LoopMenu,
  restoreLoop,
  type Said,
} from './PutAway';
import { JoinCard, JoinSheet, PersonDiscs, SharedStrip } from './Sharing';
import { Sheet, SheetActions } from './Sheet';
import { FOLDER_TITLE, FolderRow, type PickedFolder, StartFolder } from './StartFolder';
import { START_TITLE, type StartingFrom, StartingPoints } from './StartingPoints';
import { sharedShow, sharedSideLine, sharingEntries } from './sharing-logic';
import { FREQUENCIES, LENGTHS, startRequest, suggestName, withCurrent } from './start';
import { ClaudeTip, fireTip, IphoneRow, showPhoneTip, useTip } from './Tips';
import { WeekCalendar } from './WeekCalendar';
import { LibrarySheet } from './WorkLibrary';

/**
 * Home: where each project stands, and what's next. The hero is the meeting to join: one going on
 * now, a booking in the next three hours, or else whatever Claude has ready. The week below is a
 * calendar you can read at a glance: meetings by time of day, and the stretches Claude spent
 * building between them. The sidebar lists the projects, with one status vocabulary throughout
 * (amber ready, pine working, grey nothing yet), and one Settings row at its foot. Picking a
 * project there opens its page in the main pane (ADR-087); meetings start from Join, the week
 * and calendar links.
 */

const api = (): InLoopApi => window.inloop;

export function Home({
  onStart,
  onSettings,
  onSample,
  onWork,
  onMoodboard,
  startLink,
  loop,
  onLoop,
  onCatchUp,
  away,
}: {
  /** Into a meeting: the pre-join screen for this project. */
  onStart: (p: ProjectSummary) => void;
  /** The catch-up on work done on another Mac (ADR-091): its pre-join screen. */
  onCatchUp?: (p: ProjectSummary) => void;
  /** Opens Settings (also Settings… ⌘, in the menu bar). */
  onSettings: () => void;
  /** Plays the sample meeting (ADR-147). Offered on an empty Home. */
  onSample?: (() => void) | undefined;
  /** Opens a loop's Work view; from the library, on one piece, maybe presenting it (ADR-084). */
  onWork?: (p: ProjectSummary, start?: { path: string; present?: boolean }) => void;
  /** Opens the moodboards, on one loop's board or the account's (`null`), ADR-056. */
  onMoodboard?: (board: string | null) => void;
  /** A starting point's link (ADR-065): opens its review over Home. */
  startLink?: { link: string; n: number } | undefined;
  /** A link led to a loop that's archived or deleted (ADR-145): says so. */
  away?: { text: string; n: number } | undefined;
  /** The loop whose page is open (ADR-087), or none for the overview. */
  loop?: string | null;
  /** Opens a loop's page, or (null) goes back to the overview. */
  onLoop?: (name: string | null) => void;
}) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [needsTools, setNeedsTools] = useState(false);
  const [week, setWeek] = useState(() => startOfWeek(new Date()));
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [starting, setStarting] = useState(false);
  const close = useCallback(() => setStarting(false), []);
  /** The starting-points sheet (ADR-065): open on the gallery, or on one to review. */
  const [startingPoint, setStartingPoint] = useState<{ from: StartingFrom } | null>(null);
  const closeStartingPoint = useCallback(() => setStartingPoint(null), []);
  const [spTitle, setSpTitle] = useState(START_TITLE);
  useEffect(() => {
    if (!startLink) return;
    setStarting(false);
    setStartingPoint({ from: { link: startLink.link } });
  }, [startLink]);
  const openStartingPoint = useCallback((from?: StartingFrom) => {
    setStarting(false);
    setStartingPoint({ from });
  }, []);
  /** Start from a folder (ADR-146): the folder picked, which opens its sheet. */
  const [fromFolder, setFromFolder] = useState<PickedFolder | null>(null);
  const closeFolder = useCallback(() => setFromFolder(null), []);
  const [folderTitle, setFolderTitle] = useState(FOLDER_TITLE);
  const [folderBusy, setFolderBusy] = useState(false);
  const openFolder = useCallback((p: PickedFolder) => {
    setStarting(false);
    setFromFolder(p);
  }, []);
  const [charterFor, setCharterFor] = useState<ProjectSummary | null>(null);
  const closeCharter = useCallback(() => setCharterFor(null), []);
  /** The picture sheet (ADR-080), opened from the hero's picture. */
  const [pictureFor, setPictureFor] = useState<ProjectSummary | null>(null);
  const closePicture = useCallback(() => setPictureFor(null), []);
  /** The work library across loops (ADR-084): a sheet over Home, also ⌘F. */
  const [library, setLibrary] = useState(false);
  const closeLibrary = useCallback(() => setLibrary(false), []);
  useEffect(() => {
    if (!onWork || !api().workLibrary) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setLibrary(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onWork]);

  /** Loops put away (ADR-145), what was just done about one, and the sheets for it. */
  const [archived, setArchived] = useState<ArchivedLoop[]>([]);
  const [said, setSaid] = useState<Said | null>(null);
  const [shelf, setShelf] = useState(false);
  const [deleting, setDeleting] = useState<Pick<ProjectSummary, 'name' | 'title'> | null>(null);
  const [timing, setTiming] = useState<{ p: ProjectSummary; missed: boolean } | null>(null);
  const closeShelf = useCallback(() => setShelf(false), []);
  const closeDelete = useCallback(() => setDeleting(null), []);
  const closeTime = useCallback(() => setTiming(null), []);
  useEffect(() => {
    if (away) setSaid({ text: away.text });
  }, [away]);
  /** Runs one, and says why when it can't. */
  const attempt = (fn: () => Promise<void>) =>
    void fn().catch((e) => setSaid({ text: cleanError(e), bad: true }));

  const refresh = useCallback(() => {
    void api().listProjects().then(setProjects);
    void api()
      .loops?.archived()
      .then(setArchived, () => {});
  }, []);
  useEffect(() => {
    refresh();
    // A build starting, progressing or finishing changes what the home screen shows, and so does
    // a shared loop's news from another Mac (ADR-091).
    return api().onEvent((e) => {
      if (
        e.type === 'projects-changed' ||
        e.type === 'shared' ||
        (e.type === 'build' && e.status !== 'progress')
      )
        refresh();
    });
  }, [refresh]);
  // Shared loops are a beta (ADR-091): while it's off, no Join, no Share, no sign-in.
  const beta = useBeta().sharedLoops;
  const entries = sharingEntries(beta, Boolean(api().sharing));
  const [joining, setJoining] = useState(false);
  const closeJoin = useCallback(() => setJoining(false), []);
  const openJoin = useCallback(() => {
    setStarting(false);
    setJoining(true);
  }, []);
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
  // The hero's choice depends on the clock (a booking coming within three hours), so it's
  // looked at again each minute.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const focus = projects && focusProject(projects, now);
  // The loop page open, while that loop is still there (a removed one falls back to the overview).
  const picked = (loop && projects?.find((p) => p.name === loop)) || null;
  const lit = picked ?? focus;
  const firstRun = projects?.length === 0;
  // A sheet over Home has the window's attention: Home's tips wait (ADR-092).
  const covered = Boolean(
    starting ||
      startingPoint ||
      fromFolder ||
      joining ||
      charterFor ||
      pictureFor ||
      library ||
      shelf ||
      deleting ||
      timing,
  );
  const canMove = Boolean(api().moveBooking && api().cancelBooking);
  // Home's one tip (ADR-066): Claude on your iPhone until paired, then the share sheet once.
  const tip = useTip(projects && !firstRun && !covered ? 'home' : null);

  return (
    <div className="home">
      <aside className="home-side" aria-label="Loops and settings">
        <p className="home-brand" data-drag-region>
          <Wordmark height={24} />
        </p>
        {/* The Outer Loop (ADR-069): you and everything around your loops, above them and quieter. */}
        {projects && <OuterCard firstRun={firstRun} />}
        {/* First run: nothing to list yet, so the hero carries the start (H8). */}
        {projects && !firstRun && (
          <section aria-labelledby="side-loops">
            <div className="side-head">
              <h2 className="side-h" id="side-loops">
                Loops
              </h2>
              <button
                type="button"
                className="quiet small side-new"
                onClick={() => setStarting(true)}
              >
                <PlusIcon size={12} />
                New loop
              </button>
            </div>
            <ul className="proj-list">
              {nested(projects).map((p) => {
                const side = sharedSideLine(p, beta);
                const s = side
                  ? { text: side.text, tone: side.tone === 'warn' ? 'ready' : side.tone }
                  : statusLine(p);
                const show = sharedShow(p, beta);
                return (
                  <li key={p.name} className={p.parent ? 'sub' : undefined}>
                    <button
                      type="button"
                      className={`proj-item${p.name === lit?.name ? ' is-focus' : ''}`}
                      aria-current={p.name === picked?.name ? 'page' : undefined}
                      onClick={() => (onLoop ? onLoop(p.name) : onStart(p))}
                    >
                      {/* Its picture (ADR-080), where the letter was. */}
                      <LoopTile project={p} size={p.parent ? 24 : 30} className="proj-tile">
                        <i className={`dot ${s.tone}`} />
                      </LoopTile>
                      <span className="proj-name-row">
                        <span className="proj-name">{p.title}</span>
                        {show.kind === 'live' && <PersonDiscs people={show.others} size={16} />}
                      </span>
                      <span className="proj-state">
                        {s.text}
                        {p.modeChip && <span className="proj-mode"> · {p.modeChip}</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        {/* Out of the way, and always findable: also when every loop is archived. */}
        {archived.length > 0 && (
          <button
            type="button"
            className="side-settings side-archived"
            onClick={() => setShelf(true)}
          >
            <ArchiveIcon size={15} />
            Archived
            <span className="side-count">{archived.length}</span>
          </button>
        )}
        {tip?.def.id === 'home-share-sheet' && (
          <ClaudeTip tip={tip} prefer={['right', 'above']} onShowMe={() => showPhoneTip(tip)} />
        )}
        {/* Settings in one place (the owner's call); the trace viewer is in Window › Trace. */}
        <footer className="side-foot-row">
          {tip?.def.id === 'home-iphone' && <IphoneRow tip={tip} />}
          {onWork && api().workLibrary && !firstRun && projects && (
            <button
              type="button"
              className="side-settings side-work"
              onClick={() => {
                // The long way round: ⌘F opens it from anywhere on Home (ADR-092).
                fireTip('work-find');
                setLibrary(true);
              }}
            >
              <WorkIcon size={15} />
              Work
              <kbd>⌘F</kbd>
            </button>
          )}
          {onMoodboard && api().moodboards && !firstRun && projects && (
            <button
              type="button"
              className="side-settings side-mood"
              data-tip-anchor="side-moodboards"
              onClick={() => onMoodboard(null)}
            >
              <PinIcon size={15} />
              Moodboards
            </button>
          )}
          <button type="button" className="side-settings" onClick={onSettings}>
            <GearIcon size={15} />
            Settings
            <kbd>⌘,</kbd>
          </button>
        </footer>
      </aside>

      <main className="home-main">
        {said && <HomeNote said={said} say={setSaid} onClose={() => setSaid(null)} />}
        {needsTools && (
          <div className="lobby-banner" role="alert">
            <p className="lobby-banner-copy">
              <strong>One thing before your first loop.</strong> In the Loop keeps a history of
              everything Claude makes, using a free tool from Apple. Installing it takes a few
              minutes, and macOS walks you through it.
            </p>
            <button
              type="button"
              className="primary"
              onClick={() => void api().app?.installTools()}
            >
              Install Apple's tool
            </button>
          </div>
        )}
        {projects === null && (
          <Waiting message="Your loops didn't load." onRetry={refresh}>
            <Skeleton lines={3} className="home-skel" label="Loading your loops" />
            <Skeleton lines={1} className="home-skel home-skel-week" label="Loading your week" />
          </Waiting>
        )}
        {firstRun && (
          <FirstRun
            onSample={onSample}
            projects={[]}
            onCreated={onStart}
            onStartingPoint={openStartingPoint}
            onFolder={openFolder}
            {...(entries.join && { onJoinShared: openJoin })}
            needsTools={needsTools}
          />
        )}
        {picked && (
          <LoopLanding
            key={picked.name}
            project={picked}
            hero={
              <NextUp
                project={picked}
                now={now}
                landing
                beta={beta}
                onJoin={() => onStart(picked)}
                {...(canMove && { onNewTime: () => setTiming({ p: picked, missed: true }) })}
                {...(onCatchUp && { onCatchUp: () => onCatchUp(picked) })}
                {...(api().visual && { onPicture: () => setPictureFor(picked) })}
              />
            }
            onBack={() => onLoop?.(null)}
            onWork={onWork && ((path) => onWork(picked, path ? { path } : undefined))}
            onCharter={api().charter && (() => setCharterFor(picked))}
            onMoodboard={
              onMoodboard && api().moodboards ? () => onMoodboard(picked.name) : undefined
            }
            onCatchUp={onCatchUp && (() => onCatchUp(picked))}
            {...(api().visual && { onPicture: () => setPictureFor(picked) })}
            {...(canMove &&
              picked.nextMeetingId &&
              picked.status !== 'in-meeting' && {
                onChangeTime: () => setTiming({ p: picked, missed: false }),
                onCancelMeeting: () => attempt(() => cancelMeeting(picked, setSaid)),
              })}
            menu={
              api().loops && (
                <LoopMenu
                  title={picked.title}
                  onArchive={() => attempt(() => archiveLoop(picked, setSaid))}
                  onDelete={() => setDeleting(picked)}
                />
              )
            }
            covered={covered}
          />
        )}
        {focus && !picked && (
          <NextUp
            project={focus}
            now={now}
            beta={beta}
            onJoin={() => onStart(focus)}
            {...(canMove && { onNewTime: () => setTiming({ p: focus, missed: true }) })}
            {...(onCatchUp && { onCatchUp: () => onCatchUp(focus) })}
            {...(onLoop && { onOpen: () => onLoop(focus.name) })}
            {...(onWork && { onWork: () => onWork(focus) })}
            {...(api().charter && { onCharter: () => setCharterFor(focus) })}
            {...(onMoodboard && api().moodboards && { onMoodboard: () => onMoodboard(focus.name) })}
            {...(api().visual && { onPicture: () => setPictureFor(focus) })}
          />
        )}
        {projects && projects.length > 0 && !picked && (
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
      </main>
      {charterFor && (
        <Sheet
          title={charterFor.title}
          className="loop-sheet charter-sheet"
          eyebrow={
            <>
              <OpenO size={16} tone="mono" /> Loop charter
            </>
          }
          onClose={closeCharter}
        >
          <CharterEditor project={charterFor.name} onDone={closeCharter} />
        </Sheet>
      )}
      {pictureFor && <PictureSheet project={pictureFor} onClose={closePicture} />}
      {timing && (
        <TimeSheet project={timing.p} missed={timing.missed} say={setSaid} onClose={closeTime} />
      )}
      {deleting && (
        <DeleteSheet loop={deleting} say={setSaid} onClose={closeDelete} onDeleted={closeDelete} />
      )}
      {shelf && !deleting && (
        <ArchivedSheet
          loops={archived}
          onClose={closeShelf}
          onDelete={(l) => {
            setShelf(false);
            setDeleting(l);
          }}
          onRestore={async (l) => {
            await restoreLoop(l, setSaid);
            setShelf(false);
            onLoop?.(l.name);
          }}
        />
      )}
      {library && onWork && (
        <LibrarySheet
          projects={projects ?? []}
          onClose={closeLibrary}
          onOpen={(p, path, present) => {
            setLibrary(false);
            onWork(p, { path, ...(present && { present }) });
          }}
        />
      )}
      {starting && (
        <Sheet
          title="What do you want to work on?"
          className="loop-sheet start-sheet"
          eyebrow={
            <>
              <OpenO size={16} tone="mono" /> New loop
            </>
          }
          onClose={close}
        >
          <StartProject
            projects={projects ?? []}
            onCreated={onStart}
            onCancel={close}
            onStartingPoint={openStartingPoint}
            onFolder={openFolder}
            {...(entries.join && { onJoinShared: openJoin })}
            labelHidden
            needsTools={needsTools}
          />
        </Sheet>
      )}
      {fromFolder && (
        <Sheet
          title={folderTitle}
          className="loop-sheet start-sheet sp-sheet sf-sheet"
          eyebrow={
            <>
              <OpenO size={16} tone="mono" /> New loop from a folder
            </>
          }
          onClose={closeFolder}
          busy={folderBusy}
        >
          <StartFolder
            picked={fromFolder}
            onCreated={(p) => {
              setFromFolder(null);
              refresh();
              onStart(p);
            }}
            onCancel={closeFolder}
            onTitle={setFolderTitle}
            onBusy={setFolderBusy}
            needsTools={needsTools}
          />
        </Sheet>
      )}
      {joining && entries.join && (
        <JoinSheet
          onClose={closeJoin}
          onJoined={(p) => {
            setJoining(false);
            refresh();
            onLoop?.(p.name);
          }}
        />
      )}
      {startingPoint && (
        <Sheet
          title={spTitle}
          className="loop-sheet start-sheet sp-sheet"
          eyebrow={
            <>
              <OpenO size={16} tone="mono" /> Starting points
            </>
          }
          onClose={closeStartingPoint}
        >
          <StartingPoints
            // A new link replaces whatever was open.
            key={startLink?.n ?? 0}
            projects={projects ?? []}
            from={startingPoint.from}
            onCreated={(p) => {
              setStartingPoint(null);
              refresh();
              onStart(p);
            }}
            onCancel={closeStartingPoint}
            onTitle={setSpTitle}
          />
        </Sheet>
      )}
    </div>
  );
}

// ── The next meeting ─────────────────────────────────────────────────────────────────────────

/**
 * The hero (H10): the project's own name as the title, so with two projects it's plain which one
 * is up; the chip and the line beside it carry its state and time.
 */
function NextUp({
  project: p,
  now,
  landing = false,
  onJoin,
  onOpen,
  onWork,
  onCharter,
  onMoodboard,
  onPicture,
  onNewTime,
  beta = false,
  onCatchUp,
}: {
  project: ProjectSummary;
  now: number;
  /** Shared loops are on (Settings › Beta, ADR-091). */
  beta?: boolean;
  /** The catch-up on work done on another Mac. */
  onCatchUp?: () => void;
  /** On the loop's own page (ADR-087): its goal under the name; the rest is in the cards below. */
  landing?: boolean;
  onJoin: () => void;
  /** Opens the loop's page, from its name. */
  onOpen?: () => void;
  onWork?: () => void;
  /** Opens the loop charter to read or change by hand (ADR-055). */
  onCharter?: () => void;
  onMoodboard?: () => void;
  /** Opens the picture sheet (ADR-080). */
  onPicture?: () => void;
  /** Books a missed meeting again (ADR-145). */
  onNewTime?: () => void;
}) {
  const hero = heroFor(p, now);
  // On a loop's page with nothing booked, the meeting is one you start, not one you join.
  const join = landing && !p.nextMeeting && hero.join === 'Join now' ? 'Meet now' : hero.join;
  const booked = p.nextMeeting ? formatWhen(p.nextMeeting) : '';
  const busy = p.status === 'building' || p.status === 'planning';
  const pct = p.progress?.total ? Math.round((p.progress.done / p.progress.total) * 100) : 0;
  const agenda = p.status === 'ready' && p.prepared ? agendaLine(p.prepared.sections) : '';

  return (
    <section
      className={`nextup tone-${hero.chip.tone}${landing ? ' is-landing' : ''}`}
      aria-labelledby="nextup-title"
    >
      {/* The Open O as the hero's structure: a big quiet loop behind the meeting, turning while
          Claude builds. Decoration only. */}
      <OpenO size={320} state={busy ? 'working' : 'rest'} className="oo-field nextup-field" />
      <div className="nextup-head">
        <span className={`chip ${hero.chip.tone}`}>
          {/* Claude working: the Open O turning; otherwise the state's dot. */}
          {hero.chip.tone === 'busy' ? (
            <OpenO size={13} state="working" tone="mono" />
          ) : (
            <i aria-hidden="true" />
          )}
          {hero.chip.text}
        </span>
        <span className="nextup-when">
          {hero.missed && booked
            ? `Missed ${formatWhen(p.nextMeeting!, { midSentence: true })}`
            : booked || hero.when || 'No meeting booked'}
        </span>
        {/* A new loop's role is picked in its first meeting; a chip before then reads as decided. */}
        {p.modeChip && p.status !== 'new' && (
          <span
            className="mode-chip"
            title="How Claude works on this. Say so in a meeting to change it."
          >
            {p.modeChip}
          </span>
        )}
      </div>
      <div className="nextup-titleline">
        {/* The loop's picture (ADR-080): click to change it. */}
        {onPicture ? (
          <button
            type="button"
            className="nextup-pic"
            data-tip-anchor="loop-picture"
            onClick={onPicture}
            title="Change the picture"
            aria-label={`${p.title}'s picture. Change it`}
            data-no-drag
          >
            <LoopTile project={p} size={60} />
          </button>
        ) : (
          <LoopTile project={p} size={60} className="nextup-pic" />
        )}
        <h1 id="nextup-title">
          {onOpen ? (
            <button
              type="button"
              className="nextup-open"
              onClick={onOpen}
              title="Open this loop’s page"
              data-no-drag
            >
              {p.title}
            </button>
          ) : (
            p.title
          )}
        </h1>
      </div>
      {landing && p.goal && <p className="nextup-goal">{p.goal}</p>}
      <p className="nextup-story">{hero.story}</p>
      <SharedStrip project={p} show={sharedShow(p, beta)} landing={landing} onCatchUp={onCatchUp} />
      {busy && p.progress?.total ? (
        <div
          className="progress"
          role="img"
          aria-label={`${p.progress.done} of ${p.progress.total} tasks done`}
        >
          <b style={{ width: `${pct}%` }} />
        </div>
      ) : null}
      {agenda && (
        <p className="nextup-agenda">
          <span className="nextup-agenda-label">Agenda</span> {agenda}
        </p>
      )}
      <div className="nextup-actions">
        {join ? (
          <button type="button" className="join" onClick={onJoin}>
            {join}
          </button>
        ) : (
          // Still building: no disabled primary (H9). Joining now is possible, and says what it costs.
          <button type="button" className="quiet" onClick={onJoin}>
            Join anyway
          </button>
        )}
        {/* The build stopped early: the same Try again the end screen has, where they'll see it. */}
        {hero.retry && api().retryBuild && (
          <button type="button" className="quiet" onClick={() => void api().retryBuild?.(p.name)}>
            Try again
          </button>
        )}
        {onWork && (
          <button type="button" className="quiet" onClick={onWork}>
            See the work
          </button>
        )}
        {/* A new loop's charter is set up in its kickoff; one from a starting point or a folder already has a draft to read. */}
        {onCharter && (p.status !== 'new' || p.startedFrom || p.startedFolder?.read) && (
          <button type="button" className="quiet" onClick={onCharter}>
            Loop charter
          </button>
        )}
        {onMoodboard && (
          <button type="button" className="quiet mood-open" onClick={onMoodboard}>
            Moodboard
          </button>
        )}
        {hero.missed && p.nextMeetingId && onNewTime && (
          <button type="button" className="quiet" onClick={onNewTime}>
            Pick a new time
          </button>
        )}
        {p.nextMeetingId && !busy && !hero.missed && p.status !== 'in-meeting' && (
          <button
            type="button"
            className="quiet"
            onClick={() => void api().addToCalendar(p.name, p.nextMeetingId!, 'ics')}
          >
            Add to calendar
          </button>
        )}
        {busy && <span className="nextup-note">Joining now pauses the build.</span>}
      </div>
    </section>
  );
}

// ── Starting something ───────────────────────────────────────────────────────────────────────

/**
 * Start something new (ADR-034, ADR-104): say what you want to work on, in your words, and start.
 * The first screen is only the question, the box and a short row of common starting points; every
 * template, a starting point or shared loop, the name, the rhythm and the parent wait behind one
 * quiet "More ways to start". The first meeting works out the rest with Claude.
 */
function StartProject({
  projects,
  onCreated,
  onCancel,
  onStartingPoint,
  onFolder,
  onJoinShared,
  labelHidden,
  foot,
  needsTools,
}: {
  projects: ProjectSummary[];
  onCreated: (p: ProjectSummary) => void;
  /** Apple's command line tools are missing, so a loop can't be made yet; the banner says how. */
  needsTools?: boolean;
  onCancel?: () => void;
  /** Joins a loop someone shared (ADR-091); only while shared loops are on. */
  onJoinShared?: (() => void) | undefined;
  /** Opens the starting points (ADR-065): the gallery, or a pasted GitHub link's review. */
  onStartingPoint?: (from?: StartingFrom) => void;
  /** A folder of existing work was picked (ADR-146). */
  onFolder?: (p: PickedFolder) => void;
  /** The empty home asks the question in its own heading. */
  labelHidden?: boolean;
  /** Under the actions, on the paper (the empty home's one line on how building works). */
  foot?: React.ReactNode;
}) {
  const [starters, setStarters] = useState<Starter[]>([]);
  const [description, setDescription] = useState('');
  const [loop, setLoop] = useState<string>();
  const [name, setName] = useState<string>();
  const [length, setLength] = useState<number>();
  const [frequency, setFrequency] = useState<string>();
  const [parent, setParent] = useState('');
  // Everything past the short row: the whole gallery and the options (ADR-104).
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const formId = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    box.current?.focus();
    void api()
      .starters()
      .then(setStarters)
      .catch(() => setStarters([]));
  }, []);
  const parents = projects.filter((p) => !p.parent);
  // Not picking is the open loop; its defaults are what an untouched sheet shows.
  const open = starters.find((x) => x.id === 'open');
  const suggestions = starters.filter((x) => x.id !== 'open');
  const picked = suggestions.find((x) => x.id === loop);
  // The short row: the common starts, in a fixed order, when they're installed.
  const quick = QUICK.flatMap((id) => suggestions.filter((x) => x.id === id));
  const base = picked ?? open;
  const shownLength = length ?? base?.lengthMinutes ?? 25;
  const shownFrequency = frequency ?? base?.frequency ?? 'every 2 days';
  const shownName = name ?? (suggestName(description) || picked?.label || '');
  const request = startRequest(
    {
      description,
      name: shownName,
      ...(loop && { loop }),
      ...(parent && { parent }),
      lengthMinutes: shownLength,
      frequency: shownFrequency,
      touched: { length: length !== undefined, frequency: frequency !== undefined },
    },
    projects.map((p) => p.name),
    picked?.label,
  );
  const create = async () => {
    if (!request || busy) return;
    setError('');
    setBusy(true);
    try {
      onCreated(await api().createProject(request.name, request.opts));
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      id={formId}
      className="start"
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
    >
      <div className="start-hero">
        <label className={labelHidden ? 'sr-only' : 'start-ask'} htmlFor="new-about">
          What do you want to work on?
        </label>
        <textarea
          id="new-about"
          ref={box}
          className="start-box"
          rows={3}
          value={description}
          maxLength={2000}
          onChange={(e) => setDescription(e.target.value)}
          onKeyDown={(e) => {
            // Enter starts, like a chat box; Shift-Enter is a new line.
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void create();
            }
          }}
          placeholder="A website for my bakery, Mia’s 40th birthday, learning sourdough… a sentence is plenty."
        />
        {onStartingPoint && looksLikeRepo(description) && (
          <p className="sp-pasted" aria-live="polite">
            <Glyph kind="template" id="starting-point" size={28} />
            <span>That’s a GitHub link. Use it as a starting point?</span>
            <button
              type="button"
              className="sp-pasted-go"
              onClick={() => onStartingPoint({ link: description.trim() })}
            >
              Review it
            </button>
          </p>
        )}
      </div>
      <div className="start-paper">
        {/* Only where the shell has the Mac's folder window. */}
        {onFolder && api().folderStart && <FolderRow onPicked={onFolder} />}
        {!more && quick.length > 0 && (
          <fieldset className="start-quick">
            <legend className="start-quick-label">Or start from</legend>
            <div className="start-quick-row">
              {quick.map((x) => (
                <button
                  key={x.id}
                  type="button"
                  className={`chip-pick start-quick-pick${x.id === loop ? ' on' : ''}`}
                  aria-pressed={x.id === loop}
                  onClick={() => setLoop(x.id === loop ? undefined : x.id)}
                  title={x.promise ?? x.blurb}
                >
                  <Glyph kind="template" id={x.source === 'personal' ? 'page' : x.id} size={24} />
                  {QUICK_LABEL[x.id] ?? x.label}
                </button>
              ))}
            </div>
          </fieldset>
        )}
        {!more && (
          <button
            type="button"
            className="start-more-link"
            aria-expanded={false}
            onClick={() => setMore(true)}
          >
            More ways to start
          </button>
        )}
        {more && (
          <div className="start-more-all">
            {suggestions.length > 0 && (
              <fieldset className="start-gallery">
                <legend className="start-gallery-label">Start from</legend>
                <div className="start-cards">
                  <button
                    type="button"
                    className={`start-card scratch${loop ? '' : ' on'}`}
                    aria-pressed={!loop}
                    onClick={() => setLoop(undefined)}
                  >
                    <span className="start-tile">
                      <Glyph kind="template" id="open" size="100%" />
                    </span>
                    <span className="start-card-text">
                      <span className="start-card-title">From scratch</span>
                      <span className="start-card-promise">
                        Anything at all. You set it up together in your first meeting.
                      </span>
                      <span className="start-card-after">
                        After it: a charter, and Claude working the way you chose
                      </span>
                    </span>
                    {!loop && <OpenO className="start-check" size={22} state="close" />}
                  </button>
                  {suggestions.map((x, i) => (
                    <button
                      key={x.id}
                      type="button"
                      className={`start-card${x.id === loop ? ' on' : ''}`}
                      aria-pressed={x.id === loop}
                      style={{ '--i': i } as React.CSSProperties}
                      onClick={() => setLoop(x.id === loop ? undefined : x.id)}
                      title={x.blurb}
                    >
                      <span className={`start-tile tone-${TILE_TONE[x.id] ?? 'mist'}`}>
                        <Glyph
                          kind="template"
                          id={x.source === 'personal' ? 'page' : x.id}
                          size="100%"
                        />
                      </span>
                      <span className="start-card-text">
                        <span className="start-card-title">
                          {x.label}
                          {x.source === 'personal' && (
                            <span className="chip-pick-by"> · yours</span>
                          )}
                        </span>
                        <span className="start-card-promise">{x.promise ?? x.blurb}</span>
                        {(x.after ?? x.deliverable) && (
                          <span className="start-card-after">
                            After it: {lower(x.after ?? x.deliverable!)}
                          </span>
                        )}
                      </span>
                      {x.id === loop && (
                        <OpenO className="start-check" size={22} state="close" play={x.id} />
                      )}
                    </button>
                  ))}
                  {onStartingPoint && (
                    <button
                      type="button"
                      className="start-card sp-entry"
                      style={{ '--i': suggestions.length } as React.CSSProperties}
                      onClick={() => onStartingPoint()}
                    >
                      <span className="start-tile tone-kraft">
                        <Glyph kind="template" id="starting-point" size="100%" />
                      </span>
                      <span className="start-card-text">
                        <span className="start-card-title">A starting point</span>
                        <span className="start-card-promise">
                          Copy someone’s loop: a grocery list, an event finder…
                        </span>
                        <span className="start-card-after">Checked before anything is copied</span>
                      </span>
                    </button>
                  )}
                  {onJoinShared && (
                    <JoinCard onJoin={onJoinShared} index={suggestions.length + 1} />
                  )}
                </div>
              </fieldset>
            )}
            <StartPicked picked={picked} />
            <div className="start-setup">
              <label className="start-field start-name">
                <span>Called</span>
                <input
                  value={shownName}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Named from what you write"
                />
              </label>
              <div className="start-field">
                {/* The rhythm after the first meeting, which is about ten minutes whatever this says. */}
                <span aria-hidden="true">Then meet for</span>
                <MenuButton
                  label="Then meet for"
                  value={String(shownLength)}
                  options={withCurrent(LENGTHS, shownLength).map((m) => ({
                    value: String(m),
                    label: `${m} min`,
                  }))}
                  onChange={(v) => setLength(Number(v))}
                />
                <MenuButton
                  label="How often"
                  value={shownFrequency}
                  options={withCurrent(FREQUENCIES, shownFrequency).map((f) => ({
                    value: f,
                    label: f,
                  }))}
                  onChange={setFrequency}
                />
              </div>
            </div>
            {parents.length > 0 && (
              <details className="start-more">
                <summary>Part of another loop</summary>
                <div className="start-more-body">
                  <MenuButton
                    label="Part of another loop"
                    value={parent}
                    options={[
                      { value: '', label: 'It stands alone' },
                      ...parents.map((p) => ({ value: p.name, label: `Part of ${p.title}` })),
                    ]}
                    onChange={setParent}
                  />
                  <span className="start-hint">
                    A part shares that loop’s notes and sits under it on Home.
                  </span>
                </div>
              </details>
            )}
          </div>
        )}
        <div className="start-actions">
          <SheetActions>
            {/* What Start leads into, so the kickoff isn't a surprise (ADR-107). */}
            <span className="start-next">
              <OpenO size={16} tone="mono" />
              {FIRST_MEETING_NOTE}
            </span>
            {onCancel && (
              <button type="button" className="quiet" onClick={onCancel}>
                Cancel
              </button>
            )}
            <button
              type="submit"
              form={formId}
              className="join"
              disabled={!request || needsTools}
              aria-busy={busy || undefined}
            >
              Start first meeting
            </button>
          </SheetActions>
        </div>
        {needsTools && (
          <p className="start-hint" role="status">
            One thing first: this Mac needs a free tool from Apple. Use Install at the top of this
            window, then come back here.
          </p>
        )}
        <ErrorNote error={error} fallback="Couldn't start the loop. Try again." />
        {foot}
      </div>
    </form>
  );
}

/** Each template's tile, from the identity's quiet colours: sage mist, kraft paper, amber. */
const TILE_TONE: Record<string, 'mist' | 'kraft' | 'amber'> = {
  website: 'mist',
  brand: 'kraft',
  event: 'amber',
  business: 'mist',
  'financial-model': 'kraft',
  coaching: 'mist',
  board: 'mist',
  hobby: 'kraft',
};

const lower = (t: string) => (t ? t[0]!.toLowerCase() + t.slice(1) : t);

/** The new-loop sheet's short row (ADR-104): the starts people reach for most, in this order. */
const QUICK_LABEL: Record<string, string> = {
  hobby: 'Learn something',
  website: 'A website',
  event: 'An event',
  brand: 'A logo and brand',
  coaching: 'A goal to stick with',
};
const QUICK = Object.keys(QUICK_LABEL);

/**
 * Under the gallery: what the pick means for how Claude works with you. From scratch, the five
 * roles the first meeting will offer; a template, the role it starts with and its first step.
 */
function StartPicked({ picked }: { picked: Starter | undefined }) {
  const role = picked?.role && isRole(picked.role.id) ? picked.role.id : undefined;
  if (!picked || !role) {
    return (
      <div className="start-picked scratch" aria-live="polite">
        <span className="start-picked-art">
          {ROLES.map((r) => (
            <Glyph key={r} kind="role" id={r} size={30} />
          ))}
        </span>
        <p>
          <strong>Your first meeting sets it up.</strong> You pick your role, from the board (Claude
          does everything and reports back) to the doer (Claude coaches you), and your goals and the
          look fill a one-page charter as you talk.
        </p>
      </div>
    );
  }
  const r = ROLE_INFO[role];
  return (
    <div className="start-picked" aria-live="polite">
      <span className="start-picked-art">
        <Glyph kind="role" id={role} size={44} />
      </span>
      <p>
        <strong>
          Claude starts as {r.label.toLowerCase()}, {picked.role!.step.toLowerCase()} at a time.
        </strong>{' '}
        {r.card.claude} You can change it in your first meeting.
        {picked.author ? ` By ${picked.author}.` : ''}
      </p>
    </div>
  );
}

function FirstRun({
  onSample,
  projects,
  onCreated,
  onStartingPoint,
  onFolder,
  onJoinShared,
  needsTools,
}: {
  /** Plays the sample meeting (ADR-147), for someone who hasn't seen one yet. */
  onSample?: (() => void) | undefined;
  needsTools?: boolean;
  projects: ProjectSummary[];
  onCreated: (p: ProjectSummary) => void;
  onStartingPoint?: (from?: StartingFrom) => void;
  onFolder?: (p: PickedFolder) => void;
  onJoinShared?: () => void;
}) {
  return (
    <section className="nextup first">
      <OpenO size={380} className="oo-field nextup-field" />
      <h1>What do you want to work on?</h1>
      <p className="nextup-story">
        Say it in a sentence and you're on your way into your first meeting. Claude asks what it
        needs, then gets going before you meet again.
      </p>
      <StartProject
        projects={projects}
        onCreated={onCreated}
        onStartingPoint={onStartingPoint}
        onFolder={onFolder}
        onJoinShared={onJoinShared}
        labelHidden
        needsTools={needsTools}
        foot={
          // Said once, where it matters: the first time, before anything is built (H7).
          <p className="nextup-foot">
            Claude builds on this Mac while In the Loop is open (closing the window is fine). You
            get a notification when your next meeting is ready.{' '}
            {onSample && (
              <button type="button" className="link" onClick={onSample}>
                See a sample meeting
              </button>
            )}
          </p>
        }
      />
    </section>
  );
}
