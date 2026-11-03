/**
 * The audio and camera controls the pre-join screen shows under your tile, built to be reused
 * by the Audio and voice settings: small chips that name the device in use (Meet's pre-join),
 * Test as a tiny action on the speaker chip, and Claude's voice as a menu on its own control.
 * The decisions behind them (each device once, the default marked, a visible fallback) live in
 * audio-state.ts.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { type AudioDevices, CLAUDE_VOICES, type ClaudeVoiceId } from '../../shared/ipc';
import { type DeviceMenu, deviceMenu } from './audio-state';
import { CamIcon, MicIcon, SpeakerIcon } from './icons';
import { MenuButton } from './MenuButton';
import { media, useUiEvents } from './media';

type Kind = 'input' | 'output';
const NOUN: Record<Kind, string> = { input: 'microphone', output: 'speaker' };

/**
 * The audio devices, kept current: loaded once, again whenever the shell says something changed
 * (a device plugged in or out, the app back from System Settings), and after each pick. A pick
 * the shell couldn't make comes back as `failed`, with the device still in use.
 */
export function useAudioDevices() {
  const [devices, setDevices] = useState<AudioDevices | null>(null);
  const [failed, setFailed] = useState('');
  const refresh = useCallback(() => {
    void media
      .devices()
      .then(setDevices)
      .catch(() => undefined);
  }, []);
  useEffect(() => refresh(), [refresh]);
  useUiEvents((e) => {
    if (e.type === 'devices-changed') refresh();
  });
  const select = useCallback(async (kind: Kind, id: string, name: string) => {
    const d = await media.select(kind, id).catch(() => null);
    if (d) setDevices(d);
    const ok = d && d.failed !== kind;
    const using = d ? deviceMenu(d, kind).label : '';
    setFailed(ok ? '' : `Couldn't switch to ${name}.${using ? ` Still using ${using}.` : ''}`);
  }, []);
  return { devices, refresh, select, failed, setDevices };
}

/** A device chip: an icon, the device's name (truncated), and a menu of the others. */
export function DeviceChip(props: {
  kind: Kind;
  menu: DeviceMenu;
  onSelect: (id: string, name: string) => void;
  disabled?: boolean;
}) {
  const { kind, menu } = props;
  const label = kind === 'input' ? 'Microphone' : 'Speaker';
  return (
    <MenuButton
      className="chip-picker"
      label={label}
      icon={kind === 'input' ? <MicIcon /> : <SpeakerIcon />}
      value={menu.value}
      options={menu.options}
      disabled={props.disabled}
      tip={`${label}: ${menu.label}`}
      onChange={(id) =>
        props.onSelect(id, menu.options.find((o) => o.value === id)?.label ?? `that ${NOUN[kind]}`)
      }
    />
  );
}

/** The camera chip: the cameras by name, or "No camera" when there's none. */
export function CameraChip(props: {
  cameras: { id: string; name: string }[];
  value: string;
  onChange: (id: string) => void;
}) {
  const { cameras } = props;
  const value = cameras.some((c) => c.id === props.value) ? props.value : (cameras[0]?.id ?? '');
  const current = cameras.find((c) => c.id === value);
  return (
    <MenuButton
      className={`chip-picker${cameras.length === 0 ? ' fixed' : ''}`}
      label="Camera"
      icon={<CamIcon />}
      value={value}
      placeholder="No camera"
      options={cameras.map((c) => ({ value: c.id, label: c.name }))}
      disabled={cameras.length === 0}
      tip={current ? `Camera: ${current.name}` : undefined}
      onChange={props.onChange}
    />
  );
}

/**
 * Plays Claude's chosen voice through the chosen speaker, and knows when it has finished: the
 * promise settles when the shell reports the sample played (or failed), not after a guess.
 * Leaving the screen stops it.
 */
export function useVoicePreview() {
  const [state, setState] = useState<'idle' | 'playing' | 'failed'>('idle');
  const gen = useRef(0);
  const playing = useRef(false);
  const stop = useCallback(() => {
    gen.current++;
    setState('idle');
    if (!playing.current) return;
    playing.current = false;
    void window.inloop.stopSpeaking().catch(() => undefined);
  }, []);
  useEffect(
    () => () => {
      if (playing.current) void window.inloop.stopSpeaking().catch(() => undefined);
    },
    [],
  );
  const play = useCallback(async (id: ClaudeVoiceId) => {
    const g = ++gen.current;
    playing.current = true;
    setState('playing');
    try {
      await window.inloop.previewClaudeVoice(id);
      if (g === gen.current) setState('idle');
    } catch {
      if (g === gen.current) setState('failed');
    } finally {
      if (g === gen.current) playing.current = false;
    }
  }, []);
  return { state, play, stop };
}

/** The speaker chip with Test inside it, as one pill: [🔊 MacBook Pro Speakers ▾ | Test]. */
export function SpeakerChip(props: {
  menu: DeviceMenu;
  onSelect: (id: string, name: string) => void;
  /** Omitted where the shell can't pick the speaker (Electron): Test alone. */
  selectable: boolean;
  testing: boolean;
  onTest: () => void;
  onStop: () => void;
}) {
  return (
    <div className={`chip-group${props.selectable ? '' : ' test-only'}`}>
      {props.selectable && <DeviceChip kind="output" menu={props.menu} onSelect={props.onSelect} />}
      <button
        type="button"
        className="chip-action"
        aria-label={props.testing ? 'Stop the test' : "Test the speaker with Claude's voice"}
        data-tip={props.testing ? undefined : "Hear Claude's voice"}
        onClick={props.testing ? props.onStop : props.onTest}
      >
        {props.testing ? 'Stop' : 'Test'}
      </button>
    </div>
  );
}

/**
 * Claude's voice, picked where it's turned on and off: a small menu on that control (the split
 * button Zoom and Teams put on their mic). `compact` shows only the chevron.
 */
export function ClaudeVoiceMenu(props: {
  value: ClaudeVoiceId;
  onChange: (id: ClaudeVoiceId) => void;
  compact?: boolean;
  className?: string;
}) {
  const name = CLAUDE_VOICES.find((v) => v.id === props.value)?.name ?? '';
  return (
    <MenuButton
      className={`voice-menu${props.compact ? ' compact' : ''}${props.className ? ` ${props.className}` : ''}`}
      label="Claude's voice"
      value={props.value}
      tip={props.compact ? `Claude's voice: ${name}` : undefined}
      options={CLAUDE_VOICES.map((v) => ({ value: v.id, label: v.name, hint: v.blurb }))}
      onChange={props.onChange}
    />
  );
}
