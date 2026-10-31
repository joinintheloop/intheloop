import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StageItem } from '../../../core/meeting/stage';
import type {
  Ask,
  AudioStatus,
  InLoopApi,
  MeetingPlanView,
  Presence,
  ProjectSummary,
  SessionLinkInfo,
  UiEvent,
  VoiceSettings,
  WorkItem,
} from '../../shared/ipc';
import { Home } from './Home';
import { CcIcon, ChatIcon, LeaveIcon, PlayIcon, PointIcon, SpeakerIcon, TraceIcon } from './icons';
import { GIVE_UP_MS, withTimeout } from './Loading';
import { anchorFor, type Look, toLook } from './look';
import { firstName, MyAvatar, useMyName } from './me';
import { cameraPrefs, media, startCamera, stopCamera, webMicId } from './media';
import { Mic } from './mic';
import { Onboarding, onboarded } from './Onboarding';
import { AudioLine, CamIcon, formatWhen, MicIcon, PreJoin } from './PreJoin';
import { Presence as PresenceView, savedPresenceStyle } from './presence/Presence';
import { TracePanel } from './TracePanel';
import { VOICE_FACES } from './voices';
import { type Device, useSlides, useStageHistory, WorkBar, WorkView } from './Work';

declare global {
  interface Window {
    inloop: InLoopApi;
  }
}
const api = window.inloop;

type Line = { who: 'host' | 'you' | 'note'; text: string; target?: string };
type Usage = Extract<UiEvent, { type: 'usage' }>;
type View =
  | { kind: 'lobby' }
  | { kind: 'onboarding'; start?: 'welcome' | 'account' | 'voice' }
  | { kind: 'prejoin'; link: SessionLinkInfo; loading?: boolean }
  | { kind: 'meeting'; project: ProjectSummary; bookingId?: string; muted?: boolean }
  | { kind: 'after'; project: ProjectSummary; bookingId?: string }
  | { kind: 'work'; project: ProjectSummary };
type StageState = {
  item: StageItem;
  segment?: string;
  url?: string;
  images?: Record<string, string>;
};

const PHASES = ['opening', 'review', 'feedback', 'close', 'schedule'] as const;
const PHASE_NAMES: Record<string, string> = {
  opening: 'Opening',
  review: 'What changed',
  feedback: 'Your feedback',
  close: 'Next steps',
  schedule: 'Next meeting',
};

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
  const viewRef = useRef(view);
  viewRef.current = view;
  const joinTicket = useRef(0);

  // ⌘⇧D opens the trace viewer from anywhere. It sits over the room, so a meeting keeps going.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        setTrace((t) => (t ? null : {}));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The Mac app needs a way to reach Claude before anything else works (ADR-002).
  useEffect(() => {
    void api.account?.status().then((s) => {
      if (s.mode === 'none' && viewRef.current.kind === 'lobby') {
        setView({ kind: 'onboarding', start: 'account' });
      }
    });
  }, []);

  // A calendar link (inloop://session/…) opens that meeting's pre-join screen, unless you're
  // already in a meeting or the build after one.
  useEffect(() => {
    const show = (link: SessionLinkInfo) => {
      const k = viewRef.current.kind;
      if (k === 'lobby' || k === 'prejoin' || k === 'onboarding') {
        setView({ kind: 'prejoin', link });
      }
    };
    const off = api.onEvent((e) => {
      if (e.type === 'open-link') show(e.link);
    });
    void api.pendingLink().then((l) => {
      if (l) show(l);
    });
    return off;
  }, []);

  const inRoom = view.kind === 'meeting' || view.kind === 'after';
  return (
    <>
      {view.kind === 'onboarding' && (
        <Onboarding
          {...(view.start && { start: view.start })}
          onDone={() => setView({ kind: 'lobby' })}
        />
      )}
      {view.kind === 'lobby' && (
        <Home
          {...(api.media && { onAudio: () => setView({ kind: 'onboarding', start: 'voice' }) })}
          {...(api.account && {
            onAccount: () => setView({ kind: 'onboarding', start: 'account' }),
          })}
          onStart={(p) => {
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
            withTimeout(api.joinInfo(p.name), GIVE_UP_MS, 'slow').then(fill, () =>
              fill(provisional),
            );
          }}
          onTrace={openTrace}
          onWork={(p) => setView({ kind: 'work', project: p })}
        />
      )}
      {view.kind === 'work' && (
        <WorkView project={view.project} onBack={() => setView({ kind: 'lobby' })} />
      )}
      {view.kind === 'prejoin' && (
        <PreJoin
          link={view.link}
          loading={!!view.loading}
          onJoin={({ bookingId, muted }) =>
            setView({
              kind: 'meeting',
              project: view.link.project,
              muted,
              ...(bookingId && { bookingId }),
            })
          }
          onBack={() => setView({ kind: 'lobby' })}
        />
      )}
      {inRoom && (
        <Meeting
          key={view.project.name}
          project={view.project}
          {...(view.bookingId && { bookingId: view.bookingId })}
          muted={view.kind === 'meeting' && Boolean(view.muted)}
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
    </>
  );
}

// ── Meeting ──────────────────────────────────────────────────────────────────────────────

function Meeting(props: {
  project: ProjectSummary;
  bookingId?: string;
  muted: boolean;
  after: boolean;
  onEnded: () => void;
  onDone: () => void;
  onTrace: (why?: string) => void;
}) {
  const { project } = props;
  const [lines, setLines] = useState<Line[]>([]);
  const [stage, setStage] = useState<StageState | null>(null);
  const [booked, setBooked] = useState<{ meetingId: string; when: string } | null>(null);
  const [muted, setMuted] = useState(props.muted);
  const [audio, setAudio] = useState<AudioStatus | null>(null);
  const [camOn, setCamOn] = useState(cameraPrefs.on);
  const selfView = useRef<HTMLVideoElement>(null);
  const typeBox = useRef<HTMLInputElement>(null);
  const [panelOpen, setPanelOpen] = useState(() => {
    try {
      // Captions carry the conversation, so the panel starts closed, as in a call.
      return localStorage.getItem('inloop.panel') === 'open';
    } catch {
      return false;
    }
  });
  const setPanel = (open: boolean) => {
    setPanelOpen(open);
    try {
      localStorage.setItem('inloop.panel', open ? 'open' : 'closed');
    } catch {
      // Not remembered; fine.
    }
  };
  const [captionsOn, setCaptionsOn] = useState(true);
  const [clock, setClock] = useState(() =>
    new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
  );
  useEffect(() => {
    const t = setInterval(
      () =>
        setClock(new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })),
      15_000,
    );
    return () => clearInterval(t);
  }, []);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [decided, setDecided] = useState<string>('');
  const [phase, setPhase] = useState('opening');
  const [presence, setPresence] = useState<Presence>('thinking');
  const [usage, setUsage] = useState<Usage | null>(null);
  const [build, setBuild] = useState<{ status: string; lines: string[] }>({
    status: '',
    lines: [],
  });
  const [voice, setVoice] = useState<VoiceSettings | null>(null);
  const [presenceStyle] = useState(savedPresenceStyle);
  const [plan, setPlan] = useState<MeetingPlanView | null>(null);
  // The Work shelf on stage: what Claude made, a small browser over it.
  const [work, setWork] = useState<WorkItem[]>([]);
  const [device, setDevice] = useState<Device>('desktop');
  const [reloadKey, setReloadKey] = useState(0);
  const stageHistory = useStageHistory();
  const origin = useRef('');
  const [current, setCurrent] = useState<string>('');
  const [seen, setSeen] = useState<Set<string>>(() => new Set());
  // Off: Claude's replies are shown, not spoken, and you read along (play any line to hear it).
  const [speaking, setSpeakingState] = useState(true);
  // With the voice on, the caption follows the voice: the sentence being said now, or what the
  // person just said. The whole reply is in the transcript.
  const [live, setLive] = useState<Line | null>(null);
  const [level, setLevel] = useState(0);
  const myName = useMyName();
  const [hearing, setHearing] = useState(false);
  const [pointing, setPointing] = useState(false);
  const [pointed, setPointed] = useState<Look | null>(null);
  // What the person is looking at on the site, sent with every line (no click needed).
  const looking = useRef<Look | null>(null);
  const [draft, setDraft] = useState('');
  const [micError, setMicError] = useState('');
  const mic = useRef<Mic | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const slides = useSlides(frame);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const pointedRef = useRef(pointed);
  pointedRef.current = pointed;
  const stageRef = useRef(stage);
  stageRef.current = stage;
  const presenceRef = useRef(presence);
  presenceRef.current = presence;
  const pointingRef = useRef(pointing);
  pointingRef.current = pointing;

  // Meeting events from the main process.
  // biome-ignore lint/correctness/useExhaustiveDependencies: subscribe and start once per meeting
  useEffect(() => {
    const off = api.onEvent((e) => {
      switch (e.type) {
        case 'host':
          setLines((l) => [...l, { who: 'host', text: e.text }]);
          break;
        case 'spoken':
          setLive({ who: 'host', text: e.text });
          break;
        case 'you':
          setLive({ who: 'you', text: e.text });
          // The native shell attached the pointed element to that spoken turn; it's used now.
          if (api.nativeVoice && e.target) setPointed(null);
          setLines((l) => [
            ...l,
            { who: 'you', text: e.text, ...(e.target && { target: e.target }) },
          ]);
          break;
        case 'note':
          setLines((l) => [...l, { who: 'note', text: e.text.replace(/^\[builder\]\s*/, '') }]);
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
          setLive(null);
          break;
        case 'stage':
          if (e.segment) {
            const id = e.segment;
            setCurrent(id);
            setSeen((x) => new Set(x).add(id));
          }
          // A decision appears as a card over the stage, so the work stays visible behind it.
          if (e.item.kind === 'decision') break;
          if (e.url) {
            const u = new URL(e.url);
            origin.current = u.origin;
            stageHistory.push(`${u.pathname.slice(1) || 'index.html'}${u.hash}`);
          }
          setStage({
            item: e.item,
            ...(e.segment && { segment: e.segment }),
            ...(e.url && { url: e.url }),
            ...(e.images && { images: e.images }),
          });
          setDecided('');
          break;
        case 'booked':
          setBooked({ meetingId: e.meetingId, when: e.when });
          break;
        case 'mic':
          setLevel(e.level);
          setHearing(e.hearing);
          break;
        case 'audio':
          setAudio(e);
          // No microphone: typing is the way to talk, so open the panel with the type box.
          if (e.mic === 'denied' || e.mic === 'error') setPanelOpen(true);
          break;
        case 'ask':
          setAsk(e.ask);
          setDecided('');
          break;
        case 'answered':
          setAsk(null);
          setDecided(e.text);
          break;
        case 'phase':
          setPhase(e.phase);
          break;
        case 'presence':
          setPresence(e.presence);
          break;
        case 'usage':
          setUsage(e);
          break;
        case 'meeting-ended':
          setAsk(null);
          props.onEnded();
          break;
        case 'build':
          setBuild((b) => ({
            status: e.status,
            lines: e.status === 'progress' ? [...b.lines, e.text] : [...b.lines, e.text],
          }));
          break;
        case 'error':
          setLines((l) => [...l, { who: 'note', text: `Something went wrong: ${e.message}` }]);
          break;
      }
    });
    void api.getVoice().then(setVoice);
    void api
      .startMeeting(project.name, props.bookingId)
      .catch((err: Error) => setLines([{ who: 'note', text: err.message }]));
    return off;
  }, []);

  // Pointing at the site: the preview posts back the element you clicked.
  useEffect(() => {
    // The previewed page is builder-written, so its messages are untrusted: accept a point only
    // from our own iframe, only while the person is pointing, and only as short strings.
    // The target is shown ("Pointing at …", with Clear) before it goes with the next turn.
    const onMsg = (e: MessageEvent) => {
      const d = e.data as Record<string, unknown> | null;
      if (e.source !== frame.current?.contentWindow || !d) return;
      const look = toLook(d);
      if (d.type === 'inloop:looking' && look) {
        looking.current = look;
        // Only while the site is on stage; a slide or overview is not what the pointer is on.
        if (api.nativeVoice && !pointedRef.current && stageRef.current?.url)
          api.nativeVoice.setTarget(anchorFor(look, false));
        return;
      }
      if (d.type !== 'inloop:pointed' || !pointingRef.current || !look?.selector) return;
      setPointed(look);
      setPointing(false);
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);
  useEffect(() => {
    frame.current?.contentWindow?.postMessage({ type: 'inloop:point-mode', on: pointing }, '*');
  }, [pointing]);
  // A native shell sends spoken turns itself, so it needs to know what's pinned (or, without a
  // pin, what the person is looking at). Clearing a pin also takes it off the page.
  useEffect(() => {
    api.nativeVoice?.setTarget(
      pointed
        ? anchorFor(pointed, true)
        : stage?.url && looking.current
          ? anchorFor(looking.current, false)
          : null,
    );
    if (!pointed) frame.current?.contentWindow?.postMessage({ type: 'inloop:clear-pin' }, '*');
  }, [pointed, stage]);
  useEffect(() => {
    const sel = stage?.item.kind === 'site' ? stage.item.selector : undefined;
    const t = setTimeout(
      () =>
        frame.current?.contentWindow?.postMessage({ type: 'inloop:highlight', selector: sel }, '*'),
      400,
    );
    return () => clearTimeout(t);
  }, [stage]);

  /** The pin if there is one, else what the person is looking at (only while the site is up). */
  const currentAnchor = useCallback(
    () =>
      pointedRef.current
        ? anchorFor(pointedRef.current, true)
        : stageRef.current?.url && looking.current
          ? anchorFor(looking.current, false)
          : undefined,
    [],
  );
  /** Shows one of Claude's pieces of work on the stage (the person chose it). */
  const openOnStage = (path: string, record = true) => {
    if (!origin.current) return;
    if (record) stageHistory.push(path);
    setPointed(null);
    slides.setSlide(null);
    setStage({ item: { kind: 'site', page: path }, url: `${origin.current}/${path}` });
  };

  const sendTurn = useCallback(
    (text: string) => {
      void api.say(text, currentAnchor());
      setPointed(null);
    },
    [currentAnchor],
  );

  // The microphone.
  useEffect(() => {
    // A native shell listens itself, with echo cancellation, and sends the level as events.
    if (!voice || props.after || api.nativeVoice) return;
    if (!voice.sttReady) {
      setMicError(
        "Speech recognition isn't set up, so type instead. See the README to install whisper.cpp.",
      );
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
            setMicError(err.message);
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
  }, [voice, props.after, currentAnchor]);
  useEffect(() => {
    if (mic.current) mic.current.paused = presence === 'speaking' || presence === 'thinking';
  }, [presence]);

  // Mute (⌘D, as in a video call): the native shell stops capturing; Electron's mic drops audio.
  useEffect(() => {
    if (mic.current) mic.current.muted = muted;
    void media.setMuted(muted);
    if (muted) {
      setLevel(0);
      setHearing(false);
    }
  }, [muted]);

  // The self-view: the same local camera stream as the pre-join tile. Never sent anywhere.
  useEffect(() => {
    if (!camOn || props.after) {
      stopCamera();
      return;
    }
    let alive = true;
    startCamera()
      .then((stream) => {
        if (alive && selfView.current) selfView.current.srcObject = stream;
      })
      .catch(() => setCamOn(false));
    return () => {
      alive = false;
    };
  }, [camOn, props.after]);
  useEffect(() => () => stopCamera(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.shiftKey) return;
      if (e.key.toLowerCase() === 'd') {
        e.preventDefault();
        setMuted((m) => !m);
      } else if (e.key.toLowerCase() === 'e') {
        e.preventDefault();
        setCamOn((c) => {
          cameraPrefs.on = !c;
          return !c;
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Hold space to talk (push-to-talk mode), unless typing.
  useEffect(() => {
    const typing = (e: KeyboardEvent) =>
      (e.target as HTMLElement)?.tagName === 'INPUT' ||
      (e.target as HTMLElement)?.tagName === 'TEXTAREA';
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !typing(e) && !e.repeat) {
        e.preventDefault();
        if (api.nativeVoice) api.nativeVoice.hold(true);
        else mic.current?.hold(true);
      }
      if (e.code === 'Escape') void api.stopSpeaking();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !typing(e)) {
        if (api.nativeVoice) api.nativeVoice.hold(false);
        else mic.current?.hold(false);
      }
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  const setListening = async (listening: VoiceSettings['listening']) =>
    setVoice(await api.setVoice({ listening }));

  const presenceLabel = useMemo(() => {
    if (props.after) return build.status === 'done' ? 'Done for now' : 'Building';
    if (muted && presence !== 'speaking' && presence !== 'thinking') return "You're muted";
    if (presence === 'speaking') return 'Speaking';
    if (presence === 'thinking') return 'Thinking';
    if (voice?.listening === 'push-to-talk') return hearing ? 'Hearing you' : 'Hold space to talk';
    return hearing ? 'Hearing you' : 'Listening';
  }, [presence, hearing, voice, props.after, build.status, muted]);

  const lastHost = [...lines].reverse().find((l) => l.who === 'host');
  const lastYou = [...lines].reverse().find((l) => l.who === 'you');
  const lastLine =
    lines.length && lines[lines.length - 1]!.who === 'you' ? lastYou : (lastHost ?? lastYou);
  const caption = speaking && live ? live : lastLine;

  return (
    <div className={`room call${panelOpen ? ' with-panel' : ''}`}>
      <header className="room-head" data-drag-region>
        <h1>{project.title}</h1>
        <PhaseRail phase={props.after ? 'ended' : phase} />
      </header>

      <section className="stage" aria-label="What Claude is showing">
        {props.after ? (
          <AfterView
            build={build}
            booked={booked && <Booked project={project.name} booking={booked} />}
          />
        ) : (
          <Stage
            stage={stage}
            frame={frame}
            pointing={pointing}
            ask={ask}
            decided={decided}
            device={device}
            reloadKey={reloadKey}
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
                  onReload={() => setReloadKey((k) => k + 1)}
                  slide={slides.slide}
                  onSlide={slides.go}
                />
              ) : null
            }
            onPick={(segment, title) =>
              void api.say(`Let's start with: ${title.replace(/[.!?\s]+$/, '')}.`, segment)
            }
          />
        )}
        {!props.after && (pointed || pointing) && (
          <div className="stage-chip top">
            {pointing ? (
              'Click anything on the page to pin it'
            ) : (
              <>
                Pinned <q>{pointed?.text || pointed?.selector}</q>. Say or type what to change.
                <button type="button" className="link" onClick={() => setPointed(null)}>
                  Clear
                </button>
              </>
            )}
          </div>
        )}
        {!props.after && stage?.item.kind === 'before_after' && (
          <div className="stage-chip bottom-left">
            {stage.item.caption && <span className="chip-caption">{stage.item.caption}</span>}
            {stage.item.after && /^[0-9a-f]{7,40}$/.test(stage.item.after) && (
              <button
                type="button"
                className="link"
                onClick={() =>
                  props.onTrace(stage.item.kind === 'before_after' ? stage.item.after : undefined)
                }
              >
                Why this changed
              </button>
            )}
          </div>
        )}
        {!props.after && !ask && (captionsOn || !speaking) && caption && (
          <div className={`captions${speaking ? '' : ' reading'}`}>
            <span className="cap-who">{caption.who === 'host' ? 'Claude' : 'You'}</span>
            <span className={`cap-text ${caption.who}`}>{caption.text}</span>
            {caption.who === 'host' && !speaking && (
              <button
                type="button"
                className="cap-play"
                aria-label="Hear this"
                title="Hear this"
                onClick={() => void api.playLine(caption.text)}
              >
                <PlayIcon />
              </button>
            )}
          </div>
        )}
      </section>

      <aside className="tiles" aria-label="People in this meeting">
        <section
          className={`tile claude ${props.after ? 'thinking' : presence}`}
          aria-label={`Claude, ${presenceLabel}`}
        >
          <PresenceView
            style={presenceStyle}
            state={props.after ? 'thinking' : presence}
            level={hearing ? level : 0}
            face={VOICE_FACES[voice?.claude ?? 'af_heart']}
          />
          <span className="tile-name">Claude</span>
          <span className="tile-state presence-label" aria-live="polite">
            {props.after
              ? build.status === 'done'
                ? 'Done for now'
                : 'Building'
              : presence === 'speaking'
                ? 'Speaking · Esc to interrupt'
                : presence === 'thinking'
                  ? 'Thinking'
                  : 'Listening'}
          </span>
        </section>
        <section className={`tile you${hearing && !muted ? ' talking' : ''}`} aria-label="You">
          {camOn && !props.after ? (
            <video ref={selfView} autoPlay muted playsInline className="tile-video" />
          ) : (
            <MyAvatar className="tile-avatar" level={muted ? 0 : level * 6} />
          )}
          <span className="tile-name">{firstName(myName) || 'You'}</span>
          <span
            className={`tile-mic${muted ? ' off' : ''}`}
            aria-hidden="true"
            style={{ '--lvl': muted ? 0 : Math.min(level * 6, 1) } as React.CSSProperties}
          >
            <MicIcon off={muted} />
          </span>
        </section>
        {!props.after && audio && (
          <div className="tile-note">
            <AudioLine status={audio} muted={muted} />
          </div>
        )}
        {!props.after && plan && (
          <PlanList
            plan={plan}
            current={current}
            seen={seen}
            onPick={(id, title) =>
              void api.say(`Let's go to: ${title.replace(/[.!?\s]+$/, '')}.`, id)
            }
          />
        )}
        {booked && !props.after && <Booked project={project.name} booking={booked} />}
      </aside>

      <aside className={`panel${panelOpen ? '' : ' closed'}`} aria-label="Transcript">
        <div className="panel-head">
          <h2>Transcript</h2>
          <button type="button" className="link" onClick={() => setPanel(false)}>
            Close
          </button>
        </div>
        <Transcript lines={lines} onPlay={(t) => void api.playLine(t)} />
        {!props.after && (
          <form
            className="type"
            onSubmit={(e) => {
              e.preventDefault();
              if (draft.trim()) {
                sendTurn(draft);
                setDraft('');
              }
            }}
          >
            <input
              ref={typeBox}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={pointed ? 'Say what to change here' : 'Type a message'}
              aria-label="Type a message"
            />
          </form>
        )}
        {micError && <p className="error small">{micError}</p>}
        <footer className="side-foot">
          {voice && !props.after && (
            <fieldset className="segmented" aria-label="How the app listens">
              <button
                type="button"
                aria-pressed={voice.listening === 'always'}
                onClick={() => void setListening('always')}
              >
                Always listening
              </button>
              <button
                type="button"
                aria-pressed={voice.listening === 'push-to-talk'}
                onClick={() => void setListening('push-to-talk')}
              >
                Push to talk
              </button>
            </fieldset>
          )}
          <UsageMeter usage={usage} />
        </footer>
      </aside>

      <footer className="callbar">
        <div className="callbar-left">
          <span className="clock">{clock}</span>
          <span className="callbar-sep" aria-hidden="true" />
          <span className="callbar-title">{project.title}</span>
        </div>
        <div className="callbar-center">
          {props.after ? (
            <button type="button" className="pill" onClick={props.onDone}>
              Back to home
            </button>
          ) : (
            <>
              <button
                type="button"
                className={`round${muted ? ' off' : ''}`}
                aria-pressed={!muted}
                aria-label={muted ? 'Unmute (⌘D)' : 'Mute (⌘D)'}
                title={muted ? 'Unmute (⌘D)' : 'Mute (⌘D)'}
                onClick={() => setMuted((m) => !m)}
                style={{ '--lvl': muted ? 0 : Math.min(level * 6, 1) } as React.CSSProperties}
              >
                <MicIcon off={muted} />
              </button>
              <button
                type="button"
                className={`round${camOn ? '' : ' off'}`}
                aria-pressed={camOn}
                aria-label={camOn ? 'Turn off camera (⌘E)' : 'Turn on camera (⌘E)'}
                title={camOn ? 'Turn off camera (⌘E)' : 'Turn on camera (⌘E)'}
                onClick={() =>
                  setCamOn((c) => {
                    cameraPrefs.on = !c;
                    return !c;
                  })
                }
              >
                <CamIcon off={!camOn} />
              </button>
              <button
                type="button"
                className={`round${speaking ? '' : ' muted-voice'}`}
                aria-pressed={speaking}
                aria-label={
                  speaking ? "Read instead: turn off Claude's voice" : "Turn on Claude's voice"
                }
                title={
                  speaking
                    ? "Claude's voice is on. Turn off to read instead"
                    : "Claude's voice is off. You're reading"
                }
                onClick={() => void api.setSpeaking(!speaking)}
              >
                <SpeakerIcon off={!speaking} />
              </button>
              <button
                type="button"
                className={`round${captionsOn ? ' on' : ''}`}
                aria-pressed={captionsOn}
                aria-label={captionsOn ? 'Turn off captions' : 'Turn on captions'}
                title="Captions"
                onClick={() => setCaptionsOn((c) => !c)}
              >
                <CcIcon />
              </button>
              {stage?.url && (
                <button
                  type="button"
                  className={`round point${pointing ? ' on' : ''}`}
                  aria-pressed={pointing}
                  aria-label="Point at part of the page"
                  title="Point at part of the page"
                  onClick={() => setPointing((p) => !p)}
                >
                  <PointIcon />
                </button>
              )}
              <button type="button" className="leave" onClick={() => void api.leave()}>
                <LeaveIcon />
                <span>Leave meeting</span>
              </button>
            </>
          )}
        </div>
        <div className="callbar-right">
          <button
            type="button"
            className={`icon-btn${panelOpen ? ' on' : ''}`}
            aria-pressed={panelOpen}
            onClick={() => setPanel(!panelOpen)}
            title="Transcript and typing"
          >
            <ChatIcon />
            <span>Transcript</span>
          </button>
          <button
            type="button"
            className="icon-btn trace-open"
            onClick={() => props.onTrace()}
            title="Trace (⌘⇧D)"
          >
            <TraceIcon />
            <span>Trace</span>
          </button>
        </div>
      </footer>
    </div>
  );
}

function PhaseRail({ phase }: { phase: string }) {
  const at = PHASES.indexOf(phase as (typeof PHASES)[number]);
  return (
    <ol className="rail" aria-label="Meeting phases">
      {PHASES.map((p, i) => (
        <li
          key={p}
          className={phase === 'ended' || i < at ? 'done' : i === at ? 'now' : ''}
          aria-current={i === at ? 'step' : undefined}
        >
          {PHASE_NAMES[p]}
        </li>
      ))}
    </ol>
  );
}

function Stage(props: {
  stage: StageState | null;
  frame: React.RefObject<HTMLIFrameElement | null>;
  pointing: boolean;
  ask: Ask | null;
  decided: string;
  onPick: (segment: string, title: string) => void;
  bar?: React.ReactNode;
  device?: Device;
  reloadKey?: number;
}) {
  const { stage, ask, decided } = props;
  const item = stage?.item;
  return (
    <div className={`stage-body${stage?.url ? ' with-bar' : ''}`}>
      {stage?.url && props.bar}
      {stage?.url && (
        <div className={`work-frame ${props.device ?? 'desktop'}`}>
          <iframe
            key={`${stage.url}#${props.reloadKey ?? 0}`}
            ref={props.frame}
            title="Claude's work"
            src={stage.url}
            // Scripts run (for live reload and pointing), but the page can't navigate the app,
            // open popups, or reach anything beyond its own loopback origin.
            sandbox="allow-scripts allow-same-origin allow-forms"
            className={props.pointing ? 'site pointing' : 'site'}
            onLoad={() =>
              props.frame.current?.contentWindow?.postMessage({ type: 'inloop:embedded' }, '*')
            }
          />
        </div>
      )}
      {!stage?.url && item?.kind === 'before_after' && (
        <BeforeAfter images={stage?.images ?? {}} caption={item.caption} />
      )}
      {!stage?.url && item?.kind === 'changes' && (
        <ChangesOverview item={item} images={stage?.images ?? {}} onPick={props.onPick} />
      )}
      {!stage?.url && item && item.kind !== 'before_after' && item.kind !== 'changes' && (
        <Board item={item} />
      )}
      {!item && <div className="board quiet-board">Getting the meeting ready</div>}
      {(ask || decided) && <AskCard ask={ask} decided={decided} />}
    </div>
  );
}

function Board({ item }: { item: StageItem }) {
  switch (item.kind) {
    case 'agenda':
      return (
        <div className="board">
          <h2>Today</h2>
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
          <h2>{item.title}</h2>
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
          <p className="board-question">{item.text}</p>
        </div>
      );
    case 'text':
      return (
        <div className="board">
          {item.title && <h2>{item.title}</h2>}
          {item.body && <p>{item.body}</p>}
        </div>
      );
    case 'decision':
      return (
        <div className="board">
          <p className="board-question">{item.question}</p>
        </div>
      );
    default:
      return null;
  }
}

/**
 * A change, before and after: the "after" screenshot underneath, the "before" on top, clipped
 * at a divider you drag (or move with the arrow keys).
 */
function BeforeAfter({ images, caption }: { images: Record<string, string>; caption?: string }) {
  const [pos, setPos] = useState(50);
  const box = useRef<HTMLDivElement>(null);
  const drag = (clientX: number) => {
    const r = box.current?.getBoundingClientRect();
    if (r) setPos(Math.min(100, Math.max(0, ((clientX - r.left) / r.width) * 100)));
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
        <img src={images.after} alt={caption ? `After: ${caption}` : 'After'} />
      </div>
    );
  }
  return (
    <div className="compare-scroll">
      <div
        ref={box}
        className="compare"
        style={{ '--pos': `${pos}%` } as React.CSSProperties}
        onPointerDown={(e) => {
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
        <span className="compare-tag before">Before</span>
        <span className="compare-tag after">After</span>
        <input
          className="compare-range"
          type="range"
          min={0}
          max={100}
          value={Math.round(pos)}
          onChange={(e) => setPos(Number(e.target.value))}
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
  const add = (where: 'ics' | 'google') =>
    api
      .addToCalendar(project, booking.meetingId, where)
      .then(() => setError(''))
      .catch((e: Error) =>
        setError(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')),
      );
  return (
    <div className="booked" role="status">
      <p className="booked-when">
        Next meeting <strong>{formatWhen(booking.when)}</strong>
      </p>
      <div className="booked-actions">
        <button type="button" className="quiet small" onClick={() => void add('ics')}>
          Add to Calendar
        </button>
        <button type="button" className="quiet small" onClick={() => void add('google')}>
          Google Calendar
        </button>
      </div>
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

function AskCard({ ask, decided }: { ask: Ask | null; decided: string }) {
  const [score, setScore] = useState(0);
  const [note, setNote] = useState('');
  if (!ask) {
    return (
      <div className="ask decided" role="status">
        {decided}
      </div>
    );
  }
  if (ask.kind === 'choice') {
    return (
      <div className="ask">
        <p className="ask-q">{ask.question}</p>
        <div className="options">
          {ask.options.map((o) => (
            <button
              key={o.id}
              type="button"
              className="option"
              onClick={() => void api.answer({ id: ask.id, kind: 'choice', optionId: o.id })}
            >
              <span className="option-id">{o.id}</span>
              <span className="option-label">{o.label}</span>
              {o.detail && <span className="option-detail">{o.detail}</span>}
            </button>
          ))}
        </div>
        <p className="ask-hint">Click one, or just say it.</p>
      </div>
    );
  }
  if (ask.kind === 'confirm') {
    return (
      <div className="ask">
        <p className="ask-q">Does this sound right?</p>
        <p className="ask-summary">{ask.summary}</p>
        <div className="confirm-row">
          <button
            type="button"
            onClick={() => void api.answer({ id: ask.id, kind: 'confirm', yes: true })}
          >
            Yes, that's right
          </button>
          <button
            type="button"
            className="quiet"
            onClick={() => void api.answer({ id: ask.id, kind: 'confirm', yes: false })}
          >
            Not quite
          </button>
        </div>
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
          disabled={!score}
          onClick={() => void api.answer({ id: ask.id, kind: 'rate', score, note })}
        >
          Send
        </button>
      </div>
    </div>
  );
}

function AfterView({
  build,
  booked,
}: {
  build: { status: string; lines: string[] };
  booked: React.ReactNode;
}) {
  return (
    <div className="board after">
      {booked}
      <h2>
        {build.status === 'done'
          ? 'Ready for your next meeting'
          : build.status === 'paused'
            ? 'Building is paused'
            : 'Building until your next meeting'}
      </h2>
      <p className="after-note">
        Claude builds on this Mac while In the Loop is open; closing the window is fine. You'll get
        a notification when your next meeting is ready, and you can meet early.
      </p>
      <ul className="build-log">
        {build.lines.map((l, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: append-only log
          <li key={i}>{l}</li>
        ))}
      </ul>
    </div>
  );
}

/** The meeting plan beside the stage: its sections, where you are, and a way to jump. */
function PlanList({
  plan,
  current,
  seen,
  onPick,
}: {
  plan: MeetingPlanView;
  current: string;
  seen: Set<string>;
  onPick: (id: string, title: string) => void;
}) {
  const groups: { section: string; items: MeetingPlanView['segments'] }[] = [];
  for (const s of plan.segments) {
    const section = s.section ?? 'Agenda';
    const g = groups.at(-1);
    if (g && g.section === section) g.items.push(s);
    else groups.push({ section, items: [s] });
  }
  return (
    <nav className="plan" aria-label="Meeting plan">
      <p className="plan-h">This meeting</p>
      {plan.story && <p className="plan-story">{plan.story}</p>}
      {groups.map((g) => (
        <div key={g.section} className="plan-group">
          {groups.length > 1 && <p className="plan-section">{g.section}</p>}
          <ol>
            {g.items.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  className={`plan-item${s.id === current ? ' now' : seen.has(s.id) ? ' seen' : ''}`}
                  aria-current={s.id === current ? 'step' : undefined}
                  onClick={() => onPick(s.id, s.title)}
                  title={s.script ?? s.title}
                >
                  <span className="plan-dot" aria-hidden="true" />
                  <span className="plan-title">{s.title}</span>
                  {s.kind === 'decision' && <span className="plan-tag">Your call</span>}
                </button>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </nav>
  );
}

function Transcript({ lines, onPlay }: { lines: Line[]; onPlay: (text: string) => void }) {
  const end = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll whenever a line is added
  useEffect(() => {
    // Braces matter: newer Chromium returns a Promise from scrollIntoView, and React treats an
    // effect's return value as its cleanup function.
    void end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [lines]);
  return (
    <div className="transcript" aria-live="polite">
      {lines.map((l, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: append-only transcript
        <p key={i} className={`line ${l.who}`}>
          {l.text}
          {l.target && !l.target.startsWith('change-') && (
            <span className="line-target"> pointing at {l.target}</span>
          )}
          {l.who === 'host' && (
            <button
              type="button"
              className="line-play"
              aria-label="Hear this"
              title="Hear this"
              onClick={() => onPlay(l.text)}
            >
              <PlayIcon />
            </button>
          )}
        </p>
      ))}
      <div ref={end} />
    </div>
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
  const bar = (label: string, v?: number) => (
    <div className="usage-row">
      <span>{label}</span>
      <meter className="usage-bar" min={0} max={1} value={v ?? 0} aria-label={label} />
      <span className="usage-num">{v === undefined ? 'n/a' : `${Math.round(v * 100)}%`}</span>
    </div>
  );
  return (
    <div className="usage" title="Your Claude plan's limits, shared by meetings and building">
      {bar('5-hour limit', usage.fiveHour)}
      {bar('Weekly limit', usage.week)}
    </div>
  );
}
