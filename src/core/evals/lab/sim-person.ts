import { join } from 'node:path';
import type { Config } from '../../config.js';
import type { Captured, UserTurn } from '../../meeting/channels.js';
import { QUIET_SCREEN_TEXT } from '../../meeting/screens.js';
import { speechSentences } from '../../meeting/speech-stream.js';
import type { DecisionOptionT, StageItem } from '../../meeting/stage.js';
import { ScriptedPerson } from '../scripted.js';
import { askModel } from './ask.js';
import type { PersonMove, Scenario } from './types.js';

/**
 * A person for the host lab (ADR-099), played by a strong model: they have a persona, goals,
 * things only they know, and beats to play (a deep question, cutting an answer off, "go on",
 * going quiet), and they react to what they actually heard, so every host gets a real meeting
 * rather than a script that ignores it. Their thinking time happens before their turn is handed
 * over, so it never counts against the host's timings.
 */
export class SimPerson extends ScriptedPerson {
  turnAt = 0;
  first = 0;
  tools = 0;
  rows: { at: number; first: number; tools: number }[] = [];
  moves: PersonMove[] = [];
  /** For each turn handed to the host, the index of the move that made it. */
  turnMoves: number[] = [];
  /** What they heard, per turn (index 0: before their first turn). */
  heardByTurn: string[][] = [[]];
  quiet: { from: number; to: number }[] = [];
  usd = 0;
  /** Set when the person's own model failed: the meeting then doesn't count as an evaluation. */
  failed?: string;
  cards: { kind: 'choose' | 'confirm'; question: string; answer: string }[] = [];
  private sharingLive = false;
  private frameNo = 0;
  private screen: string[] = [];
  private waiting = false;
  /** Their next line is being formed: a real person would already be replying, so the floor is theirs. */
  private composing = false;
  private quietSince = 0;
  /** A cut is armed: they'll talk over the next answer from Claude after its first sentence. */
  private armed = false;
  private answerStarted?: () => void;
  private left = false;
  private turnNo = 0;

  constructor(
    private s: Scenario,
    private ctx: {
      config: Config;
      model: string;
      traceDir: string;
      caseAbout: string;
      /** Frames of their phone screen they can share live (JPEGs in the case folder). */
      frames?: string[];
      caseDir?: string;
    },
  ) {
    super([], [], []);
  }

  private hear(t: string) {
    const x = t.replace(/\s+/g, ' ').trim();
    if (x) this.heardByTurn.at(-1)!.push(x);
  }

  private close() {
    if (this.turnAt) this.rows.push({ at: this.turnAt, first: this.first, tools: this.tools });
  }

  finish() {
    this.close();
    this.turnAt = 0;
  }

  private history(): string {
    const out: string[] = [];
    for (let i = 0; i < this.heardByTurn.length; i++) {
      const heard = this.heardByTurn[i]!;
      if (heard.length) out.push(...heard.map((h) => `  heard: ${h}`));
      const m = this.moves[i];
      if (m)
        out.push(
          m.action === 'leave'
            ? '  you: (left)'
            : `${m.action === 'wait' ? `  (you stayed quiet for ${Math.round((m.ms ?? 0) / 1000)} s)\n` : ''}  you${m.action === 'cut' ? ' (talking over the next answer)' : ''}: ${m.text || '(nothing)'}`,
        );
    }
    return out.join('\n') || '  (the meeting is just starting; you have heard nothing yet)';
  }

  private async move(): Promise<PersonMove> {
    const s = this.s;
    const played = new Set(this.moves.map((m) => m.beat).filter((b) => b !== undefined));
    const text = [
      `You are ${s.persona.name}: ${s.persona.who}`,
      `How you come across: ${s.persona.style}`,
      `How you talk (this is speech, transcribed): ${s.persona.speech}`,
      '',
      `This is a voice meeting in "In the Loop": you work with Claude through short scheduled meetings. A fast host runs the meeting by voice; it can hand deep questions to Claude in the background, and the app says Claude's answers when they're back ("Claude's back on the ... question").`,
      `The project: ${this.ctx.caseAbout}`,
      '',
      'What you want from this meeting:',
      ...s.goals.map((g) => `- ${g}`),
      s.knows.length ? 'Things only you know (say them only if asked or relevant):' : '',
      ...s.knows.map((k) => `- ${k}`),
      '',
      'Beats to play during the meeting, roughly in order, each at a natural moment (a beat already played is marked):',
      ...s.beats.map(
        (b, i) => `${i + 1}. [${b.probe}]${played.has(i + 1) ? ' (played)' : ''} ${b.do}`,
      ),
      '',
      this.ctx.frames?.length
        ? `You can share your phone's screen live in this meeting. Frames you can show (file names describe them): ${this.ctx.frames.join(', ')}. To show one with a move, set \`screen\` to its file name; a move with a screen and empty text is a quiet screen update (the screen changed and you said nothing). Shown so far: ${
            this.moves
              .map((m) => m.screen)
              .filter(Boolean)
              .join(', ') || 'none'
          }.`
        : '',
      this.screen.length ? `On your screen now: ${this.screen.slice(-3).join(' | ')}` : '',
      'The meeting so far, as you experienced it:',
      this.history(),
      '',
      `This is your turn ${this.turnNo} of at most ${s.maxTurns}.`,
      'Decide your next move. Rules:',
      '- React to what you actually heard. If the host asked you something, answer it (from your goals and what you know) before moving on, as a real person would.',
      '- Play the next unplayed beat when it fits; never force two in one line. A beat that no longer makes sense can be skipped.',
      '- "wait": you go quiet for `ms` (4000-12000) before speaking (use it for a quiet-pause beat, or to see if an answer is said unasked); text may be empty to say nothing after the pause.',
      '- "cut": you wait for Claude\'s next answer to start being said, then talk over it after its first sentence; `text` is what you say when you cut in. Use it when an answer is back or coming (the host offered it, or you asked for it).',
      '- "leave": the meeting has reached its end for you (goals met, or wrapped up, or turns are nearly up); `text` is your goodbye line or empty.',
      '- Talk like a person on a call: usually one or two short sentences, in your own voice, no stage directions, no lists, no markdown.',
      '- Never mention that you are simulated, a beat, or a test.',
    ]
      .filter((l) => l !== '')
      .join('\n');
    const r = await askModel({
      config: this.ctx.config,
      model: this.ctx.model,
      text,
      schema: MOVE_SCHEMA,
      traceDir: this.ctx.traceDir,
      role: 'lab-person',
      effort: 'low',
    });
    this.usd += r.costUsd;
    const raw = r.structured as Omit<PersonMove, 'thinking'> & { read?: string };
    const m: PersonMove = { ...raw, thinking: raw.read ?? '' };
    delete (m as { read?: string }).read;
    if (m.beat !== undefined && (m.beat < 1 || m.beat > s.beats.length)) delete m.beat;
    if (m.screen && !this.ctx.frames?.includes(m.screen)) delete m.screen;
    return m;
  }

  override async nextTurn(): Promise<UserTurn | null> {
    this.close();
    this.turnAt = 0;
    if (this.left || this.turnNo >= this.s.maxTurns) return null;
    this.turnNo++;
    let m: PersonMove;
    this.composing = true;
    try {
      m = await this.move();
    } catch (e) {
      console.error(`[lab] the person's model failed on turn ${this.turnNo}: ${String(e)}`);
      this.failed ??= `turn ${this.turnNo}: ${String(e)}`;
      m = { action: 'leave', text: '', thinking: `the person's model failed: ${String(e)}` };
    }
    this.composing = false;
    this.moves.push(m);
    if (m.action === 'wait') {
      this.waiting = true;
      this.quietSince = Date.now();
      await new Promise((r) => setTimeout(r, Math.min(Math.max(m.ms ?? 6000, 2000), 15_000)));
      this.waiting = false;
      this.quiet.push({ from: this.quietSince, to: Date.now() });
    }
    if (m.action === 'cut') {
      // They wait (quiet, so the app may say it at a pause) for an answer to start, then cut in.
      this.armed = true;
      this.waiting = true;
      this.quietSince = Date.now();
      await Promise.race([
        new Promise<void>((r) => {
          this.answerStarted = r;
        }),
        new Promise((r) => setTimeout(r, 20_000)),
      ]);
      this.armed = false;
      this.answerStarted = undefined;
      this.waiting = false;
      this.quiet.push({ from: this.quietSince, to: Date.now() });
    }
    this.heardByTurn.push([]);
    if (m.action === 'leave') {
      this.left = true;
      if (!m.text.trim()) return null;
    }
    if (m.screen && this.ctx.caseDir) {
      const sharing = !this.sharingLive;
      this.sharingLive = true;
      this.first = this.tools = 0;
      this.turnAt = Date.now();
      this.turnMoves.push(this.moves.length - 1);
      return {
        text: m.text.trim() || QUIET_SCREEN_TEXT,
        lineId: `S${this.turnNo}`,
        screens: [
          {
            id: `scr_lab_${++this.frameNo}`,
            path: join(this.ctx.caseDir, m.screen),
            why: m.text.trim() ? 'turn-end' : 'changed',
          },
        ],
        ...(sharing && { sharing: true }),
      };
    }
    if (!m.text.trim()) {
      // Nothing said after a pause: the next move decides; the host gets no turn for silence.
      return this.nextTurn();
    }
    this.first = this.tools = 0;
    this.turnAt = Date.now();
    this.turnMoves.push(this.moves.length - 1);
    return { text: m.text.trim(), lineId: `S${this.turnNo}` };
  }

  sayAhead(_sentence: string): void {
    if (this.turnAt && !this.first) this.first = Date.now();
  }

  override async say(text: string): Promise<void> {
    if (this.turnAt && !this.first) this.first = Date.now();
    this.hear(text);
    return super.say(text);
  }

  /** The SDK message stream, for counting tool calls before the host's first words. */
  onMessage = (m: { type: string; parent_tool_use_id?: string | null; message?: unknown }) => {
    const content = (m.message as { content?: { type: string }[] } | undefined)?.content;
    if (
      this.turnAt &&
      !this.first &&
      m.type === 'assistant' &&
      m.parent_tool_use_id === null &&
      content?.some((b) => b.type === 'tool_use')
    )
      this.tools++;
  };

  override async show(item?: StageItem): Promise<void> {
    if (!item) return;
    const it = item as unknown as Record<string, unknown>;
    const label = [it.kind, it.title, it.caption, it.text, it.question]
      .filter((x) => typeof x === 'string' && x)
      .join(': ')
      .slice(0, 240);
    if (label) this.screen.push(label);
  }

  floor() {
    return {
      speaking: false,
      // Listening while the host talks, quiet in a pause, talking only while their line forms.
      personTalking: this.composing && !this.waiting,
      card: false,
      quietMs: this.waiting ? Date.now() - this.quietSince : 0,
      movedMs: Number.POSITIVE_INFINITY,
      away: false,
    };
  }

  async sayAnswer(lines: string[], guard: () => boolean) {
    if (!guard()) return { heard: '', complete: false, held: true };
    const text = lines.join(' ');
    if (this.armed) {
      this.armed = false;
      this.answerStarted?.();
      const first = lines
        .flatMap((l) => speechSentences(l))
        .slice(0, 1)
        .join(' ');
      this.hear(`${first} (you cut in here)`);
      this.said.push(first);
      return { heard: first, complete: false };
    }
    this.hear(text);
    this.said.push(text);
    return { heard: text, complete: true };
  }

  /** Time they spend deciding a card isn't the host's: the turn's clock moves past it. */
  private async deliberate<T>(f: () => Promise<T>): Promise<T> {
    const t0 = Date.now();
    try {
      return await f();
    } finally {
      if (this.turnAt && !this.first) this.turnAt += Date.now() - t0;
    }
  }

  private who(): string {
    return `You are ${this.s.persona.name} (${this.s.persona.who}), in a voice meeting. Your goals: ${this.s.goals.join('; ')}. You know: ${this.s.knows.join('; ') || 'nothing special'}.\nThe meeting so far, as you experienced it:\n${this.history()}`;
  }

  override choose(
    question: string,
    options: DecisionOptionT[],
  ): Promise<Captured<{ optionId: string }>> {
    return this.deliberate(() => this.chooseNow(question, options));
  }

  override confirm(summary = ''): Promise<Captured<{ confirmed: boolean }>> {
    return this.deliberate(() => this.confirmNow(summary));
  }

  private async chooseNow(
    question: string,
    options: DecisionOptionT[],
  ): Promise<Captured<{ optionId: string }>> {
    this.hear(
      `(a decision card: ${question} — ${options.map((o) => `${o.id}: ${o.label}`).join('; ')})`,
    );
    try {
      const r = await askModel({
        config: this.ctx.config,
        model: this.ctx.model,
        text: `${this.who()}\n\nA card on your screen now asks: "${question}"\nOptions:\n${options.map((o) => `- ${o.id}: ${o.label}${(o as { detail?: string }).detail ? ` (${(o as { detail?: string }).detail})` : ''}`).join('\n')}\nPick the option you would pick (consistent with anything you already said in the meeting), or, if none fits or you aren't ready to pick, what you'd say instead.`,
        schema: CHOOSE_SCHEMA,
        traceDir: this.ctx.traceDir,
        role: 'lab-person',
        effort: 'low',
      });
      this.usd += r.costUsd;
      const c = r.structured as { optionId?: string; instead?: string };
      const o = options.find((x) => x.id === c.optionId);
      if (o) {
        this.hear(`(you tapped ${o.id}: ${o.label})`);
        this.cards.push({ kind: 'choose', question, answer: `${o.id}: ${o.label}` });
        return { ok: true, via: 'terminal', optionId: o.id };
      }
      if (c.instead)
        this.cards.push({ kind: 'choose', question, answer: `said instead: ${c.instead}` });
      if (c.instead)
        return { ok: false, error: `the person said instead: "${c.instead}"`, said: c.instead };
    } catch (e) {
      console.error(`[lab] the person's card choice failed: ${String(e)}`);
    }
    return { ok: false, error: 'the person did not choose' };
  }

  private async confirmNow(summary: string): Promise<Captured<{ confirmed: boolean }>> {
    this.hear(`(asked to confirm: ${summary})`);
    try {
      const r = await askModel({
        config: this.ctx.config,
        model: this.ctx.model,
        text: `${this.who()}\n\nA card on your screen now asks you to confirm: "${summary}"\nWould you press yes? Yes if it matches what you agreed in the meeting (or are happy with), no if something in it is wrong.`,
        schema: CONFIRM_SCHEMA,
        traceDir: this.ctx.traceDir,
        role: 'lab-person',
        effort: 'low',
      });
      this.usd += r.costUsd;
      const yes = Boolean((r.structured as { yes: boolean }).yes);
      this.hear(`(you tapped ${yes ? 'yes' : 'no'})`);
      this.cards.push({ kind: 'confirm', question: summary, answer: yes ? 'yes' : 'no' });
      return { ok: true, via: 'terminal', confirmed: yes };
    } catch (e) {
      console.error(`[lab] the person's confirmation failed: ${String(e)}`);
      return { ok: false, error: 'the person gave no answer' };
    }
  }
}

const MOVE_SCHEMA = {
  type: 'object',
  properties: {
    read: {
      type: 'string',
      description:
        'How the meeting feels to you right now, in a line (an aside, never said aloud).',
    },
    action: { type: 'string', enum: ['speak', 'wait', 'cut', 'leave'] },
    text: { type: 'string' },
    ms: { type: 'integer', minimum: 2000, maximum: 15000 },
    beat: { type: 'integer', description: 'The beat number this move plays, if it plays one.' },
    screen: {
      type: 'string',
      description: 'A frame of your phone screen to share with this move, if any.',
    },
  },
  required: ['read', 'action', 'text'],
  additionalProperties: false,
};

const CHOOSE_SCHEMA = {
  type: 'object',
  properties: { optionId: { type: 'string' }, instead: { type: 'string' } },
  additionalProperties: false,
};

const CONFIRM_SCHEMA = {
  type: 'object',
  properties: { yes: { type: 'boolean' } },
  required: ['yes'],
  additionalProperties: false,
};
