import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Config } from '../config.js';
import { readTrace } from '../trace/reader.js';
import { judgePresentation } from './judge.js';
import { pointedAnchors, probeAnchors } from './pointing-probe.js';
import { meetingInputs, type Scorecard, scorePresentation } from './presentation.js';

/**
 * A meeting's presentation scorecard from its trace file (ADR-043): the measures counted from
 * the trace, pointing checked in a browser at the stage's size, and, when asked, the judge.
 * Saved beside the trace as `runs/<run>.scorecard.json`, so a rating given later can be held up
 * against it.
 */
export async function scoreMeeting(
  tracePath: string,
  opts: { config?: Config; judge?: boolean; probe?: boolean; save?: boolean } = {},
): Promise<Scorecard> {
  const all = readTrace(tracePath);
  const runId = all.find((e) => e.type === 'run.start')?.run_id ?? all[0]?.run_id;
  const events = all.filter((e) => e.run_id === runId);
  const inputs = await meetingInputs(tracePath, events);
  const projectDir = dirname(dirname(tracePath));
  let onScreen: ((page: string, at: string) => boolean | undefined) | undefined;
  if (opts.probe !== false) {
    const seen = await probeAnchors(join(projectDir, 'site'), pointedAnchors(events));
    if (seen.size) onScreen = (page, at) => seen.get(`${page}|${at}`);
  }
  const judge =
    opts.judge && opts.config
      ? await judgePresentation({
          config: opts.config,
          events,
          script: inputs.script,
          tasks: inputs.tasks,
          built: inputs.built,
          work: inputs.work,
          traceDir: dirname(tracePath),
        })
      : // A judged scorecard saved earlier keeps its verdict.
        loadScorecard(tracePath)?.judge;
  const card = scorePresentation({
    events,
    ...inputs,
    ...(onScreen && { onScreen }),
    ...(judge && { judge }),
  });
  if (opts.save !== false) saveScorecard(tracePath, card);
  return card;
}

export const scorecardPath = (tracePath: string) =>
  tracePath.replace(/\.jsonl$/, '.scorecard.json');

export function saveScorecard(tracePath: string, card: Scorecard): string {
  const path = scorecardPath(tracePath);
  writeFileSync(path, `${JSON.stringify(card, null, 2)}\n`);
  return path;
}

export function loadScorecard(tracePath: string): Scorecard | undefined {
  const path = scorecardPath(tracePath);
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Scorecard;
  } catch {
    return undefined;
  }
}
