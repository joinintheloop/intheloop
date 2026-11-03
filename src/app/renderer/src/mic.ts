/**
 * Microphone capture for meetings. Two modes:
 * - always (the default, like a normal meeting): a simple voice-activity detector finds where
 *   speech starts and stops, and each utterance is sent for transcription;
 * - push-to-talk: record only while space is held.
 *
 * It's paused while the host is speaking (half duplex), so the host doesn't hear itself.
 * Audio is captured at 16 kHz mono, which is what whisper.cpp wants.
 */

const RATE = 16000;
const FRAME = 1024; // 64 ms
const PREROLL_FRAMES = 5; // keep ~320 ms before speech starts, so first syllables aren't cut
const END_SILENCE_MS = 900;
const MIN_SPEECH_MS = 350;
const MAX_SPEECH_MS = 30_000;

export type MicMode = 'always' | 'push-to-talk';

export class Mic {
  private ctx?: AudioContext;
  private stream?: MediaStream;
  private node?: ScriptProcessorNode;
  private preroll: Float32Array[] = [];
  private speech: Float32Array[] = [];
  private inSpeech = false;
  private loud = 0;
  private silentMs = 0;
  private floor = 0.004;
  private holding = false;
  private fake?: AudioBufferSourceNode;
  private fakeStarted = false;
  private disposed = false;
  /** Time actually above the speech threshold in the current utterance. */
  private voicedMs = 0;
  paused = false;
  /** Muted by the person: nothing is captured or sent, and the meter reads zero. */
  muted = false;
  /** Level only (the pre-join check): utterances are never sent. */
  previewOnly = false;
  mode: MicMode = 'always';

  constructor(
    private onUtterance: (wav: ArrayBuffer) => void,
    private onLevel: (level: number, hearing: boolean) => void,
  ) {}

  /**
   * `fakeWav` is for tests only: macOS microphone permission can't be granted in an automated
   * run, so the recording is fed through this same pipeline in place of the OS microphone. It
   * starts the first time the floor opens, like a person waiting their turn.
   */
  async start(fakeWav?: ArrayBuffer, deviceId?: string): Promise<void> {
    this.ctx = new AudioContext({ sampleRate: RATE });
    let src: AudioNode;
    if (fakeWav) {
      this.fake = this.ctx.createBufferSource();
      this.fake.buffer = await this.ctx.decodeAudioData(fakeWav);
      src = this.fake;
    } else {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(deviceId && { deviceId: { exact: deviceId } }),
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      src = this.ctx.createMediaStreamSource(this.stream);
    }
    // Stopped while the mic was still starting up: release it instead of capturing unseen.
    if (this.disposed) return this.stop();
    this.node = this.ctx.createScriptProcessor(FRAME, 1, 1);
    this.node.onaudioprocess = (e) => this.frame(new Float32Array(e.inputBuffer.getChannelData(0)));
    src.connect(this.node);
    this.node.connect(this.ctx.destination);
    // Created after an async hop, outside the click that started the meeting, a context can
    // start suspended under the autoplay policy and silently deliver no audio.
    if (this.ctx.state !== 'running') await this.ctx.resume();
    console.debug(`[mic] started, context ${this.ctx.state}, ${this.ctx.sampleRate} Hz`);
  }

  stop(): void {
    this.disposed = true;
    this.node?.disconnect();
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    void this.ctx?.close();
  }

  /** Push-to-talk: call on space down / up. */
  hold(down: boolean): void {
    if (this.mode !== 'push-to-talk') return;
    if (down && !this.holding) {
      this.holding = true;
      this.speech = [...this.preroll];
    } else if (!down && this.holding) {
      this.holding = false;
      this.flush();
    }
  }

  private frame(f: Float32Array): void {
    let sum = 0;
    for (const v of f) sum += v * v;
    const rms = Math.sqrt(sum / f.length);
    const ms = (FRAME / RATE) * 1000;

    if (this.paused || this.muted) {
      this.reset();
      // Audio from before the pause (often the host's own voice) mustn't become preroll.
      this.preroll = [];
      this.onLevel(0, false);
      return;
    }
    if (this.fake && !this.fakeStarted) {
      this.fakeStarted = true;
      this.fake.start();
    }
    if (this.mode === 'push-to-talk') {
      this.onLevel(rms, this.holding);
      if (this.holding) this.speech.push(f);
      else this.pushPreroll(f);
      return;
    }

    const threshold = Math.max(0.012, this.floor * 3);
    const loud = rms > threshold;
    if (!this.inSpeech) {
      // Track the room's noise floor while nobody is talking.
      this.floor = this.floor * 0.95 + rms * 0.05;
      this.pushPreroll(f);
      this.loud = loud ? this.loud + 1 : 0;
      if (this.loud >= 2) {
        console.debug(`[mic] speech start rms=${rms.toFixed(4)} floor=${this.floor.toFixed(4)}`);
        this.inSpeech = true;
        this.silentMs = 0;
        this.speech = [...this.preroll];
        // The loud frames that started the turn are speech too (Codex 17, as in Voice.swift).
        this.voicedMs = this.loud * ms;
      }
    } else {
      this.speech.push(f);
      this.silentMs = loud ? 0 : this.silentMs + ms;
      if (loud) this.voicedMs += ms;
      const length = this.speech.length * ms;
      if (this.silentMs >= END_SILENCE_MS || length >= MAX_SPEECH_MS) this.flush();
    }
    this.onLevel(rms, this.inSpeech);
  }

  private pushPreroll(f: Float32Array): void {
    this.preroll.push(f);
    if (this.preroll.length > PREROLL_FRAMES) this.preroll.shift();
  }

  private flush(): void {
    const frames = this.speech;
    const voiced = this.voicedMs;
    console.debug(`[mic] utterance ${Math.round(voiced)}ms voiced`);
    // Blips (a cough, a door) aren't turns. Push-to-talk is deliberate, so it always sends.
    this.reset();
    if (voiced < MIN_SPEECH_MS && this.mode === 'always') return;
    // Muted mid-utterance (or while holding space): what was buffered isn't sent either.
    if (frames.length && !this.previewOnly && !this.muted) this.onUtterance(encodeWav(frames));
  }

  private reset(): void {
    this.voicedMs = 0;
    this.inSpeech = false;
    this.speech = [];
    this.loud = 0;
    this.silentMs = 0;
  }
}

function encodeWav(frames: Float32Array[]): ArrayBuffer {
  const n = frames.reduce((s, f) => s + f.length, 0);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  str(0, 'RIFF');
  v.setUint32(4, 36 + n * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true);
  v.setUint32(28, RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, n * 2, true);
  let o = 44;
  for (const f of frames) {
    for (const s of f) {
      v.setInt16(o, Math.max(-1, Math.min(1, s)) * 0x7fff, true);
      o += 2;
    }
  }
  return buf;
}
