import { useEffect, useRef, useState } from 'react';
import type {
  AudioStatus,
  ClaudeVoiceId,
  SessionLinkInfo,
  SpeechCheck,
  VoiceList,
} from '../../shared/ipc';
import { formatWhen } from '../../shared/when';
import {
  CameraChip,
  ClaudeVoiceMenu,
  DeviceChip,
  SpeakerChip,
  useAudioDevices,
  useVoicePreview,
} from './AudioControls';
import { type ClaudeBlock, claudeBlock } from './account-ready';
import {
  CAMERA_PROBLEM_TEXT,
  type CameraProblem,
  cameraProblem,
  deviceMenu,
  fallbackNotice,
  joinsTalking,
  type Readiness,
  readiness,
} from './audio-state';
import { OpenO, Wordmark } from './brand';
import { firstMeeting } from './home-logic';
import { CamIcon, MicIcon, SpeakerIcon } from './icons';
import { Skeleton, useDelayed } from './Loading';
import { MenuButton } from './MenuButton';
import { MyAvatar } from './me';
import {
  cameraPrefs,
  cameraRoute,
  cameras,
  media,
  nativeAudio,
  startCamera,
  stopCamera,
  useUiEvents,
} from './media';
import { PersonDisc } from './Sharing';
import { possessive } from './sharing-logic';
import { ClaudeTip, showPhoneTip, useTip } from './Tips';
import { YourLook } from './YourLook';

/**
 * The screen before every meeting, held to the standard of a modern video call's pre-join (Meet's
 * in particular): your tile with the mic, camera and Claude's-voice buttons on it, small device
 * chips under it, and the meeting and Join on the right. The camera is optional and local: video
 * is never sent or saved.
 */
export function PreJoin({
  link,
  loading = false,
  onJoin,
  onBack,
  onConnect,
}: {
  link: SessionLinkInfo;
  /** The meeting's details are still on their way; `link` holds only the project so far. */
  loading?: boolean;
  /** `talk`: false joins without the mic, to listen or read and type (#25). */
  onJoin: (opts: { bookingId?: string; talk: boolean }) => void;
  onBack: () => void;
  /** Opens Connect Claude, when this Mac can't reach Claude yet. */
  onConnect?: () => void;
}) {
  // A meeting can't start without Claude connected; say so here, not as a failed meeting.
  const [block, setBlock] = useState<ClaudeBlock | null>(null);
  useEffect(() => {
    const check = () =>
      void window.inloop.account
        ?.status()
        .then((s) => setBlock(claudeBlock(s)))
        .catch(() => undefined);
    check();
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, []);
  const audio = useAudioDevices();
  const { devices } = audio;
  const [status, setStatus] = useState<AudioStatus | null>(null);
  const [level, setLevel] = useState(0);
  // How you join, as the two buttons the meeting has: the mic (off: you type) and Claude's voice
  // (off: it writes). Both are remembered.
  const [talk, setTalk] = useState(true);
  const [speak, setSpeak] = useState(true);
  // The remembered choice has loaded (so the mic isn't started only to stop again).
  const [choiceLoaded, setChoiceLoaded] = useState(false);
  const [camOn, setCamOn] = useState(cameraPrefs.on);
  const [camList, setCamList] = useState<{ id: string; name: string }[]>([]);
  // The chosen camera, in state so the chip follows a pick even while the camera is off.
  const [camId, setCamId] = useState(cameraPrefs.deviceId);
  const [camProblem, setCamProblem] = useState<CameraProblem | null>(null);
  // The saved camera wasn't there: the name of the one used instead.
  const [camFallback, setCamFallback] = useState('');
  // Bumped to start the camera again (Try again, or back from System Settings).
  const [camTry, setCamTry] = useState(0);
  const [voices, setVoices] = useState<VoiceList | null>(null);
  const [claude, setClaude] = useState<ClaudeVoiceId | null>(null);
  const [speech, setSpeech] = useState<SpeechCheck | null>(null);
  const voicePreview = useVoicePreview();
  const video = useRef<HTMLVideoElement>(null);
  const slow = useDelayed(loading);

  useUiEvents((e) => {
    if (e.type === 'mic') setLevel(e.level);
    if (e.type === 'audio') setStatus(e);
    if (e.type === 'devices-changed') recheck.current();
  });

  useEffect(() => {
    let alive = true;
    void media.voices?.().then((v) => alive && setVoices(v));
    void cameras().then((c) => alive && setCamList(c));
    void window.inloop.getVoice().then((v) => {
      if (!alive) return;
      setClaude(v.claude);
      setSpeak(v.speak);
      setTalk(v.talk !== false);
      setChoiceLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  // With the mic on, it runs (level only, nothing sent) while this screen is up. Joining without
  // it never starts it, so nothing is captured and macOS never asks.
  useEffect(() => {
    if (!choiceLoaded) return;
    let alive = true;
    if (!talk) {
      void media.preview(false).then((s) => alive && setStatus(s));
      setLevel(0);
      return () => {
        alive = false;
      };
    }
    void media.preview(true).then((s) => {
      if (!alive) return;
      setStatus(s);
      // Device names are only available once the mic is allowed (in Electron).
      if (s.mic !== 'prompt') audio.refresh();
    });
    return () => {
      alive = false;
      void media.preview(false);
    };
  }, [talk, choiceLoaded, audio.refresh]);

  const chooseTalk = (on: boolean) => {
    setTalk(on);
    void window.inloop.setVoice({ talk: on });
  };
  const chooseSpeak = (on: boolean) => {
    setSpeak(on);
    void window.inloop.setVoice({ speak: on });
  };

  const checkSpeech = () => void media.checkSpeech?.().then(setSpeech);
  // Speech recognition is checked on arrival; the shell asks again when the app comes back to
  // the front (say, from System Settings), and Electron's window on focus.
  useEffect(() => {
    if (!media.checkSpeech) return;
    let alive = true;
    void media.checkSpeech().then((s) => alive && setSpeech(s));
    const onFocus = () => !nativeAudio && recheck.current();
    window.addEventListener('focus', onFocus);
    return () => {
      alive = false;
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  /**
   * Back from System Settings, a device plugged in, a permission answered: look again at
   * everything that could have changed (Codex 13). A refused or failed mic gets another try, so
   * granting access there works without leaving this screen; one that's running is left alone.
   */
  const recheck = useRef(() => {});
  recheck.current = () => {
    checkSpeech();
    void cameras().then(setCamList);
    if (choiceLoaded && talk && status && ['denied', 'error', 'prompt'].includes(status.mic)) {
      void media.preview(true).then(setStatus);
    }
    if (camOn && camProblem) setCamTry((n) => n + 1);
  };

  useEffect(() => {
    // camTry: Try again, or back from System Settings, starts it once more.
    void camTry;
    if (!camOn) {
      stopCamera();
      setCamProblem(null);
      setCamFallback('');
      return;
    }
    let alive = true;
    setCamProblem(null);
    startCamera()
      .then((stream) => {
        if (!alive) return;
        if (video.current) video.current.srcObject = stream;
        setCamFallback(
          cameraRoute.fellBack ? (stream.getVideoTracks()[0]?.label ?? 'the system camera') : '',
        );
        // Names come with access, so list them again now.
        void cameras().then(setCamList);
      })
      .catch((err: Error) => {
        if (alive && !/cancelled/.test(err.message)) setCamProblem(cameraProblem(err));
      });
    return () => {
      alive = false;
    };
  }, [camOn, camTry]);

  // macOS asks for the mic once; the tile says why before the system dialog appears.
  const allowMic = async () => {
    const s = await (media.allowMic?.() ?? media.preview(true));
    setStatus(s);
    audio.refresh();
    checkSpeech();
  };
  const retryMic = () => void media.preview(true).then(setStatus);

  const toggleCam = () => {
    cameraPrefs.on = !camOn;
    setCamOn(!camOn);
  };
  const chooseCamera = (id: string) => {
    cameraPrefs.deviceId = id;
    cameraPrefs.name = camList.find((c) => c.id === id)?.name ?? '';
    setCamId(id);
    if (!camOn) return;
    stopCamera();
    setCamTry((n) => n + 1);
  };

  const chooseVoice = (id: ClaudeVoiceId) => {
    setClaude(id);
    void window.inloop.setVoice({ claude: id });
    void voicePreview.play(id);
  };

  // A catch-up on work done on another Mac (ADR-091): a few minutes on what came in, whatever
  // this Mac's own build is doing.
  const catchUp = link.kind === 'catch-up' ? link.catchUp : undefined;
  const isCatchUp = link.kind === 'catch-up';
  const ready = link.project.status === 'ready' || isCatchUp;
  const busy =
    !isCatchUp && (link.project.status === 'building' || link.project.status === 'planning');
  // Paired, and a meeting the phone's Meet now would start: say you can take it there (ADR-066).
  const phoneTip = useTip('prejoin', { meetable: ready && !loading });
  const early = Boolean(link.when) && Date.parse(link.when ?? '') - Date.now() > 15 * 60_000;
  const when = link.when ? formatWhen(link.when) : '';
  // A loop's first meeting says what it is, as the sheet and the loop's page did (ADR-107).
  const first =
    !isCatchUp && (link.status === 'now' || link.status === 'booked')
      ? firstMeeting(link.project)
      : undefined;
  // What this meeting is, under the project's name: when, and whether Claude is ready (P1).
  const subline: { text: string; dot?: 'ready' | 'busy' } = isCatchUp
    ? { text: `${link.project.title} · about ${catchUp?.minutes ?? 5} minutes`, dot: 'ready' }
    : link.status === 'held'
      ? { text: 'This meeting already happened' }
      : link.status === 'missing'
        ? { text: 'This booking was moved or cancelled' }
        : busy
          ? {
              text: `${when ? `${when} · ` : ''}Claude is still building. Joining pauses it until you're done.`,
              dot: 'busy',
            }
          : ready
            ? { text: when ? (early ? `${when} · Ready early` : when) : 'Ready now', dot: 'ready' }
            : first
              ? { text: when ? `${when} · about ten minutes` : first.when, dot: 'ready' }
              : { text: when };
  const work = isCatchUp
    ? catchUp
      ? `Claude walks you through what was built and decided on ${catchUp.mac}, and why. Say what you think; it goes in the feedback.`
      : 'Claude walks you through what was built and decided on the other Mac, and why.'
    : link.project.prepared?.story && ready
      ? link.project.prepared.story
      : link.changes > 0
        ? `${link.changes} change${link.changes === 1 ? '' : 's'} built since last time, ready to show.`
        : link.project.lastMeeting
          ? 'Nothing new was built since last time. Claude will offer to reschedule.'
          : (first?.story ??
            (link.project.startedFrom
              ? `Your first meeting: you check the charter from ${link.project.startedFrom.name ? `“${link.project.startedFrom.name}”` : 'the starting point'} with Claude and make it yours.`
              : 'Your first meeting: Claude asks what you want to make, then you agree how to work.'));
  // A booking's agenda, or the kickoff's parts for a first meeting.
  const agenda = link.agenda.length > 0 ? link.agenda : (first?.agenda ?? []);

  const state = readiness({ talk, status, speech });
  const usingMic = joinsTalking(state);
  const hearing = usingMic && level > 0.02;
  const camShowing = camOn && !camProblem;

  const micMenu = deviceMenu(devices, 'input', status?.input);
  const speakerMenu = deviceMenu(devices, 'output', status?.output);
  // One line under the chips for what just went wrong or changed, most pressing first.
  const notice =
    audio.failed ||
    (voicePreview.state === 'failed' ? "Couldn't play the test. Try another speaker." : '') ||
    fallbackNotice(micMenu) ||
    (media.outputSelectable ? fallbackNotice(speakerMenu) : '') ||
    (camShowing && camFallback
      ? `${cameraPrefs.name || 'Your chosen camera'} isn't connected. Using ${camFallback}.`
      : '');

  const micTip =
    state.kind === 'denied'
      ? 'Microphone access is off: you can still join and type'
      : state.kind === 'no-speech'
        ? "Speech recognition isn't working: you'll type this time"
        : state.kind === 'error'
          ? 'Try the microphone again'
          : usingMic
            ? "Join without the mic: you'll type"
            : 'Use the mic';

  return (
    <main className="prejoin">
      <section className="pj-left">
        <div className={`pj-tile${camShowing ? ' video' : ''}`}>
          {camOn && (
            <video
              ref={video}
              autoPlay
              muted
              playsInline
              className="pj-video"
              hidden={Boolean(camProblem)}
            />
          )}
          {!camShowing && <MyAvatar className="pj-avatar" level={level * 6} hearing={hearing} />}
          {state.kind === 'prompt' && (
            <div className="pj-primer">
              <p className="pj-primer-title">Let Claude hear you</p>
              <p className="pj-primer-copy">
                Meetings are spoken, like a call. macOS will ask once for the microphone, then for
                speech recognition. Audio is transcribed on this Mac and never stored.
              </p>
              <button type="button" className="join" onClick={() => void allowMic()}>
                Allow microphone
              </button>
              <button type="button" className="link pj-type" onClick={() => chooseTalk(false)}>
                Type instead
              </button>
            </div>
          )}
          {state.kind !== 'prompt' && <YourLook />}
          <TileNote
            camOn={camOn}
            showing={camShowing}
            problem={camProblem}
            onRetry={() => setCamTry((n) => n + 1)}
          />
          <div className="pj-controls">
            <button
              type="button"
              className={`round${usingMic ? '' : ' off'}`}
              aria-pressed={usingMic}
              disabled={state.kind === 'denied' || state.kind === 'no-speech'}
              aria-label={
                state.kind === 'error'
                  ? 'Try the microphone again'
                  : usingMic
                    ? 'Join without the mic'
                    : 'Use the mic'
              }
              data-tip={micTip}
              onClick={() => (state.kind === 'error' ? retryMic() : chooseTalk(!talk))}
              // The level shows as a ring around the button, so the icon stays centred.
              style={{ '--lvl': usingMic ? Math.min(level * 6, 1) : 0 } as React.CSSProperties}
            >
              <MicIcon off={!usingMic} />
            </button>
            <button
              type="button"
              className={`round${camOn ? '' : ' off'}`}
              aria-pressed={camOn}
              aria-label={camOn ? 'Turn off camera' : 'Turn on camera'}
              data-tip={camOn ? 'Turn off camera' : 'Turn on camera'}
              onClick={toggleCam}
            >
              <CamIcon off={!camOn} />
            </button>
            <span className="pj-voice">
              <button
                type="button"
                // Amber, not red: sound off is a choice, not a fault (the meeting's bar does the same).
                className={`round${speak ? '' : ' voice-off'}`}
                aria-pressed={speak}
                aria-label={speak ? "Turn off Claude's voice" : "Turn on Claude's voice"}
                data-tip={
                  speak ? "Turn off Claude's voice" : "Claude's voice is off: it writes instead"
                }
                onClick={() => chooseSpeak(!speak)}
              >
                <SpeakerIcon off={!speak} />
              </button>
              {claude && <ClaudeVoiceMenu compact value={claude} onChange={chooseVoice} />}
            </span>
          </div>
        </div>

        <div className="device-chips">
          <DeviceChip
            kind="input"
            menu={micMenu}
            disabled={!devices?.inputs.length}
            onSelect={(id, name) => void audio.select('input', id, name)}
          />
          <SpeakerChip
            menu={speakerMenu}
            selectable={Boolean(media.outputSelectable)}
            testing={voicePreview.state === 'playing'}
            onSelect={(id, name) => void audio.select('output', id, name)}
            onTest={() => void voicePreview.play(claude ?? 'mac')}
            onStop={voicePreview.stop}
          />
          <CameraChip cameras={camList} value={camId} onChange={chooseCamera} />
        </div>

        <ModeLine state={state} speak={speak} status={status} onRetry={retryMic} />
        {notice && (
          <p className="audio-line pj-notice" role="status">
            {notice}
          </p>
        )}

        {state.kind === 'no-speech' && state.reason === 'dictation-off' && (
          <DictationOff fallback={false} onCheck={checkSpeech} />
        )}
        {state.kind === 'ready' && state.slow && <DictationOff fallback onCheck={checkSpeech} />}
        {state.kind === 'no-speech' && state.reason !== 'dictation-off' && (
          <SpeechOff permission={state.reason === 'permission'} onCheck={checkSpeech} />
        )}
        {speak && claude === 'mac' && voices?.quality === 'basic' && (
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
        {/* The Open O beside the meeting's details: faint, cropped by a narrow window. */}
        <OpenO size={320} className="oo-field pj-field" />
        <p className="pj-brand">
          <Wordmark height={21} />
        </p>
        {/* The project never changes, so the heading never jumps when the details land (P1). */}
        {isCatchUp ? (
          <h1 className="pj-catchup-title">
            {catchUp && <PersonDisc person={catchUp.person} size={40} />}
            {catchUp ? `Catch up on ${possessive(catchUp.person.name)} work` : 'Catch up'}
          </h1>
        ) : (
          <h1>{link.project.title}</h1>
        )}
        <p
          className={`pj-when${subline.dot ? ` ${subline.dot}` : ''}${loading ? ' wait-hidden' : ''}`}
        >
          {subline.dot && <i aria-hidden="true" />}
          {loading ? ' ' : subline.text || ' '}
        </p>
        {loading ? (
          <Skeleton
            lines={2}
            className={`pj-loading${slow ? '' : ' wait-hidden'}`}
            label="Loading what changed since last time"
          />
        ) : (
          <p className="prejoin-work">{work}</p>
        )}
        {!loading && agenda.length > 0 && (
          <ol className="agenda prejoin-agenda">
            {agenda.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ol>
        )}
        {block && onConnect && (
          <p className="audio-line warn" role="status">
            Claude isn’t connected on this Mac yet, so the meeting can’t start.
          </p>
        )}
        <div className="prejoin-actions">
          {block && onConnect && (
            <button
              type="button"
              className="join"
              onClick={() => {
                voicePreview.stop();
                void media.preview(false);
                onConnect();
              }}
            >
              Connect Claude
            </button>
          )}
          <button
            type="button"
            className="join"
            hidden={Boolean(block && onConnect)}
            data-tip-anchor="join"
            disabled={loading}
            onClick={() => {
              voicePreview.stop();
              void media.preview(false);
              onJoin({
                ...(!isCatchUp && link.status === 'booked' && { bookingId: link.meetingId }),
                talk: usingMic,
              });
            }}
          >
            {isCatchUp
              ? 'Join catch-up'
              : busy
                ? 'Join anyway'
                : link.status === 'booked' || link.status === 'now'
                  ? 'Join now'
                  : 'Start a meeting'}
          </button>
          <button
            type="button"
            className="quiet"
            onClick={() => {
              voicePreview.stop();
              stopCamera();
              onBack();
            }}
          >
            Not now
          </button>
        </div>
        {phoneTip && (
          <ClaudeTip
            tip={phoneTip}
            prefer={['below', 'right']}
            onShowMe={() => showPhoneTip(phoneTip)}
          />
        )}
        <p className="footnote">
          {usingMic
            ? 'Audio is turned into text on this Mac and never stored.'
            : 'Click Next on the stage to move on. Esc stops Claude.'}
          {camShowing && ' Claude never sees your video.'}
        </p>
      </section>
    </main>
  );
}

/** The tile's top line: what the camera is doing, and the repair when it can't start (Codex 14). */
function TileNote(props: {
  camOn: boolean;
  showing: boolean;
  problem: CameraProblem | null;
  onRetry: () => void;
}) {
  const { problem } = props;
  if (!props.camOn) return <p className="pj-tile-note">Camera is off</p>;
  if (props.showing) {
    return <p className="pj-tile-note">Only you see this. Video stays on this Mac.</p>;
  }
  if (!problem) return null;
  return (
    <p className="pj-tile-note" role="status">
      {CAMERA_PROBLEM_TEXT[problem]}{' '}
      {problem === 'denied' && nativeAudio && (
        <button type="button" className="link" onClick={() => void media.openSettings('camera')}>
          Open Camera Settings
        </button>
      )}
      {(problem === 'busy' || problem === 'failed') && (
        <button type="button" className="link" onClick={props.onRetry}>
          Try again
        </button>
      )}
    </p>
  );
}

/** Dictation is off, so the Mac won't turn speech into text: what that means and how to fix it. */
function DictationOff({ fallback, onCheck }: { fallback: boolean; onCheck: () => void }) {
  return (
    <div className={`dictation-off${fallback ? '' : ' blocking'}`} role="alert">
      <p className="dictation-off-title">
        {fallback
          ? 'Turn on Dictation for faster replies'
          : 'Your microphone works, but Dictation is off'}
      </p>
      <p className="dictation-off-copy">
        {fallback
          ? 'Dictation is off on this Mac, so a slower fallback is turning your speech into text.'
          : "So this Mac can't turn your speech into text, and you'll join and type. Turn it on to talk."}
      </p>
      <ol>
        <li>Open Keyboard settings.</li>
        <li>
          Turn on <b>Dictation</b>, and confirm if macOS asks.
        </li>
        <li>Come back here. This updates by itself.</li>
      </ol>
      <div className="dictation-off-actions">
        <button
          type="button"
          className="primary small"
          onClick={() => void media.openSettings('dictation')}
        >
          Open Keyboard settings
        </button>
        <button type="button" className="quiet small" onClick={onCheck}>
          Check again
        </button>
      </div>
    </div>
  );
}

/**
 * Speech recognition is refused or missing, and there's no fallback: the mic works, but nothing
 * would understand it, so this join is typed (Codex 12).
 */
function SpeechOff({ permission, onCheck }: { permission: boolean; onCheck: () => void }) {
  return (
    <div className="dictation-off blocking" role="alert">
      <p className="dictation-off-title">
        Your microphone works, but speech recognition is {permission ? 'off' : 'unavailable'}
      </p>
      <p className="dictation-off-copy">
        {permission
          ? "So Claude can't understand what you say, and you'll join and type. Allow In the Loop under Speech Recognition to talk."
          : "This Mac can't turn speech into text right now, so you'll join and type."}
      </p>
      <div className="dictation-off-actions">
        {permission && nativeAudio && (
          <button
            type="button"
            className="primary small"
            onClick={() => void media.openSettings('speech')}
          >
            Open Speech Recognition settings
          </button>
        )}
        <button type="button" className="quiet small" onClick={onCheck}>
          Check again
        </button>
      </div>
    </div>
  );
}

/**
 * How you'll take part, in one line under the chips: the mic and voice buttons together name a
 * mode, so someone without a mic sees at a glance that the meeting still works.
 */
function ModeLine(props: {
  state: Readiness;
  speak: boolean;
  status: AudioStatus | null;
  onRetry: () => void;
}) {
  const { state, speak, status } = props;
  const listenOrRead = speak ? (
    <>
      <b>You'll listen and type.</b> Claude talks; you reply in the chat.
    </>
  ) : (
    <>
      <b>Sound is off.</b> Claude writes in the chat and you type back.
    </>
  );
  switch (state.kind) {
    case 'checking':
      return <p className="audio-line mode">Checking your microphone…</p>;
    case 'prompt':
      return <p className="audio-line mode">The microphone isn't on yet.</p>;
    case 'off':
    case 'no-speech':
      return <p className="audio-line mode">{listenOrRead}</p>;
    case 'denied':
      return (
        <p className="audio-line mode warn">
          Microphone access is off, so you'll type.{' '}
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
    case 'error':
      return (
        <p className="audio-line mode warn">
          The microphone couldn't start.{' '}
          <button type="button" className="link" onClick={props.onRetry}>
            Try again
          </button>{' '}
          or pick another one.
        </p>
      );
    case 'ready':
      if (!speak) {
        return (
          <p className="audio-line mode">
            <b>You talk, Claude writes.</b> Its replies show as text.
          </p>
        );
      }
      return (
        <p className="audio-line mode">
          {status?.echoCancellation
            ? 'You can talk over Claude at any time.'
            : status?.bargeIn
              ? 'To interrupt Claude, just speak up. Headphones make it easier.'
              : 'Claude stops listening while it talks. Press Esc to cut in.'}
        </p>
      );
  }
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
  // Only the meeting passes muted: there, typing anywhere goes to the chat.
  if (muted) return <p className="audio-line">You're muted. Type to chat, or unmute with ⌘D.</p>;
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

/**
 * A device picker as a full-width pill (onboarding): each device once, with the system's default
 * marked on its own row (`deviceMenu`).
 */
export function DevicePicker(props: {
  label: string;
  icon?: React.ReactNode;
  kind: 'input' | 'output';
  devices: Parameters<typeof deviceMenu>[0];
  /** The name the shell reports for the device in use. */
  inUse?: string;
  onChange: (id: string) => void;
  className?: string;
}) {
  const menu = deviceMenu(props.devices, props.kind, props.inUse);
  return (
    <MenuButton
      className={`picker${props.className ? ` ${props.className}` : ''}`}
      label={props.label}
      icon={props.icon}
      value={menu.value}
      options={menu.options}
      onChange={props.onChange}
    />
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
