import type { Answer, Ask, Presence, UiEvent } from '../app/shared/ipc.js';
import { readsAsAgreement } from '../core/meeting/agreement.js';
import { parseAnchor } from '../core/meeting/anchor.js';
import type { Captured, Channel, UserTurn } from '../core/meeting/channels.js';
import type { DecisionOptionT, StageItem } from '../core/meeting/stage.js';
import type { LivePreview } from '../core/preview/live.js';
import type { TextToSpeech } from '../core/voice/providers.js';

/**
 * The meeting's Channel for the app window. Same contract as the terminal and transcript
 * channels, so the meeting core is unchanged: turns come from typing or voice, choices and
 * confirmations from a click or a spoken answer, and everything the host says is shown and
 * spoken.
 */
export class AppChannel implements Channel {
  readonly kind = 'voice' as const;
  readonly mode = 'live' as const;
  private turns: UserTurn[] = [];
  private turnWaiter: ((t: UserTurn | null) => void) | undefined;
  private pending: { ask: Ask; resolve: (a: Answer | { said: string } | null) => void } | undefined;
  private n = 0;
  private left = false;
  private speech?: AbortController;
  private speaking: Promise<void> = Promise.resolve();
  /** Bumped by stop/leave: queued speech from before then is dropped, not spoken. */
  private speechGen = 0;
  /** Sentences queued or being said. Presence leaves "speaking" only when it's back to 0. */
  private queued = 0;
  /** Whether part of the message the host is writing was already queued (`sayAhead`). */
  private aheadInMessage = false;
  /**
   * Speech was stopped (an interruption, or the voice turned off) during this host response:
   * nothing more of it is said, including text after a tool call. Cleared when the host starts
   * its next response.
   */
  private responseStopped = false;

  constructor(
    private send: (e: UiEvent) => void,
    private preview: LivePreview,
    private tts: TextToSpeech | undefined,
    /** Screenshots for a before/after or the overview of changes, as data URLs. */
    private images?: (item: StageItem) => Promise<Record<string, string>>,
    /** Off: Claude's replies are shown, not spoken, and the person reads along. */
    private speakingOn = true,
  ) {}

  /** Voice on or off, mid-meeting. Turning it off stops what's being said. */
  setSpeaking(on: boolean): void {
    this.speakingOn = on;
    if (!on) this.stopSpeaking();
    this.send({ type: 'speaking', on });
  }

  /** Speaks one line on request (the play button), even with the voice off. */
  async playLine(text: string): Promise<void> {
    if (!this.tts || this.left) return;
    // Replaces whatever is being said, then goes through the same queue as the host's speech,
    // so Stop and later lines see it (Codex review, PR 27).
    this.cutSpeech();
    await this.enqueue(text.slice(0, 1200));
  }

  // ── input from the window ──────────────────────────────────────────────────────────────

  /** A typed or spoken turn. If a choice or confirmation is open, it answers that instead. */
  userTurn(text: string, target?: string): void {
    const clean = text.trim();
    if (!clean || this.left) return;
    const shown = parseAnchor(target);
    this.send({
      type: 'you',
      text: clean,
      ...(shown?.pinned && shown.selector && { target: shown.text || shown.selector }),
      ...(!shown &&
        target &&
        !target.trimStart().startsWith('{') && { target: target.slice(0, 200) }),
    });
    if (this.pending) {
      const p = this.pending;
      this.pending = undefined;
      p.resolve({ said: clean });
      return;
    }
    const anchor = parseAnchor(target);
    const plain = target && !target.trimStart().startsWith('{') ? target.slice(0, 200) : undefined;
    const turn: UserTurn = {
      text: clean,
      lineId: `L${++this.n}`,
      ...(anchor?.pinned && anchor.selector && { target: anchor.selector }),
      ...(plain && { target: plain }),
      ...(anchor && { anchor }),
    };
    if (this.turns.length >= 20) return; // someone is flooding input; the host can't keep up anyway
    this.presence('thinking');
    if (this.turnWaiter) {
      const w = this.turnWaiter;
      this.turnWaiter = undefined;
      w(turn);
    } else {
      this.turns.push(turn);
    }
  }

  answer(a: Answer): void {
    if (this.pending?.ask.id !== a.id) return;
    const p = this.pending;
    this.pending = undefined;
    p.resolve(a);
  }

  leave(): void {
    this.left = true;
    this.stopSpeaking();
    this.turnWaiter?.(null);
    this.turnWaiter = undefined;
    this.pending?.resolve(null);
    this.pending = undefined;
  }

  /** The person stopped Claude (or turned the voice off): the rest of this response isn't said. */
  stopSpeaking(): void {
    this.cutSpeech();
    this.responseStopped = true;
  }

  /** Stops what's being said and drops what's queued or made ahead. */
  private cutSpeech(): void {
    this.speechGen++;
    this.speech?.abort();
    this.tts?.discard?.();
  }

  /** The host started a new response (to a new message from the person or the app). */
  hostResponse(): void {
    this.responseStopped = false;
    this.aheadInMessage = false;
  }

  presence(p: Presence): void {
    this.send({ type: 'presence', presence: p });
  }

  // ── Channel ────────────────────────────────────────────────────────────────────────────

  async nextTurn(): Promise<UserTurn | null> {
    // Let the host finish speaking before the floor goes back to the person.
    await this.speaking;
    if (this.left) return null;
    this.presence('listening');
    const queued = this.turns.shift();
    if (queued) return queued;
    return new Promise((resolve) => {
      this.turnWaiter = resolve;
    });
  }

  /**
   * A sentence of a reply the host is still writing: it starts being made and said now. The
   * whole reply follows through `say`, which shows it and says only what's left.
   */
  sayAhead(sentence: string): void {
    const continues = this.aheadInMessage;
    this.aheadInMessage = true;
    if (!this.speakingOn || this.responseStopped) return;
    void this.enqueue(sentence, continues);
  }

  /** `rest`: what's left to say when part of the message was already said through `sayAhead`. */
  async say(text: string, opts?: { rest?: string }): Promise<void> {
    this.send({ type: 'host', text });
    const continues = this.aheadInMessage;
    this.aheadInMessage = false;
    if (!this.speakingOn || this.responseStopped) return;
    await this.enqueue(opts?.rest ?? text, continues);
  }

  /**
   * Speaks after whatever is queued, a sentence at a time: each sentence starts being made as
   * soon as it's queued, and the window's caption shows it when its sound starts. Dropped if
   * stopped or left before its turn.
   */
  private enqueue(text: string, continues = false): Promise<void> {
    if (!this.tts || this.left) return this.speaking;
    const tts = this.tts;
    const gen = this.speechGen;
    speechSentences(text).forEach((sentence, i) => {
      const opts = { continues: continues || i > 0 };
      tts.prepare?.(sentence, opts);
      this.queued++;
      const prev = this.speaking;
      this.speaking = (async () => {
        await prev;
        try {
          // Interrupted or left while this was queued: drop it.
          if (this.left || gen !== this.speechGen) return;
          this.speech = new AbortController();
          this.presence('speaking');
          await tts.speak(sentence, this.speech.signal, {
            ...opts,
            onStart: () => this.send({ type: 'spoken', text: sentence }),
          });
        } finally {
          this.queued--;
          // The floor only opens when the meeting is actually waiting for the person.
          if (this.queued === 0 && !this.left)
            this.presence(this.turnWaiter || this.pending ? 'listening' : 'thinking');
        }
      })();
    });
    return this.speaking;
  }

  async show(item: StageItem, segment?: string): Promise<void> {
    const seg = segment ? { segment } : {};
    if (item.kind === 'site') {
      await this.preview.start();
      this.send({ type: 'stage', item, ...seg, url: this.preview.url(item.page) });
    } else if (item.kind === 'before_after' || item.kind === 'changes') {
      // A screenshot that can't be made (a bad sha from the model, a broken page) leaves the
      // caption on stage rather than failing the host's turn.
      const images = await (this.images?.(item) ?? Promise.resolve({})).catch((err) => {
        console.warn(`[stage] screenshots failed: ${(err as Error).message}`);
        return {};
      });
      this.send({ type: 'stage', item, ...seg, images });
    } else {
      this.send({ type: 'stage', item, ...seg });
    }
  }

  private ask(ask: Ask): Promise<Answer | { said: string } | null> {
    this.send({ type: 'ask', ask });
    this.presence('listening');
    return new Promise((resolve) => {
      this.pending = { ask, resolve };
    });
  }

  async choose(
    question: string,
    options: DecisionOptionT[],
  ): Promise<Captured<{ optionId: string }>> {
    const id = `ask_${Date.now()}`;
    const r = await this.ask({ id, kind: 'choice', question, options });
    if (!r) return { ok: false, error: 'the person left' };
    if ('said' in r) {
      const pick = matchOption(r.said, options);
      if (!pick)
        return { ok: false, error: `no option picked; the person said instead: "${r.said}"` };
      this.send({ type: 'answered', id, text: `Decided: ${pick.id}, ${pick.label}` });
      return { ok: true, via: 'voice', optionId: pick.id };
    }
    if (r.kind !== 'choice') return { ok: false, error: 'unexpected answer' };
    const pick = options.find((o) => o.id === r.optionId);
    this.send({ type: 'answered', id, text: `Decided: ${r.optionId}, ${pick?.label ?? ''}` });
    return { ok: true, via: 'click', optionId: r.optionId };
  }

  async confirm(summary: string): Promise<Captured<{ confirmed: boolean }>> {
    const id = `ask_${Date.now()}`;
    const r = await this.ask({ id, kind: 'confirm', summary });
    if (!r) return { ok: false, error: 'the person left' };
    if ('said' in r) {
      const yes = readsAsAgreement(r.said);
      const no = /\b(no|nope|not yet|wait|change)\b/i.test(r.said);
      if (!yes && !no)
        return { ok: false, error: `no clear yes or no; the person said: "${r.said}"` };
      this.send({ type: 'answered', id, text: yes ? 'Confirmed' : 'Not confirmed' });
      return { ok: true, via: 'voice', confirmed: yes };
    }
    if (r.kind !== 'confirm') return { ok: false, error: 'unexpected answer' };
    this.send({ type: 'answered', id, text: r.yes ? 'Confirmed' : 'Not confirmed' });
    return { ok: true, via: 'click', confirmed: r.yes };
  }

  async rate(): Promise<{ score: number; note: string } | null> {
    const id = `ask_${Date.now()}`;
    // Don't hold the close-out hostage: no answer within 2 minutes means no rating.
    const r = await Promise.race([
      this.ask({ id, kind: 'rate' }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 120_000)),
    ]);
    this.pending = undefined;
    return r && !('said' in r) && r.kind === 'rate' ? { score: r.score, note: r.note } : null;
  }

  note(text: string): void {
    this.send({ type: 'note', text });
  }
}

/** A reply as the sentences it's spoken in, one caption each. */
export function speechSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Makes a line's speech ahead of time, split the way the meeting will ask for it, so it plays
 * the moment it's said (the prepared opening, made on the pre-join screen).
 */
export function prepareLine(tts: TextToSpeech, text: string): void {
  speechSentences(text).forEach((s, i) => {
    tts.prepare?.(s, { continues: i > 0 });
  });
}

/** "B", "option b", "b please", or the option's label ("the illustrated one"). */
export function matchOption(said: string, options: DecisionOptionT[]): DecisionOptionT | undefined {
  const s = said.toLowerCase();
  const byId = options.find(
    (o) =>
      new RegExp(`(^|\\b(option|choice|go with|pick|letter)\\s+)${o.id.toLowerCase()}\\b`).test(
        s,
      ) || s.trim().replace(/[.!]/g, '') === o.id.toLowerCase(),
  );
  if (byId) return byId;
  const byLabel = options.filter((o) =>
    o.label
      .toLowerCase()
      .split(/\W+/)
      .some((w) => w.length > 4 && s.includes(w)),
  );
  return byLabel.length === 1 ? byLabel[0] : undefined;
}
