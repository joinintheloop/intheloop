/**
 * Settings › Who hosts › More hosts (ADR-101): another model hosts meetings, on the person's own
 * key. Claude stays the default and the top choice; this sits under it, collapsed, as one
 * disclosure (ui-principles 7: good defaults, settings in one place). Two connections, Gemini and
 * any OpenAI-compatible server, one open at a time. Each says plainly what leaves the Mac before
 * it can be turned on, and turning it on is the agreement (recorded in config.json; the key goes
 * to the Keychain through the service and never comes back, only its last four characters).
 */
import { useCallback, useEffect, useId, useState } from 'react';
import {
  GEMINI_KEY_URL,
  GEMINI_MODELS,
  type HostConnectionView,
  type HostsView,
  type HostTestResult,
  hostName,
  hostNotice,
  isLocalUrl,
  OPENAI_PRESETS,
  type OtherHostKind,
  presetFor,
} from '../../../core/hosts';
import type { HostsApi } from '../../shared/ipc';
import { messageOf } from './ErrorNote';
import { CheckIcon, ChevronIcon } from './icons';
import './hosts.css';

const api = (): HostsApi | undefined => window.inloop.hosts;

/** What More hosts shows, for Who hosts to load (and load again when a Claude is chosen). */
export function useHostsView(): [HostsView | null, (v: HostsView) => void, () => void] {
  const [view, setView] = useState<HostsView | null>(null);
  const reload = useCallback(() => {
    void api()
      ?.get()
      .then(setView)
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    let alive = true;
    void api()
      ?.get()
      .then((v) => alive && setView(v))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return [view, setView, reload];
}

export function MoreHosts({
  view,
  setView,
  onChange,
}: {
  view: HostsView | null;
  setView: (v: HostsView) => void;
  onChange: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  // An older shell without the methods: nothing to offer.
  if (!api()) return null;
  const inUse = view && view.use !== 'claude' ? view.use : undefined;
  const update = async (p: Promise<HostsView>) => {
    setError('');
    try {
      setView(await p);
      onChange();
    } catch (e) {
      setError(messageOf(e));
      throw e;
    }
  };
  return (
    <div className="ob-disclosure more-hosts">
      <button
        type="button"
        className="ob-disclose"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span>
          More hosts
          {!open && (
            <span className="ob-disclose-value">
              {' '}
              · {inUse ? `${nameOf(view!, inUse)} is hosting` : 'Gemini, OpenAI and others'}
            </span>
          )}
        </span>
        <ChevronIcon dir={open ? 'up' : 'down'} size={14} />
      </button>
      {open && view && (
        <div className="ob-disclosure-body">
          <p className="hosts-lede">
            Another model can host your meetings on your own key. Claude still does the work between
            meetings, and takes over if the other host fails twice in one.
          </p>
          {view.problem && (
            <p className="set-note warn" role="status">
              {view.problem}
            </p>
          )}
          <div className="host-cards">
            <HostCard
              view={view}
              conn={view.gemini}
              initiallyOpen={inUse !== 'openai-compatible'}
              update={update}
            />
            <HostCard
              view={view}
              conn={view.openai}
              initiallyOpen={inUse === 'openai-compatible'}
              update={update}
            />
          </div>
          {error && (
            <p className="set-note warn" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function nameOf(view: HostsView, kind: OtherHostKind): string {
  return hostName(kind, kind === 'openai-compatible' ? view.openai.baseUrl : undefined);
}

function HostCard({
  view,
  conn,
  initiallyOpen,
  update,
}: {
  view: HostsView;
  conn: HostConnectionView & { baseUrl?: string; preset?: string };
  initiallyOpen: boolean;
  update: (p: Promise<HostsView>) => Promise<void>;
}) {
  const id = useId();
  const kind = conn.kind;
  const [open, setOpen] = useState(initiallyOpen);
  const [model, setModel] = useState(conn.model);
  const [baseUrl, setBaseUrl] = useState(conn.baseUrl ?? '');
  const [key, setKey] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [test, setTest] = useState<HostTestResult | 'testing' | null>(null);
  const [busy, setBusy] = useState(false);
  const gemini = kind === 'gemini';
  const local = !gemini && isLocalUrl(baseUrl);
  const preset = gemini ? undefined : presetFor(baseUrl);
  const name = gemini ? 'Gemini' : 'OpenAI-compatible';
  const where = gemini ? 'Google' : (preset?.where ?? hostName(kind, baseUrl));
  const notice = hostNotice(where, local);
  const inUse = view.use === kind;
  const suggestions = gemini ? GEMINI_MODELS : (preset?.models ?? []);
  const keyUrl = gemini ? GEMINI_KEY_URL : preset?.keyUrl;
  // What's typed but not saved yet goes with Test and Use, so they try what's on screen.
  const typed = {
    kind,
    ...(model.trim() && { model: model.trim() }),
    ...(!gemini && baseUrl.trim() && { baseUrl: baseUrl.trim() }),
  };
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    try {
      await f();
    } catch {
      // Shown by `update`.
    } finally {
      setBusy(false);
    }
  };
  const saveField = () => {
    const changed =
      (model.trim() && model.trim() !== conn.model) ||
      (!gemini && baseUrl.trim() && baseUrl.trim() !== conn.baseUrl);
    if (changed) void run(() => update(api()!.set(typed)));
  };
  const saveKey = () =>
    run(async () => {
      if (!gemini && baseUrl.trim() !== conn.baseUrl) await update(api()!.set(typed));
      await update(api()!.key({ kind, key: key.trim() }));
      setKey('');
      setReplacing(false);
    });
  const state = inUse ? 'In use' : conn.ready ? 'Ready' : conn.needsKey ? 'Needs a key' : 'Ready';
  return (
    <section className={`host-card${open ? ' open' : ''}${inUse ? ' in-use' : ''}`}>
      <button
        type="button"
        className="host-card-head"
        aria-expanded={open}
        aria-controls={`${id}-body`}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={`host-mark ${gemini ? 'gemini' : 'openai'}`} aria-hidden="true">
          {gemini ? <GeminiMark /> : <ServerMark />}
        </span>
        <span className="host-card-title">
          <span className="host-card-name">{name}</span>
          <span className="host-card-sub">
            {gemini
              ? 'Google’s models, with your Gemini API key'
              : 'OpenAI, OpenRouter, Groq, Mistral, or Ollama and LM Studio on this Mac'}
          </span>
        </span>
        <span className={`host-state${inUse ? ' on' : conn.ready ? ' ready' : ''}`}>
          {inUse && <CheckIcon size={12} />}
          {state}
        </span>
        <ChevronIcon dir={open ? 'up' : 'down'} size={14} />
      </button>
      {open && (
        <div className="host-card-body" id={`${id}-body`}>
          {!gemini && (
            <div className="host-field">
              <span className="set-label" id={`${id}-preset`}>
                Server
              </span>
              <fieldset className="host-presets" aria-labelledby={`${id}-preset`}>
                {OPENAI_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={preset?.id === p.id}
                    onClick={() => {
                      // The model shown is the model saved (Codex on #118).
                      const next = p.models.includes(model) ? model : (p.models[0] ?? model);
                      setBaseUrl(p.baseUrl);
                      setModel(next);
                      setTest(null);
                      void run(() =>
                        update(
                          api()!.set({ kind, baseUrl: p.baseUrl, ...(next && { model: next }) }),
                        ),
                      );
                    }}
                  >
                    {p.name}
                  </button>
                ))}
              </fieldset>
              <label className="host-input">
                <span className="set-label">Address</span>
                <input
                  type="url"
                  spellCheck={false}
                  autoComplete="off"
                  value={baseUrl}
                  placeholder="https://api.example.com/v1"
                  onChange={(e) => {
                    setBaseUrl(e.target.value);
                    setTest(null);
                  }}
                  onBlur={saveField}
                />
              </label>
            </div>
          )}
          <label className="host-input">
            <span className="set-label">Model</span>
            <input
              list={`${id}-models`}
              spellCheck={false}
              autoComplete="off"
              value={model}
              placeholder={suggestions[0] ?? 'model name'}
              onChange={(e) => {
                setModel(e.target.value);
                setTest(null);
              }}
              onBlur={saveField}
            />
            <datalist id={`${id}-models`}>
              {suggestions.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </label>
          {local ? (
            <p className="set-note">No key needed: it runs on this Mac.</p>
          ) : conn.keyHint && !replacing && (gemini || baseUrl.trim() === conn.baseUrl) ? (
            <div className="host-key-saved">
              <span className="sheet-saved">
                <CheckIcon size={13} /> Key saved in your Keychain {conn.keyHint}
              </span>
              <button type="button" className="link" onClick={() => setReplacing(true)}>
                Replace
              </button>
              <button
                type="button"
                className="link"
                onClick={() => void run(() => update(api()!.key({ kind, key: null })))}
              >
                Remove
              </button>
            </div>
          ) : (
            <form
              className="host-input"
              onSubmit={(e) => {
                e.preventDefault();
                if (key.trim()) void saveKey();
              }}
            >
              <span className="set-label">API key</span>
              <div className="new-row">
                <input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={key}
                  aria-label={`${name} API key`}
                  placeholder={gemini ? 'AIza…' : 'Paste your key'}
                  onChange={(e) => setKey(e.target.value)}
                />
                <button type="submit" className="quiet" disabled={!key.trim() || busy}>
                  Save key
                </button>
              </div>
              <p className="set-note">
                {keyUrl && (
                  <>
                    <button
                      type="button"
                      className="link"
                      onClick={() => window.open(keyUrl, '_blank', 'noopener')}
                    >
                      Get a key
                    </button>
                    .{' '}
                  </>
                )}
                It stays in your Mac's Keychain, never in a file or a log.
              </p>
            </form>
          )}

          <div className="host-notice">
            <p className="host-notice-title">What leaves your Mac</p>
            <ul>
              <li className="sends">{notice.sends}</li>
              <li className="keeps">{notice.keeps}</li>
              {notice.training && <li className="training">{notice.training}</li>}
            </ul>
          </div>

          <div className="host-actions">
            <button
              type="button"
              className="quiet"
              disabled={test === 'testing' || (!conn.ready && !local) || !model.trim()}
              onClick={async () => {
                setTest('testing');
                try {
                  setTest(await api()!.test(typed));
                } catch (e) {
                  setTest({ ok: false, error: messageOf(e) });
                }
              }}
            >
              {test === 'testing' ? 'Testing…' : 'Test'}
            </button>
            {inUse ? (
              <button
                type="button"
                className="quiet"
                disabled={busy}
                onClick={() => void run(() => update(api()!.use({ kind: 'claude' })))}
              >
                Back to Claude
              </button>
            ) : (
              <button
                type="button"
                className="primary"
                disabled={busy || (!conn.ready && !local) || !model.trim()}
                onClick={() => void run(() => update(api()!.use({ ...typed, consent: true })))}
              >
                Agree and host with {gemini ? 'Gemini' : (preset?.name ?? 'this server')}
              </button>
            )}
          </div>
          {test && test !== 'testing' && (
            <p className={`host-test ${test.ok ? 'ok' : 'bad'}`} role="status">
              {test.ok ? (
                <>
                  <CheckIcon size={13} /> Works.
                  {test.firstWordsMs !== undefined &&
                    ` First words in ${(test.firstWordsMs / 1000).toFixed(1)} s.`}
                  {test.reply && <span className="host-test-reply"> “{test.reply}”</span>}
                </>
              ) : (
                test.error
              )}
            </p>
          )}
          {inUse && (
            <p className="set-note">
              {gemini ? 'Gemini' : (preset?.name ?? 'This server')} hosts your meetings from the
              next one. You agreed to what leaves your Mac
              {conn.consentAt ? ` on ${new Date(conn.consentAt).toLocaleDateString()}` : ''}.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** Four-point sparkle, Gemini's shape, in the app's own colours (not Google's logo). */
function GeminiMark() {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
      <path
        d="M10 1.5c.6 4.6 3.9 7.9 8.5 8.5-4.6.6-7.9 3.9-8.5 8.5-.6-4.6-3.9-7.9-8.5-8.5C6.1 9.4 9.4 6.1 10 1.5Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** A plug: any server that speaks the same API. */
function ServerMark() {
  return (
    <svg
      viewBox="0 0 20 20"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M7 2.5v4M13 2.5v4M5 6.5h10v3a5 5 0 0 1-10 0v-3ZM10 14.5v3" />
    </svg>
  );
}
