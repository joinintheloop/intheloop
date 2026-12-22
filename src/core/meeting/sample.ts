import { parseAnchor } from './anchor.js';
import type { Captured, Channel } from './channels.js';
import {
  AFTER_PICK,
  askTime,
  BOOKED,
  LEFT_OPEN,
  NO_ANSWER,
  NO_ANSWER_CHOICE,
  NO_ANSWER_CONFIRM,
  OTHER_PART,
  offerInstead,
  POINT_THEN,
  partFor,
  SAMPLE_OPTIONS,
  SAMPLE_QUESTION,
  type SamplePick,
  type SampleSegment,
  sampleSegments,
} from './sample-script.js';
import type { Beat, StageItem } from './stage.js';

/** The meeting's channel, and the two things the sample needs of the live one beyond it. */
export interface SampleChannel extends Channel {
  setPlan(
    segments: { id: string; title: string; stage: StageItem; beats?: Beat[] | undefined }[],
  ): void;
  stopSpeaking(quiet?: boolean): void;
}

export type SampleSegments = ReturnType<typeof sampleSegments>;

export interface SampleHooks {
  /** The plan, at the start and again when a pick or a point changes what's ahead. */
  onPlan(segments: SampleSegments): void;
  /** The pretend next meeting was agreed. Nothing is written anywhere. */
  onBooked(when: Date): void;
  now?: () => Date;
}

/** Two days on at ten, moved past the weekend; `later` is the next weekday after it. */
export function nextTimes(now: Date): { first: Date; later: Date } {
  const weekday = (from: Date, days: number) => {
    const d = new Date(from);
    d.setDate(d.getDate() + days);
    d.setHours(10, 0, 0, 0);
    while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
    return d;
  };
  const first = weekday(now, 2);
  return { first, later: weekday(first, 1) };
}

const dayName = (d: Date) => d.toLocaleDateString('en-US', { weekday: 'long' });

const GO_ON = /^(next|continue|go on|carry on|keep going|ok(ay)?|yes|sure|ready|done)\b.{0,20}$/i;
const WRAP_UP = /\b(wrap (it |this )?up|finish)\b/i;

/**
 * The sample meeting (ADR-147): a fixed script played through the same channel a real meeting
 * uses, so the room, the captions, the cards and the orb are the real ones. No model, no project
 * and no files: it knows only the channel and its own words. It never moves on by itself; the
 * person's Next, answer or jump does.
 */
export class SampleRun {
  private current: SampleSegment = 'overview';
  private pick: SamplePick | undefined;
  private pointedAt: string | undefined;
  private pointedOnce = false;
  private lastSelector = '';
  /** A card is up, or the picked page is on its way: pointing waits. */
  private busy = false;
  private unanswered = 0;
  private ended = false;
  private segments: SampleSegments;
  private readonly times: { first: Date; later: Date };

  constructor(
    private channel: SampleChannel,
    private hooks: SampleHooks,
  ) {
    this.times = nextTimes(hooks.now?.() ?? new Date());
    this.segments = this.plan();
  }

  /** The person left: nothing more goes on stage, even if a line was still being said. */
  end(): void {
    this.ended = true;
  }

  /** They reached the last section, so leaving is finishing. */
  get reachedEnd(): boolean {
    return this.current === 'wrap';
  }

  /** Plays until the person leaves. */
  async run(): Promise<void> {
    this.sendPlan();
    await this.open('overview');
    for (;;) {
      const turn = await this.channel.nextTurn();
      if (!turn) return;
      this.channel.hostResponse?.();
      if (turn.go) {
        // The channel has put the section up already, and says its beats when the orb presents.
        const to = turn.go.to?.id;
        if (to) await this.open(to as SampleSegment, { shown: true, said: Boolean(turn.go.said) });
        continue;
      }
      // Picked on the overview's cards: the target is the section.
      const picked = this.segments.find((s) => s.id === turn.target);
      if (picked) {
        await this.open(picked.id);
        continue;
      }
      await this.typed(turn.text, Boolean(turn.anchor?.pinned));
    }
  }

  /**
   * They clicked a part of the page (the window's anchor, as JSON). Claude names it, as it would
   * answer "this". A second click on the same part, a card being up, or nothing pinned: nothing.
   */
  pointed(raw: string | undefined): void {
    if (this.ended) return;
    const a = parseAnchor(raw);
    if (!a?.pinned || !a.selector) {
      this.lastSelector = '';
      return;
    }
    const stage = this.segments.find((s) => s.id === this.current)?.stage;
    if (this.busy || stage?.kind !== 'site' || a.selector === this.lastSelector) return;
    this.lastSelector = a.selector;
    const part = partFor(a.selector);
    this.pointedAt = part === OTHER_PART ? this.pointedAt : part.name;
    this.refresh();
    const line = this.pointedOnce ? part.say : `${part.say} ${POINT_THEN}`;
    this.pointedOnce = true;
    this.channel.stopSpeaking(true);
    this.channel.hostResponse?.();
    void this.channel.say(line);
  }

  private plan(): SampleSegments {
    return sampleSegments({
      pick: this.pick,
      pointedAt: this.pointedAt,
      day: dayName(this.times.first),
    });
  }

  private refresh(): void {
    this.segments = this.plan();
    this.sendPlan();
  }

  private sendPlan(): void {
    this.channel.setPlan(
      this.segments.map(({ id, title, stage, beats }) => ({ id, title, stage, beats })),
    );
    this.hooks.onPlan(this.segments);
  }

  /** Puts a section up (unless the person's move did) and says its words, then its question. */
  private async open(
    id: SampleSegment,
    o: { shown?: boolean; said?: boolean } = {},
  ): Promise<void> {
    const seg = this.segments.find((s) => s.id === id);
    if (!seg || this.ended) return;
    this.current = id;
    this.lastSelector = '';
    if (!o.shown) await this.channel.show(seg.stage, seg.id);
    if (!o.said) this.speak(seg.id, seg.beats);
    if (id === 'decision') await this.decide();
    if (id === 'wrap') await this.book();
  }

  /** Not waited for: a card can come up while Claude talks, and Next can cut in. */
  private speak(segment: string, beats: Beat[]): void {
    if (this.channel.presentsBeats && this.channel.sayBeats)
      void this.channel.sayBeats(segment, beats);
    else void this.channel.say(beats.map((b) => b.say).join(' '));
  }

  private async decide(): Promise<void> {
    this.busy = true;
    try {
      for (;;) {
        const r = await this.channel.choose(SAMPLE_QUESTION, SAMPLE_OPTIONS);
        if (r.ok) {
          this.channel.hostResponse?.();
          this.pick = r.optionId === 'B' ? 'B' : 'A';
          this.refresh();
          await this.channel.say(AFTER_PICK[this.pick]);
          // Moved on or left while that was said: their move wins, and the channel drops this.
          await this.open('built');
          return;
        }
        if (!said(r)) return;
        this.channel.hostResponse?.();
        void this.channel.say(NO_ANSWER_CHOICE);
      }
    } finally {
      this.busy = false;
    }
  }

  private async book(): Promise<void> {
    this.busy = true;
    try {
      for (const when of [this.times.first, this.times.later]) {
        const yes = await this.confirmTime(when);
        if (yes === undefined) return;
        this.channel.hostResponse?.();
        if (yes) {
          this.hooks.onBooked(when);
          void this.channel.say(BOOKED);
          return;
        }
        if (when === this.times.first)
          void this.channel.say(offerInstead(dayName(this.times.later)));
      }
      void this.channel.say(LEFT_OPEN);
    } finally {
      this.busy = false;
    }
  }

  /** Yes, no, or undefined when they moved on or left. */
  private async confirmTime(when: Date): Promise<boolean | undefined> {
    for (;;) {
      const r = await this.channel.confirm(askTime(dayName(when)));
      if (r.ok) return r.confirmed;
      if (!said(r)) return undefined;
      this.channel.hostResponse?.();
      void this.channel.say(NO_ANSWER_CONFIRM);
    }
  }

  private async typed(text: string, aboutPart: boolean): Promise<void> {
    const at = this.segments.findIndex((s) => s.id === this.current);
    const next = this.segments[at + 1];
    if (!aboutPart && WRAP_UP.test(text)) return this.open('wrap');
    if (!aboutPart && GO_ON.test(text.trim()) && next) return this.open(next.id);
    void this.channel.say(NO_ANSWER[Math.min(this.unanswered++, NO_ANSWER.length - 1)]!);
  }
}

/** The person said something that wasn't an answer (as opposed to moving on, or leaving). */
const said = (r: Captured<object> & { ok: false }) => /the person said/.test(r.error);
