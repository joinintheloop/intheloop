import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inloopHome, loadConfig } from '../core/config.js';
import { plainSpeech } from '../core/meeting/plain-speech.js';
import {
  isNaturalVoice,
  type NaturalVoiceId,
  naturalSpeech,
  warmKokoro,
  wavFromFloat,
} from '../core/voice/kokoro.js';
import { applySayAs, type SayAs, sayAsReader } from '../core/voice/say-as.js';
import type { VoiceRating } from './protocol.js';

/**
 * Claude's voice for a meeting taken on the phone (ADR-070): the Mac makes each sentence with
 * its own natural voice (Kokoro, ADR-018) and the phone fetches it over the Wi-Fi
 * (`GET /v2/speech`) and plays it. The same voice as on the Mac, made locally, at no cost.
 *
 * Each of Claude's replies starts being made the moment the Mac says it (`prepare`), before the
 * phone has even had the event, so by the time the phone asks for a sentence it's usually ready.
 * A sentence the phone asks for that wasn't prepared (it split differently) is made then.
 *
 * Undefined from `sentence` means "not on this Mac now": Claude's voice here is the system one,
 * or the model hasn't loaded yet. The phone then speaks with its own voice.
 */

type Made = { audio: Float32Array; sampling_rate: number };

export interface PhoneVoiceOptions {
  /** The natural voice Claude speaks in on this Mac, or undefined when it's the system voice. */
  voice: () => NaturalVoiceId | undefined;
  /** Makes one sentence (`cancel` drops it if it hasn't started); undefined while the model
   * isn't loaded. */
  make: (
    text: string,
    voice: NaturalVoiceId,
  ) => { promise: Promise<Made | undefined>; cancel: () => void } | undefined;
  now?: () => number;
  /**
   * Loads the model if it isn't (the Voice lab, ADR-073, may be the first thing to ask for it
   * on a Mac that hasn't spoken yet). Resolves when it's loaded or gave up.
   */
  warm?: () => Promise<void>;
  /**
   * The words the person corrected (ADR-111): each sentence is made with them said their way.
   * The phone asks by the sentence as written, so what it shows never changes.
   */
  sayAs?: () => SayAs[];
}

/** A sentence longer than this isn't one: the phone splits replies before it asks. */
export const MAX_SPEECH_TEXT = 600;
/** How many sentences are kept made, and for how long: a reply or two, a few minutes. */
const MAX_KEPT = 32;
/**
 * How many of a reply's sentences are made before the phone asks: the phone fetches each
 * sentence and the two after it as it goes, so more ahead than this would only be speech
 * nobody hears when the person cuts in (Codex review).
 */
export const PREPARE_AHEAD = 3;
const KEEP_MS = 5 * 60_000;

/**
 * A reply as the phone splits it (InLoopKit's `speechSentences`): after `.`, `!`, `?` or `…`
 * followed by a space, and at each line break. The same boundaries on both sides, or a
 * sentence the phone asks for wasn't prepared and is made again behind the rest (Codex review).
 */
export function phoneSentences(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r\n|\r|\n/)) {
    let current = '';
    const chars = [...line];
    for (let i = 0; i < chars.length; i++) {
      const c = chars[i]!;
      current += c;
      if ('.!?…'.includes(c) && i + 1 < chars.length && /\s/.test(chars[i + 1]!)) {
        out.push(current);
        current = '';
        while (i + 1 < chars.length && /\s/.test(chars[i + 1]!)) i++;
      }
    }
    out.push(current);
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

/** The same sentence however it was written: no markdown marks, single spaces. */
export function speechKey(text: string): string {
  return plainSpeech(text).replace(/\s+/g, ' ').trim();
}

export class PhoneVoice {
  private made = new Map<
    string,
    {
      at: number;
      wav: Promise<Buffer | undefined>;
      cancel: () => void;
      asked: boolean;
      /** A bridge line: kept through a reply's `discard`, so it's made once. */
      line?: boolean;
    }
  >();
  private now: () => number;

  constructor(private opts: PhoneVoiceOptions) {
    this.now = opts.now ?? Date.now;
  }

  /**
   * Starts making a reply's first sentences, as the phone will ask for them. What an earlier
   * reply had made ahead and the phone never asked for (it was cut off) is dropped first, so
   * this reply doesn't wait behind it in the one-at-a-time queue.
   */
  prepare(reply: string): void {
    this.discard();
    for (const s of phoneSentences(reply).slice(0, PREPARE_AHEAD)) void this.make(s, false);
  }

  /**
   * Makes one short line ahead without dropping anything (a bridge line, ADR-088): kept for a
   * few minutes, so the same phrase is made once.
   */
  prepareLine(text: string): void {
    void this.make(text, false, true);
  }

  /** Drops speech made ahead that the phone hasn't asked for (the meeting moved on or ended). */
  discard(): void {
    for (const [id, m] of this.made) {
      if (m.asked || m.line) continue;
      m.cancel();
      this.made.delete(id);
    }
  }

  /**
   * One sentence as a WAV (16-bit mono), or undefined when this Mac can't make it now. The
   * promise resolves undefined if making it failed.
   */
  sentence(text: string): Promise<Buffer | undefined> | undefined {
    return this.make(text, true);
  }

  /**
   * One line in the voice given, for the phone's Voice lab (ADR-073): made fresh each time and
   * never kept, so the time the phone measures is what making it really takes. Undefined when
   * this Mac can't make it (the model won't load, or making it failed).
   */
  async sample(text: string, voice: NaturalVoiceId): Promise<Buffer | undefined> {
    const key = speechKey(text);
    if (!key || key.length > MAX_SPEECH_TEXT) return undefined;
    const said = this.said(key);
    let making = this.opts.make(said, voice);
    if (!making && this.opts.warm) {
      await this.opts.warm();
      making = this.opts.make(said, voice);
    }
    const made = making && (await making.promise);
    return made ? wavFromFloat(made.audio, made.sampling_rate) : undefined;
  }

  private make(
    text: string,
    asked: boolean,
    line = false,
  ): Promise<Buffer | undefined> | undefined {
    const key = speechKey(text);
    if (!key || key.length > MAX_SPEECH_TEXT) return undefined;
    const voice = this.opts.voice();
    if (!voice) return undefined;
    // Kept by what the voice is handed, so a word corrected since is never played the old way.
    const said = this.said(key);
    const id = `${voice}\n${said}`;
    const kept = this.made.get(id);
    if (kept && this.now() - kept.at < KEEP_MS) {
      kept.asked ||= asked;
      return kept.wav;
    }
    const making = this.opts.make(said, voice);
    if (!making) return undefined;
    const wav = making.promise.then((m) =>
      m ? wavFromFloat(m.audio, m.sampling_rate) : undefined,
    );
    // A failure isn't kept: asked again, it's tried again.
    wav.then((w) => {
      if (!w) this.made.delete(id);
    });
    this.made.set(id, { at: this.now(), wav, cancel: making.cancel, asked, ...(line && { line }) });
    this.trim();
    return wav;
  }

  /** The sentence as the voice should read it: corrected words swapped (ADR-111). */
  private said(key: string): string {
    const said = this.opts.sayAs ? applySayAs(key, this.opts.sayAs()) : key;
    // Respellings can be longer than the words: never past the limit the voice is kept to.
    return said.length > MAX_SPEECH_TEXT ? key : said;
  }

  private trim(): void {
    const old = this.now() - KEEP_MS;
    for (const [id, m] of this.made) if (m.at < old) this.made.delete(id);
    while (this.made.size > MAX_KEPT) {
      const first = this.made.keys().next().value;
      if (first === undefined) break;
      this.made.delete(first);
    }
  }
}

/** This Mac's: Claude's voice from the settings, made by the shared Kokoro engine. */
export function macPhoneVoice(): PhoneVoice {
  return new PhoneVoice({
    voice: () => {
      try {
        const v = loadConfig().voice.claude;
        return isNaturalVoice(v) ? v : undefined;
      } catch {
        return undefined;
      }
    },
    make: (text, voice) => naturalSpeech(text, voice),
    sayAs: sayAsReader(inloopHome()),
    // A first load on a Mac whose model is already downloaded takes a few seconds; a download
    // takes longer than anyone waits on a phone, so the lab gives up after this and says so.
    warm: () =>
      Promise.race([
        warmKokoro().then(
          () => undefined,
          () => undefined,
        ),
        new Promise<void>((resolve) => setTimeout(resolve, WARM_WAIT_MS).unref()),
      ]),
  });
}

const WARM_WAIT_MS = 25_000;

/** Where the Voice lab's scores are kept on this Mac, one JSON line each (ADR-073). */
export function voiceLabFile(): string {
  return join(inloopHome(), '.inloop', 'voice-lab.jsonl');
}

/** Appends one score from the phone's Voice lab, with when it came. */
export function recordRating(r: VoiceRating, at: Date = new Date()): void {
  const file = voiceLabFile();
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify({ at: at.toISOString(), ...r })}\n`);
}
