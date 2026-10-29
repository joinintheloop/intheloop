import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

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
      /** Claude's voice: a natural Kokoro voice (ADR-018), or "mac" for the system voice. */
      claude: z.enum(['af_heart', 'am_michael', 'bf_emma', 'mac']).default('af_heart'),
      /** A macOS voice name for `say` (see `say -v ?`); the system voice when unset. */
      ttsVoice: z.string().optional(),
      whisperModel: z.string().optional(),
    })
    .prefault({}),
  meeting: z
    .object({
      // Meetings present the work and gather feedback; the work happens between them. Live edits
      // (the builder changing the site mid-meeting) are an opt-in (ADR-016).
      liveEdits: z.boolean().default(false),
    })
    .prefault({}),
  auth: AuthSchema.default({ mode: 'inherit-local-cli' }),
  models: z
    .object({
      host: z.string().default('claude-haiku-5-5'),
      builder: z.string().default('claude-opus-5-5'),
      // Writes the next meeting's plan after a build. Nobody waits on it, so it can think (ADR-016).
      prep: z.string().default('claude-sonnet-5-5'),
      // Grades screenshots against eval rubrics. Needs good vision; it's cheap per call.
      grader: z.string().default('claude-sonnet-5-5'),
    })
    .prefault({}),
  effort: z
    .object({
      builder: EffortSchema.default('high'),
      liveEdit: EffortSchema.default('medium'),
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
  const raw = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  // The Mac app decides auth (ADR-002): it keeps the API key in the Keychain and passes it,
  // with the person's choice, through the environment when it starts the service.
  const shellAuth = process.env.INLOOP_AUTH;
  if (shellAuth === 'api-key') raw.auth = { mode: 'api-key' };
  else if (shellAuth === 'inherit-local-cli') raw.auth = { mode: 'inherit-local-cli' };
  return ConfigSchema.parse(raw);
}
