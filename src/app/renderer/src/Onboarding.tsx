import { useEffect, useState } from 'react';
import type { AudioDevices, AudioStatus, VoiceList } from '../../shared/ipc';
import { media, useUiEvents } from './media';
import { AudioLine, Bars, MicIcon } from './PreJoin';

/**
 * First run: how meetings work, the microphone (explained before macOS asks), and choosing
 * Claude's voice by hearing each one. Reopened from the lobby as "Audio & voice".
 */

const STEPS = ['welcome', 'mic', 'voice', 'done'] as const;
type Step = (typeof STEPS)[number];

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

export function Onboarding({ start = 'welcome', onDone }: { start?: Step; onDone: () => void }) {
  const [step, setStep] = useState<Step>(start);
  const next = () => setStep(STEPS[STEPS.indexOf(step) + 1] ?? 'done');
  const finish = () => {
    markOnboarded();
    onDone();
  };

  return (
    <main className="onboarding">
      <ol className="ob-steps" aria-label="Setup steps">
        {STEPS.map((s, i) => (
          <li
            key={s}
            className={`ob-step${i < STEPS.indexOf(step) ? ' done' : s === step ? ' now' : ''}`}
          >
            <span className="sr-only">{s}</span>
          </li>
        ))}
      </ol>
      {step === 'welcome' && <Welcome onNext={next} onSkip={finish} />}
      {step === 'mic' && <MicStep onNext={next} />}
      {step === 'voice' && (
        <VoiceStep onNext={start === 'voice' ? finish : next} reopened={start === 'voice'} />
      )}
      {step === 'done' && <Done onDone={finish} />}
    </main>
  );
}

function Welcome({ onNext, onSkip }: { onNext: () => void; onSkip: () => void }) {
  return (
    <section className="ob-card">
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
      <p className="ob-note">Two quick things first: your microphone, and how Claude sounds.</p>
      <div className="ob-actions">
        <button type="button" className="join" onClick={onNext}>
          Get started
        </button>
        <button type="button" className="link" onClick={onSkip}>
          Skip setup
        </button>
      </div>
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

  return (
    <section className="ob-card">
      <h1 className="ob-title">{on ? 'Say something' : 'Let Claude hear you'}</h1>
      <p className="ob-lede">
        {on
          ? 'The meter should move when you talk. If it doesn’t, pick another microphone.'
          : 'Meetings are spoken, so the app needs your microphone. macOS will ask once. Audio is transcribed on this Mac and never stored.'}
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
        <label className="picker ob-picker">
          <span className="sr-only">Microphone</span>
          <select
            value={devices.input}
            onChange={(e) => void media.select('input', e.target.value).then(setDevices)}
          >
            <option value="">
              {status?.input && !devices.input ? `Default: ${status.input}` : 'System default'}
            </option>
            {devices.inputs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {status && status.mic !== 'prompt' && <AudioLine status={status} muted={false} />}
      <div className="ob-actions">
        {status?.mic === 'prompt' ? (
          <button type="button" className="join" onClick={() => void allow()}>
            Allow microphone
          </button>
        ) : (
          <button type="button" className="join" onClick={onNext}>
            Continue
          </button>
        )}
        {!on && (
          <button type="button" className="link" onClick={onNext}>
            I'll type instead
          </button>
        )}
      </div>
    </section>
  );
}

const QUALITY_LABEL = { premium: 'Premium', enhanced: 'Enhanced', basic: 'Basic' } as const;

function VoiceStep({ onNext, reopened }: { onNext: () => void; reopened: boolean }) {
  const [list, setList] = useState<VoiceList | null>(null);
  const [playing, setPlaying] = useState('');
  const [found, setFound] = useState('');

  useEffect(() => {
    void media.voices?.().then(setList);
  }, []);
  // A voice finished downloading in System Settings: refresh, and say which one is new.
  useUiEvents((e) => {
    if (e.type !== 'voices-changed') return;
    const before = new Set(list?.voices.map((v) => v.id));
    void media.voices?.().then((l) => {
      setList(l);
      const added = l.voices.find((v) => !before.has(v.id) && v.quality !== 'basic');
      if (added)
        setFound(`${added.name} (${QUALITY_LABEL[added.quality]}) is ready. Give it a listen.`);
    });
  });

  const play = async (id: string) => {
    setPlaying(id);
    await media.previewVoice?.(id);
    setTimeout(() => setPlaying((p) => (p === id ? '' : p)), 3500);
  };
  const choose = async (id: string) => {
    const l = await media.selectVoice?.(id);
    if (l) setList(l);
  };

  if (!media.voices) {
    return (
      <section className="ob-card">
        <h1 className="ob-title">Claude's voice</h1>
        <p className="ob-lede">Voice choice is available in the Mac app.</p>
        <div className="ob-actions">
          <button type="button" className="join" onClick={onNext}>
            Continue
          </button>
        </div>
      </section>
    );
  }
  const voices = (list?.voices ?? []).slice(0, 12);
  const natural = voices.some((v) => v.quality !== 'basic');

  return (
    <section className="ob-card wide">
      <h1 className="ob-title">Choose how Claude sounds</h1>
      <p className="ob-lede">Play a few and pick the one you'd like to hear in every meeting.</p>
      {found && (
        <p className="ob-found" role="status">
          {found}
        </p>
      )}
      <ul className="ob-voices">
        {voices.map((v) => (
          <li key={v.id}>
            <div className={`ob-voice${list?.selected === v.id ? ' chosen' : ''}`}>
              <button
                type="button"
                className={`ob-play${playing === v.id ? ' playing' : ''}`}
                aria-label={`Play ${v.name}`}
                onClick={() => void play(v.id)}
              >
                <PlayIcon />
              </button>
              <span className="ob-voice-name">{v.name}</span>
              <span className={`ob-quality ${v.quality}`}>{QUALITY_LABEL[v.quality]}</span>
              <button
                type="button"
                className={list?.selected === v.id ? 'ob-choose chosen' : 'ob-choose'}
                aria-pressed={list?.selected === v.id}
                onClick={() => void choose(v.id)}
              >
                {list?.selected === v.id ? 'Chosen' : 'Choose'}
              </button>
            </div>
          </li>
        ))}
      </ul>

      <div className={`ob-guide${natural ? ' quiet' : ''}`}>
        <p className="ob-guide-title">
          {natural ? 'Want more voices?' : 'Get a natural-sounding voice (free, about 2 minutes)'}
        </p>
        {!natural && (
          <p className="ob-guide-copy">
            The voices above are the basic ones macOS comes with. Apple's Premium voices sound far
            more like a person, and they run on this Mac too.
          </p>
        )}
        <ol>
          <li>
            Open Spoken Content settings{' '}
            <button type="button" className="link" onClick={() => void media.openVoiceSettings?.()}>
              (open it for me)
            </button>
          </li>
          <li>
            Next to <em>System voice</em>, click the menu and choose <em>Manage Voices…</em>
          </li>
          <li>
            Under English, download a voice marked <em>Premium</em> (Ava, Zoe or Evan are good).
          </li>
          <li>Come back here. It shows up as soon as the download finishes.</li>
        </ol>
      </div>

      <div className="ob-actions">
        <button type="button" className="join" onClick={onNext}>
          {reopened ? 'Done' : 'Continue'}
        </button>
      </div>
    </section>
  );
}

function Done({ onDone }: { onDone: () => void }) {
  return (
    <section className="ob-card">
      <h1 className="ob-title">You're set</h1>
      <p className="ob-lede">
        Start a project and your first meeting begins: Claude asks what you're building and who it's
        for. You can change your microphone and voice any time from Audio &amp; voice.
      </p>
      <div className="ob-actions">
        <button type="button" className="join" onClick={onDone}>
          Start your first project
        </button>
      </div>
    </section>
  );
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path fill="currentColor" d="M8 5.5v13l10.5-6.5Z" />
    </svg>
  );
}
