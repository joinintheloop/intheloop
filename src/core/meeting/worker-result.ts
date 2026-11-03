import { z } from 'zod';
import { plainSpeech } from './plain-speech.js';
import { speechSentences } from './speech-stream.js';

/**
 * What a background worker hands back (ADR-093): one validated object, never free text. The app
 * says `spoken` word for word and shows `detail` in the chat, so "the host never invents" is a
 * property of the code: the host's own words never carry the answer (ADR-094).
 */

/** A plan change the worker proposes. Never applied unless the person agrees (host's update_plan). */
export const WorkerPlanOp = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('add_task'),
    phase: z.string().min(1).max(80),
    text: z.string().min(3).max(300),
  }),
  z.object({ op: z.literal('edit_task'), task_id: z.string().max(40), text: z.string().max(300) }),
  z.object({ op: z.literal('drop_task'), task_id: z.string().max(40) }),
]);
export type WorkerPlanOp = z.infer<typeof WorkerPlanOp>;

export const WorkerSource = z.object({
  kind: z.enum(['file', 'url', 'meeting']),
  ref: z.string().min(1).max(500),
});

export const WorkerResultSchema = z.object({
  /** Three to six words, for the chip and "Claude's back on …". */
  topic: z.string().min(2).max(60),
  /** Whether it found an answer. False: the app says it couldn't, and files the question. */
  found: z.boolean(),
  /** At most two plain sentences, said aloud word for word. */
  spoken: z.string().min(3).max(400),
  /** The full answer, for the chat and the notes (plain text). */
  detail: z.string().max(4000),
  sources: z.array(WorkerSource).max(12),
  confidence: z.enum(['sure', 'likely', 'unsure']),
  /**
   * The host said something about this before handing it over (`host_said` in the request) and
   * it was wrong or unsupported: one plain sentence putting it right. Empty when it was fine.
   */
  corrects_host: z.string().max(300).optional(),
  plan_ops: z.array(WorkerPlanOp).max(4).optional(),
});
export type WorkerResult = z.infer<typeof WorkerResultSchema>;

/** The JSON schema the Agent SDK's `outputFormat` takes. */
export function workerJsonSchema(): Record<string, unknown> {
  const s = z.toJSONSchema(WorkerResultSchema) as Record<string, unknown>;
  delete s.$schema;
  return s;
}

const ANNOUNCES =
  /^(two|three|four|five|a few|several|some) (things|points|issues|reasons|parts|options|steps)[.:!]?$/i;

/** The most words `spoken` may have before the rest moves to the detail. */
export const SPOKEN_MAX_WORDS = 45;

/**
 * Checks a worker's structured output and makes it safe to say: plain sentences, at most two,
 * at most `SPOKEN_MAX_WORDS` words (the rest moves to the front of the detail, so nothing is
 * lost). A result without an answer (`found: false`) is valid: it's how a worker says it
 * couldn't find one.
 */
export function checkWorkerResult(
  raw: unknown,
): { ok: true; result: WorkerResult; trimmed: boolean } | { ok: false; why: string } {
  const parsed = WorkerResultSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, why: parsed.error.issues[0]?.message ?? 'invalid' };
  const r = parsed.data;
  // A sentence that only announces a list ("Three things.") would use up one of the two that
  // are said, and the list would be cut (bench with the real worker, 2026-11-02): it's dropped.
  const sentences = speechSentences(plainSpeech(r.spoken).replace(/\n+/g, ' ')).filter(
    (x) => !ANNOUNCES.test(x.trim()),
  );
  if (!sentences.length) return { ok: false, why: 'nothing to say' };
  const kept: string[] = [];
  let words = 0;
  for (const s of sentences) {
    const n = s.split(/\s+/).filter(Boolean).length;
    if (kept.length >= 2 || (kept.length && words + n > SPOKEN_MAX_WORDS)) break;
    kept.push(s);
    words += n;
  }
  const rest = sentences.slice(kept.length).join(' ');
  const spoken = kept.join(' ');
  const detail = plainSpeech(rest ? `${rest}\n\n${r.detail}` : r.detail).trim();
  const { corrects_host: wrong, ...base } = r;
  const corrects = wrong ? plainSpeech(wrong).trim() : '';
  return {
    ok: true,
    trimmed: Boolean(rest),
    result: {
      ...base,
      topic: plainSpeech(r.topic)
        .replace(/[.?!]+$/, '')
        .trim(),
      spoken,
      detail,
      ...(corrects && { corrects_host: corrects }),
    },
  };
}
