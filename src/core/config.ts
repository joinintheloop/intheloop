import { existsSync, readFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { DEFAULT_APPEARANCE, toAppearance } from './appearance.js';
import { DEFAULT_HOST_MODEL } from './host-model.js';
import { HOST_KINDS } from './hosts.js';

/** Does the work between meetings (ADR-151). */
export const DEFAULT_BUILDER_MODEL = 'claude-opus-5-6';

/**
 * The model a build runs on when the default is refused: an Enterprise plan has Opus 5.6 off until
 * an admin turns it on, and zero data retention rules it out (ADR-151). Any other builder set in
 * config.json has none: it runs, or says why not.
 */
export function builderFallback(model: string): string | undefined {
  return model === DEFAULT_BUILDER_MODEL ? 'claude-opus-5-5' : undefined;
}

const EffortSchema = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);

const AuthSchema = z.discriminatedUnion('mode', [
  // Whatever the user's own Claude Code install is logged into. No auth code in this app (ADR-002).
  z.object({ mode: z.literal('inherit-local-cli') }),
  z.object({ mode: z.literal('api-key'), envVar: z.string().default('ANTHROPIC_API_KEY') }),
  z.object({
    mode: z.literal('gateway'),
    baseUrl: z.string().url(),
    tokenEnvVar: z.string().default('ANTHROPIC_AUTH_TOKEN'),
  }),
]);

const CapsSchema = z.object({ maxTurns: z.number().int().positive(), maxBudgetUsd: z.number() });

export const ConfigSchema = z.object({
  voice: z
    .object({
      // Like a normal meeting, the app listens all the time; push-to-talk (hold space) is optional.
      listening: z.enum(['always', 'push-to-talk']).default('always'),
      speak: z.boolean().default(true),
      /** The person uses the mic in meetings. Off: they join without it and type (#25). */
      talk: z.boolean().default(true),
      /** Claude's voice: a natural Kokoro voice (ADR-018), or "mac" for the system voice. */
      claude: z.enum(['af_heart', 'am_michael', 'bf_emma', 'mac']).default('af_heart'),
      /** A macOS voice name for `say` (see `say -v ?`); the system voice when unset. */
      ttsVoice: z.string().optional(),
      whisperModel: z.string().optional(),
    })
    .prefault({}),
  /** The person, across every loop: how they appear in meetings (#23). */
  me: z
    .object({
      // Kept forgiving: a hand-edited or newer value falls back per field instead of failing.
      appearance: z
        .unknown()
        .optional()
        .transform((v) => toAppearance(v)),
    })
    .prefault({})
    .catch({ appearance: DEFAULT_APPEARANCE }),
  meeting: z
    .object({
      // Meetings present the work and gather feedback; the work happens between them. Live edits
      // (the builder changing the site mid-meeting) are an opt-in (ADR-016).
      liveEdits: z.boolean().default(false),
      /**
       * Where Claude presents (#38, ADR-029): its own tile, or inside the work on stage as an orb
       * that points at what it's talking about. The orb is the default (the owner, 2026-10-30);
       * a saved `classic` ("Claude in its tile" in the meeting's ⋯ menu) stays.
       */
      presenter: z.enum(['classic', 'orb']).default('orb'),
      /**
       * Whether the host thinks before it answers (ADR-078). `adaptive` is the SDK's default:
       * the model decides. `off` skips thinking, for a sooner first sentence.
       */
      hostThinking: z.enum(['adaptive', 'off']).default('adaptive'),
      /**
       * The bridge (ADR-078): while Claude writes its reply, the app says a short, content-free
       * acknowledgement ("One moment.") so the person knows they were heard. Claude still gives
       * every answer; the bridge never says anything about the work.
       */
      bridge: z.boolean().default(true),
      /**
       * Background workers (ADR-093): the host hands questions it can't answer from the plan,
       * the stage or the meeting to a Claude worker, and the app says the answer at a pause.
       * One at a time, a few per meeting, and only while both plan windows have room for the
       * builder's work after the meeting. `perMeeting: 0` turns it off.
       */
      workers: z
        .object({
          perMeeting: z.number().int().min(0).max(12).default(4),
          concurrent: z.number().int().min(0).max(3).default(1),
          /** Workers may search and read the web (read-only either way; connectors stay off). */
          web: z.boolean().default(true),
          /** No new jobs once the 5-hour window is this full, or the week is. */
          fiveHourMax: z.number().min(0).max(1).default(0.7),
          weekMax: z.number().min(0).max(1).default(0.85),
        })
        .prefault({}),
    })
    .prefault({}),
  /**
   * Features in beta, off by default (Settings › Beta). Shared loops (ADR-091): "Let's have shared
   * loops be a beta feature. Toggle on in settings. Want to launch without it probably".
   */
  beta: z
    .object({ sharedLoops: z.boolean().default(false) })
    .prefault({})
    .catch({ sharedLoops: false }),
  /**
   * Brain, the person's notes app (ADR-108). Moodboards sync through files with no switch here
   * (Brain has its own). `search`: the builder may search Brain's notes, read-only, through
   * Brain's MCP server (Settings › Connected tools). Off until the person turns it on.
   */
  brainApp: z
    .object({ search: z.boolean().default(false) })
    .prefault({})
    .catch({ search: false }),
  /**
   * Shared loops (ADR-091): the GitHub App this build signs in with (its client id, and its slug
   * for the install page). Unset: signing in with a code isn't offered; the GitHub CLI's login
   * still works. `INLOOP_GITHUB_CLIENT_ID` overrides it.
   */
  sharing: z
    .object({
      githubClientId: z.string().max(60).optional(),
      githubAppSlug: z.string().max(60).optional(),
    })
    .prefault({}),
  auth: AuthSchema.default({ mode: 'inherit-local-cli' }),
  models: z
    .object({
      // Hosts meetings: Haiku by default, Sonnet when the person picks it (ADR-076).
      host: z.string().default(DEFAULT_HOST_MODEL),
      builder: z.string().default(DEFAULT_BUILDER_MODEL),
      // Writes the next meeting's plan after a build. Nobody waits on it, so it can think (ADR-016).
      prep: z.string().default('claude-sonnet-5-5'),
      // Grades screenshots against eval rubrics. Needs good vision; it's cheap per call.
      grader: z.string().default('claude-sonnet-5-5'),
      // Sorts saves onto moodboards and writes what each one says (ADR-056): small, frequent,
      // nobody waits on it, so the cheap model.
      moodboard: z.string().default('claude-haiku-5-5'),
      // Summarises the person's past work with Claude and suggests loops, once, at their request
      // (ADR-064): short reading, so the cheap model.
      pastWork: z.string().default('claude-haiku-5-5'),
      // Sorts a brain dump or the set-up interview into proposals across About me, memory,
      // moodboards and loops (ADR-069): one short call per dump, so the cheap model.
      outerLoop: z.string().default('claude-haiku-5-5'),
      // Draws each loop's picture (ADR-080): one short turn when a loop starts and when it has
      // moved on. Drawing a good small mark needs more than the cheapest model.
      visual: z.string().default('claude-sonnet-5-5'),
      // Looks things up in the background while a meeting goes on (ADR-093): quality matters
      // and nobody waits on its first word, so not the host's fast model.
      worker: z.string().default('claude-sonnet-5-5'),
    })
    .prefault({}),
  /**
   * Who hosts meetings when it isn't Claude (ADR-101): Gemini or an OpenAI-compatible server, on
   * the person's own key (kept in the Keychain, never here). `use` is Claude unless they turned
   * another one on in Settings › Who hosts › More hosts and agreed to what leaves the Mac; the
   * agreement is `consentFor`, which names the notice's version and where the words go, so a
   * new server or a new notice asks again. Absent: Claude, as before.
   */
  hosts: z
    .object({
      use: z.enum(HOST_KINDS).default('claude'),
      gemini: z
        .object({
          model: z.string().max(100).optional(),
          consentAt: z.string().max(40).optional(),
          consentFor: z.string().max(400).optional(),
        })
        .prefault({}),
      openai: z
        .object({
          baseUrl: z.string().max(300).optional(),
          model: z.string().max(100).optional(),
          consentAt: z.string().max(40).optional(),
          consentFor: z.string().max(400).optional(),
        })
        .prefault({}),
    })
    .prefault({})
    // A hand-edited block that doesn't parse is Claude, not a broken app.
    .catch({ use: 'claude', gemini: {}, openai: {} }),
  effort: z
    .object({
      // Levels moved on Opus 5.6: medium did as well as high there, in two thirds the time (ADR-151).
      builder: EffortSchema.default('medium'),
      liveEdit: EffortSchema.default('medium'),
      /** The meeting host's effort; unset is the model's default (ADR-078). */
      host: EffortSchema.optional(),
    })
    .prefault({}),
  caps: z
    .object({
      build: CapsSchema.default({ maxTurns: 60, maxBudgetUsd: 5 }),
      liveEdit: CapsSchema.default({ maxTurns: 12, maxBudgetUsd: 1 }),
      // The host gets a soft meter instead of maxBudgetUsd: a hard cap would end the meeting
      // mid-sentence. On a subscription it watches the plan's 5-hour window (warnAt = share used);
      // on an API key, estimated meeting spend (warnAt = share of softLimitUsd).
      meeting: z
        .object({ softLimitUsd: z.number().default(1), warnAt: z.number().default(0.8) })
        .prefault({}),
    })
    .prefault({}),
});

export type Config = z.infer<typeof ConfigSchema>;
export type AuthProfile = Config['auth'];

/** Root folder for projects. One git repo per project lives under it. */
export function inloopHome(): string {
  return process.env.INLOOP_HOME ?? join(homedir(), 'InTheLoop');
}

export function loadConfig(): Config {
  const file = join(inloopHome(), 'config.json');
  let raw = readSettings(file);
  // The Mac app decides auth (ADR-002): it keeps the API key in the Keychain and passes it,
  // with the person's choice, through the environment when it starts the service.
  const shellAuth = process.env.INLOOP_AUTH;
  if (shellAuth === 'api-key') raw.auth = { mode: 'api-key' };
  else if (shellAuth === 'inherit-local-cli') raw.auth = { mode: 'inherit-local-cli' };
  const parsed = ConfigSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  // Valid JSON that no longer fits (a hand edit, an older build's shape): set aside like a
  // damaged file, and run on the defaults rather than not at all.
  setAside(file);
  raw = {};
  if (shellAuth === 'api-key') raw.auth = { mode: 'api-key' };
  else if (shellAuth === 'inherit-local-cli') raw.auth = { mode: 'inherit-local-cli' };
  return ConfigSchema.parse(raw);
}

/**
 * The settings file as an object. A file that can't be read as one (cut off by a full disk or a
 * crash mid-write) is moved aside as `config.json.broken-<time>` and the defaults are used: the
 * service read this file at every start, so one bad write meant "Lost the connection" for good.
 */
// biome-ignore lint/suspicious/noExplicitAny: the raw file, checked by the schema
function readSettings(file: string): any {
  if (!existsSync(file)) return {};
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  } catch {
    // Falls through to setting it aside.
  }
  setAside(file);
  return {};
}

function setAside(file: string): void {
  try {
    renameSync(file, `${file}.broken-${Date.now()}`);
    console.error(`[config] ${file} couldn't be read; set aside, using the defaults`);
  } catch {
    // Read-only or already gone: the defaults still apply for this run.
  }
}
