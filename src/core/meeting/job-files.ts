import { existsSync, readFileSync } from 'node:fs';
import type { ProjectStore } from '../project/store.js';
import type { JobRecord } from './jobs.js';

/**
 * Where a background job's answer goes when it can't be said in the meeting (ADR-093): an open
 * question in questions.md for the next meeting, carrying Claude's answer and where it came
 * from, and the meeting's own notes (`meetings/<id>/claude-answers.md`), which the recap and the
 * next plan read. The answer stays Claude's: the question stays open until the person settles
 * it, and nothing marks it answered in their name (Codex review, point 4).
 */

export const ANSWERS_FILE = (meetingId: string) => `meetings/${meetingId}/claude-answers.md`;

export function fileJob(store: ProjectStore, job: JobRecord): { changed: string[] } {
  const changed: string[] = [];
  const r = job.result;
  if (job.state === 'ready' && r) {
    const q = store.addQuestion(job.question, job.meetingId, {
      by: 'claude',
      job: job.id,
      claude: r.spoken,
      confidence: r.confidence,
      ...(r.sources.length && {
        sources: r.sources
          .map((s) => s.ref)
          .join(', ')
          .slice(0, 400),
      }),
      ...(job.delivery?.decidedBefore && { decided_before: job.delivery.decidedBefore }),
    });
    changed.push('questions.md');
    appendAnswer(store, job, [
      `## ${job.question}`,
      '',
      r.spoken,
      '',
      ...(r.detail ? [r.detail, ''] : []),
      ...(r.sources.length ? [`Sources: ${r.sources.map((s) => s.ref).join(', ')}`, ''] : []),
      ...(job.delivery?.decidedBefore
        ? [
            `They decided "${job.delivery.decidedBefore}" before this came back: worth checking it still holds.`,
            '',
          ]
        : []),
      `_Claude's answer (${r.confidence}), after the meeting; open as ${q.id} until you settle it._`,
      '',
    ]);
    changed.push(ANSWERS_FILE(job.meetingId));
    return { changed };
  }
  if (job.state === 'failed' || job.state === 'lost') {
    store.addQuestion(job.question, job.meetingId, {
      by: 'claude',
      job: job.id,
      note:
        job.state === 'lost'
          ? 'Claude was looking into this when the app stopped'
          : 'Claude couldn’t find this in the meeting',
    });
    changed.push('questions.md');
  }
  return { changed };
}

function appendAnswer(store: ProjectStore, job: JobRecord, lines: string[]): void {
  const rel = ANSWERS_FILE(job.meetingId);
  const path = store.path(rel);
  const before = existsSync(path)
    ? readFileSync(path, 'utf8')
    : `# What Claude looked into for meeting ${job.meetingId}\n\n`;
  store.write(rel, `${before.replace(/\n*$/, '\n\n')}${lines.join('\n')}`);
}
