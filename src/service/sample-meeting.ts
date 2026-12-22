import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PresenterStyle, SampleAction, UiEvent, WorkItem } from '../app/shared/ipc.js';
import { SampleRun, type SampleSegments } from '../core/meeting/sample.js';
import { SAMPLE_PAGES, type SamplePick } from '../core/meeting/sample-script.js';
import type { StageItem } from '../core/meeting/stage.js';
import { LivePreview } from '../core/preview/live.js';
import { PACKAGE_ROOT } from '../core/version.js';
import type { SpeakOptions, TextToSpeech } from '../core/voice/providers.js';
import { AppChannel } from './app-channel.js';

/** The sample's pages and pictures, shipped with the app and only ever read. */
export const SAMPLE_DIR = join(PACKAGE_ROOT, 'examples', 'sample-meeting');

/** How long a line should take, and how long it may: milliseconds a word. */
const READ_MS = 300;
const LATE_MS = 700;

/**
 * Keeps the sample moving at a person's pace whatever the voice does (ADR-147). A voice that
 * fails at once (none installed, no sound device) would flick the captions past, so a line then
 * stays up as long as it takes to read; one that never says it's done is given up on.
 */
export class PacedVoice implements TextToSpeech {
  constructor(
    private voice: TextToSpeech,
    private readMs = READ_MS,
    private lateMs = LATE_MS,
  ) {}

  prepare(text: string, opts?: SpeakOptions): void {
    this.voice.prepare?.(text, opts);
  }
  discard(): void {
    this.voice.discard?.();
  }

  async speak(text: string, signal?: AbortSignal, opts?: SpeakOptions): Promise<void> {
    if (signal?.aborted) return;
    const words = text.split(/\s+/).filter(Boolean).length;
    const since = Date.now();
    // The caption shows even when the voice never starts.
    let started = false;
    const onStart: SpeakOptions['onStart'] = (info) => {
      if (started) return;
      started = true;
      opts?.onStart?.(info);
    };
    const own = new AbortController();
    const stop = () => own.abort();
    signal?.addEventListener('abort', stop, { once: true });
    try {
      const spoke = this.voice.speak(text, own.signal, { ...opts, onStart }).catch((err: Error) => {
        console.warn(`[sample] the voice failed: ${err.message}`);
      });
      await Promise.race([spoke, wait(3000 + words * this.lateMs, own.signal)]);
      if (own.signal.aborted) return;
      onStart();
      const need = words * this.readMs;
      const took = Date.now() - since;
      if (took < need / 2) await wait(need - took, own.signal);
    } finally {
      signal?.removeEventListener('abort', stop);
      own.abort();
    }
  }
}

/** Resolves after `ms`, or as soon as `signal` aborts. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

/**
 * One sample meeting (ADR-147): the script (core/meeting/sample.ts) on a real AppChannel, over a
 * preview of the bundled pages. It's kept apart from the service's own meeting on purpose: no
 * project, no trace, no build, no plan usage, nothing written, and its events travel inside a
 * `sample` event so only the window showing it reacts.
 */
export class SampleMeeting {
  private channel: AppChannel;
  private run: SampleRun;
  private preview: LivePreview;
  private segments: SampleSegments = [];
  private over = false;

  constructor(
    private o: {
      emit: (e: UiEvent) => void;
      tts: TextToSpeech;
      speak: boolean;
      presenter: PresenterStyle;
      dir?: string;
      now?: () => Date;
    },
  ) {
    const dir = o.dir ?? SAMPLE_DIR;
    if (!existsSync(join(dir, 'site', 'index.html')))
      throw new Error("The sample meeting isn't in this copy of the app. Download it again.");
    this.preview = new LivePreview(dir);
    this.channel = new AppChannel(
      (e) => this.send(e),
      this.preview,
      o.tts,
      async (item) => pictures(dir, item),
      o.speak,
      o.presenter,
    );
    // Its script waits for the person; nothing asks them twice.
    this.channel.setNudge(0);
    this.run = new SampleRun(this.channel, {
      onPlan: (segments) => {
        this.segments = segments;
        this.send({
          type: 'plan',
          author: 'code',
          segments: segments.map((s) => ({
            id: s.id,
            title: s.title,
            kind: s.stage.kind,
            ...(s.section && { section: s.section }),
            ...(s.script && { script: s.script }),
          })),
        });
      },
      onBooked: (when) =>
        this.send({ type: 'booked', meetingId: 'sample', when: when.toISOString() }),
      ...(o.now && { now: o.now }),
    });
  }

  async start(): Promise<void> {
    await this.preview.start();
    // Left before the first page was up.
    if (this.over) {
      await this.preview.stop();
      return;
    }
    this.send({ type: 'preview', url: this.preview.url() });
    this.send({ type: 'speaking', on: this.o.speak });
    void this.run
      .run()
      .catch((err: Error) => {
        if (!this.over) this.send({ type: 'error', message: err.message });
      })
      .finally(() => this.end());
  }

  /**
   * The person left, or a real meeting is starting. Safe to call at any moment, and again.
   * `quiet`: another one is taking its place, so the window isn't told it ended.
   */
  end(quiet = false): void {
    if (this.over) return;
    this.over = true;
    const finished = this.run.reachedEnd;
    this.run.end();
    this.channel.leave();
    void this.preview.stop();
    if (!quiet) this.o.emit({ type: 'sample', ended: { finished } });
  }

  /** One move by the person, already checked by `sampleAction`. */
  act(a: SampleAction): void | Promise<void> {
    if (this.over) return;
    switch (a.do) {
      case 'say':
        return this.channel.userTurn(a.text, a.target, a.id);
      case 'answer':
        return this.channel.answer(a.answer);
      case 'go':
        return this.channel.go(a.go);
      case 'stop':
        return this.channel.stopSpeaking();
      case 'speaking':
        return this.channel.setSpeaking(a.on);
      case 'presenter':
        return this.channel.setPresenter(a.style);
      case 'play':
        return this.channel.playLine(a.text);
      case 'page':
        return this.channel.showingPage(a.page);
      case 'point':
        return this.run.pointed(a.at ?? undefined);
    }
  }

  /** The pages in the Work menu: the home page, and the picked one once it's built. */
  work(): WorkItem[] {
    const updatedAt = new Date().toISOString();
    const built = this.segments.find((s) => s.id === 'built');
    const page = built?.stage.kind === 'site' ? built.stage.page : undefined;
    const picked = built?.beats[0]?.id !== 'built-u1';
    return [
      { path: 'index.html', kind: 'page', title: 'Home page', updatedAt },
      ...(page && picked
        ? [
            {
              path: page,
              kind: 'page' as const,
              title:
                page === SAMPLE_PAGES['A' satisfies SamplePick] ? 'Pick a time' : 'Ask for a call',
              updatedAt,
            },
          ]
        : []),
    ];
  }

  /**
   * Nothing here can be put back (there is no history behind it), so the room never offers it.
   */
  private send(e: UiEvent): void {
    if (this.over || e.type === 'put-back-offer') return;
    this.o.emit({ type: 'sample', event: e });
  }
}

/** Checks one of the window's moves; anything else is refused, and none reach a real meeting. */
export function parseSampleAction(raw: unknown): SampleAction {
  const a = (raw ?? {}) as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
  const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
  const bad = () => new Error('not something the sample meeting knows');
  switch (a.do) {
    case 'say': {
      const target = text(a.target, 2000);
      const id = text(a.id, 64);
      return {
        do: 'say',
        text: text(a.text, 4000) ?? '',
        ...(target && { target }),
        ...(id && { id }),
      };
    }
    case 'answer': {
      const x = obj(a.answer);
      const id = text(x.id, 64);
      if (id && x.kind === 'choice' && (x.optionId === 'A' || x.optionId === 'B'))
        return { do: 'answer', answer: { id, kind: 'choice', optionId: x.optionId } };
      if (id && x.kind === 'confirm' && typeof x.yes === 'boolean')
        return { do: 'answer', answer: { id, kind: 'confirm', yes: x.yes } };
      throw bad();
    }
    case 'go': {
      const g = obj(a.go);
      const to = text(g.to, 40);
      if ((g.how !== 'next' && g.how !== 'back' && g.how !== 'jump') || !to) throw bad();
      return { do: 'go', go: { how: g.how, to } };
    }
    case 'stop':
      return { do: 'stop' };
    case 'speaking':
      return { do: 'speaking', on: a.on === true };
    case 'presenter':
      return { do: 'presenter', style: a.style === 'classic' ? 'classic' : 'orb' };
    case 'play':
      return { do: 'play', text: text(a.text, 1200) ?? '' };
    case 'page': {
      const page = text(a.page, 130);
      if (!page || !/^[A-Za-z0-9._/-]{1,120}(#\d{1,3})?$/.test(page)) throw bad();
      return { do: 'page', page };
    }
    case 'point':
      return { do: 'point', at: text(a.at, 2000) ?? null };
    default:
      throw bad();
  }
}

/** The bundled pictures a board needs, as data URLs. */
function pictures(dir: string, item: StageItem): Record<string, string> {
  const read = (name: string) =>
    `data:image/jpeg;base64,${readFileSync(join(dir, 'shots', `${name}.jpg`)).toString('base64')}`;
  if (item.kind === 'before_after') return { before: read('before'), after: read('after') };
  if (item.kind === 'changes')
    return { 'sample-hero': read('after'), 'sample-levels': read('levels') };
  return {};
}
