import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { colorOf } from '../../../core/appearance';
import type { StageItem } from '../../../core/meeting/stage';
import {
  type BuildState,
  fromSummary,
  NO_BUILD,
  onBuildEvent,
  presentBuild,
} from '../../shared/build-state';
import {
  type CaptionLine,
  captionChunks,
  captionStep,
  chunkTimes,
  namesSpeaker,
} from '../../shared/captions';
import { addPending, cutLine, echo, requestId, retrying, settle } from '../../shared/chat';
import type {
  Answer,
  Ask,
  AudioStatus,
  CharterView,
  InLoopApi,
  JobView,
  MeetingKind,
  MeetingPlanView,
  OpenLinkInfo,
  Presence,
  PresenterStyle,
  ProjectSummary,
  PutBackChange,
  SampleApi,
  SessionLinkInfo,
  UiEvent,
  VoiceSettings,
  WorkItem,
} from '../../shared/ipc';
import { isAwayLink, isLoopLink, isStartLink } from '../../shared/ipc';
import { mergeJob } from '../../shared/job-chip';
import {
  frameKey,
  frameKeyAllowed,
  type KeyPress,
  type MeetingCommand,
  meetingKey,
} from '../../shared/keys';
import {
  type MeetingLayout,
  migrateLayout,
  readLayout,
  saveLayout,
  sideOf,
} from '../../shared/layout';
import {
  FLOOR_START,
  type FloorEvent,
  floorNextCheck,
  floorOf,
  floorStep,
  meterLevel,
  shownPresence,
  showsThinking,
} from '../../shared/meeting-floor';
import { barCanFade, micNotice, newlyOpen, usageIsHigh } from '../../shared/meeting-ui';
import { type Step, step, stillOpen } from '../../shared/nav';
import { ORB_HINT_KEY, type OrbBeat, orbView, pageMessage } from '../../shared/orb';
import { beatAfterStage, beatFromSpoken, orbPosition, startsSpeaking } from '../../shared/orb-feed';
import { ORB_MOTION } from '../../shared/orb-motion';
import { onPage, pageOf, samePage } from '../../shared/page';
import {
  countCmdClick,
  escAction,
  hintsFor,
  markFirstPoint,
  pinLabel,
  readHints,
} from '../../shared/pointer';
import { formatTime, formatWhen } from '../../shared/when';
import { Announcer, announce } from './Announcer';
import { OpenO } from './brand';
import { CharterCard } from './Charter';
import { ErrorNote, errorLine, messageOf } from './ErrorNote';
import { Explainer } from './Explainer';
import { Home } from './Home';
import {
  CamIcon,
  CcIcon,
  ChatIcon,
  CheckIcon,
  CloseIcon,
  LeaveIcon,
  LoopIcon,
  MicIcon,
  PlayIcon,
} from './icons';
import { JobChip } from './JobChip';
import { MoreMenu, Toast, type ToastNote, useIdle, useTileDrag } from './Layout';
import { GIVE_UP_MS, withTimeout } from './Loading';
import { pickerFor, RolePicker, StepPicker } from './LoopPickers';
import { anchorFor, type Look, toLook } from './look';
import { MicNotice, useStartNotice } from './MicNotice';
import { MoodboardScreen, type MoodTarget } from './Moodboard';
import { currentAppearance, firstName, MyAvatar, useMe } from './me';
import { cameraPrefs, media, nativeAudio, startCamera, stopCamera, webMicId } from './media';
import { Mic } from './mic';
import { useReducedMotion } from './motion';
import { Onboarding, onboarded } from './Onboarding';
import { OuterLoopHost } from './OuterLoop';
import { OrbStage } from './orb/OrbStage';
import { useListening } from './orb/useListening';
import { Agenda, Chat, type Line, type PanelTab, SidePanel, StageNav } from './Panel';
import { ApproveCard, PhoneMeetingBanner, requestPairing, usePhoneStatus } from './Phone';
import { PhoneGuideHost } from './PhoneGuide';
import { AudioLine, PreJoin } from './PreJoin';
import { Presence as PresenceView, savedPresenceStyle } from './presence/Presence';
import { useWidth } from './presenter';
import { type SettingsPane, SettingsWindow } from './Settings';
import { type RoomApi, sampleRoom } from './sample-bridge';
import { ClaudeTip, fireTip, showPhoneTip, useTip } from './Tips';
import { TooltipLayer } from './Tooltip';
import { TracePanel } from './TracePanel';
import { VOICE_FACES } from './voices';
import { type Device, useSlides, useStageHistory, WorkBar, WorkView } from './Work';
import { WorkFrames } from './WorkFrames';

declare global {
  interface Window {
    inloop: InLoopApi;
  }
}
/** The window has focus and it's in a frame showing the work (where forwarded keys come from). */
const focusInWork = () =>
  document.hasFocus() && document.activeElement instanceof HTMLIFrameElement;

const api = window.inloop;

type SampleFrom = 'welcome' | 'home' | 'settings';
/** The sample meeting's loop, as the room sees it (ADR-147). It exists nowhere else. */
const SAMPLE_PROJECT: ProjectSummary = {
  name: 'sample-meeting',
  title: 'Sample: Harbor Swim School',
  goal: '',
  openTasks: 0,
  doneTasks: 0,
  status: 'ready',
  loop: 'website',
  workCount: 0,
  changes: 0,
  openQuestions: 0,
};
/** Why something's off in the sample: one short line each, where the toasts go. */
const NOT_IN_SAMPLE = {
  mic: 'No mic in the sample. Just click along.',
  camera: 'No camera in the sample.',
  trace: 'In your own meetings, this shows Claude’s steps.',
};

type Usage = Extract<UiEvent, { type: 'usage' }>;
type Build = { status: string; note: string; lines: string[] };
type View =
  | { kind: 'lobby' }
  | {
      kind: 'onboarding';
      start?: 'welcome' | 'account' | 'voice' | 'pastwork';
      /** From the sample meeting: the whole setup, past its first screen. */
      afterSample?: boolean;
    }
  /** The sample meeting (ADR-147), and where to go back to. `done`: its end card. */
  | { kind: 'sample'; from: SampleFrom; done?: boolean }
  | { kind: 'prejoin'; link: SessionLinkInfo; loading?: boolean }
  | {
      kind: 'meeting';
      project: ProjectSummary;
      bookingId?: string;
      talk?: boolean;
      /** Taken over from the phone: already running, so the room replays it instead of starting. */
      attach?: Attach;
      /** A catch-up on work done on another Mac (ADR-091). */
      meetingKind?: MeetingKind;
    }
  | { kind: 'after'; project: ProjectSummary; bookingId?: string; meetingKind?: MeetingKind }
  | { kind: 'work'; project: ProjectSummary; start?: { path: string; present?: boolean } }
  /** Home's moodboards (ADR-056): one board, or the Inbox. */
  | { kind: 'moodboard'; start: MoodTarget };
/**
 * A phone meeting taken over (Phone.tsx): its events so far, and the ones that arrived since the
 * service answered, which the room takes once it's listening.
 */
type Attach = { events: UiEvent[]; take: () => UiEvent[] };
type StageState = {
  item: StageItem;
  segment?: string;
  url?: string;
  images?: Record<string, string>;
};

/** Controls whose own Space and Enter win over the meeting's (Codex 03). */
const CONTROLS =
  'button, a[href], summary, select, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemradio"], [role="option"], [role="checkbox"], [role="radio"], [role="switch"], [role="slider"]';

export function App() {
  // First run in the Mac app: set up the mic and pick Claude's voice before anything else.
  const [view, setView] = useState<View>(
    api.media && !onboarded() ? { kind: 'onboarding' } : { kind: 'lobby' },
  );
  // The trace viewer, optionally opened on the "why" of one commit.
  const [trace, setTrace] = useState<{ why?: string } | null>(null);
  // Only a string is a commit to explain. Home's Trace link passes its click event here, which
  // used to open the viewer on "why <event>" and show "not a commit or feedback id".
  const openTrace = useCallback(
    (why?: unknown) => setTrace(typeof why === 'string' && why ? { why } : {}),
    [],
  );
  const closeTrace = useCallback(() => setTrace(null), []);
  // The loop page open on Home (ADR-087). Kept here, so coming back from a meeting, the work or a
  // moodboard lands on the same loop's page.
  const [homeLoop, setHomeLoop] = useState<string | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const joinTicket = useRef(0);
  // Settings, over Home or the Work view; not over a meeting, whose mic the audio pane would take.
  const [settings, setSettings] = useState(false);
  /** The pane Settings opens on, when something asked for one (a tip's "Show the code"). */
  const [settingsPane, setSettingsPane] = useState<
    { pane: SettingsPane; at: number } | undefined
  >();
  const closeSettings = useCallback(() => {
    setSettings(false);
    setSettingsPane(undefined);
  }, []);
  const settingsAllowed = view.kind === 'lobby' || view.kind === 'work';
  // Settings and the trace viewer are both full-window dialogs that make the rest of the page
  // inert, so only one is up at a time: opening either closes the other.
  const openSettings = useCallback((pane?: SettingsPane) => {
    const k = viewRef.current.kind;
    if (k === 'lobby' || k === 'work') {
      setTrace(null);
      setSettingsPane(pane && { pane, at: Date.now() });
      setSettings(true);
    }
  }, []);
  // Leaving Home or Work (a calendar link opening a meeting) closes Settings, so it doesn't
  // reappear by itself when the meeting ends.
  useEffect(() => {
    if (!settingsAllowed) setSettings(false);
  }, [settingsAllowed]);

  // ⌘⇧D opens the trace viewer from anywhere. It sits over the room, so a meeting keeps going.
  // ⌘, opens Settings. Both are in the native menu bar too (Window › Trace, Settings…), which
  // sends them as `menu` events when the page didn't take the key itself.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && e.shiftKey && e.key.toLowerCase() === 'd') {
        // The sample has no trace; its room says so.
        if (viewRef.current.kind === 'sample') return;
        e.preventDefault();
        setSettings(false);
        setTrace((t) => (t ? null : {}));
      } else if (e.metaKey && !e.shiftKey && !e.altKey && e.key === ',') {
        e.preventDefault();
        openSettings();
      }
    };
    window.addEventListener('keydown', onKey);
    const off = api.onEvent((e) => {
      if (e.type !== 'menu') return;
      if (e.command === 'trace' && viewRef.current.kind !== 'sample') {
        setSettings(false);
        setTrace((t) => t ?? {});
      }
      if (e.command === 'settings') openSettings();
    });
    return () => {
      window.removeEventListener('keydown', onKey);
      off();
    };
  }, [openSettings]);

  // The Mac app needs a way to reach Claude before anything else works (ADR-002).
  useEffect(() => {
    void api.account?.status().then((s) => {
      // No way to reach Claude, or Claude Code itself is gone or too old: fix that first.
      if ((s.mode === 'none' || !s.claudeCode || s.outdated) && viewRef.current.kind === 'lobby') {
        setView({ kind: 'onboarding', start: 'account' });
      }
    });
  }, []);

  // A calendar link (inloop://session/…) opens that meeting's pre-join screen, unless you're
  // already in a meeting or the build after one. A starting point's link opens its review.
  const [away, setAway] = useState<{ text: string; n: number }>();
  const [startLink, setStartLink] = useState<{ link: string; n: number }>();
  useEffect(() => {
    const show = (link: OpenLinkInfo) => {
      const k = viewRef.current.kind;
      // A loop's page is Home, so it can also leave the Work view or a moodboard (B12).
      const away = isLoopLink(link) && (k === 'work' || k === 'moodboard');
      // The sample gives way too: nothing in it is lost.
      if (k !== 'lobby' && k !== 'prejoin' && k !== 'onboarding' && k !== 'sample' && !away) return;
      // A blog post's starting point (ADR-065): Home opens its review card.
      if (isStartLink(link)) {
        setView({ kind: 'lobby' });
        setStartLink({ link: link.start.from, n: Date.now() });
        return;
      }
      // A stopped build's notification (B12): the loop's own page, with Try again.
      if (isLoopLink(link)) {
        setView({ kind: 'lobby' });
        setHomeLoop(link.loop);
        return;
      }
      // Its loop is archived or deleted (ADR-145): Home says so.
      if (isAwayLink(link)) {
        setView({ kind: 'lobby' });
        setHomeLoop(null);
        setAway({ text: link.away, n: Date.now() });
        return;
      }
      setView({ kind: 'prejoin', link });
    };
    const off = api.onEvent((e) => {
      if (e.type === 'open-link') show(e.link);
    });
    void api.pendingLink().then((l) => {
      if (l) show(l);
    });
    return off;
  }, []);

  // The companion phone: its Approve card, and the banner while a meeting runs from it.
  const [phone] = usePhoneStatus();
  const takeOver = useCallback(async () => {
    const voice = await api.getVoice().catch(() => null);
    const talk = voice?.talk !== false;
    const r = await api.takeover!(talk);
    // Events after the answer are new; the room takes them after the replay, in order.
    const later: UiEvent[] = [];
    const off = api.onEvent((e) => later.push(e));
    const take = () => {
      off();
      return later.splice(0);
    };
    setSettings(false);
    setTrace(null);
    setView({ kind: 'meeting', project: r.project, talk, attach: { events: r.events, take } });
  }, []);

  /**
   * Home's join (and the Outer Loop's Open): the pre-join screen at once, details as they come.
   * `catch-up`: the short meeting on work done on another Mac (ADR-091).
   */
  const joinFromHome = useCallback((p: ProjectSummary, meetingKind?: MeetingKind) => {
    // Show the pre-join screen at once from what Home already knows, so the click
    // answers immediately and the mic check starts; the meeting's details fill in when
    // they arrive. Only the latest pick counts, and only while still on that screen.
    const ticket = ++joinTicket.current;
    const provisional: SessionLinkInfo = {
      project: p,
      meetingId: '',
      status: 'now',
      agenda: [],
      changes: 0,
      ...(meetingKind === 'catch-up' && { kind: meetingKind }),
    };
    setView({ kind: 'prejoin', link: provisional, loading: true });
    // Checked against the latest queued view, not viewRef (which updates on render): a
    // fast answer can land before the provisional screen renders, and a calendar link
    // can replace it before this answer arrives (Codex review).
    const fill = (link: SessionLinkInfo) =>
      setView((v) =>
        ticket === joinTicket.current && v.kind === 'prejoin' && v.link === provisional
          ? { kind: 'prejoin', link }
          : v,
      );
    // A slow or failed answer still lets them join, with what Home knew.
    withTimeout(
      meetingKind === 'catch-up'
        ? api.joinInfo(p.name, undefined, meetingKind)
        : api.joinInfo(p.name),
      GIVE_UP_MS,
      'slow',
    ).then(fill, () => fill(provisional));
  }, []);

  const inRoom = view.kind === 'meeting' || view.kind === 'after';
  // The sample meeting (ADR-147), offered where the app can play it.
  const seeSample = (from: SampleFrom) =>
    api.sample
      ? () => {
          setSettings(false);
          setView({ kind: 'sample', from });
        }
      : undefined;
  /** Out of the sample, back to the screen it was opened from. */
  const leaveSample = (from: SampleFrom) => {
    setView(from === 'welcome' ? { kind: 'onboarding' } : { kind: 'lobby' });
    if (from === 'settings') {
      setSettingsPane({ pane: 'about', at: Date.now() });
      setSettings(true);
    }
  };
  return (
    <>
      {view.kind === 'onboarding' && (
        <Onboarding
          {...(view.start && { start: view.start })}
          {...(view.afterSample && { afterSample: true })}
          onSample={seeSample('welcome')}
          onDone={() => setView({ kind: 'lobby' })}
        />
      )}
      {view.kind === 'sample' &&
        (view.done ? (
          <SampleEnd
            setUp={!onboarded()}
            onStart={() =>
              setView(onboarded() ? { kind: 'lobby' } : { kind: 'onboarding', afterSample: true })
            }
            onAgain={() => setView({ kind: 'sample', from: view.from })}
          />
        ) : (
          <SampleMeeting
            sample={api.sample!}
            onFinished={() => setView({ ...view, done: true })}
            onLeft={() => leaveSample(view.from)}
          />
        ))}
      {view.kind === 'lobby' && (
        <Home
          onStart={joinFromHome}
          onCatchUp={(p) => joinFromHome(p, 'catch-up')}
          onSettings={() => openSettings()}
          onSample={seeSample('home')}
          onWork={(p, start) => setView({ kind: 'work', project: p, ...(start && { start }) })}
          onMoodboard={(board) => setView({ kind: 'moodboard', start: { board } })}
          startLink={startLink}
          away={away}
          loop={homeLoop}
          onLoop={setHomeLoop}
        />
      )}
      {view.kind === 'moodboard' && (
        <MoodboardScreen start={view.start} onBack={() => setView({ kind: 'lobby' })} />
      )}
      {view.kind === 'work' && (
        <WorkView
          // A piece opened from the library starts the view again on it.
          key={`${view.project.name}:${view.start?.path ?? ''}`}
          project={view.project}
          onBack={() => setView({ kind: 'lobby' })}
          onJoin={() => joinFromHome(view.project)}
          {...(view.start && { start: view.start })}
        />
      )}
      {view.kind === 'prejoin' && (
        <PreJoin
          link={view.link}
          loading={!!view.loading}
          onJoin={({ bookingId, talk }) =>
            setView({
              kind: 'meeting',
              project: view.link.project,
              talk,
              ...(bookingId && { bookingId }),
              ...(view.link.kind === 'catch-up' && { meetingKind: 'catch-up' as const }),
            })
          }
          onBack={() => setView({ kind: 'lobby' })}
          onConnect={() => setView({ kind: 'onboarding', start: 'account' })}
        />
      )}
      {inRoom && (
        <Meeting
          key={view.project.name}
          project={view.project}
          {...(view.bookingId && { bookingId: view.bookingId })}
          talk={view.kind !== 'meeting' || view.talk !== false}
          {...(view.kind === 'meeting' && view.attach && { attach: view.attach })}
          {...(view.meetingKind && { meetingKind: view.meetingKind })}
          after={view.kind === 'after'}
          onEnded={() => setView({ ...view, kind: 'after' })}
          onDone={() => setView({ kind: 'lobby' })}
          onTrace={openTrace}
        />
      )}
      {trace && (
        <TracePanel
          {...(inRoom && { project: view.project.name })}
          {...(trace.why && { why: trace.why })}
          onClose={closeTrace}
        />
      )}
      {settings && settingsAllowed && (
        <SettingsWindow
          {...(settingsPane && { pane: settingsPane.pane, paneAt: settingsPane.at })}
          onClose={closeSettings}
          onSample={seeSample('settings')}
          onPastWork={() => {
            setSettings(false);
            setView({ kind: 'onboarding', start: 'pastwork' });
          }}
        />
      )}
      {phone?.live && !inRoom && view.kind !== 'onboarding' && (
        <PhoneMeetingBanner live={phone.live} onTakeOver={takeOver} />
      )}
      {/* In Settings the Phone pane shows it in place (the rest of the window is inert). */}
      {phone?.approval && !settings && (
        <ApproveCard approval={phone.approval} floating key={phone.approval.invite} />
      )}
      {/* The Outer Loop (ADR-069): a sheet from Home's card, an empty state's offer, or the end
          of onboarding; wherever Settings can show, since About me's offer opens it. Opening it
          closes Settings. */}
      {(settingsAllowed || view.kind === 'moodboard' || view.kind === 'onboarding') && (
        <OuterLoopHost
          onOpen={() => setSettings(false)}
          onJoin={joinFromHome}
          onPastWork={() => {
            setSettings(false);
            setView({ kind: 'onboarding', start: 'pastwork' });
          }}
        />
      )}
      {/* The iPhone guide (ADR-066), from any "Show me how". Its pairing step opens Settings ›
          Your phone and makes a code, where Settings can open. */}
      <PhoneGuideHost
        onPair={
          settingsAllowed
            ? () => {
                requestPairing();
                openSettings('phone');
              }
            : undefined
        }
      />
      <TooltipLayer />
      <Announcer />
    </>
  );
}

// ── The sample meeting (ADR-147) ─────────────────────────────────────────────────────────

/** The real meeting room, playing the sample. Closing it any way at all ends the sample. */
function SampleMeeting(props: { sample: SampleApi; onFinished: () => void; onLeft: () => void }) {
  const on = useRef(props);
  on.current = props;
  const [room] = useState(() =>
    sampleRoom(
      { sample: props.sample, onEvent: api.onEvent, getVoice: api.getVoice },
      (finished) => (finished ? on.current.onFinished() : on.current.onLeft()),
    ),
  );
  // Gone from the screen some other way (a calendar link): it ends too.
  useEffect(() => () => void on.current.sample.leave().catch(() => undefined), []);
  return (
    <Meeting
      project={SAMPLE_PROJECT}
      sample={room}
      talk={false}
      after={false}
      onEnded={props.onFinished}
      onDone={props.onLeft}
      onTrace={() => undefined}
    />
  );
}

/** The sample's end: what it showed, and the one next step. */
function SampleEnd(props: {
  /** Setup hasn't been done yet, so that comes first. */
  setUp: boolean;
  onStart: () => void;
  onAgain: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
  }, []);
  return (
    <div className="room call ended">
      <div className="room-top" data-drag-region />
      <main className="after-card sample-end" aria-labelledby="sample-end-title">
        <div className="after-orb" aria-hidden="true">
          <OpenO size={76} state="close" />
        </div>
        <p className="after-project">End of the sample</p>
        <h1 id="sample-end-title" ref={title} tabIndex={-1}>
          Now try it with your own work
        </h1>
        <p className="sample-end-note">
          You talk with Claude for a few minutes. It builds on this Mac after you hang up, and shows
          you what changed next time. A website, a deck, a plan: whatever you’re working on.
        </p>
        <div className="after-leave">
          <button type="button" className="quiet" onClick={props.onAgain}>
            Watch it again
          </button>
          <button type="button" className="join" onClick={props.onStart}>
            {props.setUp ? 'Set up and start your own' : 'Start your own'}
          </button>
        </div>
        {props.setUp && (
          <p className="after-share-note">
            Next: connect Claude, with a Claude plan or an API key.
          </p>
        )}
      </main>
    </div>
  );
}

// ── Meeting ──────────────────────────────────────────────────────────────────────────────

function Meeting(props: {
  project: ProjectSummary;
  /** The sample meeting's bridge (ADR-147): the same room, with no loop, mic or camera. */
  sample?: RoomApi;
  bookingId?: string;
  /** False: joined without the mic, to listen or read and type (#25). */
  talk: boolean;
  /** Taken over from the phone: replay these instead of starting a meeting. */
  attach?: Attach;
  /** A catch-up on work done on another Mac (ADR-091). */
  meetingKind?: MeetingKind;
  after: boolean;
  onEnded: () => void;
  onDone: () => void;
  onTrace: (why?: string) => void;
}) {
  const { project } = props;
  const sample = Boolean(props.sample);
  // Everything the room asks for goes through this one: the app's bridge, or the sample's.
  const api: RoomApi = props.sample ?? window.inloop;
  const [lines, setLines] = useState<Line[]>([]);
  const [stage, setStage] = useState<StageState | null>(null);
  const [booked, setBooked] = useState<{ meetingId: string; when: string } | null>(null);
  const [muted, setMuted] = useState(false);
  // Typed something, or closed it: the start's "Claude can't hear you" has done its job.
  const [typedOnce, setTypedOnce] = useState(false);
  const [noticeClosed, setNoticeClosed] = useState(false);
  // Whether the mic is in use: off when joined without it, until the person turns it on.
  const [micOn, setMicOn] = useState(props.talk);
  const micOnRef = useRef(micOn);
  micOnRef.current = micOn;
  // How Claude works on this project (ADR-042). The person changes it by saying so; the chip
  // follows, with one brief highlight so the change is seen.
  const [mode, setMode] = useState<{ chip: string; changed: boolean } | null>(
    project.modeChip ? { chip: project.modeChip, changed: false } : null,
  );
  useEffect(() => {
    if (!mode?.changed) return;
    const t = setTimeout(() => setMode((m) => (m ? { ...m, changed: false } : m)), 2400);
    return () => clearTimeout(t);
  }, [mode]);
  // The loop charter (ADR-055): on stage in the kickoff, filling in as the host saves parts.
  const [charter, setCharter] = useState<CharterView | null>(null);
  useEffect(() => {
    void api
      .charter?.(project.name)
      .then(setCharter)
      .catch(() => {});
  }, [api, project.name]);
  const [audio, setAudio] = useState<AudioStatus | null>(null);
  const [camOn, setCamOn] = useState(!sample && cameraPrefs.on);
  const selfView = useRef<HTMLVideoElement>(null);
  const typeBox = useRef<HTMLTextAreaElement>(null);
  const chatButton = useRef<HTMLButtonElement>(null);
  const [panelOpen, setPanelOpen] = useState(() => {
    // The sample is watched and clicked through, so nothing covers it.
    if (sample) return false;
    // Without the mic, the chat is how you take part, so it starts open.
    if (!props.talk) return true;
    try {
      // Captions carry the conversation, so the panel starts closed, as in a call.
      return localStorage.getItem('inloop.panel') === 'open';
    } catch {
      return false;
    }
  });
  const [panelTab, setPanelTab] = useState<PanelTab>(() => {
    try {
      return !props.talk || localStorage.getItem('inloop.panelTab') !== 'agenda'
        ? 'chat'
        : 'agenda';
    } catch {
      return 'chat';
    }
  });
  const setPanel = (open: boolean, tab?: PanelTab) => {
    setPanelOpen(open);
    if (tab) setPanelTab(tab);
    if (sample) return;
    try {
      // Only a voice meeting's choice is remembered; a chat meeting always opens on the chat.
      if (micOnRef.current) localStorage.setItem('inloop.panel', open ? 'open' : 'closed');
      if (tab) localStorage.setItem('inloop.panelTab', tab);
    } catch {
      // Not remembered; fine.
    }
  };
  // How the meeting is laid out: your own tile shown or hidden, and which corner of the stage the
  // tiles sit in. Remembered on this Mac. (A Mac that remembered People big moves to the work.)
  const [layout, setLayoutState] = useState<MeetingLayout>(() => {
    migrateLayout(localStorage);
    return readLayout(localStorage);
  });
  const setLayout = (next: MeetingLayout) => {
    setLayoutState(next);
    if (!sample) saveLayout(localStorage, next);
  };
  // The stage's box: the orb presenter measures the room it has to move in from here.
  const stageBox = useRef<HTMLElement>(null);
  const tileDrag = useTileDrag(
    layout.corner,
    (corner) => setLayout({ ...layout, corner }),
    stageBox,
  );
  const [captionsOn, setCaptionsOn] = useState(true);
  const [clock, setClock] = useState(() => formatTime(new Date()));
  useEffect(() => {
    const t = setInterval(() => setClock(formatTime(new Date())), 15_000);
    return () => clearInterval(t);
  }, []);
  const [ask, setAsk] = useState<Ask | null>(null);
  const askIdRef = useRef<string | null>(null);
  askIdRef.current = ask?.id ?? null;
  const [decided, setDecided] = useState<string>('');
  const [presence, setPresenceState] = useState<Presence>('thinking');
  const [usage, setUsage] = useState<Usage | null>(null);
  // This project's build after the meeting, from its own events only (Codex 23).
  const [build, setBuild] = useState<BuildState>(NO_BUILD);
  const [retryingBuild, setRetryingBuild] = useState(false);
  // The meeting couldn't start, or stopped without ending: said on the stage, with Retry and
  // Back, instead of "Getting the meeting ready" and Thinking forever (Codex 08).
  const [failure, setFailure] = useState<{ title: string; message: string } | null>(null);
  // A choice being sent, so it's sent once (Codex 07), and why the last one didn't go.
  const [answering, setAnswering] = useState<string | null>(null);
  // Which option is being sent, so a role or step card can close its loop on it (ADR-055).
  const [chosen, setChosen] = useState('');
  const answeringRef = useRef<string | null>(null);
  const [answerError, setAnswerError] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [voice, setVoice] = useState<VoiceSettings | null>(null);
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const [presenceStyle] = useState(savedPresenceStyle);
  // Where Claude presents (#38): its tile, or in the work as the orb. Its own state, not part of
  // `voice`, so changing it mid-meeting doesn't restart the mic.
  const [presenter, setPresenterState] = useState<PresenterStyle>('orb');
  const setPresenter = (style: PresenterStyle) => {
    setPresenterState(style);
    void api.setVoice({ presenter: style }).catch(() => undefined);
  };
  // The prepared beat being said now, from the speech itself (never matched on text).
  const [orbBeat, setOrbBeat] = useState<OrbBeat | null>(null);
  const beatN = useRef(0);
  // Bumped when Claude starts speaking (a hop) and when a decision is made (a little celebration).
  const [orbHop, setOrbHop] = useState(0);
  const [orbCelebrate, setOrbCelebrate] = useState(0);
  // Put it back (#29): what the stage's chip offers now, and a rewind when it's done. While the
  // rewind plays (and the before/after wipes back), the next stage waits for it.
  const [putOffer, setPutOffer] = useState<PutBackChange | null>(null);
  /** What Claude is looking into in the background (ADR-093), for the chip in the lane. */
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [putBusy, setPutBusy] = useState(false);
  const [putNote, setPutNote] = useState('');
  const [orbRewind, setOrbRewind] = useState(0);
  const rewindUntil = useRef(0);
  const lastSpoken = useRef(0);
  const reducedMotion = useReducedMotion();
  const reducedRef = useRef(reducedMotion);
  reducedRef.current = reducedMotion;
  const stageWidth = useWidth(stageBox);
  const [plan, setPlan] = useState<MeetingPlanView | null>(null);
  // The Work shelf on stage: what Claude made, a small browser over it.
  const [work, setWork] = useState<WorkItem[]>([]);
  const [device, setDevice] = useState<Device>('desktop');
  const [reloadKey, setReloadKey] = useState(0);
  /** A reload of the page the frame had moved on to (a link, a slide), while that stage is up. */
  const [reloadAt, setReloadAt] = useState<{ stage: string; url: string } | null>(null);
  /** Where the page was scrolled when it asked to be reloaded, for the fresh frame. */
  const reloadScroll = useRef<{ x: number; y: number } | null>(null);
  const stageHistory = useStageHistory();
  const origin = useRef('');
  const [current, setCurrent] = useState<string>('');
  const currentRef = useRef(current);
  currentRef.current = current;
  const [seen, setSeen] = useState<Set<string>>(() => new Set());
  // Decisions moved past without an answer (#36), and those answered, by plan segment.
  const [openCalls, setOpenCalls] = useState<string[]>([]);
  const decidedSegs = useRef<Set<string>>(new Set());
  const askSegment = useRef('');
  const [navHint, setNavHint] = useState(false);
  // Off: Claude's replies are shown, not spoken, and you read along (play any line to hear it).
  const [speaking, setSpeakingState] = useState(true);
  // With the voice on, the captions follow the voice: Claude's sentence as its sound starts, your
  // words live as you talk, two lines at most (captions.ts). The whole reply is in the transcript.
  const [caps, setCaps] = useState<CaptionLine[]>([]);
  const capN = useRef(0);
  const addCaption = (e: Parameters<typeof captionStep>[1]) =>
    setCaps((c) => captionStep(c, e, ++capN.current));
  // A long sentence's later caption parts, waiting for their moment in the voice (captions.ts).
  const capParts = useRef<ReturnType<typeof setTimeout>[]>([]);
  const dropCapParts = () => {
    for (const t of capParts.current) clearTimeout(t);
    capParts.current = [];
  };
  /** Claude's sentence as its sound starts: in parts if it's too long for the two lines. */
  const captionSpoken = (text: string, ms?: number) => {
    dropCapParts();
    const parts = captionChunks(text);
    const times = chunkTimes(parts, ms);
    parts.forEach((part, i) => {
      if (i === 0) addCaption({ type: 'spoken', text: part });
      else
        capParts.current.push(
          setTimeout(() => addCaption({ type: 'spoken', text: part }), times[i]),
        );
    });
  };
  // After a move the old words don't caption the new section; the next line brings captions back.
  const [capCut, setCapCutState] = useState(false);
  const setCapCut = (cut: boolean) => {
    setCapCutState(cut);
    if (cut) {
      dropCapParts();
      addCaption({ type: 'cut' });
    }
  };
  // Who has the floor (meeting-floor.ts): the service's presence, corrected by when Claude's
  // voice really sounds and by the shell's word on your speech. One speaker at a time.
  const [floorT, setFloorT] = useState(FLOOR_START);
  const floorEvent = useCallback(
    (e: FloorEvent) => setFloorT((t) => floorStep(t, e, Date.now())),
    [],
  );
  const setPresence = useCallback(
    (p: Presence) => {
      setPresenceState(p);
      floorEvent({ type: 'presence', presence: p });
    },
    [floorEvent],
  );
  // Bumped when the floor's view changes with no event (the "Thinking…" line appearing).
  const [floorTick, setFloorTick] = useState(0);
  const [level, setLevel] = useState(0);
  const { name: myName, appearance } = useMe();
  const myColor = appearance.color;
  const [hearing, setHearing] = useState(false);
  // Pointing is the default while work is on stage (#20): a click on the work points, and
  // buttons, links and fields work with a plain click (⌥-click points at one of those).
  // The Point button turns it off for a stretch (filling in a form, say).
  const [pointing, setPointing] = useState(true);
  const [pointed, setPointed] = useState<Look | null>(null);
  // What the person is looking at on the site, sent with every line (no click needed).
  const looking = useRef<Look | null>(null);
  // The page the stage's frame is showing now, as the frame reports it: a link followed inside
  // it changes this, not just a page the app opened (Codex 22).
  const shown = useRef('');
  /**
   * The frame is showing a page. On another page than before, what the pointer was over and a
   * point made there no longer apply, so they're dropped at once rather than sent with the next
   * turn. Reads and writes refs and state only, so any render's copy will do.
   */
  const showing = (page: string, tell = true): boolean => {
    const was = shown.current;
    shown.current = page;
    if (samePage(was, page)) return false;
    looking.current = null;
    if (pointedRef.current && !onPage(pointedRef.current, page)) setPointed(null);
    // The meeting's position follows (position.ts), unless the move came from it.
    if (tell) void api.showingPage?.(page).catch(() => undefined);
    return true;
  };
  /** The last meeting-position generation a stage event carried. */
  const posGen = useRef(0);
  const [draft, setDraft] = useState('');
  const [micError, setMicError] = useState('');
  const mic = useRef<Mic | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const slides = useSlides(frame);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const slideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const afterRef = useRef(props.after);
  afterRef.current = props.after;
  const turnOnMicRef = useRef<() => void>(() => undefined);
  const pointedRef = useRef(pointed);
  pointedRef.current = pointed;
  const stageRef = useRef(stage);
  stageRef.current = stage;
  const presenceRef = useRef(presence);
  presenceRef.current = presence;
  const pointingRef = useRef(pointing);
  pointingRef.current = pointing;
  /** Esc: stops Claude while it talks or writes; with Claude idle, takes your ring away. */
  const escapeRef = useRef(() => {});
  escapeRef.current = () => {
    const what = escAction(presenceRef.current, Boolean(pointedRef.current));
    if (what === 'stop') void api.stopSpeaking();
    else if (what === 'clear') setPointed(null);
  };

  const onEventRef = useRef<(e: UiEvent) => void>(() => undefined);
  // Meeting events from the main process.
  // biome-ignore lint/correctness/useExhaustiveDependencies: subscribe and start once per meeting
  useEffect(() => {
    const onEvent = (e: UiEvent) => {
      switch (e.type) {
        case 'host':
          setLines((l) => [...l, { who: 'host', text: e.text }]);
          setCapCut(false);
          break;
        case 'host-cut':
          // You cut Claude off: the chat shows what was said and marks the rest; the caption
          // says you cut in.
          setLines((l) => cutLine(l, e));
          dropCapParts();
          addCaption({ type: 'cut-in' });
          break;
        case 'spoken':
          captionSpoken(e.text, e.ms);
          floorEvent({ type: 'spoken' });
          setCapCut(false);
          // A prepared beat moves the orb; anything else Claude says is the plain blob.
          setOrbBeat(beatFromSpoken(e, ++beatN.current));
          {
            const now = Date.now();
            if (startsSpeaking(e, now - lastSpoken.current)) setOrbHop((h) => h + 1);
            lastSpoken.current = now;
          }
          break;
        case 'you':
          dropCapParts();
          addCaption({ type: 'you', text: e.text });
          floorEvent({ type: 'you' });
          setCapCut(false);
          // The native shell attached the pointed element to that spoken turn; it's used now.
          if (api.nativeVoice && e.target && !e.id) setPointed(null);
          // A typed message's echo confirms it in place; a spoken turn is added.
          setLines((l) => echo(l, e));
          break;
        case 'note':
          setLines((l) => [...l, { who: 'note', text: e.text.replace(/^\[builder\]\s*/, '') }]);
          // Something the person has to know now (their words weren't heard): on the stage too.
          if (e.show) setToast({ id: `note-${Date.now()}`, text: e.text, ms: 8000 });
          break;
        case 'plan':
          setPlan(e);
          void api
            .workList(project.name)
            .then(setWork)
            .catch(() => undefined);
          break;
        case 'speaking':
          setSpeakingState(e.on);
          addCaption({ type: 'cut' });
          floorEvent({ type: 'speaking', on: e.on });
          // Turning the voice off mid-meeting makes it a chat: the replies are read there.
          if (!e.on) {
            setPanelOpen(true);
            setPanelTab('chat');
          }
          break;
        case 'put-back-offer':
          setPutOffer(e.change);
          setPutNote('');
          break;
        case 'job':
          setJobs((j) => mergeJob(j, e.job));
          // Said: its fuller answer and where it came from go in the chat, under the words.
          if (e.job.state === 'said' && e.job.detail) {
            const about = e.job.topic ? ` on ${e.job.topic}` : '';
            const sources = e.job.sources?.length
              ? ` Sources: ${e.job.sources.map((s) => s.ref).join(', ')}.`
              : '';
            const text = `Claude's notes${about}: ${e.job.detail}${sources}`;
            setLines((l) => (l.some((x) => x.text === text) ? l : [...l, { who: 'note', text }]));
          }
          break;
        case 'put-back':
          announce(e.bringBack ? `Brought back: ${e.label}` : `Put back: ${e.label}`);
          setPutOffer(e.undo);
          setPutNote('');
          setOrbRewind((r) => r + 1);
          if (!reducedRef.current) rewindUntil.current = Date.now() + ORB_MOTION.rewind;
          break;
        case 'preview':
          // Where the work is served, so the Work menu can open a piece before the site has
          // been on stage.
          origin.current = new URL(e.url).origin;
          break;
        case 'stage': {
          // A rewind is playing (put it back): the page as it was comes up once it's done.
          const wait = rewindUntil.current - Date.now();
          if (wait > 0) {
            setTimeout(() => onEventRef.current(e), wait);
            break;
          }
          // The meeting position's generation (position.ts): an older move never lands late.
          if (e.gen !== undefined) {
            if (e.gen < posGen.current) break;
            posGen.current = e.gen;
          }
          // A slide move on the deck that's up: the deck is already there (it moved first).
          if (e.slide && e.url && samePage(pageOf(e.url), shown.current)) break;
          if (e.segment) {
            const id = e.segment;
            // Now, not on the next render: an ask can arrive in the same tick (Codex review).
            currentRef.current = id;
            setCurrent(id);
            setSeen((x) => new Set(x).add(id));
          }
          // A decision appears as a card over the stage, so the work stays visible behind it.
          if (e.item.kind === 'decision') break;
          // A new page or section: what the orb pointed at belongs to the old one, unless it's
          // the arriving section's own beat (with the voice off it lands before the stage does).
          setOrbBeat((b) => beatAfterStage(b, { ...(e.segment && { segment: e.segment }) }));
          if (e.url) {
            // A new move on stage: a reload's "the page it had moved on to" belonged to the last
            // one, even when this one opens the same URL (Codex review).
            setReloadAt(null);
            origin.current = new URL(e.url).origin;
            showing(pageOf(e.url), false);
            stageHistory.push(pageOf(e.url));
            // A new page: the deck (if it is one) reports its slide once it loads, and a slide
            // move still waiting to be told belongs to the old one.
            slides.setSlide(null);
            clearTimeout(slideTimer.current);
          }
          setStage({
            item: e.item,
            ...(e.segment && { segment: e.segment }),
            ...(e.url && { url: e.url }),
            ...(e.images && { images: e.images }),
          });
          setDecided('');
          break;
        }
        case 'segment': {
          const id = e.segment;
          currentRef.current = id;
          setCurrent(id);
          setSeen((x) => new Set(x).add(id));
          break;
        }
        case 'booked':
          setBooked({ meetingId: e.meetingId, when: e.when });
          break;
        case 'mode':
          setMode({ chip: e.chip, changed: true });
          break;
        case 'charter':
          setCharter(e.charter);
          break;
        case 'mic':
          setLevel(e.level);
          setHearing(e.hearing);
          break;
        case 'muted-talk':
          // Talking while muted (ADR-092): Claude may say so, beside the mic.
          fireTip('meeting-muted-talk');
          break;
        case 'audio':
          setAudio(e);
          // No microphone: typing is the way to talk, so open the panel with the type box.
          if (e.mic === 'denied' || e.mic === 'error') setPanelOpen(true);
          break;
        case 'ask':
          announce(
            e.ask.kind === 'choice'
              ? `Claude asks: ${e.ask.question} ${e.ask.options.map((o) => `${o.id}, ${o.label}.`).join(' ')}`
              : e.ask.kind === 'confirm'
                ? `Claude asks: does this sound right? ${e.ask.summary}`
                : e.ask.kind === 'folder'
                  ? `Claude asks for a folder: ${e.ask.what}`
                  : 'Claude asks: how useful was this meeting?',
          );
          setAsk(e.ask);
          setDecided('');
          // A new question starts unlocked, without the last one's error.
          answeringRef.current = null;
          setAnswering(null);
          setAnswerError('');
          askSegment.current = currentRef.current;
          break;
        case 'answered':
          // Only the question on screen: a late click on an older card mustn't take a newer one down.
          if (askIdRef.current && askIdRef.current !== e.id) break;
          if (e.text) announce(e.text);
          setAsk(null);
          setDecided(e.text);
          // Answered, not skipped (a skip comes back with no text): that call is made.
          if (e.text) setOrbCelebrate((c) => c + 1);
          if (e.text && askSegment.current) {
            const id = askSegment.current;
            decidedSegs.current.add(id);
            setOpenCalls((o) => o.filter((x) => x !== id));
          }
          break;
        case 'presence':
          setPresence(e.presence);
          break;
        // The Mac shell's word on your speech (ADR-071): live words while you talk, then sent to
        // be understood, dropped, or cutting Claude off.
        case 'you-partial':
          dropCapParts();
          addCaption({ type: 'you-partial', text: e.text });
          setCapCut(false);
          break;
        case 'utterance':
          floorEvent({ type: 'utterance', state: e.state });
          if (e.state === 'dropped') addCaption({ type: 'dropped' });
          if (e.state === 'barge-in') announce('Claude stopped to listen.');
          break;
        case 'usage':
          setUsage(e);
          break;
        case 'meeting-ended':
          setAsk(null);
          // The host stopped answering: the stage says so, with Try again, not "That's a wrap".
          if (e.failed) {
            setPresence('idle');
            setFailure({
              title: 'The meeting stopped',
              message: `${errorLine(e.failed)} What you said so far is saved.`,
            });
            break;
          }
          announce('The meeting has ended.');
          props.onEnded();
          break;
        case 'build':
          // Another project's build is not this meeting's (Codex 23).
          if (e.project !== project.name) break;
          if (e.status === 'done') announce('Ready for your next meeting.');
          if (e.status === 'failed') announce('The build stopped.');
          setBuild((b) => onBuildEvent(b, e, project.name));
          break;
        case 'error':
          setLines((l) => [...l, { who: 'note', text: errorLine(e.message) }]);
          // The meeting stopped without ending: say so where you're looking, not only in a
          // chat that's usually closed, and stop showing Claude as thinking.
          if (!afterRef.current) {
            setPresence('idle');
            setFailure({
              title: startedRef.current ? 'The meeting stopped' : "Couldn't start the meeting",
              message:
                startedRef.current && !sample
                  ? `${errorLine(e.message)} What you said so far is saved.`
                  : errorLine(e.message),
            });
          }
          break;
      }
    };
    onEventRef.current = onEvent;
    const off = api.onEvent(onEvent);
    void api.getVoice().then((v) => {
      setVoice(v);
      setPresenterState(v.presenter ?? 'orb');
    });
    if (props.attach) {
      // Taken over from the phone: the meeting is already running, so the room catches up.
      startedRef.current = true;
      for (const e of [...props.attach.events, ...props.attach.take()]) onEvent(e);
    } else start();
    return off;
  }, []);

  /** Starts (or, after a failure, starts again) this meeting. */
  const startedRef = useRef(false);
  const start = () => {
    setFailure(null);
    setPresence('thinking');
    startedRef.current = false;
    // A catch-up says so; a regular meeting starts exactly as it always has.
    (props.meetingKind === 'catch-up'
      ? api.startMeeting(project.name, props.bookingId, micOnRef.current, { kind: 'catch-up' })
      : api.startMeeting(project.name, props.bookingId, micOnRef.current)
    )
      .then(() => {
        startedRef.current = true;
      })
      .catch((err: unknown) => {
        setPresence('idle');
        setFailure({
          title: "Couldn't start the meeting",
          message: errorLine(err, 'Something went wrong while starting it.'),
        });
      });
  };

  // The end screen starts from this project's build as the service has it, until its own
  // events say more (Codex 23).
  useEffect(() => {
    if (!props.after) return;
    let alive = true;
    void api
      .listProjects()
      .then((ps) => {
        const p = ps.find((x) => x.name === project.name);
        if (alive && p) setBuild((b) => fromSummary(b, p));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [api, props.after, project.name]);
  const retryBuild = () => {
    if (retryingBuild || !api.retryBuild) return;
    setRetryingBuild(true);
    api
      .retryBuild(project.name)
      .then((r) => {
        if (r.building) setBuild((b) => ({ phase: 'building', lines: b.lines }));
      })
      .catch((err: unknown) =>
        setBuild((b) => ({
          ...b,
          lines: [...b.lines, errorLine(err, "Couldn't start it again.")],
        })),
      )
      .finally(() => setRetryingBuild(false));
  };

  // ── Who has the floor (ADR-071) ──────────────────────────────────────────────────────────────
  const floorNow = Date.now();
  const floor = floorOf(floorT, {
    hearing: hearing && !muted && micOn,
    voiceOn: speaking,
    now: floorNow,
  });
  // The service hears who has the floor too, so a background answer waits for a clear one
  // (ADR-094).
  // Muted or typing holds the one nudge after a quiet question (ADR-102).
  const holdNudge = muted || draft.trim() !== '';
  // Only a change of floor or hold is sent.
  useEffect(() => {
    void api.meetingFloor?.(floor, holdNudge).catch(() => undefined);
  }, [api, floor, holdNudge]);
  // What Claude's tile and orb show: thinking until its voice really sounds, listening while you
  // talk (over it, too).
  const shownState = shownPresence(floor);
  const thinkingLine = speaking && showsThinking(floorT, floor, floorNow);
  // Your level as the room shows it: never Claude's own voice coming back through the mic.
  const meter = meterLevel(floor, { level, muted, micOn });
  // Looks again when the floor changes with no event (the "Thinking…" line, a lost turn). Each
  // tick looks for the next such moment, so a lost turn still ends after the line (Codex review).
  // biome-ignore lint/correctness/useExhaustiveDependencies: floorTick is the re-check itself
  useEffect(() => {
    const at = floorNextCheck(floorT, floor, Date.now());
    if (at === null) return;
    const t = setTimeout(() => setFloorTick((n) => n + 1), Math.max(0, at - Date.now()) + 5);
    return () => clearTimeout(t);
  }, [floorT, floor, floorTick]);

  // ── The orb presenter (#38) ──────────────────────────────────────────────────────────────
  // The decision card is always on the stage, in the bottom row, even with the chat open: the
  // owner liked the options there better than as a list in the chat (Nov 8).
  const askOnStage = Boolean(ask);
  const orbAt = orbPosition({ stage, asking: askOnStage, after: Boolean(props.after) });
  // Turn and listen: your voice (the mic hears you) or your typing, with the settle rules.
  const listenBy = useListening(hearing && !muted && micOn, draft);
  const orb = orbView({
    style: props.after ? 'classic' : presenter,
    reducedMotion,
    // The phone preview is a small stage too.
    stageWidth: device === 'phone' ? 0 : stageWidth,
    stageKind: orbAt.stageKind,
    ...(orbAt.focus && { focus: orbAt.focus }),
    asking: orbAt.asking,
    presence: shownState,
    voice: speaking,
    youTalking: listenBy !== null,
    ...(listenBy && { listenBy }),
    beat: orbBeat,
    ...(orbAt.highlight && { highlight: orbAt.highlight }),
    ...(orbHop && { hop: orbHop }),
    ...(orbCelebrate && { celebrate: orbCelebrate }),
    ...(orbRewind && { rewind: orbRewind }),
  });
  const orbShow = orb.show;
  const putBackNow = async () => {
    if (!putOffer || putBusy) return;
    setPutBusy(true);
    setPutNote('');
    try {
      const r = await api.putBack({ before: putOffer.before, after: putOffer.after });
      if (!r.ok) setPutNote(r.message);
    } catch {
      setPutNote("Couldn't put it back. Try again, or ask Claude.");
    } finally {
      setPutBusy(false);
    }
  };
  const orbShowRef = useRef(orbShow);
  orbShowRef.current = orbShow;
  const orbRef = useRef(orb);
  orbRef.current = orb;
  const orbSent = useRef('');
  /** Tells the page what the orb is doing; `force` after a page loads. Reads refs only. */
  const sendOrb = useCallback((force = false) => {
    const view = orbRef.current;
    const key = JSON.stringify(pageMessage(view));
    if (!force && key === orbSent.current) return;
    orbSent.current = key;
    // The page only measures (what to aim at); the orb itself is drawn over the stage.
    frame.current?.contentWindow?.postMessage(
      { type: 'inloop:orb', state: pageMessage(view) },
      '*',
    );
  }, []);
  const orbKeyNow = JSON.stringify(pageMessage(orb));
  // biome-ignore lint/correctness/useExhaustiveDependencies: posts whenever the orb's state changes
  useEffect(() => {
    sendOrb();
  }, [orbKeyNow, sendOrb]);
  // The first time the orb is on stage, one line says what it is: the meeting's one toast, so it
  // takes turns with the other hints (M16) instead of a second chip over the work.
  useEffect(() => {
    if (orbShow !== 'orb') return;
    let seen = true;
    try {
      seen = localStorage.getItem(ORB_HINT_KEY) === '1';
      if (!seen) localStorage.setItem(ORB_HINT_KEY, '1');
    } catch {
      // Not remembered: no hint, rather than one every meeting.
    }
    if (seen) return;
    setToast({
      id: 'orb-hint',
      text: 'I’ll present on the stage. Click me to stop me.',
      ms: 6000,
    });
  }, [orbShow]);

  /** Tells the page whether clicks point, and which hints it may still show. Reads refs only. */
  const sendPointMode = useCallback(() => {
    const page = shown.current.split('#')[0] ?? '';
    frame.current?.contentWindow?.postMessage(
      {
        type: 'inloop:point-mode',
        on: pointingRef.current && !afterRef.current,
        hints: hintsFor({ page, ...readHints(localStorage) }),
        // Your ring and cursor are in your look's colour (#23).
        color: colorOf(currentAppearance().color).hex,
      },
      '*',
    );
  }, []);
  // Pointing at the site: the preview posts back the element you clicked.
  // biome-ignore lint/correctness/useExhaustiveDependencies: showing and onKeyRef read refs only
  useEffect(() => {
    // The previewed page is builder-written, so its messages are untrusted: accept a point only
    // from our own iframe, only while the person is pointing, and only as short strings.
    // The target is shown ("Pointing at …", with Clear) before it goes with the next turn.
    const onMsg = (e: MessageEvent) => {
      const d = e.data as Record<string, unknown> | null;
      if (e.source !== frame.current?.contentWindow || !d) return;
      const look = toLook(d);
      if (d.type === 'inloop:looking' && look) {
        // Only what's on the page showing now.
        if (!onPage(look, shown.current)) return;
        looking.current = look;
        // Only while the site is on stage; a slide or overview is not what the pointer is on.
        if (api.nativeVoice && !pointedRef.current && stageRef.current?.url)
          api.nativeVoice.setTarget(anchorFor(look, false));
        return;
      }
      if (d.type === 'inloop:unpointed') {
        setPointed(null);
        return;
      }
      // 'inloop:ring-at' (your ring low on the page) needs nothing now: captions sit in their own
      // lane under the stage, never over the page (M7).
      if (d.type === 'inloop:reload') {
        // The work changed on disk: a fresh frame, at the same scroll, fades in over this one.
        const x = typeof d.x === 'number' && Number.isFinite(d.x) ? d.x : 0;
        const y = typeof d.y === 'number' && Number.isFinite(d.y) ? d.y : 0;
        reloadScroll.current = { x, y };
        // The page it's on now (a link followed, a deck's slide), on the stage's own origin only.
        const on = stageRef.current?.url;
        if (on && typeof d.href === 'string' && d.href.startsWith('/') && d.href.length < 2000) {
          const url = new URL(d.href, on);
          if (url.origin === new URL(on).origin) setReloadAt({ stage: on, url: url.href });
        }
        setReloadKey((k) => k + 1);
        return;
      }
      if (d.type === 'inloop:escape') {
        escapeRef.current();
        return;
      }
      if (d.type === 'inloop:key') {
        // The meeting's keys pressed with focus in the work (keys.ts), validated there.
        const k = frameKey(d);
        // Untrusted: a Space press only holds the mic with focus in the work (keys.ts).
        if (k && frameKeyAllowed(k, focusInWork())) onKeyRef.current(k, k.phase, true);
        return;
      }
      if (d.type === 'inloop:navigated') {
        // A link or route inside the page: the bar and history follow it.
        if (look && showing(look.page)) stageHistory.push(look.page);
        return;
      }
      if (d.type === 'inloop:used') {
        // A button, link or field was used: three of these and the first-point hint retires.
        countCmdClick(localStorage);
        sendPointMode();
        return;
      }
      if (d.type === 'inloop:selected' && look?.selector) {
        // A choice inside a built page: the page selects it, and it rides with your next turn,
        // shown as a chip you can clear. The page is untrusted, so a choice never becomes a turn
        // on its own (Codex review): your own words or voice are what send it.
        setPointed({ ...look, chose: true });
        return;
      }
      if (d.type === 'inloop:ready') {
        // The orb comes back as it was after a reload (a live edit, a link in the frame).
        sendOrb(true);
        // A page loaded (a new page, a reload, a live edit, a link followed in the frame). Your
        // point comes back on the same page; on another one it no longer applies, and the bar
        // and history follow the page that's showing (Codex 22).
        if (look && showing(look.page)) stageHistory.push(look.page);
        const pin = pointedRef.current;
        if (pin && look && !samePage(pin.page, look.page)) setPointed(null);
        else if (pin?.selector && !pin.chose)
          frame.current?.contentWindow?.postMessage(
            { type: 'inloop:pin', selector: pin.selector, at: pin.at },
            '*',
          );
        return;
      }
      if (d.type !== 'inloop:pointed' || !pointingRef.current || !look?.selector) return;
      if (!onPage(look, shown.current)) return;
      // The first point has shown its hint now; it doesn't show again.
      if (hintsFor({ page: look.page, ...readHints(localStorage) }).first) {
        markFirstPoint(localStorage);
        sendPointMode();
      }
      setPointed(look);
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [sendPointMode, stageHistory.push, sendOrb]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-sent whenever pointing or your look's colour changes
  useEffect(() => {
    sendPointMode();
  }, [pointing, myColor, sendPointMode]);
  /** A page just loaded (a new page, a reload, a live edit): bring it up to date. */
  const onFrameLoad = () => {
    const w = frame.current?.contentWindow;
    if (!w) return;
    w.postMessage({ type: 'inloop:embedded' }, '*');
    // Live reloads come to the app, which holds this frame up until the next has painted.
    w.postMessage({ type: 'inloop:hold-reloads' }, '*');
    const at = reloadScroll.current;
    reloadScroll.current = null;
    if (at) w.postMessage({ type: 'inloop:scroll', ...at }, '*');
    sendPointMode();
    sendHostKeys();
    const s = stageRef.current;
    const sel = s?.item.kind === 'site' ? s.item.selector : undefined;
    // With the orb on, Claude's highlight is the orb's loop, not a second ring.
    if (sel && orbShowRef.current === 'tile')
      w.postMessage({ type: 'inloop:highlight', selector: sel }, '*');
    sendOrb(true);
  };
  // ⌘ held over the app (not the page) still turns the page's clicks to "use".
  useEffect(() => {
    const meta = (on: boolean) => () =>
      frame.current?.contentWindow?.postMessage({ type: 'inloop:meta', on }, '*');
    const down = (e: KeyboardEvent) => e.key === 'Meta' && meta(true)();
    const up = (e: KeyboardEvent) => e.key === 'Meta' && meta(false)();
    const blur = meta(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);
  // A native shell sends spoken turns itself, so it needs to know what's pinned (or, without a
  // pin, what the person is looking at). Clearing a pin also takes it off the page.
  useEffect(() => {
    api.nativeVoice?.setTarget(
      pointed
        ? anchorFor(pointed, true)
        : stage?.url && looking.current && onPage(looking.current, shown.current)
          ? anchorFor(looking.current, false)
          : null,
    );
    if (!pointed) frame.current?.contentWindow?.postMessage({ type: 'inloop:clear-pin' }, '*');
  }, [api, pointed, stage]);
  useEffect(() => {
    const sel = stage?.item.kind === 'site' ? stage.item.selector : undefined;
    const t = setTimeout(
      () =>
        frame.current?.contentWindow?.postMessage(
          { type: 'inloop:highlight', selector: orbShow === 'tile' ? sel : undefined },
          '*',
        ),
      400,
    );
    return () => clearTimeout(t);
  }, [stage, orbShow]);

  /**
   * The pin if there is one, else what the person is looking at (only while the site is up), and
   * only if it's on the page showing now (Codex 22): context from a page you've left isn't sent.
   */
  const currentAnchor = useCallback(() => {
    const pin = pointedRef.current;
    if (pin && (!stageRef.current?.url || onPage(pin, shown.current))) return anchorFor(pin, true);
    const look = looking.current;
    return stageRef.current?.url && look && onPage(look, shown.current)
      ? anchorFor(look, false)
      : undefined;
  }, []);
  /** Shows one of Claude's pieces of work on the stage (the person chose it). */
  const openOnStage = (path: string, record = true) => {
    if (!origin.current) return;
    if (record) stageHistory.push(path);
    showing(path);
    setPointed(null);
    slides.setSlide(null);
    setStage({ item: { kind: 'site', page: path }, url: `${origin.current}/${path}` });
  };
  /** Reloads the page showing now, which may be one a link inside the frame went to. */
  const reloadStage = () => {
    const page = shown.current;
    if (page && origin.current)
      setStage((s) => (s?.url ? { ...s, url: `${origin.current}/${page}` } : s));
    setReloadKey((k) => k + 1);
  };

  // ── Sending (Codex 06): a message shows at once, and stays with Retry if it didn't go ─────
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const deliver = useCallback(
    (id: string, text: string, target?: string) => {
      api.say(text, target, id).then(
        () => setLines((l) => settle(l, id, true)),
        () => setLines((l) => settle(l, id, false)),
      );
    },
    [api],
  );
  /** Sends words as your turn: shown now as "Sending…", confirmed by the service's echo. */
  const sendText = useCallback(
    (text: string, target?: string, shownTarget?: string) => {
      const id = requestId();
      setLines((l) =>
        addPending(l, {
          id,
          text,
          ...(target && { anchor: target }),
          ...(shownTarget && { target: shownTarget }),
        }),
      );
      deliver(id, text, target);
    },
    [deliver],
  );
  const sendTurn = useCallback(
    (text: string) => {
      const pin = pointedRef.current;
      sendText(text, currentAnchor(), pin?.selector ? pin.text || pin.selector : undefined);
      setPointed(null);
      setTypedOnce(true);
    },
    [currentAnchor, sendText],
  );
  /** A message that didn't go, sent again with the same id and context. */
  const retrySend = (id: string) => {
    const line = linesRef.current.find((l) => l.id === id && l.status === 'failed');
    if (!line) return;
    setLines((l) => retrying(l, id));
    deliver(id, line.text, line.anchor);
  };
  /** Answers a choice once: locked until it's taken, or retryable if it didn't go (Codex 07). */
  const answer = (a: Answer) => {
    if (answeringRef.current === a.id) return;
    answeringRef.current = a.id;
    setAnswering(a.id);
    setChosen(a.kind === 'choice' ? a.optionId : '');
    setAnswerError('');
    api.answer(a).then(
      () => {
        // A rating has no "answered" event: it's done when it's taken.
        if (a.kind === 'rate') setAsk((x) => (x?.id === a.id ? null : x));
      },
      (err: unknown) => {
        answeringRef.current = null;
        setAnswering(null);
        setAnswerError(errorLine(err, "Couldn't send your answer. Try again."));
      },
    );
  };
  const leave = () => {
    if (leaving) return;
    // The sample never got going: there's nothing to end, so just go back.
    if (sample && failure) {
      props.onDone();
      return;
    }
    setLeaving(true);
    api.leave().catch((err: unknown) => {
      setLeaving(false);
      setLines((l) => [...l, { who: 'note', text: errorLine(err, "Couldn't leave. Try again.") }]);
    });
  };

  // "Finish meeting" at the end of the agenda. With nothing booked yet it asks Claude to wrap up
  // (the recap, and the next meeting), since leaving outright skipped both; pressed again, or
  // once a meeting is booked, it leaves. Leave in the control bar always leaves at once.
  const [wrapAsked, setWrapAsked] = useState(false);
  const finish = () => {
    if (booked || wrapAsked || sample) {
      leave();
      return;
    }
    setWrapAsked(true);
    sendText('Let’s wrap up: a quick recap, and book the next meeting.');
  };

  /** Someone who joined without the mic turns it on (asks macOS the first time). */
  const turnOnMic = () => {
    if (sample) {
      setToast({ id: 'sample-mic', text: NOT_IN_SAMPLE.mic });
      return;
    }
    setMicOn(true);
    setMuted(false);
    void api.nativeVoice?.start?.();
  };
  turnOnMicRef.current = turnOnMic;
  const toggleCamera = () => {
    if (sample) {
      setToast({ id: 'sample-camera', text: NOT_IN_SAMPLE.camera });
      return;
    }
    setCamOn((on) => {
      cameraPrefs.on = !on;
      return !on;
    });
  };
  /** What Claude did and why; the sample has no such record, so it says what it would show. */
  const openTrace = (why?: string) => {
    if (sample) setToast({ id: 'sample-trace', text: NOT_IN_SAMPLE.trace });
    else props.onTrace(why);
  };

  // ── Going next (#36): a slide at a time through a deck, else a section of the plan ──────
  const segments = plan?.segments ?? [];
  // A deck left behind a decision card isn't what next moves through: the decision is.
  const onDecision = Boolean(ask) || segments.find((x) => x.id === current)?.kind === 'decision';
  const deckSlide = stage?.url && !onDecision ? slides.slide : null;
  // A change on stage, as a before/after or on its live page: its caption and "Why this changed".
  const changeShown =
    stage?.item.kind === 'before_after'
      ? { caption: stage.item.caption, sha: stage.item.after }
      : stage?.item.kind === 'site' && stage.item.change
        ? { caption: stage.item.caption, sha: stage.item.change }
        : null;
  const where = { segments, current, slide: deckSlide };
  const nextStep = step('next', where);
  const backStep = step('back', where);
  /** Moves the meeting to a plan section: Claude stops, and the section goes up at once. */
  const goTo = (id: string, how: 'next' | 'back' | 'jump') => {
    // A slide move not yet told is overtaken by this one (Codex review).
    clearTimeout(slideTimer.current);
    setNavHint(false);
    setCapCut(true);
    const open = stillOpen(openCalls, current, segments, decidedSegs.current);
    setOpenCalls(open);
    setPointed(null);
    void api.go({ how, to: id, ...(open.length && { open }) });
  };
  const goStep = (dir: 'next' | 'back') => {
    const s: Step = dir === 'next' ? nextStep : backStep;
    if (!s) return;
    if (s.kind === 'segment') {
      goTo(s.id, dir);
      return;
    }
    if (!deckSlide) return;
    const total = deckSlide.total;
    const n = Math.min(total, Math.max(1, deckSlide.n + (s.go === 'next' ? 1 : -1)));
    slides.go(s.go);
    slideMoved(n, total);
  };
  /**
   * The deck on stage moved to slide n: Claude stops now, and the host hears where the deck
   * ended up once the clicking settles. Every slide move goes this way, whether from Next, a
   * key or something inside the deck itself (Codex 04).
   */
  const told = useRef<{ url: string | undefined; n: number } | null>(null);
  const slideMoved = (n: number, total: number) => {
    setNavHint(false);
    setCapCut(true);
    void api.stopSpeaking();
    clearTimeout(slideTimer.current);
    const deckUrl = stageRef.current?.url;
    told.current = { url: deckUrl, n };
    slideTimer.current = setTimeout(() => {
      // Only if the same deck is still up.
      if (stageRef.current?.url === deckUrl) void api.go({ how: 'slide', slide: { n, total } });
    }, 1200);
  };
  // A slide the deck reports that this window didn't move it to (a link inside the deck, say).
  const lastSlide = useRef<{ url: string | undefined; n: number } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: on each slide the deck reports
  useEffect(() => {
    const s = slides.slide;
    const url = stageRef.current?.url;
    const prev = lastSlide.current;
    lastSlide.current = s ? { url, n: s.n } : null;
    if (!s || !prev || prev.url !== url || prev.n === s.n || props.after) return;
    const t = told.current;
    told.current = null;
    if (t && t.url === url && t.n === s.n) return;
    slideMoved(s.n, s.total);
  }, [slides.slide]);
  const goToRef = useRef(goTo);
  goToRef.current = goTo;
  useEffect(() => () => clearTimeout(slideTimer.current), []);
  // The one first-time guide: shown once, the first time there's a plan to move through.
  useEffect(() => {
    if (!plan || props.after) return;
    try {
      // The sample is where they learn it, so it shows there every time and isn't used up.
      if (!sample) {
        if (localStorage.getItem('inloop.hint.next')) return;
        localStorage.setItem('inloop.hint.next', '1');
      }
    } catch {
      return;
    }
    setNavHint(true);
  }, [plan, props.after, sample]);
  // The guide is a hint, so any click elsewhere (a point on the page included) puts it away.
  useEffect(() => {
    if (!navHint) return;
    const off = (e: Event) => {
      if (!(e.target as Element | null)?.closest?.('.nav-hint')) setNavHint(false);
    };
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { type?: string } | null;
      if (e.source === frame.current?.contentWindow && d?.type === 'inloop:pointed')
        setNavHint(false);
    };
    window.addEventListener('pointerdown', off, true);
    window.addEventListener('message', onMsg);
    return () => {
      window.removeEventListener('pointerdown', off, true);
      window.removeEventListener('message', onMsg);
    };
  }, [navHint]);

  // The meeting's one toast (M10, M20). Hints and toasts take turns: the next guide waits for it.
  const [toast, setToast] = useState<ToastNote | null>(null);
  // A meeting that starts with Claude unable to hear you says so at once, beside the mic button.
  const heardNotice = useMemo(
    () => micNotice({ muted, micOn, mic: audio?.mic ?? null, native: nativeAudio }),
    [muted, micOn, audio?.mic],
  );
  // Joined to type: the bar's own "You're in without the mic" toast already says it.
  const startNotice = useStartNotice(
    heardNotice?.kind === 'typing' ? null : heardNotice,
    Boolean(props.after),
    typedOnce || noticeClosed,
  );
  // Stuck on the mic: talking while muted, after the start (ADR-092). The meeting's one kind of
  // tip; the start notice already covers a meeting that starts muted.
  const micTip = useTip(props.after || startNotice || sample ? null : 'meeting', { muted });
  // Joined without the mic: said once, then the mic button carries it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, at join
  useEffect(() => {
    if (props.talk || props.after || sample) return;
    setToast({
      id: 'no-mic',
      text: "You're in without the mic",
      action: { label: 'Turn on mic', run: () => turnOnMicRef.current() },
    });
  }, []);
  // The next meeting, booked mid-meeting: a toast with one way to save it, instead of a card in
  // the tiles' corner (the end screen has both calendars).
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per booking
  useEffect(() => {
    if (!booked || props.after) return;
    if (sample) {
      setToast({
        id: 'sample-booked',
        text: <>Booked, just for the sample</>,
        ms: 10_000,
      });
      return;
    }
    setToast({
      id: `booked-${booked.meetingId}`,
      text: (
        <>
          Next meeting <b>{formatWhen(booked.when, { midSentence: true })}</b>
        </>
      ),
      action: {
        label: 'Add to calendar',
        run: () =>
          void api
            .addToCalendar(project.name, booked.meetingId, 'ics')
            .catch(() =>
              setToast({ id: 'calendar-failed', text: "Couldn't add it to your calendar" }),
            ),
      },
      ms: 10_000,
    });
  }, [booked]);
  // A decision moved past without an answer: one toast, once; the agenda's tag keeps it after.
  const toldOpen = useRef<Set<string>>(new Set());
  const prevOpen = useRef<string[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the open list changes
  useEffect(() => {
    const fresh = newlyOpen(prevOpen.current, openCalls, toldOpen.current);
    prevOpen.current = openCalls;
    const id = fresh.at(-1);
    const seg = id && segments.find((s) => s.id === id);
    if (!id || !seg) return;
    for (const f of fresh) toldOpen.current.add(f);
    setToast({
      id: `open-${id}`,
      text: (
        <>
          <b>{seg.title}</b> is still your call
        </>
      ),
      action: { label: 'Decide', run: () => goToRef.current(id, 'jump') },
      ms: 8000,
    });
  }, [openCalls]);

  // The microphone.
  useEffect(() => {
    // A native shell listens itself, with echo cancellation, and sends the level as events.
    if (!voice || props.after || api.nativeVoice || !micOn || failure) return;
    if (!voice.sttReady) {
      setMicError("Speech recognition isn't set up on this Mac, so type instead.");
      return;
    }
    const m = new Mic(
      (wav) => {
        const target = currentAnchor();
        setPresence('thinking');
        void api
          .audio(wav, target)
          .then((text) => {
            if (text) setPointed(null);
            else setPresence('listening');
          })
          .catch((err: Error) => {
            // Don't leave the mic paused on "thinking" after a failed transcription.
            setPresence('listening');
            setMicError(errorLine(err, "Couldn't make out what you said. Try again."));
          });
      },
      (lvl, h) => {
        setLevel(lvl);
        setHearing(h);
      },
    );
    m.mode = voice.listening;
    m.muted = mutedRef.current;
    // Start paused if the host is mid-turn; the presence effect below keeps this in sync.
    m.paused = presenceRef.current === 'speaking' || presenceRef.current === 'thinking';
    mic.current = m;
    api
      .fakeMic()
      .then((fake) => m.start(fake ?? undefined, webMicId() || undefined))
      .then(() => setAudio({ mic: 'on', echoCancellation: false }))
      .catch(() => {
        setAudio({ mic: 'denied', echoCancellation: false });
        setPanelOpen(true);
      });
    return () => m.stop();
  }, [api, voice, props.after, currentAnchor, micOn, failure, setPresence]);
  useEffect(() => {
    if (mic.current) mic.current.paused = presence === 'speaking' || presence === 'thinking';
  }, [presence]);

  // Mute (⌘D, as in a video call): the native shell stops capturing; Electron's mic drops audio.
  useEffect(() => {
    if (sample) return;
    if (mic.current) mic.current.muted = muted;
    void media.setMuted(muted);
    if (muted) {
      setLevel(0);
      setHearing(false);
    }
  }, [muted, sample]);

  // The self-view: the same local camera stream as the pre-join tile. Never sent anywhere.
  useEffect(() => {
    if (!camOn || props.after) {
      stopCamera();
      return;
    }
    // With "Hide self-view" there's no tile to fill; showing it again mounts a new video.
    if (!layout.selfView) return;
    let alive = true;
    startCamera()
      .then((stream) => {
        if (alive && selfView.current) selfView.current.srcObject = stream;
      })
      .catch(() => setCamOn(false));
    return () => {
      alive = false;
    };
  }, [camOn, props.after, layout.selfView]);
  useEffect(() => () => stopCamera(), []);

  // ── The keyboard (keys.ts): one table for keys over the app and keys forwarded by the work ──
  const holding = useRef(false);
  /** Typing anywhere opened the chat, and its box isn't focused yet. */
  const diverting = useRef(false);
  const hold = (down: boolean) => {
    if (holding.current === down) return;
    holding.current = down;
    if (api.nativeVoice) api.nativeVoice.hold(down);
    else mic.current?.hold(down);
  };
  const holdRef = useRef(hold);
  holdRef.current = hold;
  /** Does what a meeting key means; true when it was the meeting's (so the key is used up). */
  const run = (c: MeetingCommand, fromFrame: boolean): boolean => {
    switch (c.kind) {
      case 'next':
      case 'back': {
        const s = c.kind === 'next' ? nextStep : backStep;
        if (c.slideOnly && s?.kind !== 'slide') return false;
        goStep(c.kind);
        return true;
      }
      case 'hold':
        hold(true);
        return true;
      case 'type': {
        setDraft((d) => d + c.char);
        setPanelOpen(true);
        setPanelTab('chat');
        // Into the box now if it's showing, so the next keys (a space too) land there and not
        // on the button that had focus; otherwise once the chat has opened.
        const box = typeBox.current;
        if (box?.offsetParent) box.focus();
        else {
          // Until then, every typed key (spaces too) follows the first one into the draft.
          diverting.current = true;
          requestAnimationFrame(() => {
            diverting.current = false;
            typeBox.current?.focus();
          });
        }
        return true;
      }
      case 'escape':
        escapeRef.current();
        return false;
      case 'mute':
        // The work on stage is builder-written: a key it forwards may mute, never turn the mic
        // on or unmute it (Codex review of the preview). Only a key pressed over the app can.
        if (fromFrame && (!micOnRef.current || mutedRef.current)) return false;
        if (!micOnRef.current) turnOnMicRef.current();
        else setMuted((m) => !m);
        return true;
      case 'camera':
        // Likewise the camera: a forwarded key can turn it off, not on.
        if (fromFrame && !camOn) return false;
        toggleCamera();
        return true;
      case 'panel':
        setPanelOpen((o) => !o);
        return true;
      case 'trace':
        // Over the app, the window's own ⌘⇧D toggles it; from inside the work it opens it.
        if (!fromFrame && !sample) return false;
        openTrace();
        return true;
      case 'choose': {
        // The number keys pick a choice's option, as the card's keycaps say (M12), unless a menu
        // or the trace viewer over the meeting has the keyboard: its "1" picks nothing here.
        const option = ask?.kind === 'choice' ? ask.options[c.index] : undefined;
        if (!option || !ask) return false;
        const focus = document.activeElement;
        if (
          focus?.closest('[role="dialog"], [role="menu"]') ||
          document.querySelector('[aria-modal="true"]')
        )
          return false;
        answer({ id: ask.id, kind: 'choice', optionId: option.id });
        return true;
      }
    }
  };
  /** A key pressed or let go, over the app or inside the work. */
  const onKey = (k: KeyPress, phase: 'down' | 'up', fromFrame: boolean): boolean => {
    if (phase === 'up') {
      if (k.code === 'Space' && holding.current) {
        hold(false);
        return true;
      }
      return false;
    }
    if (diverting.current && !fromFrame && !k.editing && k.key.length === 1 && !k.metaKey) {
      setDraft((d) => d + k.key);
      return true;
    }
    const c = meetingKey(k, {
      after: afterRef.current,
      micOn: micOnRef.current,
      muted: mutedRef.current,
      pushToTalk: voiceRef.current?.listening === 'push-to-talk',
      choices: ask?.kind === 'choice' ? ask.options.length : 0,
    });
    return c ? run(c, fromFrame) : false;
  };
  const onKeyRef = useRef(onKey);
  onKeyRef.current = onKey;
  useEffect(() => {
    const press = (e: KeyboardEvent): KeyPress => {
      const t = e.target instanceof Element ? e.target : null;
      const editing =
        !!t &&
        (t.tagName === 'INPUT' ||
          t.tagName === 'TEXTAREA' ||
          t.tagName === 'SELECT' ||
          (t as HTMLElement).isContentEditable);
      return {
        key: e.key,
        code: e.code,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        repeat: e.repeat,
        composing: e.isComposing || e.keyCode === 229,
        editing,
        control: !!t && t !== document.body && !!t.closest(CONTROLS),
      };
    };
    const down = (e: KeyboardEvent) => {
      // A menu, sheet or the trace viewer already took this key (Esc, an arrow).
      if (e.defaultPrevented) return;
      if (onKeyRef.current(press(e), 'down', false)) e.preventDefault();
    };
    const up = (e: KeyboardEvent) => {
      if (onKeyRef.current(press(e), 'up', false)) e.preventDefault();
    };
    // Push-to-talk lets go when the window loses focus or hides, and when the meeting ends,
    // even if the Space key-up never arrives (Codex 03).
    const letGo = () => holdRef.current(false);
    const hidden = () => {
      if (document.hidden) letGo();
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', letGo);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', letGo);
      document.removeEventListener('visibilitychange', hidden);
      letGo();
    };
  }, []);
  // Let go when talking that way stops making sense (muted, mic off, always listening, after).
  useEffect(() => {
    if (muted || !micOn || props.after || voice?.listening !== 'push-to-talk') hold(false);
  });
  /** Tells the work on stage which keys are the meeting's (live.ts forwards those). */
  const sendHostKeys = () =>
    frame.current?.contentWindow?.postMessage(
      {
        type: 'inloop:host-keys',
        on: !afterRef.current,
        ptt:
          voiceRef.current?.listening === 'push-to-talk' && micOnRef.current && !mutedRef.current,
      },
      '*',
    );
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-sent when push-to-talk applies or stops
  useEffect(() => {
    sendHostKeys();
  }, [voice?.listening, micOn, muted, props.after]);

  const setListening = async (listening: VoiceSettings['listening']) =>
    setVoice(await api.setVoice({ listening }));

  // After the meeting, Claude's tile and the end screen say the same thing (build-state.ts).
  const buildView = presentBuild(build);
  const presenceLabel = useMemo(() => {
    if (props.after) return buildView.label;
    if (failure) return 'Not connected';
    if (floor === 'hearing') return 'Hearing you';
    if (muted && floor !== 'speaking' && floor !== 'thinking') return "You're muted";
    if (floor === 'speaking') return 'Speaking';
    if (floor === 'thinking') return speaking ? 'Thinking' : 'Writing…';
    if (!micOn) return 'Listening';
    if (voice?.listening === 'push-to-talk') return 'Hold space to talk';
    return 'Listening';
  }, [floor, voice, props.after, buildView.label, muted, speaking, micOn, failure]);
  const askProps = {
    onAnswer: answer,
    answering: Boolean(ask && answering === ask.id),
    error: answerError,
    ...(ask && answering === ask.id && chosen && { chosen }),
    project: props.project.name,
  };

  // The chat carries the words while it's showing; with the agenda showing, captions still do.
  const hasAgenda = Boolean(plan && segments.length && !props.after);
  const chatShown = panelOpen && (panelTab === 'chat' || !hasAgenda);
  const lastHost = [...lines].reverse().find((l) => l.who === 'host');
  const lastYou = [...lines].reverse().find((l) => l.who === 'you');
  const lastLine =
    lines.length && lines[lines.length - 1]!.who === 'you' ? lastYou : (lastHost ?? lastYou);
  // Reading (the voice off): the last line, with a way to hear it.
  const caption = speaking ? null : lastLine;

  // Claude is talking, writing or working on a reply: its orb and the next pill's stop button
  // stop it, as Esc does. Thinking counts, so the pill keeps one shape for the whole reply
  // instead of growing a stop button when the sound starts. Not while the meeting gets ready.
  const stoppable =
    !props.after &&
    (presence === 'speaking' || (presence === 'thinking' && (!speaking || floorT.spokeYet)));
  // A decision card is over the stage (with the chat open too): the stage dims behind it (M11).
  const asking = Boolean(ask) && !props.after;
  // Who has a tile: with the orb presenting (#53: over pages, boards, before/afters and decision
  // cards alike), Claude is on the stage and only your self-view sits in its corner; with Claude
  // in its tile, or a stage too small for the orb, Claude's tile joins it there.
  const claudeTile = orbShow === 'tile';
  const anyTile = claudeTile || layout.selfView;
  const micBroken = micOn && (audio?.mic === 'denied' || audio?.mic === 'error');
  // The guide waits while a toast is up: one hint at a time (M16).
  const hintShown = navHint && !toast;
  const idle = useIdle(
    barCanFade({
      voice: micOn && !props.after,
      reducedMotion,
      busy: Boolean(toast) || hintShown,
    }),
    frame,
  );

  // The end of the call (A1): one centred card, none of the room's chrome.
  if (props.after) {
    return (
      <div className="room call ended">
        <div className="room-top" data-drag-region />
        <AfterView
          project={project}
          build={build}
          onRetry={api.retryBuild ? retryBuild : undefined}
          retrying={retryingBuild}
          booked={
            booked ? (
              <Booked project={project.name} booking={booked} />
            ) : (
              // Left before a time was agreed: say so, so "until your next meeting" isn't a puzzle.
              !project.nextMeeting && (
                <p className="after-note">
                  No next meeting is booked yet. Meet again from Home whenever you like.
                </p>
              )
            )
          }
          onDone={props.onDone}
        />
      </div>
    );
  }

  return (
    <div
      className={`room call presenter-${orbShow}${panelOpen ? ' with-panel' : ''}${speaking ? '' : ' reading'}${anyTile ? ` tiles-${sideOf(layout.corner)}` : ''}`}
    >
      {/* The title bar's strip: the traffic lights and somewhere to drag the window by. The
          project's name is in the bar's left, once (M19); the phase rail is gone (M4). */}
      <div className="room-top" data-drag-region>
        {sample && (
          // Up the whole time, so nobody takes it for their own work or for live AI.
          <p className="sample-tag" role="note">
            <b>Sample meeting</b> Scripted, not live AI. Nothing is saved.
          </p>
        )}
      </div>

      <section
        ref={stageBox}
        className={`stage${asking ? ' asking' : ''}${asking && ask?.kind === 'choice' ? ' choosing' : ''}`}
        aria-label="What Claude is showing"
      >
        {failure ? (
          // The start failure sits inside the stage's frame, not in the lane (#54's note).
          <MeetingFailed
            title={failure.title}
            message={failure.message}
            onRetry={start}
            onBack={props.onDone}
          />
        ) : (
          <Stage
            askProps={askProps}
            stage={stage}
            charter={charter}
            project={project.name}
            plan={plan}
            frame={frame}
            pointing={pointing}
            ask={ask}
            talk={micOn}
            onFrameLoad={onFrameLoad}
            decided={decided}
            device={device}
            reloadKey={reloadKey}
            frameUrl={reloadAt && reloadAt.stage === stage?.url ? reloadAt.url : undefined}
            speaking={floor === 'speaking'}
            rewind={orbRewind}
            reduced={reducedMotion}
            // With a choice up, moving on leaves it for later; the card says so itself (M11).
            {...(nextStep && { onLater: () => goStep('next') })}
            bar={
              stage?.url ? (
                <WorkBar
                  dark
                  items={work}
                  page={stageHistory.page}
                  onOpen={(path) => openOnStage(path)}
                  device={device}
                  onDevice={setDevice}
                  canBack={stageHistory.canBack}
                  canForward={stageHistory.canForward}
                  onBack={() => {
                    const p = stageHistory.back();
                    if (p) openOnStage(p, false);
                  }}
                  onForward={() => {
                    const p = stageHistory.forward();
                    if (p) openOnStage(p, false);
                  }}
                  onReload={reloadStage}
                  // What you're pointing at sits in the bar, over nothing; in chat mode it rides
                  // in the composer instead.
                  extra={
                    pointed && !chatShown ? (
                      <PinChip look={pointed} onClear={() => setPointed(null)} />
                    ) : null
                  }
                  // The stage's own next and back step through a deck in a meeting.
                  slide={null}
                  onSlide={slides.go}
                />
              ) : null
            }
            onPick={(segment, title) =>
              sendText(`Let's start with: ${title.replace(/[.!?\s]+$/, '')}.`, segment)
            }
          />
        )}
        {orb.show === 'orb' && (
          // Claude on stage (#38): one layer over the whole stage, so it can travel between a
          // page, a before/after and a decision card without vanishing in between. Clicking it
          // stops Claude (with the stop glyph on the Next pill, the one way to stop: #54).
          <OrbStage
            scene={orb.scene}
            frame={frame}
            onStop={() => void api.stopSpeaking()}
            // In the Mac app, the shell's log times it against when the mic heard you.
            onListening={() => api.nativeVoice?.mark?.('listening')}
          />
        )}
        {/* The lane under the stage (M7, M13, Codex 26): the words on the left, where you are in
            the meeting on the right. It keeps its height whether or not anything is in it, so
            the work never jumps, and nothing in it ever covers the work. */}
        <div className="lane">
          <div className="lane-words">
            {speaking && !ask && !chatShown && captionsOn && (
              // Two lines at most, newest at the bottom, older ones fading out above; the box
              // keeps its height, so nothing under or beside it moves (captions.ts).
              <div className="live-caps" aria-hidden="true">
                {!capCut &&
                  caps.map((c, i) => (
                    <div
                      key={c.id}
                      className={`live-cap ${c.who}${c.live ? ' live' : ''}${i < caps.length - 1 || thinkingLine ? ' older' : ''}`}
                    >
                      <span className="cap-who">
                        {namesSpeaker(caps, i) ? (c.who === 'host' ? 'Claude' : 'You') : ''}
                      </span>
                      <span className={`cap-text ${c.who}`}>
                        {c.text}
                        {c.cutIn && <span className="cap-cut"> — you cut in</span>}
                      </span>
                    </div>
                  ))}
                {thinkingLine && (
                  <div className="live-cap host thinking" key="thinking">
                    <span className="cap-who">
                      {caps.at(-1)?.who === 'host' && !capCut ? '' : 'Claude'}
                    </span>
                    <span className="cap-text host">
                      Thinking
                      <span className="cap-dots">
                        <i>.</i>
                        <i>.</i>
                        <i>.</i>
                      </span>
                    </span>
                  </div>
                )}
              </div>
            )}
            {!speaking && !ask && !chatShown && !capCut && caption && (
              <div className={`captions${speaking ? '' : ' reading'}`}>
                <span className="cap-who">{caption.who === 'host' ? 'Claude' : 'You'}</span>
                {/* Read out by the live region below, once per line, not word by word. */}
                <span className={`cap-text ${caption.who}`} aria-hidden="true">
                  {caption.text}
                </span>
                {caption.who === 'host' && !speaking && (
                  <button
                    type="button"
                    className="cap-play"
                    aria-label="Hear this"
                    data-tip="Hear this"
                    onClick={() => void api.playLine(caption.text)}
                  >
                    <PlayIcon />
                  </button>
                )}
              </div>
            )}
          </div>
          {/* What Claude is looking into in the background (ADR-093): in the lane, between the
              words and the change on stage, only while there's something to show. */}
          <JobChip
            jobs={jobs}
            onTell={(id) => void api.jobAction?.(id, 'tell').catch(() => undefined)}
            onCancel={(id) => void api.jobAction?.(id, 'cancel').catch(() => undefined)}
          />
          {/* A change on stage (a before/after, or shown on its live page): its caption, Put it
              back (#29, ADR-044) and Why this changed, in the lane so it never covers the work. */}
          {(changeShown || putOffer) && (
            <div className="lane-chip">
              {changeShown?.caption && <span className="chip-caption">{changeShown.caption}</span>}
              {putOffer && !changeShown?.caption && (
                <span className="chip-caption">
                  {putOffer.bringBack ? `Put back: ${putOffer.label}` : putOffer.label}
                </span>
              )}
              {putOffer && (
                // One quiet link. It undoes the change as a new version, so it can always be
                // brought back.
                <button
                  type="button"
                  className="link put-back"
                  disabled={putBusy}
                  onClick={() => void putBackNow()}
                >
                  <span className="put-back-glyph" aria-hidden="true">
                    ↺
                  </span>
                  {putOffer.bringBack ? 'Bring it back' : 'Put it back'}
                </button>
              )}
              {putNote && (
                <span className="chip-note" role="status">
                  {putNote}
                </span>
              )}
              {changeShown?.sha && /^[0-9a-f]{7,40}$/.test(changeShown.sha) && (
                <button type="button" className="link" onClick={() => openTrace(changeShown.sha)}>
                  Why this changed
                </button>
              )}
            </div>
          )}
          {plan && segments.length > 0 && (
            <StageNav
              next={nextStep}
              back={backStep}
              slide={deckSlide}
              onNext={() => goStep('next')}
              onBack={() => goStep('back')}
              onFinish={finish}
              finishLabel={wrapAsked && !booked ? 'Leave meeting' : 'Finish meeting'}
              {...(stoppable && { onStop: () => void api.stopSpeaking() })}
              deciding={ask?.kind === 'choice'}
              hint={hintShown}
              onHintDone={() => setNavHint(false)}
            />
          )}
        </div>
        {/* Claude's words for VoiceOver while the chat (its own live log) is closed (X2). */}
        <p className="sr-only" aria-live="polite">
          {!chatShown && lastHost ? `Claude: ${lastHost.text}` : ''}
        </p>
      </section>

      {!claudeTile && (
        // Claude is on the stage (#38), so it has no tile. Its state is still read out.
        <p className="sr-only" aria-live="polite">
          Claude, {presenceLabel}
        </p>
      )}
      {/* The people: one corner of the stage, FaceTime's picture in picture. Drag to another
          corner. With the orb presenting, only your self-view is here. */}
      {anyTile && (
        <aside
          className={`tiles at-${layout.corner}${tileDrag.dragging ? ' dragging' : ''}`}
          aria-label="People in this meeting"
          title="Drag to another corner"
          style={tileDrag.style}
          {...tileDrag.handlers}
        >
          {claudeTile && (
            <section
              className={`tile claude ${shownState}`}
              aria-label={`Claude, ${presenceLabel}`}
            >
              <PresenceView
                style={presenceStyle}
                state={shownState}
                level={floor === 'hearing' ? meter : 0}
                face={VOICE_FACES[voice?.claude ?? 'af_heart']}
              />
              {stoppable && (
                // While Claude talks or writes, its orb is the way to stop it (the "stop" call).
                <button
                  type="button"
                  className="tile-orb-stop"
                  data-tip="Stop Claude"
                  data-tip-key="Esc"
                  aria-label="Stop Claude (Esc)"
                  onClick={() => void api.stopSpeaking()}
                >
                  <i aria-hidden="true" />
                </button>
              )}
              <span className="tile-name">Claude</span>
              <span className="tile-state presence-label" aria-live="polite">
                {failure
                  ? 'Not connected'
                  : floor === 'speaking'
                    ? 'Speaking'
                    : floor === 'thinking'
                      ? speaking
                        ? 'Thinking'
                        : 'Writing…'
                      : 'Listening'}
              </span>
            </section>
          )}
          {layout.selfView && (
            <section
              className={`tile you${floor === 'hearing' ? ' talking' : ''}`}
              aria-label="You"
            >
              {camOn ? (
                <video ref={selfView} autoPlay muted playsInline className="tile-video" />
              ) : (
                <MyAvatar className="tile-avatar" level={meter * 6} />
              )}
              {/* Named beside Claude's tile; alone, it's plainly you (FaceTime's self-view). */}
              {claudeTile && <span className="tile-name">{firstName(myName) || 'You'}</span>}
              {/* Only when you can't be heard (M9): red when muted, grey when you chose no mic. */}
              {(muted || !micOn) && (
                <span className={`tile-mic${micOn ? ' muted' : ''}`} aria-hidden="true">
                  <MicIcon off />
                </span>
              )}
            </section>
          )}
        </aside>
      )}

      <SidePanel
        open={panelOpen}
        tab={panelTab}
        onTab={(t) => setPanel(true, t)}
        onClose={() => {
          // Focus was in the panel that's going away: it goes back to the button that opens it.
          const inPanel = document.activeElement?.closest('.panel');
          setPanel(false);
          if (inPanel) chatButton.current?.focus();
        }}
        hasAgenda={hasAgenda}
        chat={
          <Chat
            lines={lines}
            onPlay={(t) => void api.playLine(t)}
            draft={draft}
            onDraft={setDraft}
            onSend={sendTurn}
            onRetry={retrySend}
            {...(ask && { askId: ask.id })}
            placeholder={pointed ? 'What about this part?' : 'Message Claude'}
            box={typeBox}
            canType
            attachment={pointed && <PinChip look={pointed} onClear={() => setPointed(null)} />}
          />
        }
        agenda={
          plan && (
            <Agenda
              plan={plan}
              current={current}
              seen={seen}
              open={openCalls}
              onPick={(id) => {
                if (id !== current) goTo(id, 'jump');
              }}
            />
          )
        }
        foot={
          (micError && micOn) || micBroken || usageIsHigh(usage) ? (
            <>
              {/* A mic that needs fixing stays in sight here: the panel opens with the type box
                  when it fails, and the tiles stay people (the everyday status is in ⋯). */}
              {micBroken && (
                <div className="side-note">
                  <AudioLine status={audio} muted={muted} />
                </div>
              )}
              {micError && micOn && <p className="error small">{micError}</p>}
              {/* Plan usage comes here only when a limit is close; otherwise it's in ⋯ (M14). */}
              {usageIsHigh(usage) && (
                <footer className="side-foot">
                  <UsageMeter usage={usage} />
                </footer>
              )}
            </>
          ) : undefined
        }
      />

      {micTip && (
        <ClaudeTip tip={micTip} tone="call" prefer={['above']} onShowMe={() => setMuted(false)} />
      )}
      {startNotice && (
        <MicNotice
          notice={startNotice}
          onUnmute={() => setMuted(false)}
          onTurnOn={turnOnMic}
          onClose={() => setNoticeClosed(true)}
        />
      )}
      <footer className={`callbar${idle ? ' idle' : ''}`}>
        <div className="callbar-left">
          {toast ? (
            <Toast note={toast} onDone={() => setToast(null)} />
          ) : (
            <>
              <span className="clock">{clock}</span>
              <span className="callbar-sep" aria-hidden="true" />
              <span className="callbar-title">{project.title}</span>
              {/* How Claude works on this (ADR-042, #59): beside the project's name, its one
                  place in the room now that the room has no header (#54). */}
              {mode && (
                <span
                  className={`mode-chip${mode.changed ? ' changed' : ''}`}
                  title="How Claude works on this. Say “coach me instead” or “just do it for me” to change it."
                >
                  {/* In a kickoff, before a role is picked, the default's chip would be a guess
                      ("Reporting to you" under a card suggesting a coworker); the pick's arrives as
                      a `mode` event (ADR-055). */}
                  {charter &&
                  !charter.roleChosen &&
                  (project.status === 'new' || stage?.item?.kind === 'charter')
                    ? 'Setting up'
                    : mode.chip}
                </span>
              )}
            </>
          )}
        </div>
        {/* The same six controls in the same places all meeting (M2): Point keeps its slot even
            with nothing on stage to point at. */}
        <div className="callbar-center">
          {micOn ? (
            <button
              type="button"
              className={`round${muted ? ' off alert' : ''}`}
              data-tip-anchor="mic"
              aria-pressed={!muted}
              aria-label={muted ? 'Unmute (⌘D). While muted, type to chat' : 'Mute (⌘D)'}
              data-tip={muted ? 'Unmute. While muted, just type to chat' : 'Mute'}
              data-tip-key="⌘D"
              onClick={() => setMuted((m) => !m)}
              style={{ '--lvl': Math.min(meter * 6, 1) } as React.CSSProperties}
            >
              <MicIcon off={muted} />
            </button>
          ) : (
            <button
              type="button"
              className="round off"
              aria-pressed={false}
              aria-label={sample ? 'Microphone: off in the sample' : 'Turn on mic (⌘D)'}
              data-tip={sample ? 'No mic in the sample' : "You're typing. Turn on mic"}
              data-tip-key="⌘D"
              onClick={turnOnMic}
            >
              <MicIcon off />
            </button>
          )}
          <button
            type="button"
            className={`round${camOn ? '' : ' off'}`}
            aria-pressed={camOn}
            aria-label={camOn ? 'Turn off camera (⌘E)' : 'Turn on camera (⌘E)'}
            data-tip={camOn ? 'Turn off camera' : 'Turn on camera'}
            data-tip-key="⌘E"
            onClick={toggleCamera}
          >
            <CamIcon off={!camOn} />
          </button>
          <button
            type="button"
            className={`round${captionsOn ? ' on' : ''}`}
            aria-pressed={captionsOn}
            aria-label={captionsOn ? 'Turn off captions' : 'Turn on captions'}
            data-tip={captionsOn ? 'Turn off captions' : 'Turn on captions'}
            onClick={() => setCaptionsOn((c) => !c)}
          >
            <CcIcon />
          </button>
          {/* One glyph; filled while pointing, plain while clicks use the page (M18). */}
          <button
            type="button"
            className={`round point${stage?.url && pointing ? ' on' : ''}`}
            aria-pressed={Boolean(stage?.url) && pointing}
            aria-disabled={!stage?.url}
            aria-label={
              !stage?.url
                ? 'Point: nothing on stage to point at'
                : pointing
                  ? 'Click to point. Buttons and links work as usual'
                  : 'Using the page. Click to point instead'
            }
            data-tip={
              !stage?.url
                ? 'Nothing on stage to point at'
                : pointing
                  ? 'Click to point. Buttons and links work as usual'
                  : 'Using the page. Click to point instead'
            }
            onClick={() => {
              if (stage?.url) setPointing((p) => !p);
            }}
          >
            <LoopIcon />
          </button>
          <MoreMenu
            layout={layout}
            onLayout={setLayout}
            presenter={{
              tile: presenter === 'classic',
              onToggle: () => setPresenter(presenter === 'classic' ? 'orb' : 'classic'),
            }}
            voice={{ on: speaking, onToggle: () => void api.setSpeaking(!speaking) }}
            onTrace={() => openTrace()}
            foot={usage && !usageIsHigh(usage) ? <UsageMeter usage={usage} /> : undefined}
            listening={
              micOn && voice ? (
                <div className="more-listening">
                  <fieldset className="segmented listen-mode" aria-label="How the app listens">
                    <button
                      type="button"
                      aria-pressed={voice.listening === 'always'}
                      title="Claude hears you whenever you talk"
                      onClick={() => void setListening('always')}
                    >
                      Always listening
                    </button>
                    <button
                      type="button"
                      aria-pressed={voice.listening === 'push-to-talk'}
                      title="Hold Space while you talk"
                      onClick={() => void setListening('push-to-talk')}
                    >
                      Push to talk
                    </button>
                  </fieldset>
                  <AudioLine status={audio} muted={muted} />
                </div>
              ) : undefined
            }
          />
          <button type="button" className="leave danger" disabled={leaving} onClick={leave}>
            <LeaveIcon />
            <span>{leaving ? 'Leaving…' : 'Leave meeting'}</span>
          </button>
        </div>
        <div className="callbar-right">
          <button
            ref={chatButton}
            type="button"
            className={`icon-btn${panelOpen ? ' on' : ''}`}
            aria-pressed={panelOpen}
            onClick={() => setPanel(!panelOpen)}
            data-tip="Chat and agenda"
            data-tip-key="⌥⌘C"
            aria-label="Chat and agenda (⌥⌘C)"
          >
            <ChatIcon />
            <span>Chat</span>
          </button>
        </div>
      </footer>
    </div>
  );
}

/**
 * The meeting couldn't start, or stopped without ending (Codex 08): said on the stage, where
 * you're looking, with the two ways on.
 */
function MeetingFailed(props: {
  title: string;
  message: string;
  onRetry: () => void;
  onBack: () => void;
}) {
  return (
    <div className="stage-body">
      <div className="board meeting-failed" role="alert">
        <h2>{props.title}</h2>
        <p>{props.message}</p>
        <div className="confirm-row">
          <button type="button" className="primary" onClick={props.onRetry}>
            Try again
          </button>
          <button type="button" className="quiet" onClick={props.onBack}>
            Back to home
          </button>
        </div>
      </div>
    </div>
  );
}

type AskProps = {
  onAnswer: (a: Answer) => void;
  answering: boolean;
  error: string;
  /** The option being sent, however it was picked (a click, its number key). */
  chosen?: string;
  /** The loop in the meeting: a folder card shares the folder with it. */
  project?: string;
};

function Stage(props: {
  askProps: AskProps;
  /** The loop charter, for a `charter` item on stage (ADR-055). */
  charter?: CharterView | null;
  /** The loop this meeting is for: where the charter's drop zone saves. */
  project?: string;
  /** Claude is speaking: a before/after's reveal plays with the words. */
  speaking?: boolean;
  /** Bumped when a change is put back: a before/after wipes back to the old version. */
  rewind?: number;
  reduced?: boolean;
  stage: StageState | null;
  /** While nothing is on stage yet, the plan stands in for it. */
  plan: MeetingPlanView | null;
  frame: React.RefObject<HTMLIFrameElement | null>;
  pointing: boolean;
  ask: Ask | null;
  decided: string;
  /** The mic is on: "just say it"; else "type it". */
  talk: boolean;
  onFrameLoad: () => void;
  onPick: (segment: string, title: string) => void;
  /** Leave a choice for later (moves on); the card's own link while it's over the stage. */
  onLater?: () => void;
  bar?: React.ReactNode;
  device?: Device;
  reloadKey?: number;
  /** Where the frame is now, when a reload should keep it there (else the stage's own page). */
  frameUrl?: string | undefined;
}) {
  const { ask, decided } = props;
  // A page coming up holds what was on stage (a before/after, the overview, a board) until it
  // has painted, then fades in over it: no blank flash between them.
  const frameKey = props.stage?.url ? `${props.stage.url}#${props.reloadKey ?? 0}` : '';
  const [settled, setSettled] = useState('');
  const [shown, setShown] = useState('');
  // Off a page, what was settled no longer counts: the next page holds what's on stage again.
  if (!frameKey && (settled || shown)) {
    setSettled('');
    setShown('');
  }
  const lastBoard = useRef<StageState | null>(null);
  if (props.stage && !props.stage.url) lastBoard.current = props.stage;
  const holding = Boolean(frameKey) && settled !== frameKey && Boolean(lastBoard.current);
  const stage = holding ? lastBoard.current : props.stage;
  const item = stage?.item;
  return (
    <div className={`stage-body${props.stage?.url ? ' with-bar' : ''}`}>
      {props.stage?.url && props.bar}
      {props.stage?.url && (
        <div className={`work-frame ${props.device ?? 'desktop'}`}>
          <div className="frame-box">
            <WorkFrames
              frameKey={frameKey}
              url={props.frameUrl ?? props.stage.url}
              frame={props.frame}
              className={props.pointing ? 'site pointing' : 'site'}
              reduced={Boolean(props.reduced)}
              onLoad={props.onFrameLoad}
              onShown={setShown}
              onSettled={(key) => {
                setSettled(key);
                if (key === frameKey) lastBoard.current = null;
              }}
            />
          </div>
        </div>
      )}
      <div
        className={
          holding ? `stage-content held${shown === frameKey ? ' fading' : ''}` : 'stage-content'
        }
        inert={holding}
      >
        {!stage?.url && item?.kind === 'before_after' && (
          <BeforeAfter
            key={`${item.before}..${item.after ?? 'HEAD'}`}
            images={stage?.images ?? {}}
            caption={item.caption}
            speaking={Boolean(props.speaking)}
            rewind={props.rewind ?? 0}
            reduced={Boolean(props.reduced)}
          />
        )}
        {!stage?.url && item?.kind === 'changes' && (
          <ChangesOverview item={item} images={stage?.images ?? {}} onPick={props.onPick} />
        )}
        {!stage?.url && item?.kind === 'explainer' && <Explainer />}
        {!stage?.url && item?.kind === 'screen' && (
          <ScreenBoard item={item} src={stage?.images?.screen} />
        )}
        {!stage?.url && item?.kind === 'charter' && (
          <CharterCard
            view={props.charter ?? null}
            focus={item.focus}
            {...(props.project && { project: props.project })}
          />
        )}
        {!stage?.url &&
          item &&
          item.kind !== 'before_after' &&
          item.kind !== 'changes' &&
          item.kind !== 'charter' &&
          item.kind !== 'screen' &&
          item.kind !== 'explainer' && <Board item={item} />}
      </div>
      {!item && <ReadyBoard plan={props.plan} />}
      {(ask || decided) && (
        <AskCard
          ask={ask}
          decided={decided}
          talk={props.talk}
          {...props.askProps}
          {...(props.onLater && { onLater: props.onLater })}
          suggestStep={props.charter?.step}
        />
      )}
    </div>
  );
}

/**
 * Before anything is on stage (M21): Claude visibly at work, and the plan once it's known, so the
 * stage is never a blank board with grey words.
 */
function ReadyBoard({ plan }: { plan: MeetingPlanView | null }) {
  const items = plan?.segments ?? [];
  return (
    <div className="board ready-board" role="status">
      <p className="ready-line">
        <span className="ready-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        Claude’s opening the meeting
      </p>
      {items.length > 0 && (
        <ol className="ready-plan" aria-label="Today">
          {items.map((s) => (
            <li key={s.id}>{s.title}</li>
          ))}
        </ol>
      )}
    </div>
  );
}

/**
 * A screenshot the person sent from their phone (ADR-081): the picture whole, shaped like the
 * phone it came from, labelled "Your screen", with Claude's ring where it's pointing.
 */
function ScreenBoard({
  item,
  src,
}: {
  item: Extract<StageItem, { kind: 'screen' }>;
  src: string | undefined;
}) {
  const box = item.box;
  return (
    <div className="board screen-board">
      <span className="screen-chip">{item.caption ?? 'Your screen'}</span>
      <div className="screen-shot">
        {src ? (
          <img src={src} alt="A screenshot of your phone's screen" draggable={false} />
        ) : (
          <div className="screen-missing">Your screenshot is on its way.</div>
        )}
        {src && box && (
          <span
            className="screen-ring"
            aria-hidden="true"
            style={{
              // A little outside the box, so the ring frames what it's around.
              left: `calc(${box.x * 100}% - 6px)`,
              top: `calc(${box.y * 100}% - 6px)`,
              width: `calc(${box.w * 100}% + 12px)`,
              height: `calc(${box.h * 100}% + 12px)`,
            }}
          />
        )}
      </div>
    </div>
  );
}

function Board({ item }: { item: StageItem }) {
  switch (item.kind) {
    case 'agenda':
      return (
        <div className="board">
          <h2 data-orb-anchor="board">Today</h2>
          <ol className="agenda">
            {item.items.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ol>
        </div>
      );
    case 'slide':
      return (
        <div className="board">
          <h2 data-orb-anchor="board">{item.title}</h2>
          <ul>
            {item.bullets.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </div>
      );
    case 'question':
      return (
        <div className="board">
          <p className="board-question" data-orb-anchor="board">
            {item.text}
          </p>
        </div>
      );
    case 'text': {
      // Several lines are a short list (the kickoff's standard and how we'll work, ADR-106);
      // one is a paragraph.
      const lines = item.body
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      return (
        <div className={`board${lines.length > 1 ? ' text-board' : ''}`}>
          {item.title && <h2 data-orb-anchor="board">{item.title}</h2>}
          {lines.length > 1 ? (
            <ul className="board-lines" {...(!item.title && { 'data-orb-anchor': 'board' })}>
              {lines.map((l, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: lines of one fixed body
                <li key={i}>{l}</li>
              ))}
            </ul>
          ) : (
            item.body && <p {...(!item.title && { 'data-orb-anchor': 'board' })}>{item.body}</p>
          )}
        </div>
      );
    }
    case 'decision':
      return (
        <div className="board">
          <p className="board-question" data-orb-anchor="board">
            {item.question}
          </p>
        </div>
      );
    default:
      return null;
  }
}

/**
 * A change, before and after: the "after" screenshot underneath, the "before" on top, clipped
 * at a divider you drag (or move with the arrow keys).
 *
 * The reveal: it opens on the old version, and as Claude starts talking about it the divider
 * sweeps across to show the new one, once, like taking a cloth off (on its own after a moment if
 * nothing is said). Put it back wipes it back to the old version. Your own drag always wins, and
 * reduced motion starts in the middle with no sweep.
 */
/** The reveal's sweep, and when it starts: just after Claude starts talking, or anyway. */
const REVEAL_MS = 1100;
const REVEAL_ON_WORDS_MS = 450;
const REVEAL_ANYWAY_MS = 1800;

function BeforeAfter({
  images,
  caption,
  speaking = false,
  rewind = 0,
  reduced = false,
}: {
  images: Record<string, string>;
  caption?: string;
  speaking?: boolean;
  rewind?: number;
  reduced?: boolean;
}) {
  const both = Boolean(images.before && images.after);
  const plays = both && !reduced;
  const [pos, setPos] = useState(plays ? 100 : 50);
  // The orb waits to point at a side until the wipe has settled.
  const [wait, setWait] = useState(plays);
  const posRef = useRef(pos);
  posRef.current = pos;
  const touched = useRef(false);
  const revealed = useRef(!plays);
  const tween = useRef(0);
  const mountedAt = useRef(performance.now());
  const glide = (to: number, ms: number, done?: () => void) => {
    cancelAnimationFrame(tween.current);
    const from = posRef.current;
    const t0 = performance.now();
    const tick = (now: number) => {
      const u = Math.min(1, (now - t0) / ms);
      const e = u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
      setPos(from + (to - from) * e);
      if (u < 1) tween.current = requestAnimationFrame(tick);
      else done?.();
    };
    tween.current = requestAnimationFrame(tick);
  };
  useEffect(() => {
    return () => {
      cancelAnimationFrame(tween.current);
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: glide reads refs; the reveal waits for speech
  useEffect(() => {
    if (revealed.current) return;
    const since = performance.now() - mountedAt.current;
    const t = setTimeout(
      () => {
        if (revealed.current || touched.current) return;
        revealed.current = true;
        glide(50, REVEAL_MS, () => setWait(false));
      },
      Math.max(0, (speaking ? REVEAL_ON_WORDS_MS : REVEAL_ANYWAY_MS) - since),
    );
    return () => {
      clearTimeout(t);
    };
  }, [speaking]);
  const rewound = useRef(rewind);
  // biome-ignore lint/correctness/useExhaustiveDependencies: glide reads refs; runs per rewind
  useEffect(() => {
    if (rewind === rewound.current) return;
    rewound.current = rewind;
    if (!both) return;
    revealed.current = true;
    if (reduced) {
      setPos(100);
      return;
    }
    setWait(true);
    glide(100, ORB_MOTION.rewind);
  }, [rewind]);
  const box = useRef<HTMLDivElement>(null);
  const drag = (clientX: number) => {
    const r = box.current?.getBoundingClientRect();
    if (r) setPos(Math.min(100, Math.max(0, ((clientX - r.left) / r.width) * 100)));
  };
  /** You took the divider: no more sweeps. */
  const take = () => {
    touched.current = true;
    revealed.current = true;
    cancelAnimationFrame(tween.current);
    setWait(false);
  };
  if (!images.after) {
    return (
      <div className="board">
        {caption && <h2>{caption}</h2>}
        <p>There's no screenshot of this change. Ask to see it on the live site.</p>
      </div>
    );
  }
  if (!images.before) {
    return (
      <div className="compare single">
        <span className="compare-tag after">New page</span>
        <img
          src={images.after}
          alt={caption ? `After: ${caption}` : 'After'}
          data-orb-anchor="after"
        />
      </div>
    );
  }
  return (
    <div className="compare-scroll">
      <div
        ref={box}
        className="compare"
        style={{ '--pos': `${pos}%` } as React.CSSProperties}
        {...(wait && { 'data-orb-wait': '' })}
        onPointerDown={(e) => {
          take();
          e.currentTarget.setPointerCapture(e.pointerId);
          drag(e.clientX);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) drag(e.clientX);
        }}
      >
        <img src={images.after} alt={caption ? `After: ${caption}` : 'After'} draggable={false} />
        <img
          className="compare-before"
          src={images.before}
          alt={caption ? `Before: ${caption}` : 'Before'}
          draggable={false}
        />
        <div className="compare-divider" aria-hidden="true" />
        {/* Where the orb points when it talks about either side (#38). */}
        <span className="compare-side before" aria-hidden="true" data-orb-anchor="before" />
        <span className="compare-side after" aria-hidden="true" data-orb-anchor="after" />
        <span className="compare-tag before">Before</span>
        <span className="compare-tag after">After</span>
        <input
          className="compare-range"
          type="range"
          min={0}
          max={100}
          value={Math.round(pos)}
          onChange={(e) => {
            take();
            setPos(Number(e.target.value));
          }}
          aria-label="Before and after divider"
        />
      </div>
    </div>
  );
}

/** The opening: everything built since last time, as screenshots you can pick from. */
function ChangesOverview({
  item,
  images,
  onPick,
}: {
  item: Extract<StageItem, { kind: 'changes' }>;
  images: Record<string, string>;
  onPick: (segment: string, title: string) => void;
}) {
  return (
    <div className="board changes">
      <h2>
        Since last time: {item.items.length} change{item.items.length === 1 ? '' : 's'}
      </h2>
      <ul className="change-grid">
        {item.items.map((c) => (
          <li key={c.sha}>
            <button type="button" className="change" onClick={() => onPick(c.segment, c.title)}>
              <span className="change-shot">
                {images[c.sha] ? <img src={images[c.sha]} alt="" /> : null}
              </span>
              <span className="change-title">{c.title}</span>
            </button>
          </li>
        ))}
      </ul>
      {item.agenda && item.agenda.length > 0 && (
        <ol className="agenda change-agenda">
          {item.agenda.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ol>
      )}
      <p className="ask-hint">Pick one to start there, or just say where.</p>
    </div>
  );
}

/** The next meeting, once booked: add it to a calendar with one click. */
function Booked({
  project,
  booking,
}: {
  project: string;
  booking: { meetingId: string; when: string };
}) {
  const [error, setError] = useState('');
  // One at a time: a second click while Calendar opens would add it twice (Codex 07).
  const [adding, setAdding] = useState<'ics' | 'google' | null>(null);
  const add = (where: 'ics' | 'google') => {
    if (adding) return;
    setAdding(where);
    api
      .addToCalendar(project, booking.meetingId, where)
      .then(() => setError(''))
      .catch((e: unknown) => setError(messageOf(e)))
      .finally(() => setAdding(null));
  };
  return (
    <div className="booked" role="status">
      <p className="booked-when">
        Next meeting <strong>{formatWhen(booking.when, { midSentence: true })}</strong>
      </p>
      <div className="booked-actions">
        <button
          type="button"
          className="quiet small"
          disabled={Boolean(adding)}
          onClick={() => add('ics')}
        >
          {adding === 'ics' ? 'Adding…' : 'Add to calendar'}
        </button>
        <button
          type="button"
          className="quiet small"
          disabled={Boolean(adding)}
          onClick={() => add('google')}
        >
          {adding === 'google' ? 'Opening…' : 'Add to Google Calendar'}
        </button>
      </div>
      <ErrorNote error={error} fallback="Couldn't add it to your calendar. Try again." />
    </div>
  );
}

/** The pinned point, as a chip: on the stage, or in the chat's composer in chat mode. */
function PinChip({ look, onClear }: { look: Look; onClear: () => void }) {
  return (
    <span className="point-pin">
      <span className="pin-dot" aria-hidden="true" />
      <span className="pin-label" title={look.text || undefined}>
        {pinLabel(look.text, look.chose)}
      </span>
      <button
        type="button"
        className="pin-clear"
        aria-label="Clear the point (Esc)"
        data-tip="Clear the point"
        data-tip-key="Esc"
        onClick={onClear}
      >
        <CloseIcon size={14} />
      </button>
    </span>
  );
}

/** A rating in progress, by question, so redrawing the card doesn't lose it. */
const rateDrafts = new Map<string, { score: number; note: string }>();

/**
 * Claude asked for a folder of existing work (ADR-110). The button opens the Mac's folder
 * picker; the folder is shared by the window itself, and the answer only says whether one was.
 */
function FolderAsk({
  ask,
  project,
  onAnswer,
  answering,
  error,
}: {
  ask: Extract<Ask, { kind: 'folder' }>;
  project?: string | undefined;
} & Pick<AskProps, 'onAnswer' | 'answering' | 'error'>) {
  const [picking, setPicking] = useState(false);
  const [refused, setRefused] = useState('');
  const folders = window.inloop.folders;
  const choose = async () => {
    if (!folders || !project) return;
    setPicking(true);
    setRefused('');
    try {
      const r = await folders.choose(project, 'meeting');
      // Nothing picked: the card stays, to try again or say not now.
      if (r?.refused) setRefused(r.refused);
      else if (r) onAnswer({ id: ask.id, kind: 'folder', given: true });
    } catch (e) {
      setRefused(errorLine(e, 'That folder couldn’t be shared. Try again.'));
    } finally {
      setPicking(false);
    }
  };
  const busy = answering || picking;
  return (
    <div className="ask" data-orb-anchor="decision">
      <p className="ask-q">Share a folder with Claude?</p>
      <p className="ask-summary">{ask.what}</p>
      <p className="ask-hint">Claude can read it, and never changes anything in it.</p>
      <div className="confirm-row">
        {folders && project && (
          <button type="button" className="primary" disabled={busy} onClick={choose}>
            Choose a folder…
          </button>
        )}
        <button
          type="button"
          className="quiet"
          disabled={busy}
          onClick={() => onAnswer({ id: ask.id, kind: 'folder', given: false })}
        >
          Not now
        </button>
      </div>
      {(refused || error) && (
        <p className="ask-hint error" role="alert">
          {refused || error}
        </p>
      )}
    </div>
  );
}

function AskCard({
  ask,
  decided,
  talk,
  onAnswer,
  answering,
  error,
  onLater,
  chosen,
  suggestStep,
  project,
}: {
  ask: Ask | null;
  decided: string;
  talk: boolean;
  /** Over the stage, a choice can be left for later from the card itself (M11). */
  onLater?: () => void;
  /** The kickoff's step card suggests the step the picked role brings (ADR-055). */
  suggestStep?: string | undefined;
} & AskProps) {
  // Which option was clicked, so it shows as the one being sent. The number keys (M12) pick
  // through the meeting's key table (keys.ts), not here.
  const [picked, setPicked] = useState('');
  const card = useRef<HTMLDivElement>(null);
  // Keys pressed inside the work's frame never reach the window, so a choice that comes up while
  // the page has the keyboard takes it (onto the card itself, so Space and Enter pick nothing by
  // accident). Focus anywhere else, the chat box say, is left alone.
  useEffect(() => {
    if (ask?.kind !== 'choice') return;
    if (document.activeElement instanceof HTMLIFrameElement) {
      card.current?.focus({ preventScroll: true });
    }
  }, [ask]);
  const draft = (ask && rateDrafts.get(ask.id)) || { score: 0, note: '' };
  const [score, setScoreState] = useState(draft.score);
  const [note, setNoteState] = useState(draft.note);
  const keep = (d: Partial<{ score: number; note: string }>) => {
    if (ask) rateDrafts.set(ask.id, { score, note, ...d });
  };
  const setScore = (n: number) => {
    setScoreState(n);
    keep({ score: n });
  };
  const setNote = (t: string) => {
    setNoteState(t);
    keep({ note: t });
  };
  if (!ask) {
    return (
      <div className="ask decided" role="status">
        {decided}
      </div>
    );
  }
  if (ask.kind === 'choice') {
    const foot = (
      <div className="ask-foot">
        {error ? (
          <p className="ask-hint error" role="alert">
            {error}
          </p>
        ) : (
          <p className="ask-hint">
            {answering
              ? 'Sending…'
              : talk
                ? 'Click one, press its number, or just say it.'
                : 'Click one, or press its number.'}
          </p>
        )}
        {onLater && (
          <button
            type="button"
            className="link ask-later"
            data-tip="Moves on; it stays on the agenda"
            data-tip-key="PgDn"
            onClick={onLater}
          >
            Decide later
          </button>
        )}
      </div>
    );
    // The kickoff's role and step cards, drawn as what they are (ADR-055, Oct 31).
    const picker = pickerFor(ask);
    if (picker) {
      const Picker = picker === 'role' ? RolePicker : StepPicker;
      return (
        <div
          ref={card}
          tabIndex={-1}
          className={`ask picking pick-${picker}-card`}
          data-orb-anchor="decision"
        >
          <Picker
            ask={ask}
            // The meeting's own record of what's being sent wins over a click that failed to send.
            chosen={answering ? chosen || picked || '' : ''}
            answering={answering}
            suggest={suggestStep}
            onPick={(id) => {
              setPicked(id);
              onAnswer({ id: ask.id, kind: 'choice', optionId: id });
            }}
            foot={foot}
          />
        </div>
      );
    }
    return (
      <div ref={card} tabIndex={-1} className="ask" data-orb-anchor="decision">
        <p className="ask-q">{ask.question}</p>
        <div className="options">
          {ask.options.map((o, i) => (
            <button
              key={o.id}
              type="button"
              className={`option${answering && picked === o.id ? ' picked' : ''}`}
              aria-keyshortcuts={i < 9 ? String(i + 1) : undefined}
              disabled={answering}
              aria-busy={answering && picked === o.id ? true : undefined}
              onClick={() => {
                setPicked(o.id);
                onAnswer({ id: ask.id, kind: 'choice', optionId: o.id });
              }}
            >
              <span className="option-key" aria-hidden="true">
                {i + 1}
              </span>
              <span className="option-label">{o.label}</span>
              {o.detail && <span className="option-detail">{o.detail}</span>}
            </button>
          ))}
        </div>
        {foot}
      </div>
    );
  }
  if (ask.kind === 'folder')
    return (
      <FolderAsk
        ask={ask}
        project={project}
        onAnswer={onAnswer}
        answering={answering}
        error={error}
      />
    );
  if (ask.kind === 'confirm') {
    return (
      <div className="ask" data-orb-anchor="decision">
        <p className="ask-q">Does this sound right?</p>
        <p className="ask-summary">{ask.summary}</p>
        <div className="confirm-row">
          <button
            type="button"
            className="primary"
            disabled={answering}
            onClick={() => onAnswer({ id: ask.id, kind: 'confirm', yes: true })}
          >
            Yes, that's right
          </button>
          <button
            type="button"
            className="quiet"
            disabled={answering}
            onClick={() => onAnswer({ id: ask.id, kind: 'confirm', yes: false })}
          >
            Not quite
          </button>
        </div>
        {error && (
          <p className="ask-hint error" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="ask">
      <p className="ask-q">How useful was this meeting?</p>
      <fieldset className="scores" aria-label="Rating, 1 to 5">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            aria-pressed={score === n}
            className={score === n ? 'on' : ''}
            onClick={() => setScore(n)}
          >
            {n}
          </button>
        ))}
      </fieldset>
      <input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="What should change? (optional)"
        aria-label="Note"
      />
      <div className="confirm-row">
        <button
          type="button"
          className="primary"
          disabled={!score || answering}
          onClick={() => onAnswer({ id: ask.id, kind: 'rate', score, note })}
        >
          {answering ? 'Sending…' : 'Send'}
        </button>
        {/* Optional: a score of 0 is no rating, and the end screen comes straight away. */}
        <button
          type="button"
          className="quiet"
          disabled={answering}
          onClick={() => onAnswer({ id: ask.id, kind: 'rate', score: 0, note: '' })}
        >
          Skip
        </button>
      </div>
      {error && (
        <p className="ask-hint error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * The end of the call (A1–A3): one centred card. The loop closing (the brand's gesture: the dot
 * settles, the arc sweeps shut round it, a small hop), the wrap-up, the next meeting with
 * a way to add it to a calendar, one status line for the build (worded by `presentBuild`, so it
 * says the same as Claude's tile and Home: Codex 24), Try again when it stopped, a checklist of
 * what it has done so far, and the one way out.
 */
function AfterView({
  project,
  build,
  booked,
  onDone,
  onRetry,
  retrying,
}: {
  project: ProjectSummary;
  build: BuildState;
  booked: React.ReactNode;
  onDone: () => void;
  onRetry?: (() => void) | undefined;
  retrying?: boolean;
}) {
  const v = presentBuild(build);
  const tip = useTip('after');
  const state =
    build.phase === 'done' || build.phase === 'idle'
      ? 'done'
      : build.phase === 'paused' || build.phase === 'failed'
        ? build.phase
        : 'building';
  // What stopped or paused it is said once, as the note, not again as a ticked line.
  const done =
    build.reason && build.lines.at(-1) === build.reason ? build.lines.slice(0, -1) : build.lines;
  return (
    <main className="after-card" aria-labelledby="after-title">
      <div className="after-orb" aria-hidden="true">
        <OpenO size={76} state="close" />
      </div>
      <p className="after-project">{project.title}</p>
      <h1 id="after-title">That’s a wrap</h1>
      {booked}
      <section
        className={`after-build ${state} build-${build.phase}`}
        aria-label="What Claude does next"
      >
        <p className="after-status" role="status">
          <span className="after-dot" aria-hidden="true">
            {state === 'done' && <CheckIcon size={12} />}
            {state === 'building' && <OpenO size={18} state="working" />}
          </span>
          {v.heading}
        </p>
        <p className="after-note">{v.detail}</p>
        {build.phase === 'failed' && build.reason && (
          <p className="after-note after-reason">{errorLine(build.reason)}</p>
        )}
        {v.retry && onRetry && (
          <div className="after-actions">
            <button type="button" className="quiet" disabled={retrying} onClick={onRetry}>
              {retrying ? 'Starting…' : 'Try again'}
            </button>
          </div>
        )}
        {done.length > 0 && (
          <ul className="after-done" aria-label="Done so far">
            {done.map((l, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: append-only log
              <li key={i}>
                <CheckIcon size={14} />
                <span>{l}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <div className="after-leave">
        {api.saveRecap && <RecapButton project={project.name} />}
        <button type="button" className="join" data-tip-anchor="after-home" onClick={onDone}>
          Back to home
        </button>
      </div>
      {tip && (
        <ClaudeTip tip={tip} prefer={['below', 'right']} onShowMe={() => showPhoneTip(tip)} />
      )}
    </main>
  );
}

/**
 * Something to share after a meeting (B31): the recap card (what changed, before and after, what
 * was decided, with the mark) saved as a picture where the person chooses. The service makes it
 * from what the project recorded; the shell's save sheet says where it goes.
 */
function RecapButton({ project }: { project: string }) {
  const [making, setMaking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const save = () => {
    if (making || !api.saveRecap) return;
    setMaking(true);
    setNote(null);
    api
      .saveRecap(project)
      .then((r) => {
        if ('saved' in r) setNote(`Saved as “${r.saved.split('/').pop()}”.`);
        else if ('empty' in r)
          setNote('Nothing to put on a picture yet: no changes or decisions this time.');
      })
      .catch((e) => setNote(errorLine(messageOf(e))))
      .finally(() => setMaking(false));
  };
  return (
    <>
      <button type="button" className="quiet" disabled={making} onClick={save}>
        {making ? 'Making the picture…' : 'Save a recap picture'}
      </button>
      {note && (
        <p className="after-share-note" role="status">
          {note}
        </p>
      )}
    </>
  );
}

function UsageMeter({ usage }: { usage: Usage | null }) {
  if (!usage) return null;
  if (usage.billing === 'api') {
    return (
      <p className="usage">
        Estimated spend {usage.estUsd !== undefined ? `$${usage.estUsd.toFixed(2)}` : 'pending'}
      </p>
    );
  }
  // Only the limits the plan has reported: an unknown one showed "n/a" beside an empty bar.
  const bar = (label: string, v?: number) =>
    v !== undefined && (
      <div className="usage-row">
        <span>{label}</span>
        <meter className="usage-bar" min={0} max={1} value={v} aria-label={label} />
        <span className="usage-num">{`${Math.round(v * 100)}%`}</span>
      </div>
    );
  if (usage.fiveHour === undefined && usage.week === undefined) return null;
  return (
    <div className="usage" title="Your Claude plan's limits, shared by meetings and building">
      {bar('5-hour limit', usage.fiveHour)}
      {bar('Weekly limit', usage.week)}
    </div>
  );
}
