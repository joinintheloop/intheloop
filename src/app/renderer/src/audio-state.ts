/**
 * What the pre-join screen (and the Audio and voice settings) decide about your audio, as plain
 * functions with no window in them, so they're tested on their own (test/audio-state.test.ts).
 *
 * - `readiness`: one answer to "will Claude understand me if I talk?", from the microphone, speech
 *   recognition and the fallback recognizer together, not the microphone alone (Codex 12).
 * - `deviceMenu`: a device picker's menu with each device listed once, the system default marked
 *   on its own entry (not a second "Default: …" copy), and the device actually in use (Codex 15).
 * - `cameraProblem`: why the camera didn't start, so each failure gets its own repair (Codex 14).
 */
import type { AudioDevice, AudioDevices, AudioStatus, SpeechCheck } from '../../shared/ipc.js';

export type Readiness =
  /** The microphone hasn't reported yet. */
  | { kind: 'checking' }
  /** You chose to join without the mic and type. */
  | { kind: 'off' }
  /** macOS hasn't asked for the microphone yet. */
  | { kind: 'prompt' }
  /** Microphone access is off in System Settings. */
  | { kind: 'denied' }
  /** The microphone couldn't start. */
  | { kind: 'error' }
  /**
   * The microphone works, but nothing on this Mac can turn speech into text: this join is typed,
   * whatever you prefer. `reason` picks the repair.
   */
  | { kind: 'no-speech'; reason: 'dictation-off' | 'permission' | 'unavailable' }
  /** Claude will hear you. `slow`: Dictation is off, so the slower fallback recognizer does it. */
  | { kind: 'ready'; slow: boolean };

export function readiness(opts: {
  /** The remembered preference: join with the mic. */
  talk: boolean;
  status: AudioStatus | null;
  /** The speech check's answer; null where there's none (Electron) or it hasn't answered. */
  speech: SpeechCheck | null;
}): Readiness {
  const { talk, status, speech } = opts;
  if (!talk) return { kind: 'off' };
  if (!status) return { kind: 'checking' };
  if (status.mic === 'denied') return { kind: 'denied' };
  if (status.mic === 'error') return { kind: 'error' };
  if (status.mic === 'prompt') return { kind: 'prompt' };
  // Off while the preference is to talk: the preview is still starting.
  if (status.mic === 'off') return { kind: 'checking' };
  if (!speech || speech.state === 'ok') return { kind: 'ready', slow: false };
  if (speech.state === 'dictation-off') {
    return speech.fallback
      ? { kind: 'ready', slow: true }
      : { kind: 'no-speech', reason: 'dictation-off' };
  }
  // Unavailable: the fallback recognizer still hears you; speech permission not asked yet is
  // asked as the mic starts, so it isn't a problem yet, unless this Mac has no on-device model,
  // which permission won't fix (B17: that used to surface as a note after the first sentence).
  if (speech.fallback) return { kind: 'ready', slow: false };
  if (speech.permission === 'prompt' && speech.onDevice !== false) {
    return { kind: 'ready', slow: false };
  }
  return {
    kind: 'no-speech',
    reason: speech.permission === 'denied' ? 'permission' : 'unavailable',
  };
}

/** Whether this join uses the mic: talking is wanted, and something will understand it. */
export function joinsTalking(r: Readiness): boolean {
  return r.kind === 'ready' || r.kind === 'checking' || r.kind === 'prompt';
}

export interface DeviceMenu {
  options: { value: string; label: string; hint?: string }[];
  /** The option to check: '' follows the system default. */
  value: string;
  /** The device in use, by name, for the chip. */
  label: string;
  /** The saved device isn't connected, so the system default is used: its name. */
  missing?: string;
}

/**
 * One picker's menu. Each device appears once; the system's default is marked "System default"
 * on its own row, and picking that row follows the system (value ''), so a later change of
 * default in macOS is followed too. A saved device is checked by its id, even when it's also the
 * default. A saved device that isn't connected falls back to the default, and says so
 * (`missing`), but stays saved: plug it back in and it's used again.
 */
export function deviceMenu(
  devices: AudioDevices | null,
  kind: 'input' | 'output',
  /** The name the shell reports for the device in use, when the list can't say. */
  inUse = '',
): DeviceMenu {
  const list: AudioDevice[] = (kind === 'input' ? devices?.inputs : devices?.outputs) ?? [];
  const saved = (kind === 'input' ? devices?.input : devices?.output) ?? '';
  const defaultId = kind === 'input' ? devices?.inputDefault : devices?.outputDefault;
  const savedName = kind === 'input' ? devices?.inputName : devices?.outputName;
  const def = defaultId ? list.find((d) => d.id === defaultId) : undefined;
  // Pinned to the device that happens to be the default: its row keeps the pin's id, so the menu
  // shows what's saved (Codex review). If macOS moves the default elsewhere, the default gets its
  // own '' row again and following the system is one pick away.
  const pinnedToDefault = Boolean(def && saved === def.id);
  const options: DeviceMenu['options'] = def
    ? list.map((d) =>
        d.id === def.id
          ? { value: pinnedToDefault ? d.id : '', label: d.name, hint: 'System default' }
          : { value: d.id, label: d.name },
      )
    : [
        // The shell can't say which device is the default: one row for "whatever it is".
        inUse && !list.some((d) => d.name === inUse)
          ? { value: '', label: inUse, hint: 'System default' }
          : { value: '', label: 'System default' },
        ...list.map((d) => ({ value: d.id, label: d.name })),
      ];
  const connected = saved ? list.find((d) => d.id === saved) : undefined;
  // A saved device that's gone keeps its id as the value, so no row is checked (you didn't pick
  // the one in use) and picking the default row really does clear the saved one (Codex review).
  const value = saved;
  const label = connected?.name ?? def?.name ?? (inUse || 'System default');
  const missing =
    saved && !connected && list.length > 0 ? savedName || 'Your chosen device' : undefined;
  return { options, value, label, ...(missing && { missing }) };
}

/** The visible fallback when a saved device disappears: "AirPods isn't connected. Using …". */
export function fallbackNotice(menu: DeviceMenu): string {
  if (!menu.missing) return '';
  return `${menu.missing} isn't connected. Using ${menu.label}.`;
}

export type CameraProblem = 'denied' | 'busy' | 'none' | 'failed';

/**
 * Why getUserMedia refused the camera. A saved camera that's gone is retried with the system's
 * own camera before it gets here (media.ts), so "not found" means there's no camera at all.
 */
export function cameraProblem(err: { name?: string; message?: string }): CameraProblem {
  switch (err.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'denied';
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return 'busy';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
      return 'none';
    default:
      return 'failed';
  }
}

/** What the tile says for each camera problem; the repair is chosen by the same key. */
export const CAMERA_PROBLEM_TEXT: Record<CameraProblem, string> = {
  denied: 'Camera access is off.',
  busy: 'Another app is using the camera.',
  none: 'No camera found.',
  failed: "The camera couldn't start.",
};

/** Whether a getUserMedia error means the exact saved camera isn't there (retry without it). */
export const isMissingDevice = (err: { name?: string }) =>
  err.name === 'OverconstrainedError' || err.name === 'NotFoundError';
