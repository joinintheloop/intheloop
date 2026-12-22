/**
 * Settings (the owner's call: one place, like System Settings): a full-window view over Home with
 * a sidebar of panes, About me, Claude account, Connected tools, Audio and voice, Your phone
 * (Phone.tsx) and About In the Loop. Opened from Home's Settings row or Settings… ⌘, in the menu
 * bar; Esc or × closes it in any state (Codex 18), focus stays inside while it's up
 * (`useDialog`), and the window behind is inert.
 * A view inside the window rather than a second native window: one web view, nothing to keep in
 * sync, and it reads as the app's own settings the way FaceTime's and Zoom's do.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HOST_MODELS, type HostModelId, isHostModel } from '../../../core/host-model';
import { brainStateLine } from '../../shared/brain-app';
import type {
  AudioStatus,
  BrainAppView,
  BrainChange,
  BrainMemory,
  BrainView,
  InLoopApi,
  SharingAccount,
  VoiceSettings,
} from '../../shared/ipc';
import { type LoginItemState, loginItemChecked, loginItemNote } from '../../shared/login-item';
import { RELEASES_URL } from '../../shared/releases';
import { DeviceChip, SpeakerChip, useAudioDevices, useVoicePreview } from './AudioControls';
import { deviceMenu, fallbackNotice } from './audio-state';
import { setBeta, useBeta } from './beta';
import { Wordmark } from './brand';
import { ErrorNote, messageOf } from './ErrorNote';
import { PaneGlyph } from './glyphs';
import { ABOUT_ME_HINT, ABOUT_ME_MAX, aboutMeBody, aboutMeFile } from './home-logic';
import { CheckIcon, CloseIcon, FolderIcon } from './icons';
import { LoadError, Pending, Skeleton, useLoad } from './Loading';
import { MoreHosts, useHostsView } from './MoreHosts';
import { media, useUiEvents } from './media';
import { AccountPanel, AppearanceDisclosure, VOICE_PRIVACY, VoiceChoices } from './Onboarding';
import { OuterOffer } from './OuterLoop';
import { ReadLogList } from './PastWork';
import { PhonePane, Switch } from './Phone';
import { AudioLine, Bars } from './PreJoin';
import { SaysList } from './SaysList';
import { useDialog } from './Sheet';
import { useTipsSwitch } from './Tips';

const api = (): InLoopApi => window.inloop;

/** claude.ai's own page for adding and signing in to connectors (S7). */
const CONNECTORS_URL = 'https://claude.ai/settings/connectors';
const openConnectors = () => window.open(CONNECTORS_URL, '_blank', 'noopener');

// ── Claude account ───────────────────────────────────────────────────────────────────────────

/** Claude account, as a pane: leaving never depends on being connected (Codex 18). */
function AccountSettings() {
  return (
    <>
      <AccountPanel onDone={() => undefined} inSettings />
      <HostChoice />
    </>
  );
}

/**
 * Which Claude hosts meetings (ADR-076): Haiku, fast and the default, or Sonnet, slower and
 * sharper. Read when a meeting starts, so a change applies from the next one. Under it, collapsed,
 * More hosts (ADR-101): another model on the person's own key; choosing Haiku or Sonnet again is
 * going back to Claude.
 */
function HostChoice() {
  const [voice, setVoice] = useState<VoiceSettings | null>(null);
  const [hosts, setHosts, reloadHosts] = useHostsView();
  const reload = useCallback(() => {
    void api()
      .getVoice()
      .then((v) => setVoice(v));
  }, []);
  useEffect(() => {
    let alive = true;
    void api()
      .getVoice()
      .then((v) => alive && setVoice(v));
    return () => {
      alive = false;
    };
  }, []);
  const choose = async (host: HostModelId) => {
    const wasOther = Boolean(voice?.otherHost);
    setVoice(await api().setVoice({ host }));
    // More hosts shows who hosts too.
    if (wasOther) reloadHosts();
  };
  const other = voice?.otherHost;
  const custom = voice && !other && !isHostModel(voice.host) ? voice.host : '';
  return (
    <section className="set-section host-choice" aria-labelledby="set-host">
      <h3 id="set-host">Who hosts your meetings</h3>
      <fieldset className="segmented set-choice" aria-labelledby="set-host">
        {HOST_MODELS.map((m) => (
          <button
            key={m.id}
            type="button"
            aria-pressed={!other && voice?.host === m.id}
            disabled={!voice}
            onClick={() => void choose(m.id)}
          >
            {m.name}
          </button>
        ))}
      </fieldset>
      {other ? (
        <p className="set-note host-other-note" role="status">
          <strong>{other.name}</strong> hosts your meetings ({other.model}), on your own key. Choose
          Haiku or Sonnet to go back to Claude.
        </p>
      ) : (
        <p className="set-note">{HOST_HELP}</p>
      )}
      {custom && (
        <p className="set-note warn" role="status">
          Your config.json names another model, {custom}. Choosing one here replaces it.
        </p>
      )}
      <MoreHosts view={hosts} setView={setHosts} onChange={reload} />
    </section>
  );
}

/** The setting's help, from the measured numbers (docs/brain/research/2026-11-01-host-model.md). */
const HOST_HELP = `${HOST_MODELS.map((m) => `${m.name}: ${m.blurb[0]?.toLowerCase()}${m.blurb.slice(1)}`).join(' ')} From your next meeting.`;

// ── Connected tools ──────────────────────────────────────────────────────────────────────────

/** "3 minutes ago", from an ISO time; nothing when there isn't one. */
function ago(iso: string | undefined): string {
  const t = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(t)) return '';
  const m = Math.max(0, Math.round((Date.now() - t) / 60_000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} hour${h === 1 ? '' : 's'} ago` : `${Math.round(h / 24)} days ago`;
}

/**
 * Brain, the person's notes app (ADR-108). Moodboards sync through files on this Mac: notes added
 * from Brain land on a moodboard with a "from Brain" tag, and Brain copies pins into its notes. The
 * one switch here lets the builder search Brain, read-only; copying is Brain's own switch.
 */
function BrainSection() {
  const [view, setView] = useState<BrainAppView | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    void api()
      .brainApp?.()
      .then(
        (v) => alive && setView(v),
        () => undefined,
      );
    return () => {
      alive = false;
    };
  }, []);
  if (!api().brainApp || !view) return null;
  const found = view.state !== 'not-found';
  const change = async (search: boolean) => {
    setError('');
    setView({ ...view, search });
    try {
      const next = await api().setBrainApp?.({ search });
      if (next) setView(next);
    } catch (e) {
      setView(view);
      setError(messageOf(e));
    }
  };
  return (
    <section className="set-section brain-app" aria-labelledby="set-brain-app">
      <h3 id="set-brain-app">Brain</h3>
      <p className="tools-state">
        <i
          className={`dot${view.state === 'connected' ? ' busy' : found ? ' ready' : ''}`}
          aria-hidden="true"
        />
        {brainStateLine(view)}
      </p>
      {found ? (
        <>
          <p className="set-note">
            Your Brain and In the Loop share moodboards. Notes you add from Brain show up with a
            small “from Brain” tag, and every pin is copied into Brain as a note
            {view.lastMirror ? ` (last ${ago(view.lastMirror)})` : ''}. Notes Brain keeps from
            Claude never come here.
          </p>
          {view.vault && (
            <p className="set-note">
              Your notes are in <b>{view.vault}</b>. In the Loop doesn’t open them itself.
            </p>
          )}
          <div className="connect-row brain-search">
            <div>
              <h3 id="set-brain-search">Claude can look things up in Brain</h3>
              <p className="set-note">
                {view.canSearch
                  ? 'While it builds, Claude may search your notes and read the ones it needs, as your own Claude can. It can’t change them.'
                  : 'Brain’s helper needs to be running on this Mac first.'}
              </p>
            </div>
            <Switch
              checked={view.search && view.canSearch}
              disabled={!view.canSearch}
              label="Claude can look things up in Brain"
              onChange={(v) => void change(v)}
            />
          </div>
        </>
      ) : (
        <p className="set-note">
          Brain keeps your notes and saves in one folder of plain files. With it on this Mac, your
          notes and your moodboards go both ways.
        </p>
      )}
      <ErrorNote error={error} />
    </section>
  );
}

/**
 * The connectors the person has in Claude (ADR-022). In the Loop adds none of its own: what's
 * connected in Claude is what it can use, through their Claude Code.
 */
function ConnectedTools() {
  // Asking Claude Code starts a session and waits for claude.ai's connectors to settle (up to
  // 15s in core), so it gets longer than most waits. Try again asks for a fresh answer.
  const tools = useLoad((attempt) => api().connectors(attempt > 0), 'tools', {
    timeoutMs: 30_000,
    timeoutMessage:
      "Claude Code didn't answer in 30 seconds. Check it's installed and signed in, then try again.",
  });
  return (
    <div className="tools-sheet">
      <BrainSection />
      <p className="sheet-lede">
        In the Loop uses the tools you've connected in Claude, through your Claude Code. Right now
        that's copying documents, sheets and decks to Google.{' '}
        <button type="button" className="link" onClick={openConnectors}>
          Add or remove tools at claude.ai
        </button>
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
                  {c.status === 'connected' ? (
                    <span className="tools-state">
                      <i className="dot busy" aria-hidden="true" />
                      Connected
                    </span>
                  ) : c.status === 'needs-auth' ? (
                    <span className="tools-state">
                      <i className="dot ready" aria-hidden="true" />
                      <button
                        type="button"
                        className="link"
                        aria-label={`Sign in to ${c.label} at claude.ai`}
                        onClick={openConnectors}
                      >
                        Sign in at claude.ai
                      </button>
                    </span>
                  ) : (
                    <span className="tools-state">
                      <i className="dot" aria-hidden="true" />
                      {c.status}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="sheet-lede">
              No tools found. Connect some at claude.ai, and check Claude Code is signed in to the
              same Claude account.
            </p>
          ))}
      </div>
      <div className="pane-actions">
        {tools.status === 'loading' && <Pending label="Asking Claude Code" />}
        {tools.status === 'ready' && (
          <button type="button" className="quiet" onClick={tools.retry}>
            Check again
          </button>
        )}
      </div>
    </div>
  );
}

// ── About me ─────────────────────────────────────────────────────────────────────────────────

/**
 * Words typed in About me and not saved, kept when the sheet closes by accident (Esc, ×, a click
 * outside) and put back when it opens again (Codex 11). Lives as long as the window does; a
 * recovery reload has its own keeper (drafts.ts).
 */
let aboutDraft: string | null = null;

type AboutLoad =
  | { status: 'loading' }
  | { status: 'error'; error: string }
  | { status: 'ready'; saved: string };

/**
 * About me: what Claude knows about you in every project (ADR-017, ADR-032). Your own words at
 * the top; under them what Claude learned (how you like to work, and what not to do), each with
 * Edit and Forget; and which projects can see each other's names and goals. All of it is plain
 * files in ~/InTheLoop/brain.
 */
function AboutMe() {
  const [load, setLoad] = useState<AboutLoad>({ status: 'loading' });
  const [text, setText] = useState('');
  const [restored, setRestored] = useState(false);
  /** The text of the last save that finished, so "Saved" is only said when it's still true. */
  const [justSaved, setJustSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [brain, setBrain] = useState<BrainView | null | 'error'>(null);

  const read = useCallback(() => {
    setLoad({ status: 'loading' });
    void api()
      .getAboutMe()
      .then(
        (file) => {
          const saved = aboutMeBody(file);
          setLoad({ status: 'ready', saved });
          const draft = aboutDraft;
          setRestored(draft !== null && draft !== saved);
          setText(draft !== null && draft !== saved ? draft : saved);
        },
        // A failed read is not an empty profile: nothing can be saved over it (Codex 10).
        (e: unknown) => setLoad({ status: 'error', error: messageOf(e) }),
      );
  }, []);
  const readBrain = useCallback(() => {
    setBrain(null);
    const view = api().brainView;
    if (!view) return;
    void view().then(setBrain, () => setBrain('error'));
  }, []);
  useEffect(() => {
    read();
    readBrain();
  }, [read, readBrain]);

  const saved = load.status === 'ready' ? load.saved : null;
  const dirty = saved !== null && text !== saved;
  // Keep what's unsaved when the sheet closes; forget the draft once it's saved or discarded.
  const latest = useRef({ text, dirty });
  latest.current = { text, dirty };
  useEffect(
    () => () => {
      aboutDraft = latest.current.dirty ? latest.current.text : null;
    },
    [],
  );

  const save = async () => {
    if (!dirty || saving) return;
    const sent = text;
    setSaving(true);
    setError('');
    try {
      await api().setAboutMe(aboutMeFile(sent));
      setLoad({ status: 'ready', saved: sent });
      setJustSaved(sent);
      setRestored(false);
      aboutDraft = null;
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setSaving(false);
    }
  };
  const discard = () => {
    if (saved === null) return;
    setText(saved);
    setRestored(false);
    aboutDraft = null;
  };
  const change = async (c: BrainChange): Promise<boolean> => {
    const send = api().changeBrain;
    if (!send) return false;
    try {
      setBrain(await send(c));
      setError('');
      return true;
    } catch (e) {
      setError(messageOf(e));
      return false;
    }
  };
  // "Saved" only while the box still holds exactly what was saved (Codex 11).
  const showSaved = !dirty && justSaved !== null && justSaved === text;

  return (
    <div className="about-me">
      <p className="sheet-lede">
        Claude reads this before every meeting and every build, in all your projects. It stays on
        this Mac.
      </p>
      {/* Empty About me (ADR-069): one quiet line, gone once used or dismissed. */}
      {saved === '' && !text.trim() && (
        <OuterOffer which="interview" link="Let Claude interview you, about 5 minutes">
          Not sure what to write?
        </OuterOffer>
      )}
      {load.status === 'error' ? (
        <LoadError
          message="Couldn't open About me. Try again."
          className="about-me-failed"
          onRetry={read}
        />
      ) : (
        <textarea
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setJustSaved(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 's' && e.metaKey) {
              e.preventDefault();
              void save();
            }
          }}
          rows={6}
          maxLength={ABOUT_ME_MAX}
          aria-label="About me"
          placeholder={ABOUT_ME_HINT}
          disabled={load.status !== 'ready'}
        />
      )}
      {restored && dirty && (
        <p className="about-me-restored" role="status">
          Your unsaved changes from before are back.{' '}
          <button type="button" className="link" onClick={discard}>
            Discard them
          </button>
        </p>
      )}
      <ErrorNote error={error} fallback="Couldn't save. Try again." />
      <div className="pane-actions">
        {/* No disabled primary sitting there: Save appears when there's something to save. */}
        {showSaved && (
          <span className="sheet-saved" role="status">
            <CheckIcon size={14} /> Saved
          </span>
        )}
        {dirty && !restored && (
          <button type="button" className="quiet" onClick={discard}>
            Discard changes
          </button>
        )}
        {dirty && (
          <button
            type="button"
            className="join"
            aria-busy={saving || undefined}
            onClick={() => void save()}
          >
            Save
          </button>
        )}
      </div>
      {brain === 'error' ? (
        <section className="brain-section" aria-label="Claude will remember">
          <h3>Claude will remember</h3>
          <LoadError
            message="Couldn't load what Claude remembers. Try again."
            onRetry={readBrain}
          />
        </section>
      ) : (
        brain && (
          <>
            <Remembered brain={brain} change={change} />
            {brain.loops.length > 1 && <SharedProjects brain={brain} change={change} />}
          </>
        )
      )}
    </div>
  );
}

type Change = (c: BrainChange) => Promise<boolean>;

/** "Claude will remember": the two kinds of memory, each line editable and forgettable. */
function Remembered({ brain, change }: { brain: BrainView; change: Change }) {
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  // Forgotten while the sheet is open, so each can be put back.
  const [forgotten, setForgotten] = useState<BrainMemory[]>([]);
  const titles = new Map(brain.loops.map((l) => [l.name, l.title]));
  const from = (m: BrainMemory) =>
    m.from === 'you' ? 'added by you' : m.from ? `from ${titles.get(m.from) ?? m.from}` : '';
  const empty = brain.memories.length === 0 && forgotten.length === 0;
  const save = () => {
    if (!editing?.text.trim()) return;
    void change({ op: 'edit', id: editing.id, text: editing.text }).then((ok) => {
      if (ok) setEditing(null);
    });
  };
  const group = (kind: BrainMemory['kind'], heading: string) => {
    const items = brain.memories.filter((m) => m.kind === kind);
    const gone = forgotten.filter((m) => m.kind === kind);
    return (
      <div className="mem-group">
        <h4>{heading}</h4>
        {items.length === 0 && gone.length === 0 && <p className="mem-none">Nothing yet</p>}
        <ul className="mem-list">
          {items.map((m) =>
            editing?.id === m.id ? (
              <li key={m.id} className="mem-row editing">
                <input
                  value={editing.text}
                  maxLength={300}
                  aria-label="Edit what Claude remembers"
                  // biome-ignore lint/a11y/noAutofocus: the person just pressed Edit on this line
                  autoFocus
                  onChange={(e) => setEditing({ id: m.id, text: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') save();
                    if (e.key === 'Escape') {
                      // Cancel the edit, not the whole sheet.
                      e.stopPropagation();
                      setEditing(null);
                    }
                  }}
                />
                <span className="mem-actions">
                  <button type="button" className="quiet small" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="join small"
                    disabled={!editing.text.trim()}
                    onClick={save}
                  >
                    Save
                  </button>
                </span>
              </li>
            ) : (
              <li key={m.id} className="mem-row">
                <span className="mem-text">{m.text}</span>
                <span className="mem-from">{from(m)}</span>
                {/* Row actions show on hover or focus, as in Things or Linear (S4). */}
                <span className="mem-actions hover">
                  <button
                    type="button"
                    className="link"
                    aria-label={`Edit “${m.text}”`}
                    onClick={() => setEditing({ id: m.id, text: m.text })}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="link"
                    aria-label={`Forget “${m.text}”`}
                    onClick={() =>
                      void change({ op: 'forget', id: m.id }).then((ok) => {
                        // Its place in the list, so Undo puts it back there (order decides
                        // which of two preferences wins).
                        if (ok) setForgotten((f) => [...f, { ...m, position: items.indexOf(m) }]);
                      })
                    }
                  >
                    Forget
                  </button>
                </span>
              </li>
            ),
          )}
          {gone.map((m) => (
            <li key={m.id} className="mem-row gone undo">
              <span className="mem-text">Forgotten: “{m.text}”</span>
              <span className="mem-actions">
                <button
                  type="button"
                  className="link"
                  onClick={() =>
                    void change({ op: 'restore', memory: m }).then((ok) => {
                      if (ok) setForgotten((f) => f.filter((x) => x.id !== m.id));
                    })
                  }
                >
                  Undo
                </button>
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  };
  return (
    <section className="brain-section" aria-label="Claude will remember">
      <h3>Claude will remember</h3>
      {empty ? (
        <p className="mem-none">
          Nothing yet. Tell Claude in a meeting how you like to work, or say “don’t do that again”,
          and it shows up here.
        </p>
      ) : (
        <>
          {group('do', 'How you like to work')}
          {group('dont', 'Don’t do this')}
        </>
      )}
    </section>
  );
}

/** Which projects can see each other's names and goals, with a way to keep one out. */
function SharedProjects({ brain, change }: { brain: BrainView; change: Change }) {
  return (
    <section className="brain-section" aria-label="Your loops">
      <h3>Your loops</h3>
      <p className="mem-none">
        Each loop’s name and goal are shared with your other loops, so Claude can connect them.
      </p>
      <ul className="mem-list">
        {brain.loops.map((l) => (
          <li key={l.name} className={`mem-row${l.leftOut ? ' gone' : ''}`}>
            <span className="mem-text">{l.title}</span>
            <span className="mem-from">
              {l.leftOut ? 'Kept out of your other loops' : l.goal || 'No goal yet'}
            </span>
            <span className={`mem-actions${l.leftOut ? '' : ' hover'}`}>
              <button
                type="button"
                className="link"
                aria-label={`${l.leftOut ? 'Include' : 'Leave out'} ${l.title}`}
                onClick={() => void change({ op: 'leave-out', name: l.name, leftOut: !l.leftOut })}
              >
                {l.leftOut ? 'Include' : 'Leave out'}
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── Audio and voice ──────────────────────────────────────────────────────────────────────────

/**
 * Audio and voice (Codex 19): the settings its name promises, in one sheet. Your microphone (the
 * same picker and level as pre-join), whether you talk or type in meetings and how the app
 * listens, the speaker and a test, whether Claude speaks, and which voice it speaks in. Pre-join
 * reads the same choices, so whatever is set here is what the next meeting starts with.
 */
function AudioSettings() {
  const [voice, setVoice] = useState<VoiceSettings | null>(null);
  const [status, setStatus] = useState<AudioStatus | null>(null);
  // The pre-join's device chips and hooks (AudioControls.tsx): kept current when devices change,
  // a pick the shell couldn't make reverts and says so, and Test plays Claude's own voice.
  const audio = useAudioDevices();
  const { devices } = audio;
  const voicePreview = useVoicePreview();
  const [level, setLevel] = useState(0);
  const [speech, setSpeech] = useState<{ state: string; fallback: boolean } | null>(null);
  useUiEvents((e) => {
    if (e.type === 'mic') setLevel(e.level);
    if (e.type === 'audio') setStatus(e);
  });
  useEffect(() => {
    let alive = true;
    void api()
      .getVoice()
      .then((v) => alive && setVoice(v));
    return () => {
      alive = false;
    };
  }, []);
  const talk = voice ? voice.talk !== false : false;
  // While the sheet is up and the mic is in use, it runs for the level only (nothing is sent),
  // as on pre-join; choosing to type stops it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: started once the choice has loaded, and on each change of it
  useEffect(() => {
    if (!voice) return;
    let alive = true;
    if (!talk) {
      setLevel(0);
      return;
    }
    void media.preview(true).then((s) => {
      if (!alive) return;
      setStatus(s);
      if (s.mic !== 'prompt') audio.refresh();
    });
    return () => {
      alive = false;
      void media.preview(false);
    };
  }, [talk, voice !== null]);
  // Dictation off means the Mac can't turn speech into text; check again on coming back.
  useEffect(() => {
    if (!media.checkSpeech) return;
    let alive = true;
    const check = () => void media.checkSpeech?.().then((s) => alive && setSpeech(s));
    check();
    window.addEventListener('focus', check);
    return () => {
      alive = false;
      window.removeEventListener('focus', check);
    };
  }, []);

  const set = async (v: Parameters<InLoopApi['setVoice']>[0]) => setVoice(await api().setVoice(v));
  const allowMic = async () => {
    const s = await (media.allowMic?.() ?? media.preview(true));
    setStatus(s);
    audio.refresh();
  };
  const micState = status?.mic;
  const micMenu = deviceMenu(devices, 'input', status?.input);
  const speakerMenu = deviceMenu(devices, 'output', status?.output);
  // What just went wrong or changed with a device, most pressing first (as on pre-join).
  const notice =
    audio.failed ||
    (voicePreview.state === 'failed' ? "Couldn't play the test. Try another speaker." : '') ||
    fallbackNotice(micMenu) ||
    (media.outputSelectable ? fallbackNotice(speakerMenu) : '');

  return (
    <div className="audio-settings">
      <section className="set-section" aria-labelledby="set-mic">
        <h3 id="set-mic">Your microphone</h3>
        <fieldset className="segmented set-choice" aria-label="In meetings, you">
          <button type="button" aria-pressed={talk} onClick={() => void set({ talk: true })}>
            Talk
          </button>
          <button type="button" aria-pressed={!talk} onClick={() => void set({ talk: false })}>
            Type
          </button>
        </fieldset>
        {talk ? (
          <>
            {micState === 'prompt' ? (
              <div className="set-row">
                <p className="set-note">
                  macOS asks once for the microphone, then once for speech recognition.
                </p>
                <button type="button" className="join small" onClick={() => void allowMic()}>
                  Allow microphone
                </button>
              </div>
            ) : (
              <div className="set-row">
                {/* The pre-join's device chip, so both say the same about the mic in use. */}
                <DeviceChip
                  kind="input"
                  menu={micMenu}
                  disabled={!devices?.inputs.length}
                  onSelect={(id, name) => void audio.select('input', id, name)}
                />
                {micState === 'on' && <Bars level={level} />}
              </div>
            )}
            {micState !== 'prompt' && <AudioLine status={status} muted={false} />}
            {notice && (
              <p className="set-note warn" role="status">
                {notice}
              </p>
            )}
            {speech?.state === 'dictation-off' && (
              <p className="set-note warn" role="status">
                {speech.fallback
                  ? 'Dictation is off, so a slower fallback turns your speech into text.'
                  : 'Dictation is off, so the Mac can’t turn your speech into text yet.'}{' '}
                <button
                  type="button"
                  className="link"
                  onClick={() => void media.openSettings('dictation')}
                >
                  Open Keyboard settings
                </button>
              </p>
            )}
            {speech?.state === 'unavailable' && (
              <p className="set-note warn" role="status">
                Speech recognition isn’t available on this Mac right now, so type in meetings.
              </p>
            )}
            {voice && (
              <div className="set-row">
                <span className="set-label" id="set-listen">
                  Claude hears you
                </span>
                <fieldset className="segmented set-choice" aria-labelledby="set-listen">
                  <button
                    type="button"
                    aria-pressed={voice.listening === 'always'}
                    onClick={() => void set({ listening: 'always' })}
                  >
                    Whenever you talk
                  </button>
                  <button
                    type="button"
                    aria-pressed={voice.listening === 'push-to-talk'}
                    onClick={() => void set({ listening: 'push-to-talk' })}
                  >
                    While you hold Space
                  </button>
                </fieldset>
              </div>
            )}
          </>
        ) : (
          <p className="set-note">
            You join without the mic and type in the chat. Nothing is captured, and macOS never
            asks.
          </p>
        )}
      </section>

      <section className="set-section" aria-labelledby="set-claude">
        <h3 id="set-claude">Claude’s voice</h3>
        <fieldset className="segmented set-choice" aria-label="In meetings, Claude">
          <button
            type="button"
            aria-pressed={voice?.speak !== false}
            onClick={() => void set({ speak: true })}
          >
            Speaks
          </button>
          <button
            type="button"
            aria-pressed={voice?.speak === false}
            onClick={() => void set({ speak: false })}
          >
            Writes
          </button>
        </fieldset>
        {voice?.speak !== false && (
          <>
            <div className="set-row device-chips">
              <SpeakerChip
                menu={speakerMenu}
                selectable={Boolean(media.outputSelectable)}
                testing={voicePreview.state === 'playing'}
                onSelect={(id, name) => void audio.select('output', id, name)}
                onTest={() => void voicePreview.play(voice?.claude ?? 'mac')}
                onStop={voicePreview.stop}
              />
            </div>
            {notice && !talk && (
              <p className="set-note warn" role="status">
                {notice}
              </p>
            )}
            <VoiceChoices compact />
            <p className="set-note">{VOICE_PRIVACY}</p>
            <SaysList />
          </>
        )}
        {voice?.speak === false && (
          <p className="set-note">Claude’s replies show as text in the chat.</p>
        )}
      </section>

      <CallSoundsSwitch />

      <section className="set-section">
        <AppearanceDisclosure />
      </section>
    </div>
  );
}

/**
 * The call's sounds (ADR-075): joining, leaving, a card landing, a decision made. The Mac app
 * plays them through the meeting's own audio, so they're echo cancelled like Claude's voice;
 * the Electron app has no such path, so it shows nothing.
 */
function CallSoundsSwitch() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    if (!media.sounds) return;
    let alive = true;
    void media.sounds().then((v) => alive && setOn(v));
    return () => {
      alive = false;
    };
  }, []);
  if (!media.setSounds || on === null) return null;
  const change = async (v: boolean) => {
    setOn(v);
    setOn((await media.setSounds?.(v)) ?? v);
  };
  return (
    <section className="set-section" aria-labelledby="set-sounds">
      <div className="connect-row">
        <div>
          <h3 id="set-sounds">Call sounds</h3>
          <p className="set-note">
            A soft sound as you join and leave, when a decision comes up, and when it’s made.
          </p>
        </div>
        <Switch checked={on} label="Call sounds" onChange={(v) => void change(v)} />
      </div>
    </section>
  );
}

// ── The settings view ────────────────────────────────────────────────────────────────────────

export type SettingsPane =
  | 'about-me'
  | 'account'
  | 'tools'
  | 'audio'
  | 'phone'
  | 'pastwork'
  | 'beta'
  | 'about';

/**
 * The panes, in the sidebar's groups (as Linear's and System Settings' are grouped): you, Claude,
 * and the devices In the Loop uses. About In the Loop sits on its own at the foot.
 */
const PANES: { id: SettingsPane; label: string; hint: string; group: string }[] = [
  {
    id: 'about-me',
    label: 'About me',
    hint: 'In your words, and what Claude has learned',
    group: 'You',
  },
  {
    id: 'pastwork',
    label: 'Past work',
    hint: 'What you’ve already done with Claude, as loops',
    group: 'You',
  },
  {
    id: 'account',
    label: 'Account',
    hint: 'How In the Loop reaches Claude, and who hosts your meetings',
    group: 'Claude',
  },
  {
    id: 'tools',
    label: 'Connected tools',
    hint: 'Brain, and what Claude can use from your Claude account',
    group: 'Claude',
  },
  {
    id: 'audio',
    label: 'Audio and voice',
    hint: 'Your microphone, the speaker and Claude’s voice',
    group: 'Devices',
  },
  {
    id: 'phone',
    label: 'Your phone',
    hint: 'In the Loop on your iPhone, as a remote for this Mac',
    group: 'Devices',
  },
  {
    id: 'beta',
    label: 'Beta',
    hint: 'Features still being tried out, off until you turn them on',
    group: 'Early access',
  },
  {
    id: 'about',
    label: 'About In the Loop',
    hint: 'What it is, and where your things live',
    group: '',
  },
];

/** The last pane looked at, so ⌘, opens where they left off (as System Settings does). */
let lastPane: SettingsPane = 'about-me';

export function SettingsWindow({
  pane: initial,
  paneAt,
  onClose,
  onPastWork,
  onSample,
}: {
  pane?: SettingsPane;
  /** When `pane` was asked for: asking again for the same pane goes back to it. */
  paneAt?: number;
  onClose: () => void;
  /** Opens the past-work flow full-window (ADR-064). */
  onPastWork?: () => void;
  /** Plays the sample meeting again (ADR-147). */
  onSample?: (() => void) | undefined;
}) {
  const [pane, setPaneState] = useState<SettingsPane>(initial ?? lastPane);
  const setPane = (p: SettingsPane) => {
    lastPane = p;
    setPaneState(p);
  };
  // Asked for a pane while open (the iPhone guide's Show the code): go there, without remounting,
  // so a pane that's already open keeps what it's doing.
  useEffect(() => {
    if (!initial || paneAt === undefined) return;
    lastPane = initial;
    setPaneState(initial);
  }, [initial, paneAt]);
  const box = useRef<HTMLDivElement>(null);
  const onKeyDown = useDialog(box, onClose);
  const titleId = useId();
  const hasAccount = Boolean(api().account);
  const hasPhone = Boolean(api().phone);
  const hasPast = Boolean(api().pastWork && onPastWork);
  const hasBeta = Boolean(api().beta && api().setBeta);
  const panes = PANES.filter(
    (p) =>
      (p.id !== 'account' || hasAccount) &&
      (p.id !== 'phone' || hasPhone) &&
      (p.id !== 'pastwork' || hasPast) &&
      (p.id !== 'beta' || hasBeta),
  );
  const current = panes.find((p) => p.id === pane) ?? panes[0]!;
  // ↑ and ↓ move through the panes from the list, like a Mac sidebar.
  const onListKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const i = panes.findIndex((p) => p.id === current.id);
    const to = Math.max(0, Math.min(panes.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
    const next = panes[to]!;
    setPane(next.id);
    box.current?.querySelector<HTMLElement>(`[data-pane="${next.id}"]`)?.focus();
  };

  return createPortal(
    <div
      ref={box}
      className="settings"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <nav className="settings-side" aria-label="Settings panes">
        <p className="settings-brand" id={titleId} data-drag-region>
          Settings
        </p>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: ↑ and ↓ move between the panes */}
        <ul className="settings-list" onKeyDown={onListKey}>
          {panes.map((p, i) => {
            const head = p.group && p.group !== panes[i - 1]?.group ? p.group : '';
            return (
              <li
                key={p.id}
                className={p.id === 'about' ? 'settings-last' : head ? 'settings-group' : undefined}
              >
                {head && (
                  <span className="settings-group-name" aria-hidden="true">
                    {head}
                  </span>
                )}
                <button
                  type="button"
                  className="settings-item"
                  data-pane={p.id}
                  aria-current={p.id === current.id ? 'page' : undefined}
                  onClick={() => setPane(p.id)}
                >
                  <span className="settings-icon" aria-hidden="true">
                    <PaneGlyph id={p.id} />
                  </span>
                  {p.label}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
      <section className="settings-pane" aria-labelledby={`${titleId}-pane`}>
        <header className="settings-head" data-drag-region>
          <div className="settings-title" key={current.id}>
            <span className="settings-icon big" aria-hidden="true">
              <PaneGlyph id={current.id} size={22} />
            </span>
            <div>
              <h2 id={`${titleId}-pane`}>{current.label}</h2>
              {current.hint && <p className="settings-hint">{current.hint}</p>}
            </div>
          </div>
          <button
            type="button"
            className="sheet-close icon-only"
            aria-label="Close settings"
            data-tip="Close"
            data-tip-key="Esc"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="settings-body" key={current.id}>
          <div className="settings-card">
            {current.id === 'about-me' && <AboutMe />}
            {current.id === 'account' && <AccountSettings />}
            {current.id === 'tools' && <ConnectedTools />}
            {current.id === 'audio' && <AudioSettings />}
            {current.id === 'phone' && <PhonePane />}
            {current.id === 'pastwork' && onPastWork && <PastWorkPane onFind={onPastWork} />}
            {current.id === 'beta' && <BetaPane />}
            {current.id === 'about' && <AboutApp onSample={onSample} />}
          </div>
        </div>
      </section>
    </div>,
    document.body,
  );
}

/**
 * Past work (ADR-064): finding it again, and the log of every file it has read. The flow itself
 * runs full-window, as in the first run.
 */
function PastWorkPane({ onFind }: { onFind: () => void }) {
  const log = useLoad(() => api().pastWork!.log(), 'log');
  return (
    <div className="pw-pane">
      <p className="sheet-lede">
        Look at the folders you’ve worked in with Claude Code, and keep going with any of them as
        loops. You pick the folders first; nothing in them is read before that, and nothing is made
        until you click Add.
      </p>
      <div className="pw-pane-find">
        <button type="button" className="primary" onClick={onFind}>
          <FolderIcon size={16} /> Find past work
        </button>
      </div>
      <section className="set-section">
        <h3 className="set-label">What was read</h3>
        {log.status === 'loading' && <Skeleton rows={3} label="Reading the log" />}
        {log.status === 'error' && <LoadError message={log.error} onRetry={log.retry} />}
        {log.status === 'ready' &&
          (log.data.length ? (
            <ReadLogList entries={log.data.slice(0, 60)} />
          ) : (
            <p className="set-note">Nothing yet. Every file read is listed here, by name.</p>
          ))}
      </section>
    </div>
  );
}

/**
 * Beta (ADR-091): features that are off until the person turns them on. Shared loops first: "Let's
 * have shared loops be a beta feature. Toggle on in settings." With it on, the GitHub account it
 * uses is shown here too, with Sign out.
 */
function BetaPane() {
  const { sharedLoops } = useBeta();
  const [account, setAccount] = useState<SharingAccount | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!sharedLoops || !api().sharing) {
      setAccount(null);
      return;
    }
    let alive = true;
    void api()
      .sharing!.account()
      .then(
        (a) => alive && setAccount(a),
        () => undefined,
      );
    return () => {
      alive = false;
    };
  }, [sharedLoops]);
  const change = async (on: boolean) => {
    setError('');
    try {
      await setBeta({ sharedLoops: on });
    } catch (e) {
      setError(messageOf(e));
    }
  };
  return (
    <div className="beta-pane">
      <p className="sheet-lede">
        New things, still being tried out. Each is off until you turn it on, and you can turn it off
        again any time.
      </p>
      <section className="set-section" aria-labelledby="set-shared">
        <div className="connect-row">
          <div>
            <h3 id="set-shared">
              Shared loops <span className="beta-pill">Beta</span>
            </h3>
            <p className="set-note">
              Work on a loop with someone else, each on your own Mac, through a private GitHub repo.
              Whoever meets does the work; the other Mac pulls it in.
            </p>
          </div>
          <Switch checked={sharedLoops} label="Shared loops" onChange={(v) => void change(v)} />
        </div>
        {sharedLoops && account && (
          <p className="set-note beta-account">
            {account.signedIn ? (
              <>
                GitHub: signed in as <b>@{account.login}</b>
                {account.via === 'gh' && ' (your GitHub CLI login)'}.{' '}
                <button
                  type="button"
                  className="link"
                  onClick={() =>
                    void api()
                      .sharing!.signOut()
                      .then(setAccount, (e: unknown) => setError(messageOf(e)))
                  }
                >
                  Sign out
                </button>
              </>
            ) : (
              'You sign in to GitHub when you share a loop or join one: Share… is on a loop’s page, Join is in New loop.'
            )}
          </p>
        )}
        {!sharedLoops && (
          <p className="set-note">
            Off: no sharing anywhere in the app. A loop that was already shared stays on this Mac as
            it is, and stops syncing until this is on again.
          </p>
        )}
        <ErrorNote error={error} fallback="Couldn’t change that. Try again." />
      </section>
    </div>
  );
}

/** About In the Loop: what it is and where things live, said once (H7). */
function AboutApp({ onSample }: { onSample?: (() => void) | undefined }) {
  // Which build this is (for a bug report), and whether developer tools are shown.
  const [about, setAbout] = useState<{ developer?: boolean; version?: string } | null>(null);
  useEffect(() => {
    void api()
      .app?.checks()
      .then(setAbout)
      .catch(() => undefined);
  }, []);
  return (
    <div className="about-app">
      <Wordmark height={34} className="about-wordmark" />
      <p className="sheet-lede">
        Work with Claude in short scheduled meetings. You talk it through; Claude builds in between,
        and shows you what changed next time.
      </p>
      <p className="sheet-lede">
        Claude builds on this Mac while In the Loop is open (closing the window is fine). You get a
        notification when your next meeting is ready. Your loops, and what Claude remembers, are
        plain files in the InTheLoop folder in your home folder.
      </p>
      {onSample && (
        <section className="set-section" aria-labelledby="sample-title">
          <div className="connect-row">
            <div>
              <h3 id="sample-title">Sample meeting</h3>
              <p className="set-note">
                A scripted two-minute meeting about a made-up swim school. It doesn’t use your plan
                or touch your loops.
              </p>
            </div>
            <button type="button" className="quiet" onClick={onSample}>
              Watch it
            </button>
          </div>
        </section>
      )}
      <TipsSwitch />
      <OpenAtLogin />
      <p className="set-note">
        {about?.version && <>Version {about.version}. </>}
        {/* The latest build's page on GitHub, in the browser (B10); an updater comes later. */}
        <a href={RELEASES_URL} target="_blank" rel="noreferrer">
          Check for a newer version
        </a>
      </p>
      {about?.developer && (
        <p className="set-note">
          For developers: the trace of every meeting and build is in Window › Trace (⌘⇧D).
        </p>
      )}
    </div>
  );
}

/**
 * Open at login (B9), off until turned on: builds carry on after the Mac restarts without
 * opening the app by hand. The native app only; macOS keeps the setting.
 */
function OpenAtLogin() {
  const app = api().app;
  const [state, setState] = useState<LoginItemState | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!app?.loginItem) return;
    const check = () =>
      void app
        .loginItem?.()
        .then(setState)
        .catch(() => undefined);
    check();
    // Back from System Settings, where it may have been allowed or removed.
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, [app]);
  if (!app?.loginItem || !app.setLoginItem || !state) return null;
  const set = (on: boolean) => {
    setError('');
    app
      .setLoginItem?.(on)
      .then(setState)
      .catch((err) => setError(messageOf(err)));
  };
  return (
    <section className="set-section" aria-labelledby="login-item-title">
      <div className="connect-row">
        <div>
          <h3 id="login-item-title">Open at login</h3>
          <p className="set-note">
            {loginItemNote(state)}{' '}
            {state.approval && app.openLoginItems && (
              <button type="button" className="link" onClick={() => void app.openLoginItems?.()}>
                Open Login Items
              </button>
            )}
          </p>
          {error && (
            <p className="set-note warn" role="alert">
              {error}
            </p>
          )}
        </div>
        <Switch checked={loginItemChecked(state)} label="Open at login" onChange={set} />
      </div>
    </section>
  );
}

/** The one switch for every tip (ADR-066, ADR-092); "No more tips" on a tip turns it off. */
function TipsSwitch() {
  const [on, setOn] = useTipsSwitch();
  return (
    <section className="set-section" aria-labelledby="tips-title">
      <div className="connect-row">
        <div>
          <h3 id="tips-title">Tips</h3>
          <p className="set-note">
            Claude points out a shortcut, a new feature or your iPhone when it’s useful, right where
            it is. Each one shows once.
          </p>
        </div>
        <Switch checked={on} label="Show tips" onChange={setOn} />
      </div>
    </section>
  );
}
