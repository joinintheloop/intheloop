import { useEffect, useRef, useState } from 'react';
import { BILLING_URL, NO_CREDIT_KEY_LINE } from '../../shared/errors';
import {
  type AccountStatus,
  type AudioDevices,
  type AudioStatus,
  CLAUDE_VOICES,
  type ClaudeVoiceId,
  type ProjectSummary,
  type VoiceList,
  type VoiceSettings,
} from '../../shared/ipc';
import { BLOCK_LINE, type ClaudeBlock, claudeBlock } from './account-ready';
import { Wordmark } from './brand';
import { ErrorNote, messageOf } from './ErrorNote';
import { ChevronIcon, MicIcon, PlayIcon } from './icons';
import { cleanError, GIVE_UP_MS, LoadError, Pending, withTimeout } from './Loading';
import { MenuButton } from './MenuButton';
import { account, media, nativeAudio, useUiEvents } from './media';
import { OuterOffer } from './OuterLoop';
import { PastWorkDone, PastWorkFlow } from './PastWork';
import { AudioLine, Bars, DevicePicker } from './PreJoin';
import {
  PRESENCE_STYLES,
  Presence,
  type PresenceStyle,
  savedPresenceStyle,
  savePresenceStyle,
} from './presence/Presence';
import { VOICE_FACES } from './voices';

const api = window.inloop;

/** Copies a line (the install command); the button says so for a moment. */
function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // A web view without the async clipboard: the old way, through a hidden field.
      const field = document.createElement('textarea');
      field.value = text;
      field.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(field);
      field.select();
      document.execCommand('copy');
      field.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <button type="button" className="quiet small" onClick={() => void copy()}>
      {copied ? 'Copied' : 'Copy the line'}
    </button>
  );
}

/** Opens Terminal beside the install line (B14); says so if it couldn't. */
function OpenTerminal({ open }: { open: () => Promise<void> }) {
  const [error, setError] = useState('');
  return (
    <>
      <button
        type="button"
        className="quiet small"
        onClick={() => {
          setError('');
          open().catch((e) => setError(messageOf(e)));
        }}
      >
        Open Terminal
      </button>
      {error && (
        <span className="ob-guide-copy" role="alert">
          {error}
        </span>
      )}
    </>
  );
}

/**
 * First run: how meetings work, connecting Claude, the microphone (explained before macOS asks),
 * choosing Claude's voice by hearing each one, and, when Claude Code has worked on this Mac,
 * picking up past work as loops (ADR-064, PastWork.tsx). Afterwards the same parts live in the
 * Claude account, Audio and voice, and Past work panes of Settings (Settings.tsx), which can
 * always be closed.
 */

const STEPS = ['welcome', 'account', 'mic', 'voice', 'pastwork', 'done'] as const;
export type Step = (typeof STEPS)[number];
/** What each step is called, for VoiceOver (O4). */
const STEP_NAMES: Record<Step, string> = {
  welcome: 'Welcome',
  account: 'Connect Claude',
  mic: 'Microphone',
  voice: "Claude's voice",
  pastwork: 'Your past work',
  done: 'Done',
};

const DONE_KEY = 'inloop.onboarded';
export const onboarded = () => {
  try {
    return localStorage.getItem(DONE_KEY) === '1';
  } catch {
    return true;
  }
};
const markOnboarded = () => {
  try {
    localStorage.setItem(DONE_KEY, '1');
  } catch {
    // Shown again next launch; harmless.
  }
};

export function Onboarding({
  start = 'welcome',
  afterSample = false,
  onSample,
  onDone,
}: {
  start?: Step;
  /** They've just seen the sample meeting: the whole setup, from the step after Welcome. */
  afterSample?: boolean;
  /** Opens the sample meeting (ADR-147), from the first screen. */
  onSample?: (() => void) | undefined;
  onDone: () => void;
}) {
  const [step, setStep] = useState<Step>(afterSample ? 'account' : start);
  // Past work is a step only when Claude Code has worked on this Mac (from folder names alone).
  const [hasPast, setHasPast] = useState<boolean | null>(null);
  useEffect(() => {
    if (!api.pastWork) {
      setHasPast(false);
      return;
    }
    void api.pastWork
      .available()
      .then((r) => setHasPast(r.available))
      .catch(() => setHasPast(false));
  }, []);
  const steps = STEPS.filter((s) => s !== 'pastwork' || hasPast !== false || start === s);
  const at = steps.indexOf(step);
  const next = () => setStep(steps[at + 1] ?? 'done');
  // Loops made from past work, for the last step.
  const [added, setAdded] = useState<ProjectSummary[]>([]);
  const finish = () => {
    markOnboarded();
    onDone();
  };
  // Opened on one step (the account check at launch, Settings › Past work): one setting, not
  // the whole setup.
  const single = start !== 'welcome';
  // Back to Connect Claude from the last step: afterwards return there, not through the mic again.
  const [fromDone, setFromDone] = useState(false);

  const dots = !single && (
    <ol className="ob-steps" aria-label="Setup steps">
      {steps.map((s, i) => (
        <li
          key={s}
          className={`ob-step${i < at ? ' done' : s === step ? ' now' : ''}`}
          aria-current={s === step ? 'step' : undefined}
        >
          <span className="sr-only">
            {`Step ${i + 1} of ${steps.length}: ${STEP_NAMES[s]}${i < at ? ', done' : ''}`}
          </span>
        </li>
      ))}
    </ol>
  );

  if (step === 'pastwork')
    return (
      <PastWorkFlow
        top={dots}
        onAdded={(p) => setAdded((a) => [...a, p])}
        onDone={single ? finish : next}
        doneLabel={single ? 'Done' : 'Continue'}
      />
    );

  if (step === 'done' && added.length)
    return <PastWorkDone top={dots} added={added} onDone={finish} />;

  return (
    <main className="onboarding">
      {dots}
      {step === 'welcome' && <Welcome onNext={next} onSkip={finish} onSample={onSample} />}
      {step === 'account' && (
        <section className="ob-card">
          <h1 className="ob-title">Connect Claude</h1>
          <AccountPanel
            onDone={single ? finish : fromDone ? () => setStep('done') : next}
            doneLabel={single ? 'Done' : 'Continue'}
          />
        </section>
      )}
      {step === 'mic' && <MicStep onNext={next} />}
      {step === 'voice' && <VoiceStep onNext={single ? finish : next} single={single} />}
      {step === 'done' && (
        <Done
          onDone={finish}
          onConnect={() => {
            setFromDone(true);
            setStep('account');
          }}
        />
      )}
    </main>
  );
}

function Welcome({
  onNext,
  onSkip,
  onSample,
}: {
  onNext: () => void;
  onSkip: () => void;
  onSample?: (() => void) | undefined;
}) {
  return (
    <section className="ob-card">
      <Wordmark height={34} className="ob-wordmark" />
      <h1 className="ob-title">Work with Claude in meetings</h1>
      <ol className="ob-how">
        <li className="ob-how-item">
          <strong>You meet.</strong> Talk it through like a call: what you want, what you think of
          the work.
        </li>
        <li className="ob-how-item">
          <strong>Claude builds in between,</strong> on this Mac, while the app is open.
        </li>
        <li className="ob-how-item">
          <strong>Next time, it shows what changed</strong> and you decide what's next.
        </li>
      </ol>
      <p className="ob-note">
        Three quick things first: connecting to Claude, your microphone, and how Claude sounds.
        Then, if you like, we’ll pick up what you’ve already done with Claude.
      </p>
      <div className="ob-actions">
        <button type="button" className="join" onClick={onNext}>
          Get started
        </button>
        {onSample && (
          <button type="button" className="quiet" onClick={onSample}>
            See a sample meeting
          </button>
        )}
        <button type="button" className="link" onClick={onSkip}>
          Skip setup
        </button>
      </div>
      {onSample && (
        <p className="ob-sample-note">
          The sample takes about two minutes. No account or microphone needed.
        </p>
      )}
    </section>
  );
}

function MicStep({ onNext }: { onNext: () => void }) {
  const [status, setStatus] = useState<AudioStatus | null>(null);
  const [devices, setDevices] = useState<AudioDevices | null>(null);
  const [level, setLevel] = useState(0);
  useUiEvents((e) => {
    if (e.type === 'mic') setLevel(e.level);
    if (e.type === 'audio') setStatus(e);
  });
  useEffect(() => {
    let alive = true;
    void media.preview(true).then((s) => {
      if (!alive) return;
      setStatus(s);
      if (s.mic !== 'prompt') void media.devices().then(setDevices);
    });
    return () => {
      alive = false;
      void media.preview(false);
    };
  }, []);
  const allow = async () => {
    const s = await (media.allowMic?.() ?? media.preview(true));
    setStatus(s);
    void media.devices().then(setDevices);
  };
  const on = status?.mic === 'on';
  // Refused before (B7): macOS won't ask again, so say where to turn it on, and look again when
  // they come back from System Settings, as the pre-join does. (The Mac shell also sends a fresh
  // `audio` event when the app comes back to the front.)
  const denied = status?.mic === 'denied';
  useEffect(() => {
    if (!denied) return;
    const recheck = () =>
      void media.preview(true).then((s) => {
        setStatus(s);
        // Names and ids can be hidden until access is on: list them again once it is.
        if (s.mic === 'on') void media.devices().then(setDevices);
      });
    window.addEventListener('focus', recheck);
    return () => window.removeEventListener('focus', recheck);
  }, [denied]);

  return (
    <section className="ob-card">
      <h1 className="ob-title">
        {on ? 'Say something' : denied ? 'Microphone access is off' : 'Let Claude hear you'}
      </h1>
      <p className="ob-lede">
        {on
          ? 'The meter should move when you talk. If it doesn’t, pick another microphone.'
          : denied
            ? 'Meetings are spoken, but this Mac has microphone access turned off for In the Loop. Turn it on in System Settings › Privacy & Security › Microphone, then come back here. Or type instead.'
            : 'Meetings are spoken, so the app needs your microphone. macOS will ask once for it, then once for speech recognition. Your audio is turned into text on this Mac and never stored.'}
      </p>
      <div className={`ob-mic${on ? ' live' : ''}`}>
        <span className="ob-mic-icon">
          <MicIcon />
        </span>
        <span className="ob-meter" aria-hidden="true">
          <span style={{ width: `${Math.min(level * 900, 100)}%` }} />
        </span>
        {on && <Bars level={level} />}
      </div>
      {on && devices && devices.inputs.length > 0 && (
        <DevicePicker
          className="ob-picker"
          label="Microphone"
          icon={<MicIcon />}
          kind="input"
          devices={devices}
          inUse={status?.input}
          onChange={(id) => void media.select('input', id).then(setDevices)}
        />
      )}
      {status && status.mic !== 'prompt' && !denied && <AudioLine status={status} muted={false} />}
      <div className="ob-actions">
        {denied && nativeAudio ? (
          <button
            type="button"
            className="join"
            onClick={() => void media.openSettings('microphone')}
          >
            Open System Settings
          </button>
        ) : status?.mic === 'prompt' ? (
          <button type="button" className="join" onClick={() => void allow()}>
            Allow microphone
          </button>
        ) : (
          <button type="button" className="join" onClick={onNext}>
            Continue
          </button>
        )}
        {!on && (
          <button
            type="button"
            className="link"
            onClick={() => {
              // The same choice pre-join reads, so it doesn't ask again (Codex 19).
              void api.setVoice({ talk: false });
              onNext();
            }}
          >
            I'll type instead
          </button>
        )}
      </div>
    </section>
  );
}

/**
 * Connecting Claude: install Claude Code if it's missing, then an API key or the person's own
 * Claude Code login. Onboarding shows it as a step; Settings shows it as a pane (`inSettings`)
 * with no Done at all, so leaving never depends on the account's state (Codex 18): being
 * connected is what a meeting needs, not what leaving settings needs.
 */
export function AccountPanel({
  onDone,
  doneLabel = 'Done',
  inSettings = false,
}: {
  onDone: () => void;
  doneLabel?: string;
  inSettings?: boolean;
}) {
  const [status, setStatus] = useState<AccountStatus | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [showLogin, setShowLogin] = useState(false);
  const [statusError, setStatusError] = useState('');
  // The key just saved works, but its account has no credit (B3). Kept over the focus re-check,
  // which can't tell; cleared when the key is replaced or removed.
  const [noCredit, setNoCredit] = useState(false);
  // B35: the app installs Claude Code and runs its browser sign-in itself, so Terminal is only
  // the fallback (and the only route on a shell without these calls).
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState('');
  const [showTerminal, setShowTerminal] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState('');
  const signInAttempt = useRef(0);
  const check = () => {
    setStatusError('');
    if (!account) return;
    withTimeout(account.status(), GIVE_UP_MS, 'Checking Claude on this Mac took too long.').then(
      setStatus,
      (e) => setStatusError(cleanError(e)),
    );
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: checked on arrival and on focus only
  useEffect(() => {
    check();
    // Back from Terminal after installing Claude Code: look again without being asked.
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, []);
  // Back from Billing with the line up: look again, so it goes once credit is added.
  useEffect(() => {
    const recheck = account?.checkCredit;
    if (!noCredit || !recheck) return;
    const again = () =>
      void recheck()
        .then((r) => setNoCredit(r.noCredit))
        .catch(() => undefined);
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [noCredit]);
  const acct = account;
  if (!acct) return null;

  const connect = async () => {
    // One check at a time: each one that succeeds saves its key and restarts the service, so an
    // older check finishing last would win (Codex review).
    if (busy) return;
    if (!key.trim()) {
      setError('Paste your API key first.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const s = await acct.setKey(key);
      setStatus(s);
      setNoCredit(s.noCredit === true);
      setKey('');
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const install = async () => {
    if (installing || !acct.installClaudeCode) return;
    setInstalling(true);
    setInstallError('');
    try {
      setStatus(await acct.installClaudeCode());
    } catch (e) {
      setInstallError(messageOf(e));
      setShowTerminal(true);
    } finally {
      setInstalling(false);
    }
  };
  const signIn = async () => {
    if (!acct.signIn) return;
    const attempt = ++signInAttempt.current;
    setSigningIn(true);
    setSignInError('');
    try {
      const s = await acct.signIn();
      if (attempt === signInAttempt.current) setStatus(s);
    } catch (e) {
      // A cancelled sign-in ends its process too; that isn't an error to show.
      if (attempt === signInAttempt.current) setSignInError(messageOf(e));
    } finally {
      if (attempt === signInAttempt.current) setSigningIn(false);
    }
  };
  const cancelSignIn = () => {
    signInAttempt.current++;
    setSigningIn(false);
    setSignInError('');
    void acct.cancelSignIn?.();
  };
  const block = status ? claudeBlock(status) : null;
  const ready = Boolean(status && !block);
  // Installed, but too old for the models this app builds with (ADR-148). The same installer fixes it.
  const updating = block === 'update';
  // Sign in with Claude: the browser opens on claude.ai, and Claude Code keeps the login.
  const signInButton = acct.signIn && (
    <div className="ob-signin">
      {signingIn ? (
        <>
          <p className="ob-found" role="status">
            Finish signing in in your browser, then come back here.
          </p>
          <button type="button" className="link" onClick={cancelSignIn}>
            Cancel
          </button>
        </>
      ) : (
        <button type="button" className="primary" onClick={() => void signIn()}>
          Sign in with Claude
        </button>
      )}
      <ErrorNote error={signInError} fallback="Claude Code didn't finish signing in. Try again." />
    </div>
  );
  const removeKey = status?.mode === 'api-key' && (
    <button
      type="button"
      className={inSettings ? 'quiet' : 'link'}
      onClick={() => {
        setNoCredit(false);
        void acct.forgetKey().then(setStatus);
      }}
    >
      Remove the key
    </button>
  );

  return (
    <div className="account">
      <p className="ob-lede">
        In the Loop runs on Claude Code on your Mac. Connect it with your own Anthropic API key, or
        with a Claude plan you already have.
      </p>
      {!status &&
        (statusError ? (
          <LoadError message={statusError} onRetry={check} />
        ) : (
          <Pending label="Checking how Claude is set up on this Mac" />
        ))}
      {status && (block === 'install' || updating) && (
        <div className="ob-guide" role="status">
          <p className="ob-guide-title">
            {updating ? 'Claude Code needs an update' : 'First, install Claude Code'}
          </p>
          {acct.installClaudeCode && (
            <>
              <p className="ob-guide-copy">
                {updating
                  ? `This Mac has version ${status.outdated}, which can't run the models that build your work. In the Loop updates it for you from claude.ai, in about a minute. Your login and settings stay as they are.`
                  : "It's Anthropic's own app for doing the work, and In the Loop runs on it. In the Loop installs it for you from claude.ai, in about a minute."}
              </p>
              <div className="ob-command-actions">
                <button
                  type="button"
                  className="primary"
                  aria-busy={installing || undefined}
                  disabled={installing}
                  onClick={() => void install()}
                >
                  {updating
                    ? installing
                      ? 'Updating Claude Code…'
                      : 'Update Claude Code'
                    : installing
                      ? 'Installing Claude Code…'
                      : 'Install Claude Code'}
                </button>
              </div>
              <ErrorNote
                error={installError}
                fallback="Claude Code didn't install. Try again, or install it from Terminal."
              />
              <button
                type="button"
                className="link"
                aria-expanded={showTerminal}
                onClick={() => setShowTerminal((v) => !v)}
              >
                {updating ? 'Or update it from Terminal' : 'Or install it from Terminal'}
              </button>
            </>
          )}
          {(showTerminal || !acct.installClaudeCode) && (
            <>
              <p className="ob-guide-copy">
                Copy this line, paste it into Terminal and press Return, then come back:
              </p>
              <code className="ob-command">{CLAUDE_CODE_INSTALL}</code>
              <div className="ob-command-actions">
                <CopyLine text={CLAUDE_CODE_INSTALL} />
                {api.app?.openTerminal && <OpenTerminal open={api.app.openTerminal} />}
              </div>
              <p className="ob-guide-copy">
                Terminal is an app on every Mac: press ⌘ Space, type Terminal, and press Return.
              </p>
              <p className="ob-guide-copy ob-trust">
                Only run commands you trust. This one is from claude.ai; check it there first.
              </p>
              <button type="button" className="quiet small" onClick={check}>
                Check again
              </button>
            </>
          )}
        </div>
      )}
      {status?.claudeCode && block === 'sign-in' && signInButton && (
        <div className="ob-guide" role="status">
          <p className="ob-guide-title">Sign in to Claude Code</p>
          <p className="ob-guide-copy">
            You chose your own Claude login. Sign in once in your browser and Claude Code keeps it
            on this Mac.
          </p>
          {signInButton}
        </div>
      )}
      {status?.mode === 'api-key' && (
        <p className="ob-found" role="status">
          Connected with your API key ({status.keyHint}).
        </p>
      )}
      {status?.mode === 'api-key' && noCredit && (
        <p className="ob-note warn" role="alert">
          {NO_CREDIT_KEY_LINE}{' '}
          <a href={BILLING_URL} target="_blank" rel="noreferrer">
            Open Billing
          </a>
        </p>
      )}
      {status?.mode === 'login' && block !== 'sign-in' && !updating && (
        <p className="ob-found" role="status">
          Using your Claude Code login on this Mac.
        </p>
      )}
      <form
        className="ob-key"
        onSubmit={(e) => {
          e.preventDefault();
          void connect();
        }}
      >
        <label htmlFor="api-key">
          {status?.mode === 'api-key' ? 'Replace the key' : 'API key'}
        </label>
        <div className="new-row">
          <input
            id="api-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={key}
            onChange={(e) => {
              setKey(e.target.value);
              setError('');
            }}
            placeholder="sk-ant-…"
          />
          <button type="submit" className="primary" aria-busy={busy || undefined}>
            {busy ? 'Checking…' : 'Connect'}
          </button>
        </div>
        <ErrorNote
          error={error}
          fallback="Couldn't connect with that key. Check it and try again."
        />
        <p className="ob-hint">
          No key yet?{' '}
          <button type="button" className="link" onClick={() => void acct.openKeyPage()}>
            Create one in the Anthropic Console
          </button>
          . It's stored in your Mac's Keychain, never in a file. A new Anthropic account needs
          credit added (Billing, in the Console) before its key works.
        </p>
      </form>

      <div className="ob-disclosure">
        <button
          type="button"
          className="ob-disclose"
          aria-expanded={showLogin}
          onClick={() => setShowLogin((v) => !v)}
        >
          <span>Use my Claude plan instead</span>
          <ChevronIcon dir={showLogin ? 'up' : 'down'} size={14} />
        </button>
        {showLogin && (
          <div className="ob-disclosure-body">
            <p className="ob-guide-copy">
              You can run on your own Claude Code login and plan instead of a key. Anthropic's terms
              for apps built on Claude don't clearly cover using a personal login this way, so the
              API key is the supported route.
              {status && !status.loginLikely && ' Claude Code doesn’t seem to be set up here yet.'}
            </p>
            {status?.claudeCode && !status.loginLikely && signInButton ? (
              block !== 'sign-in' && signInButton
            ) : (
              <button
                type="button"
                className="quiet small"
                onClick={() => void acct.chooseLogin().then(setStatus)}
              >
                Use my Claude Code login
              </button>
            )}
          </div>
        )}
      </div>

      {inSettings ? (
        removeKey && <div className="pane-actions">{removeKey}</div>
      ) : (
        <div className="ob-actions">
          {ready ? (
            <button type="button" className="join" onClick={onDone}>
              {doneLabel}
            </button>
          ) : (
            status && (
              <>
                <p className="ob-wait">{block ? BLOCK_LINE[block] : ''}</p>
                <button type="button" className="link" onClick={onDone}>
                  Skip for now
                </button>
              </>
            )
          )}
          {removeKey}
        </div>
      )}
    </div>
  );
}

/** The same command as `CLAUDE_CODE_INSTALL` in src/core/runtime/claude-bin.ts. */
const CLAUDE_CODE_INSTALL = 'curl -fsSL https://claude.ai/install.sh | bash';

const QUALITY_LABEL = { premium: 'Premium', enhanced: 'Enhanced', basic: 'Basic' } as const;

/** Where Claude's voices run, and what leaves this Mac (Codex 20). */
export const VOICE_PRIVACY =
  'These voices run on this Mac. Your audio is transcribed here; the text is sent to Claude so it can respond.';

function VoiceStep({ onNext, single }: { onNext: () => void; single: boolean }) {
  return (
    <section className="ob-card wide">
      <h1 className="ob-title">Choose how Claude sounds</h1>
      <p className="ob-lede">
        Play each one and pick the voice you'd like to hear in every meeting. {VOICE_PRIVACY}
      </p>
      <VoiceChoices />
      <AppearanceDisclosure />
      <div className="ob-actions">
        <button type="button" className="join" onClick={onNext}>
          {single ? 'Done' : 'Continue'}
        </button>
      </div>
    </section>
  );
}

/**
 * Claude's four voices, each with Play and Choose. `compact` lays them out as rows, for the Audio
 * and voice sheet; onboarding shows them as portraits.
 */
export function VoiceChoices({ compact = false }: { compact?: boolean }) {
  const [voice, setVoice] = useState<VoiceSettings | null>(null);
  const [playing, setPlaying] = useState('');
  useEffect(() => {
    void api.getVoice().then(setVoice);
  }, []);
  // The natural voices download once (about 160 MB); offline, the Mac voice stands in.
  const [fellBack, setFellBack] = useState(false);
  const play = async (id: ClaudeVoiceId) => {
    setPlaying(id);
    try {
      const r = await api.previewClaudeVoice(id);
      setFellBack(Boolean(r?.fellBack));
    } catch {
      setFellBack(true);
    } finally {
      setPlaying((p) => (p === id ? '' : p));
    }
  };
  const choose = async (id: ClaudeVoiceId) => setVoice(await api.setVoice({ claude: id }));
  const chosen = voice?.claude ?? 'af_heart';

  return (
    <>
      <ul className={`ob-claude-voices${compact ? ' compact' : ''}`}>
        {CLAUDE_VOICES.map((v) => (
          <li key={v.id}>
            <div className={`ob-cv${chosen === v.id ? ' chosen' : ''}`}>
              <img className="ob-cv-face" src={VOICE_FACES[v.id]} alt="" />
              <span className="ob-cv-name">{v.name}</span>
              <span className="ob-cv-blurb">{v.blurb}</span>
              <div className="ob-cv-actions">
                <button
                  type="button"
                  className={`ob-play${playing === v.id ? ' playing' : ''}`}
                  aria-label={`Play ${v.name}`}
                  onClick={() => void play(v.id)}
                  disabled={Boolean(playing)}
                >
                  <PlayIcon />
                </button>
                <button
                  type="button"
                  className={chosen === v.id ? 'ob-choose chosen' : 'ob-choose'}
                  aria-pressed={chosen === v.id}
                  onClick={() => void choose(v.id)}
                >
                  {chosen === v.id ? 'Chosen' : 'Choose'}
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
      {playing && playing !== 'mac' && !voice?.naturalReady && (
        <p className="ob-found" role="status">
          Getting the natural voices ready (a one-time download of about 160 MB)…
        </p>
      )}
      {fellBack && !playing && (
        <p className="ob-wait" role="status">
          The natural voices couldn’t be downloaded just now (check your connection), so that was
          the Mac’s own voice. In the Loop tries again before your meeting.
        </p>
      )}
      {chosen === 'mac' && <MacVoices />}
    </>
  );
}

/**
 * How Claude appears, folded away (O3): the clay orb is the default and most people never change
 * it, so the voice is the one decision on the screen.
 */
export function AppearanceDisclosure() {
  const [open, setOpen] = useState(false);
  const style = PRESENCE_STYLES.find((p) => p.id === savedPresenceStyle());
  return (
    <div className="ob-disclosure">
      <button
        type="button"
        className="ob-disclose"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span>
          Change how Claude appears
          {!open && style && <span className="ob-disclose-value"> · {style.name}</span>}
        </span>
        <ChevronIcon dir={open ? 'up' : 'down'} size={14} />
      </button>
      {open && (
        <div className="ob-disclosure-body">
          <PresencePicker />
        </div>
      )}
    </div>
  );
}

/** How the AI appears in meetings: five styles, each shown speaking. */
function PresencePicker() {
  const [style, setStyle] = useState<PresenceStyle>(savedPresenceStyle);
  const [face, setFace] = useState(VOICE_FACES.af_heart);
  useEffect(() => {
    void api.getVoice().then((v) => setFace(VOICE_FACES[v.claude]));
  }, []);
  // Only the chosen style, or the one under the pointer or focus, plays its speaking motion.
  const [hover, setHover] = useState<PresenceStyle | null>(null);
  return (
    <ul className="ob-presence-list">
      {PRESENCE_STYLES.map((p) => (
        <li key={p.id}>
          <button
            type="button"
            className={`ob-presence-card${style === p.id ? ' chosen' : ''}`}
            aria-pressed={style === p.id}
            onMouseEnter={() => setHover(p.id)}
            onMouseLeave={() => setHover(null)}
            onFocus={() => setHover(p.id)}
            onBlur={() => setHover(null)}
            onClick={() => {
              setStyle(p.id);
              savePresenceStyle(p.id);
            }}
          >
            <span className="ob-presence-tile">
              <Presence
                style={p.id}
                state={style === p.id || hover === p.id ? 'speaking' : 'idle'}
                face={face}
              />
            </span>
            <span className="ob-cv-name">{p.name}</span>
            <span className="ob-cv-blurb">{p.blurb}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** With the Mac voice chosen: which one, and how to get Apple's better ones. */
function MacVoices() {
  const [list, setList] = useState<VoiceList | null>(null);
  useEffect(() => {
    void media.voices?.().then(setList);
  }, []);
  useUiEvents((e) => {
    if (e.type === 'voices-changed') void media.voices?.().then(setList);
  });
  if (!media.voices || !list) return null;
  return (
    <div className="ob-guide quiet">
      <p className="ob-guide-title">Which Mac voice</p>
      <MenuButton
        className="picker"
        label="Mac voice"
        value={list.selected}
        options={list.voices
          .slice(0, 20)
          .map((v) => ({ value: v.id, label: v.name, hint: QUALITY_LABEL[v.quality] }))}
        onChange={(id) => void media.selectVoice?.(id).then(setList)}
      />
      <p className="ob-guide-copy">
        Apple's Premium voices sound better than the basic ones:{' '}
        <button type="button" className="link" onClick={() => void media.openVoiceSettings?.()}>
          open Spoken Content
        </button>
        , then System voice, Manage Voices…, and download one marked Premium.
      </p>
    </div>
  );
}

function Done({ onDone, onConnect }: { onDone: () => void; onConnect: () => void }) {
  // Skipping the Claude step is allowed, but "You're set" would be untrue: say what's left.
  const [block, setBlock] = useState<ClaudeBlock | null>(null);
  useEffect(() => {
    void account
      ?.status()
      .then((s) => setBlock(claudeBlock(s)))
      .catch(() => undefined);
  }, []);
  return (
    <section className="ob-card">
      <h1 className="ob-title">{block ? 'Almost set' : "You're set"}</h1>
      <p className="ob-lede">
        {block
          ? 'One thing is left before your first meeting: connecting Claude. You can look around first, and the app will ask again when you join a meeting.'
          : "Start a loop and your first meeting begins: Claude asks what you're building and who it's for. Change your microphone and Claude's voice any time in Settings › Audio and voice (⌘,)."}
      </p>
      <div className="ob-actions">
        {block ? (
          <>
            <button type="button" className="join" onClick={onConnect}>
              Connect Claude
            </button>
            <button type="button" className="link" onClick={onDone}>
              Look around first
            </button>
          </>
        ) : (
          <button type="button" className="join" onClick={onDone}>
            Start your first loop
          </button>
        )}
      </div>
      {/* ADR-069: a head start, optional. It finishes onboarding, then opens the interview. */}
      <OuterOffer which="interview" link="Let Claude interview you first" onGo={onDone}>
        Want a head start? Five questions, about 5 minutes.
      </OuterOffer>
    </section>
  );
}
