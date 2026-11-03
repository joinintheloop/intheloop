import { useEffect, useRef } from 'react';
import type { AudioDevices, AudioStatus, InLoopApi, MediaApi, UiEvent } from '../../shared/ipc';
import { isMissingDevice } from './audio-state';
import { Mic } from './mic';

/**
 * Microphone, speaker and camera for the pre-join check and the meeting room. The native app
 * owns audio (`window.inloop.media`); in Electron the same calls are served here with web APIs.
 * The camera is always the window's own: a local preview that is never sent or recorded.
 */

const api = (window as unknown as { inloop: InLoopApi }).inloop;

// Events raised locally (Electron's web fallback) go to the same listeners as the shell's.
const local = new Set<(e: UiEvent) => void>();
const emit = (e: UiEvent) => {
  for (const l of local) l(e);
};

/** Subscribes to window events from the shell and from the web fallback. */
export function useUiEvents(fn: (e: UiEvent) => void): void {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    const handler = (e: UiEvent) => latest.current(e);
    local.add(handler);
    const off = api.onEvent(handler);
    return () => {
      local.delete(handler);
      off();
    };
  }, []);
}

const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k) ?? '';
    } catch {
      return '';
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      // Not persisted; the choice still applies until the window reloads.
    }
  },
};

/** The selected microphone in Electron (the native app keeps its own). */
export const webMicId = () => store.get('inloop.mic');

let previewMic: Mic | null = null;

const webMedia: MediaApi & { outputSelectable: boolean } = {
  outputSelectable: false,
  async devices(): Promise<AudioDevices> {
    const all = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const list = (kind: MediaDeviceKind) =>
      all
        .filter(
          (d) => d.kind === kind && d.deviceId !== 'default' && d.deviceId !== 'communications',
        )
        .map((d) => ({ id: d.deviceId, name: d.label || 'Unnamed device' }));
    return { inputs: list('audioinput'), outputs: [], input: webMicId(), output: '' };
  },
  async select(kind, id) {
    if (kind === 'input') {
      store.set('inloop.mic', id);
      if (previewMic) {
        await webMedia.preview(false);
        await webMedia.preview(true);
      }
    }
    return webMedia.devices();
  },
  async preview(on): Promise<AudioStatus> {
    previewMic?.stop();
    previewMic = null;
    if (!on) return { mic: 'off', echoCancellation: false };
    const m = new Mic(
      () => {},
      (level, hearing) => emit({ type: 'mic', level, hearing }),
    );
    m.previewOnly = true;
    m.paused = false;
    previewMic = m;
    try {
      const fake = await api.fakeMic();
      await m.start(fake ?? undefined, webMicId() || undefined);
      const s: AudioStatus = { mic: 'on', echoCancellation: false };
      emit({ type: 'audio', ...s });
      return s;
    } catch {
      const s: AudioStatus = { mic: 'denied', echoCancellation: false };
      emit({ type: 'audio', ...s });
      return s;
    }
  },
  async testSpeaker() {
    const u = new SpeechSynthesisUtterance("Hi. This is how I'll sound in your meetings.");
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  },
  async setMuted() {
    // Electron's meeting mic is muted in the window itself (Mic.muted).
  },
  async openSettings() {},
};

export const media: MediaApi & { outputSelectable?: boolean } = api.media
  ? { ...api.media, outputSelectable: true }
  : webMedia;
export const nativeAudio = Boolean(api.media);

// ── camera (local preview only) ──────────────────────────────────────────────────────────

let camera: MediaStream | null = null;

export const cameraPrefs = {
  get on() {
    return store.get('inloop.camera') === 'on';
  },
  set on(v: boolean) {
    store.set('inloop.camera', v ? 'on' : 'off');
  },
  get deviceId() {
    return store.get('inloop.cameraId');
  },
  set deviceId(v: string) {
    store.set('inloop.cameraId', v);
  },
  /** The saved camera's name, to say which one isn't connected when it's gone. */
  get name() {
    return store.get('inloop.cameraName');
  },
  set name(v: string) {
    store.set('inloop.cameraName', v);
  },
};

let cameraGen = 0;

/**
 * Set when the saved camera wasn't there and the system's own camera started instead, so the
 * window can say so. The saved choice stays: plug it back in and it's used again.
 */
export const cameraRoute = { fellBack: false };

/**
 * The camera stream, shared by the pre-join tile and the meeting's self-view. A request that
 * finishes after `stopCamera()` releases its stream instead of leaving the camera on unseen.
 * A saved camera that's unplugged is retried as the system camera rather than failing every
 * time (Codex 14).
 */
export async function startCamera(): Promise<MediaStream> {
  if (camera?.active) return camera;
  const gen = ++cameraGen;
  const id = cameraPrefs.deviceId;
  const open = (deviceId: string) =>
    navigator.mediaDevices.getUserMedia({
      video: deviceId ? { deviceId: { exact: deviceId } } : { width: 1280, height: 720 },
      audio: false,
    });
  let stream: MediaStream;
  try {
    stream = await open(id);
    cameraRoute.fellBack = false;
  } catch (err) {
    if (!id || !isMissingDevice(err as Error)) throw err;
    stream = await open('');
    cameraRoute.fellBack = true;
  }
  if (gen !== cameraGen) {
    for (const t of stream.getTracks()) t.stop();
    throw new Error('camera request cancelled');
  }
  camera = stream;
  return stream;
}

export function stopCamera(): void {
  cameraGen++;
  for (const t of camera?.getTracks() ?? []) t.stop();
  camera = null;
}

/**
 * The cameras, listed whether or not one has started (names need camera access first; until
 * then each is "Camera").
 */
export async function cameras(): Promise<{ id: string; name: string }[]> {
  const all = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? [];
  // Before camera access WebKit hides the ids too (all ''), so those collapse to one entry.
  const found = all.filter(
    (d, i) =>
      d.kind === 'videoinput' &&
      all.findIndex((o) => o.kind === 'videoinput' && o.deviceId === d.deviceId) === i,
  );
  return found.map((d, i) => ({
    id: d.deviceId,
    name: d.label || (found.length > 1 ? `Camera ${i + 1}` : 'Camera'),
  }));
}

/** The native app's account control (ADR-002); absent in Electron. */
export const account = api.account;
