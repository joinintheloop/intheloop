import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { allTasks } from '../project/plan.js';
import type { ProjectStore } from '../project/store.js';

/** A meeting with no recorded process (older records): how long its trace must have been quiet. */
export const INTERRUPTED_AFTER_MS = 10 * 60_000;

const LABEL: Record<string, string> = { host: 'Host', person: 'You', 'claude-worker': 'Claude' };

/** Whether a process is still running (signal 0 checks without sending anything). */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists, it's just not ours.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Another live process (the CLI, a second copy of the app) is in this loop's meeting. */
export function inMeetingElsewhere(store: ProjectStore): boolean {
  return store
    .meetings()
    .some(
      (m) =>
        m.status === 'in_progress' &&
        m.pid !== undefined &&
        m.pid > 0 &&
        m.pid !== process.pid &&
        processAlive(m.pid),
    );
}

/**
 * A meeting left `in_progress` (the app was force-quit, the Mac lost power) is never closed out,
 * so it stays "in progress" forever. At service start, mark each one held (a first meeting
 * that never got to a plan is still to be had): ended when its trace
 * last moved, with its transcript (the one close-out already wrote, else one rebuilt from the
 * trace's lines). A meeting whose process is still running (a CLI meeting, say) is left alone;
 * one recorded before meetings kept their process is repaired once its trace has been quiet a
 * while. Returns the ids repaired.
 */
export function repairInterrupted(
  store: ProjectStore,
  now = Date.now(),
  alive: (pid: number) => boolean = processAlive,
): string[] {
  const repaired: string[] = [];
  for (const m of store.meetings()) {
    if (m.status !== 'in_progress') continue;
    if (m.pid !== undefined && m.pid !== process.pid && alive(m.pid)) continue;
    const tracePath = m.run_id ? store.path(`runs/${m.run_id}.jsonl`) : undefined;
    const hasTrace = !!tracePath && existsSync(tracePath);
    const lastMoved = hasTrace
      ? statSync(tracePath).mtimeMs
      : m.started_at
        ? Date.parse(m.started_at)
        : 0;
    if (m.pid === undefined && now - lastMoved < INTERRUPTED_AFTER_MS) continue;
    const lines = hasTrace ? transcriptLines(readFileSync(tracePath, 'utf8')) : [];
    let transcript = m.transcript ?? writtenTranscript(store, m.id);
    if (!transcript && lines.length) {
      const date = new Date(lastMoved || now).toISOString().slice(0, 10);
      let rel = `transcripts/${date}.md`;
      for (let n = 2; existsSync(store.path(rel)); n++) rel = `transcripts/${date}-${n}.md`;
      store.write(
        rel,
        `# Meeting ${m.id}\n\n_The app closed before this meeting ended; rebuilt from its trace._\n\n${lines.join('\n')}\n`,
      );
      transcript = rel;
    }
    const { pid: _pid, ...rest } = m;
    // A first meeting cut off before there was a plan is still to be had (see `runMeeting`).
    const undone = store.kickoffPending() && !allTasks(store.readPlan()).length;
    store.upsertMeeting({
      ...rest,
      status: 'held',
      notes_unsaved: true,
      ...(undone && { kickoff_unfinished: true }),
      ended_at: new Date(lastMoved || now).toISOString(),
      ...(transcript && { transcript }),
    });
    repaired.push(m.id);
  }
  return repaired;
}

function transcriptLines(trace: string): string[] {
  const out: string[] = [];
  for (const raw of trace.split('\n')) {
    if (!raw.includes('"transcript.line"')) continue;
    try {
      const e = JSON.parse(raw) as { type?: string; data?: { speaker?: string; text?: string } };
      if (e.type !== 'transcript.line' || !e.data?.text) continue;
      const who = LABEL[e.data.speaker ?? ''] ?? e.data.speaker ?? 'Host';
      out.push(`${who}: ${e.data.text}`);
    } catch {}
  }
  return out;
}

/** A transcript close-out already wrote for this meeting (the app quit before the record). */
function writtenTranscript(store: ProjectStore, id: string): string | undefined {
  const dir = store.path('transcripts');
  if (!existsSync(dir)) return undefined;
  const head = `# Meeting ${id}\n`;
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.md'))) {
    try {
      if (readFileSync(join(dir, f), 'utf8').startsWith(head)) return `transcripts/${f}`;
    } catch {}
  }
  return undefined;
}
