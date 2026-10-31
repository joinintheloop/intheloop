import { useEffect, useRef, useState } from 'react';
import {
  type AudioDevices,
  type AudioStatus,
  CLAUDE_VOICES,
  type ClaudeVoiceId,
  type SessionLinkInfo,
  type VoiceList,
} from '../../shared/ipc';
import { Skeleton, useDelayed } from './Loading';
import { MyAvatar } from './me';
import {
  cameraPrefs,
  cameras,
  media,
  nativeAudio,
  startCamera,
  stopCamera,
  useUiEvents,
} from './media';

/**
 * The screen before every meeting, held to the standard of a modern video call's pre-join:
 * see yourself (if you want), see the mic is hearing you, pick devices, test the speaker,
 * then join. The camera is optional and local: video is never sent or saved.
 */
export function PreJoin({
  link,
  loading = false,
  onJoin,
  onBack,
}: {
  link: SessionLinkInfo;
  /** The meeting's details are still on their way; `link` holds only the project so far. */
  loading?: boolean;
  onJoin: (opts: { bookingId?: string; muted: boolean }) => void;
  onBack: () => void;
}) {
  const [devices, setDevices] = useState<AudioDevices | null>(null);
  const [status, setStatus] = useState<AudioStatus | null>(null);
  const [level, setLevel] = useState(0);
  const [muted, setMuted] = useState(false);
  const [camOn, setCamOn] = useState(cameraPrefs.on);
  const [camList, setCamList] = useState<{ id: string; name: string }[]>([]);
  const [camError, setCamError] = useState('');
  const [testing, setTesting] = useState(false);
  const [voices, setVoices] = useState<VoiceList | null>(null);
  const [claude, setClaude] = useState<ClaudeVoiceId | null>(null);
  const [speech, setSpeech] = useState<{ state: string; fallback: boolean } | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const slow = useDelayed(loading);

  useUiEvents((e) => {
    if (e.type === 'mic') setLevel(e.level);
    if (e.type === 'audio') setStatus(e);
  });

  // The mic runs (level only, nothing sent) while this screen is up.
  useEffect(() => {
    let alive = true;
    void media.preview(true).then((s) => {
      if (!alive) return;
      setStatus(s);
      // Device names are only available once the mic is allowed.
      if (s.mic !== 'prompt') void media.devices().then(setDevices);
    });
    void media.voices?.().then((v) => alive && setVoices(v));
    void window.inloop.getVoice().then((v) => alive && setClaude(v.claude));
    return () => {
      alive = false;
      void media.preview(false);
    };
  }, []);

  // Dictation off means the Mac's recognizer refuses every word. Check on arrival and again
  // whenever the window comes back to the front (say, from System Settings).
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

  useEffect(() => {
    if (!camOn) {
      stopCamera();
      return;
    }
    let alive = true;
    setCamError('');
    startCamera()
      .then((stream) => {
        if (!alive) return;
        if (video.current) video.current.srcObject = stream;
        void cameras().then(setCamList);
      })
      .catch((err: Error) => {
        if (alive && !/cancelled/.test(err.message)) setCamError('Camera access is off.');
      });
    return () => {
      alive = false;
    };
  }, [camOn]);

  // macOS asks for the mic once; the tile says why before the system dialog appears.
  const allowMic = async () => {
    const s = await (media.allowMic?.() ?? media.preview(true));
    setStatus(s);
    void media.devices().then(setDevices);
  };

  const toggleCam = () => {
    cameraPrefs.on = !camOn;
    setCamOn(!camOn);
  };

  const testSpeaker = async () => {
    setTesting(true);
    await media.testSpeaker().catch(() => undefined);
    setTimeout(() => setTesting(false), 2500);
  };

  const when = link.when ? formatWhen(link.when) : '';
  const heading =
    link.status === 'booked'
      ? `Booked for ${when}`
      : link.status === 'held'
        ? 'This meeting already happened'
        : link.status === 'missing'
          ? 'This booking was moved or cancelled'
          : 'Ready to meet?';
  const ready = link.project.status === 'ready';
  const busy = link.project.status === 'building' || link.project.status === 'planning';
  const early = link.when && Date.parse(link.when) - Date.now() > 15 * 60_000;
  const readiness = busy
    ? 'Claude is still building. Joining now pauses the build; it picks up afterwards.'
    : ready && early
      ? 'Claude is ready now, so you can meet early.'
      : '';
  const work =
    link.project.prepared?.story && ready
      ? link.project.prepared.story
      : link.changes > 0
        ? `${link.changes} change${link.changes === 1 ? '' : 's'} built since last time, ready to show.`
        : link.project.lastMeeting
          ? 'Nothing new was built since last time, probably because the app was closed. Claude will offer to reschedule.'
          : 'Your first meeting: Claude will ask what you want to build.';
  const micState = status?.mic ?? 'off';
  const hearing = !muted && level > 0.02;

  return (
    <main className="prejoin">
      <section className="pj-left">
        <div className={`pj-tile${camOn && !camError ? ' video' : ''}`}>
          {camOn && (
            <video
              ref={video}
              autoPlay
              muted
              playsInline
              className="pj-video"
              hidden={Boolean(camError)}
            />
          )}
          {(!camOn || camError) && (
            <MyAvatar className="pj-avatar" level={level * 6} hearing={hearing} />
          )}
          {micState === 'prompt' && (
            <div className="pj-primer">
              <p className="pj-primer-title">Let Claude hear you</p>
              <p className="pj-primer-copy">
                Meetings are spoken, like a call. macOS will ask once for the microphone, then for
                speech recognition. Audio is transcribed on this Mac and never stored.
              </p>
              <button type="button" className="join" onClick={() => void allowMic()}>
                Allow microphone
              </button>
            </div>
          )}
          <p className="pj-tile-note">
            {camOn && !camError
              ? 'Only you see this. Video stays on this Mac and is never sent or saved.'
              : camError || 'Camera is off'}
          </p>
          <div className="pj-controls">
            <button
              type="button"
              className={`round${muted ? ' off' : ''}`}
              aria-pressed={!muted}
              aria-label={muted ? 'Turn on microphone' : 'Turn off microphone'}
              title={muted ? 'Join with the mic on' : 'Join muted'}
              onClick={() => setMuted((m) => !m)}
              // The level shows as a ring around the button, so the icon stays centred.
              style={{ '--lvl': muted ? 0 : Math.min(level * 6, 1) } as React.CSSProperties}
            >
              <MicIcon off={muted} />
            </button>
            <button
              type="button"
              className={`round${camOn ? '' : ' off'}`}
              aria-pressed={camOn}
              aria-label={camOn ? 'Turn off camera' : 'Turn on camera'}
              onClick={toggleCam}
            >
              <CamIcon off={!camOn} />
            </button>
          </div>
        </div>

        <div className="pj-devices">
          <DevicePicker
            label="Microphone"
            icon={<MicIcon />}
            options={devices?.inputs ?? []}
            value={devices?.input ?? ''}
            defaultName={devices?.input ? '' : (status?.input ?? '')}
            onChange={(id) => void media.select('input', id).then(setDevices)}
          />
          {media.outputSelectable && (
            <DevicePicker
              label="Speaker"
              icon={<SpeakerIcon />}
              options={devices?.outputs ?? []}
              value={devices?.output ?? ''}
              defaultName={devices?.output ? '' : (status?.output ?? '')}
              onChange={(id) => void media.select('output', id).then(setDevices)}
            />
          )}
          {camOn && camList.length > 1 && (
            <DevicePicker
              label="Camera"
              icon={<CamIcon />}
              options={camList}
              value={cameraPrefs.deviceId}
              onChange={(id) => {
                cameraPrefs.deviceId = id;
                stopCamera();
                setCamOn(false);
                setTimeout(() => setCamOn(true), 0);
              }}
            />
          )}
          {claude && (
            <label className="picker">
              <span className="picker-icon" aria-hidden="true">
                <VoiceIcon />
              </span>
              <span className="sr-only">Claude's voice</span>
              <select
                value={claude}
                onChange={(e) => {
                  const id = e.target.value as ClaudeVoiceId;
                  setClaude(id);
                  void window.inloop.setVoice({ claude: id });
                  void window.inloop.previewClaudeVoice(id);
                }}
              >
                {CLAUDE_VOICES.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.id === 'mac' ? v.name : `${v.name} (natural)`}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            className="quiet small"
            onClick={() => void testSpeaker()}
            disabled={testing}
          >
            {testing ? 'Playing…' : 'Test speaker'}
          </button>
        </div>

        <AudioLine status={status} muted={muted} />
        {speech?.state === 'dictation-off' && (
          <DictationOff
            fallback={speech.fallback}
            onCheck={() => void media.checkSpeech?.().then(setSpeech)}
          />
        )}
        {claude === 'mac' && voices?.quality === 'basic' && (
          <p className="audio-line">
            Claude is using a basic voice.{' '}
            <button type="button" className="link" onClick={() => void media.openVoiceSettings?.()}>
              Get a natural voice
            </button>{' '}
            <span className="audio-devices">
              (free: Accessibility, Spoken Content, System voice, Manage voices; pick one marked
              Premium)
            </span>
          </p>
        )}
      </section>

      <section className="pj-right">
        <p className="prejoin-project">{link.project.title}</p>
        {/* A fast answer never shows the loading words; the space stays so nothing jumps. */}
        <h1 className={loading && !slow ? 'wait-hidden' : undefined}>
          {loading ? 'Getting your meeting ready' : heading}
        </h1>
        {loading ? (
          <Skeleton lines={2} className="pj-loading" label="Loading what changed since last time" />
        ) : null}
        {!loading && readiness && (
          <p className={`prejoin-ready${busy ? ' busy' : ''}`}>
            <i aria-hidden="true" />
            {readiness}
          </p>
        )}
        {!loading && <p className="prejoin-work">{work}</p>}
        {link.agenda.length > 0 && (
          <ol className="agenda prejoin-agenda">
            {link.agenda.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ol>
        )}
        <div className="prejoin-actions">
          <button
            type="button"
            className="join"
            disabled={loading || micState === 'error'}
            onClick={() => {
              void media.preview(false);
              onJoin({ ...(link.status === 'booked' && { bookingId: link.meetingId }), muted });
            }}
          >
            {busy
              ? 'Join anyway'
              : link.status === 'booked' || link.status === 'now'
                ? 'Join now'
                : 'Start a meeting'}
          </button>
          <button
            type="button"
            className="quiet"
            onClick={() => {
              stopCamera();
              onBack();
            }}
          >
            Not yet
          </button>
        </div>
        <p className="footnote">
          To interrupt Claude, just speak up. Audio is transcribed on this Mac and Claude never sees
          your video.
        </p>
      </section>
    </main>
  );
}

/** Dictation is off, so the Mac won't turn speech into text: what that means and how to fix it. */
function DictationOff({ fallback, onCheck }: { fallback: boolean; onCheck: () => void }) {
  return (
    <div className={`dictation-off${fallback ? '' : ' blocking'}`} role="alert">
      <p className="dictation-off-title">
        {fallback
          ? 'Turn on Dictation for faster replies'
          : 'Turn on Dictation so Claude can hear you'}
      </p>
      <p className="dictation-off-copy">
        {fallback
          ? 'Dictation is off on this Mac, so a slower fallback is turning your speech into text.'
          : "Dictation is off on this Mac, so it can't turn your speech into text. Until it's on, type in the meeting instead."}
      </p>
      <ol>
        <li>Open Keyboard settings.</li>
        <li>
          Turn on <b>Dictation</b>, and confirm if macOS asks.
        </li>
        <li>Come back here. This updates by itself.</li>
      </ol>
      <div className="dictation-off-actions">
        <button type="button" onClick={() => void media.openSettings('dictation')}>
          Open Keyboard settings
        </button>
        <button type="button" className="quiet" onClick={onCheck}>
          Check again
        </button>
      </div>
    </div>
  );
}

/** One plain sentence about what the mic will do, like a call's "your mic is working". */
export function AudioLine({ status, muted }: { status: AudioStatus | null; muted: boolean }) {
  if (!status) return <p className="audio-line">Checking your microphone…</p>;
  if (status.mic === 'prompt') {
    return <p className="audio-line">The microphone isn't on yet.</p>;
  }
  if (status.mic === 'denied') {
    return (
      <p className="audio-line warn">
        Microphone access is off, so you'll need to type.{' '}
        {nativeAudio && (
          <button
            type="button"
            className="link"
            onClick={() => void media.openSettings('microphone')}
          >
            Open System Settings
          </button>
        )}
      </p>
    );
  }
  if (status.mic === 'error') {
    return <p className="audio-line warn">The microphone couldn't start. Try another one above.</p>;
  }
  if (muted) return <p className="audio-line">You'll join muted. Unmute any time with ⌘D.</p>;
  return (
    <p className="audio-line">
      {status.echoCancellation
        ? 'You can talk over Claude at any time.'
        : status.bargeIn
          ? 'To interrupt Claude, just speak up. Headphones make it easier.'
          : 'Claude stops listening while it talks. Wait for it to finish, or press Esc to cut in.'}
      {status.input && <span className="audio-devices"> Using {status.input}.</span>}
    </p>
  );
}

function DevicePicker(props: {
  label: string;
  icon: React.ReactNode;
  options: { id: string; name: string }[];
  value: string;
  /** The system default's name, so the picker says what it's actually using. */
  defaultName?: string;
  onChange: (id: string) => void;
}) {
  return (
    <label className="picker">
      <span className="picker-icon" aria-hidden="true">
        {props.icon}
      </span>
      <span className="sr-only">{props.label}</span>
      <select value={props.value} onChange={(e) => props.onChange(e.target.value)}>
        <option value="">
          {props.defaultName ? `Default: ${props.defaultName}` : 'System default'}
        </option>
        {props.options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Three bars that move with your voice, inside the mic button (as in a video call). */
export function Bars({ level }: { level: number }) {
  const v = Math.min(level * 10, 1);
  return (
    <span className="bars" aria-hidden="true">
      {[0.6, 1, 0.75].map((k, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed three bars
        <i key={i} style={{ transform: `scaleY(${0.25 + v * k * 0.75})` }} />
      ))}
    </span>
  );
}

export function MicIcon({ off = false }: { off?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z"
      />
      {off && <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M4 4l16 16" />}
    </svg>
  );
}

export function CamIcon({ off = false }: { off?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path
        fill="currentColor"
        d="M15 8v8H5V8h10m1-2H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3.5l4 4v-11l-4 4V7a1 1 0 0 0-1-1Z"
      />
      {off && <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M4 4l16 16" />}
    </svg>
  );
}

function VoiceIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path
        fill="currentColor"
        d="M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0 2c-2.7 0-8 1.3-8 4v2h16v-2c0-2.7-5.3-4-8-4Zm7.8-9.6-1.3 1.3a4 4 0 0 1 0 4.6l1.3 1.3a5.8 5.8 0 0 0 0-7.2ZM19.4 2l-1.3 1.3a7.6 7.6 0 0 1 0 10.4l1.3 1.3a9.4 9.4 0 0 0 0-13Z"
      />
    </svg>
  );
}

function SpeakerIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path
        fill="currentColor"
        d="M3 9v6h4l5 5V4L7 9H3Zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05A4.5 4.5 0 0 0 16.5 12ZM14 3.23v2.06a7 7 0 0 1 0 13.42v2.06a9 9 0 0 0 0-17.54Z"
      />
    </svg>
  );
}

export function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
