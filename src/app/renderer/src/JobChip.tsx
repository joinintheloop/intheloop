import { useEffect, useState } from 'react';
import type { JobView } from '../../shared/ipc';
import { chipFor } from '../../shared/job-chip';
import { OpenO } from './brand';

/**
 * What Claude is looking into in the background (ADR-093), in the lane under the stage: the Open
 * O's working motion and the question, then "Claude's answer is ready". Tell me says it now (or
 * asks Claude for what it has); Cancel stops it. Shows only while there's something to show.
 */
export function JobChip(props: {
  jobs: JobView[];
  onTell: (id: string) => void;
  onCancel: (id: string) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const chip = chipFor(props.jobs, now);
  const ticking = Boolean(chip && (chip.tone === 'working' || chip.tone === 'failed'));
  useEffect(() => {
    if (!ticking) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(t);
    };
  }, [ticking]);
  // A new event re-renders with the time it arrived, so a fresh chip doesn't wait a second.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the jobs changing is the trigger
  useEffect(() => {
    setNow(Date.now());
  }, [props.jobs]);
  if (!chip) return null;
  return (
    <div
      className={`job-chip ${chip.tone}`}
      role="status"
      aria-live="polite"
      data-testid="job-chip"
    >
      <OpenO size={18} state={chip.tone === 'working' ? 'working' : 'rest'} className="job-mark" />
      <span className="job-words">
        <span className="job-title">
          {chip.title}
          {chip.tone === 'working' ? ':' : ''}
          {chip.elapsed && <span className="job-time">{chip.elapsed}</span>}
          {chip.more > 0 && <span className="job-more">+{chip.more}</span>}
        </span>
        <span className="job-detail" title={chip.job.question}>
          {chip.detail}
        </span>
        {chip.job.note && chip.tone === 'working' && (
          <span className="job-note">{chip.job.note}</span>
        )}
      </span>
      {chip.tell && (
        <button type="button" className="link job-tell" onClick={() => props.onTell(chip.job.id)}>
          {chip.tone === 'ready' ? 'Tell me' : 'Tell me now'}
        </button>
      )}
      {chip.cancel && (
        <button
          type="button"
          className="link job-cancel"
          aria-label={`Cancel: ${chip.job.question}`}
          onClick={() => props.onCancel(chip.job.id)}
        >
          Cancel
        </button>
      )}
    </div>
  );
}
