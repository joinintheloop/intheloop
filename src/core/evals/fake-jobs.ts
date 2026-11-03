import { fileJob } from '../meeting/job-files.js';
import { JobSupervisor } from '../meeting/job-supervisor.js';
import type { WorkerLimits } from '../meeting/jobs.js';
import { contentWords } from '../meeting/repeats.js';
import type { WorkerResult } from '../meeting/worker-result.js';
import { FakeWorkerRunner, parseFakeWorker, type WorkerRequest } from '../runtime/worker.js';

/**
 * Background jobs for evals and the bench without a model (ADR-093): a worker that answers after
 * a set time with a canned answer, so the host's handing-off, the chip and the delivery rules can
 * be measured at no cost. `spec`: `fake:<ms>`, `fake:fail[:<ms>]` or `fake:hang`.
 */
export function fakeJobs(
  spec = process.env.INLOOP_WORKER ?? 'fake:2000',
  opts: {
    answer?: (question: string) => Partial<WorkerResult> | undefined;
    limits?: Partial<WorkerLimits>;
  } = {},
): { supervisor: JobSupervisor; runner: FakeWorkerRunner<WorkerResult> } {
  const f = parseFakeWorker(spec);
  if (!f) throw new Error(`not a fake worker: ${spec} (fake:<ms>, fake:fail, fake:hang)`);
  const runner = new FakeWorkerRunner<WorkerResult>({
    ms: f.ms,
    outcome: f.outcome,
    answer: (req) => cannedAnswer(questionOf(req), opts.answer),
  });
  // Usage never blocks a fake job.
  const supervisor = new JobSupervisor({
    runner,
    file: fileJob,
    limits: { fiveHourMax: 1.01, weekMax: 1.01, ...opts.limits },
  });
  return { supervisor, runner };
}

/** The question a worker request carries (between its `<question>` tags). */
export function questionOf(req: WorkerRequest<WorkerResult>): string {
  const text =
    typeof req.first === 'string'
      ? req.first
      : req.first.map((b) => ('text' in b ? b.text : '')).join('\n');
  return text.match(/<question>\n([\s\S]*?)\n<\/question>/)?.[1]?.trim() ?? '';
}

export function cannedAnswer(
  question: string,
  answer?: (question: string) => Partial<WorkerResult> | undefined,
): WorkerResult {
  const topic = contentWords(question).slice(0, 4).join(' ') || 'that';
  return {
    topic,
    found: true,
    spoken: `Claude checked the project's files on ${topic}. This is a stand-in answer from the test worker.`,
    detail: `A stand-in answer for "${question}", from the fake worker the bench and evals use.`,
    sources: [{ kind: 'meeting', ref: 'test worker' }],
    confidence: 'likely',
    ...answer?.(question),
  };
}
