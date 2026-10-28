import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StageItem } from '../../../core/meeting/stage';
import type {
  Ask,
  InLoopApi,
  Presence,
  ProjectSummary,
  UiEvent,
  VoiceSettings,
} from '../../shared/ipc';
import { Mic } from './mic';
import { TracePanel } from './TracePanel';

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
  | { kind: 'meeting'; project: ProjectSummary }
  | { kind: 'after'; project: ProjectSummary };

const PHASES = ['opening', 'review', 'feedback', 'close', 'schedule'] as const;
const PHASE_NAMES: Record<string, string> = {
  opening: 'Opening',
  review: 'What changed',
  feedback: 'Your feedback',
  close: 'Next steps',
  schedule: 'Next meeting',
};

export function App() {
  const [view, setView] = useState<View>({ kind: 'lobby' });
  const [trace, setTrace] = useState(false);
  const openTrace = useCallback(() => setTrace(true), []);
  const closeTrace = useCallback(() => setTrace(false), []);

  // ⌘⇧D opens the trace viewer from anywhere. It sits over the room, so a meeting keeps going.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        setTrace((t) => !t);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <>
      {view.kind === 'lobby' ? (
        <Lobby onStart={(p) => setView({ kind: 'meeting', project: p })} onTrace={openTrace} />
      ) : (
        <Meeting
          key={view.project.name}
          project={view.project}
          after={view.kind === 'after'}
          onEnded={() => setView({ kind: 'after', project: view.project })}
          onDone={() => setView({ kind: 'lobby' })}
          onTrace={openTrace}
        />
      )}
      {trace && (
        <TracePanel
          {...(view.kind !== 'lobby' && { project: view.project.name })}
          onClose={closeTrace}
        />
      )}
    </>
  );
}

// ── Lobby ────────────────────────────────────────────────────────────────────────────────

function Lobby({
  onStart,
  onTrace,
}: {
  onStart: (p: ProjectSummary) => void;
  onTrace: () => void;
}) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    void api.listProjects().then(setProjects);
  }, []);

  const create = async () => {
    setError('');
    try {
      const p = await api.createProject(
        name
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, ''),
      );
      onStart(p);
    } catch (e) {
      setError(
        (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''),
      );
    }
  };

  return (
    <main className="lobby">
      <div className="lobby-head">
        <h1>In the Loop</h1>
        <p className="lede">Meet about the work. Claude builds in between.</p>
        {projects && projects.length > 0 && (
          <button type="button" className="link trace-open" onClick={onTrace}>
            Trace <kbd>⌘⇧D</kbd>
          </button>
        )}
      </div>
      <section className="lobby-list" aria-label="Your projects">
        {projects?.length === 0 && (
          <p className="empty">
            No projects yet. Start one below and your first meeting begins right away.
          </p>
        )}
        {projects?.map((p) => (
          <button key={p.name} type="button" className="project" onClick={() => onStart(p)}>
            <span className="project-title">{p.title}</span>
            <span className="project-goal">{p.goal || 'First meeting not held yet.'}</span>
            <span className="project-meta">
              {p.doneTasks} done, {p.openTasks} to do
              {p.nextMeeting
                ? `. Next meeting ${new Date(p.nextMeeting).toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' })}`
                : ''}
            </span>
            <span className="project-go">Start meeting</span>
          </button>
        ))}
      </section>
      <form
        className="new-project"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void create();
        }}
      >
        <label htmlFor="new-name">New project</label>
        <div className="new-row">
          <input
            id="new-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="bakery-site"
          />
          <button type="submit" disabled={!name.trim()}>
            Start first meeting
          </button>
        </div>
        {error && <p className="error">{error}</p>}
      </form>
      <p className="footnote">
        Building happens on this Mac while the app is open. If it's closed, the next meeting offers
        to reschedule.
      </p>
    </main>
  );
}

// ── Meeting ──────────────────────────────────────────────────────────────────────────────

function Meeting(props: {
  project: ProjectSummary;
  after: boolean;
  onEnded: () => void;
  onDone: () => void;
  onTrace: () => void;
}) {
  const { project } = props;
  const [lines, setLines] = useState<Line[]>([]);
  const [stage, setStage] = useState<{ item: StageItem; url?: string } | null>(null);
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
  const [level, setLevel] = useState(0);
  const [hearing, setHearing] = useState(false);
  const [pointing, setPointing] = useState(false);
  const [pointed, setPointed] = useState<{ selector: string; text: string } | null>(null);
  const [draft, setDraft] = useState('');
  const [micError, setMicError] = useState('');
  const mic = useRef<Mic | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const pointedRef = useRef(pointed);
  pointedRef.current = pointed;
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
        case 'you':
          setLines((l) => [
            ...l,
            { who: 'you', text: e.text, ...(e.target && { target: e.target }) },
          ]);
          break;
        case 'note':
          setLines((l) => [...l, { who: 'note', text: e.text.replace(/^\[builder\]\s*/, '') }]);
          break;
        case 'stage':
          // A decision appears as a card over the stage, so the work stays visible behind it.
          if (e.item.kind === 'decision') break;
          setStage({ item: e.item, ...(e.url && { url: e.url }) });
          setDecided('');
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
      .startMeeting(project.name)
      .catch((err: Error) => setLines([{ who: 'note', text: err.message }]));
    return off;
  }, []);

  // Pointing at the site: the preview posts back the element you clicked.
  useEffect(() => {
    // The previewed page is builder-written, so its messages are untrusted: accept a point only
    // from our own iframe, only while the person is pointing, and only as short strings.
    // The target is shown ("Pointing at …", with Clear) before it goes with the next turn.
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { type?: unknown; selector?: unknown; text?: unknown } | null;
      if (
        d?.type !== 'inloop:pointed' ||
        e.source !== frame.current?.contentWindow ||
        !pointingRef.current
      )
        return;
      if (typeof d.selector !== 'string' || !d.selector || d.selector.length > 200) return;
      setPointed({
        selector: d.selector,
        text: typeof d.text === 'string' ? d.text.slice(0, 120) : '',
      });
      setPointing(false);
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);
  useEffect(() => {
    frame.current?.contentWindow?.postMessage({ type: 'inloop:point-mode', on: pointing }, '*');
  }, [pointing]);
  useEffect(() => {
    const sel = stage?.item.kind === 'site' ? stage.item.selector : undefined;
    const t = setTimeout(
      () =>
        frame.current?.contentWindow?.postMessage({ type: 'inloop:highlight', selector: sel }, '*'),
      400,
    );
    return () => clearTimeout(t);
  }, [stage]);

  const sendTurn = useCallback((text: string) => {
    const target = pointedRef.current?.selector;
    void api.say(text, target);
    setPointed(null);
  }, []);

  // The microphone.
  useEffect(() => {
    if (!voice || props.after) return;
    if (!voice.sttReady) {
      setMicError(
        "Speech recognition isn't set up, so type instead. See the README to install whisper.cpp.",
      );
      return;
    }
    const m = new Mic(
      (wav) => {
        const target = pointedRef.current?.selector;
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
    // Start paused if the host is mid-turn; the presence effect below keeps this in sync.
    m.paused = presenceRef.current === 'speaking' || presenceRef.current === 'thinking';
    mic.current = m;
    api
      .fakeMic()
      .then((fake) => m.start(fake ?? undefined))
      .catch(() =>
        setMicError(
          'Microphone access is off. Allow it in System Settings, Privacy & Security, Microphone, or type below.',
        ),
      );
    return () => m.stop();
  }, [voice, props.after]);
  useEffect(() => {
    if (mic.current) mic.current.paused = presence === 'speaking' || presence === 'thinking';
  }, [presence]);

  // Hold space to talk (push-to-talk mode), unless typing.
  useEffect(() => {
    const typing = (e: KeyboardEvent) =>
      (e.target as HTMLElement)?.tagName === 'INPUT' ||
      (e.target as HTMLElement)?.tagName === 'TEXTAREA';
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !typing(e) && !e.repeat) {
        e.preventDefault();
        mic.current?.hold(true);
      }
      if (e.code === 'Escape') void api.stopSpeaking();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !typing(e)) mic.current?.hold(false);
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
    if (presence === 'speaking') return 'Speaking';
    if (presence === 'thinking') return 'Thinking';
    if (voice?.listening === 'push-to-talk') return hearing ? 'Hearing you' : 'Hold space to talk';
    return hearing ? 'Hearing you' : 'Listening';
  }, [presence, hearing, voice, props.after, build.status]);

  return (
    <div className="room">
      <header className="room-head">
        <h1>{project.title}</h1>
        <PhaseRail phase={props.after ? 'ended' : phase} />
        <button type="button" className="link trace-open" onClick={props.onTrace}>
          Trace <kbd>⌘⇧D</kbd>
        </button>
        {props.after ? (
          <button
            type="button"
            className="quiet"
            onClick={props.onDone}
            // Another meeting can't start until this build finishes.
            disabled={build.status !== 'done' && build.status !== 'failed'}
          >
            {build.status === 'done' || build.status === 'failed'
              ? 'Back to projects'
              : 'Building…'}
          </button>
        ) : (
          <button type="button" className="quiet" onClick={() => void api.leave()}>
            Leave meeting
          </button>
        )}
      </header>

      <section className="stage" aria-label="Stage">
        {props.after ? (
          <AfterView build={build} />
        ) : (
          <Stage stage={stage} frame={frame} pointing={pointing} ask={ask} decided={decided} />
        )}
        {!props.after && stage?.url && (
          <div className="stage-bar">
            <button
              type="button"
              className={pointing ? 'point on' : 'point'}
              onClick={() => setPointing((p) => !p)}
            >
              {pointing ? 'Click something on the page' : 'Point at something'}
            </button>
            {pointed && (
              <span className="pointed">
                Pointing at <q>{pointed.text || pointed.selector}</q>
                <button type="button" className="link" onClick={() => setPointed(null)}>
                  Clear
                </button>
              </span>
            )}
            {stage.item.kind === 'site' && stage.item.caption && (
              <span className="caption">{stage.item.caption}</span>
            )}
          </div>
        )}
      </section>

      <aside className="side">
        <PresenceRings
          presence={props.after ? 'thinking' : presence}
          level={level}
          hearing={hearing}
        />
        <p className="presence-label" aria-live="polite">
          {presenceLabel}
        </p>
        {presence === 'speaking' && !props.after && (
          <button type="button" className="link interrupt" onClick={() => void api.stopSpeaking()}>
            Interrupt (Esc)
          </button>
        )}

        <Transcript lines={lines} />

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
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={pointed ? 'Say what to change here' : 'Or type instead'}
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
  stage: { item: StageItem; url?: string } | null;
  frame: React.RefObject<HTMLIFrameElement | null>;
  pointing: boolean;
  ask: Ask | null;
  decided: string;
}) {
  const { stage, ask, decided } = props;
  const item = stage?.item;
  return (
    <div className="stage-body">
      {stage?.url && (
        <iframe
          ref={props.frame}
          title="Your site"
          src={stage.url}
          // Scripts run (for live reload and pointing), but the page can't navigate the app,
          // open popups, or reach anything beyond its own loopback origin.
          sandbox="allow-scripts allow-same-origin allow-forms"
          className={props.pointing ? 'site pointing' : 'site'}
        />
      )}
      {!stage?.url && item && <Board item={item} />}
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

function AfterView({ build }: { build: { status: string; lines: string[] } }) {
  return (
    <div className="board after">
      <h2>
        {build.status === 'done'
          ? 'Ready for your next meeting'
          : 'Building until your next meeting'}
      </h2>
      <p className="after-note">
        Keep the app open; work happens on this Mac. You can close it once this says it's ready.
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

function Transcript({ lines }: { lines: Line[] }) {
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
          {l.target && <span className="line-target"> pointing at {l.target}</span>}
        </p>
      ))}
      <div ref={end} />
    </div>
  );
}

function PresenceRings({
  presence,
  level,
  hearing,
}: {
  presence: Presence;
  level: number;
  hearing: boolean;
}) {
  const scale = hearing ? 1 + Math.min(level * 9, 0.35) : 1;
  return (
    <div className={`presence ${presence}${hearing ? ' hearing' : ''}`} aria-hidden="true">
      <span className="ring r3" />
      <span className="ring r2" />
      <span className="ring r1" style={{ transform: `scale(${scale})` }} />
      <span className="core" />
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
