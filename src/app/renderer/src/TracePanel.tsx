import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { stripWrapper } from '../../shared/errors';
import type {
  InLoopApi,
  ProjectSummary,
  RunGroup,
  RunInfo,
  TimelineItem,
  Why,
} from '../../shared/ipc';
import { formatTime, formatWhen } from '../../shared/when';
import { GIVE_UP_MS, LoadError, Pending, Skeleton, withTimeout } from './Loading';
import { MenuButton } from './MenuButton';
import { useDialog } from './Sheet';

/**
 * The trace viewer: the back of the room. Every meeting, live edit and build is a run with a
 * trace (`runs/*.jsonl`); this shows them as a timeline, and answers "why does this change
 * exist?" by walking from a commit back to the words that asked for it. Read-only, apart from
 * rating a run.
 */

type FlagFilter = 'all' | 'denial' | 'error' | 'question' | 'violation' | 'missing-reason';
const FILTERS: { id: FlagFilter; label: string }[] = [
  { id: 'all', label: 'Everything' },
  { id: 'denial', label: 'Denied' },
  { id: 'error', label: 'Errors' },
  { id: 'question', label: 'Questions' },
  { id: 'violation', label: 'Contract' },
  { id: 'missing-reason', label: 'No reason given' },
];

const ROLE_NAMES: Record<string, string> = {
  host: 'Meeting',
  builder: 'Build',
  live_edit: 'Live edit',
  prep: 'Prep',
  doctor: 'Doctor',
  grader: 'Grader',
};

const REASON_SOURCES: Record<string, string> = {
  arg: 'stated in the call',
  preceding_text: 'from what it wrote just before',
  shared: 'shared with the call before it',
  thinking: 'from its thinking',
  missing: 'none given',
};

const api = (window as unknown as { inloop: InLoopApi }).inloop;
// The trace is the back of the room: it keeps the technical message, minus the IPC wrapper.
const errText = (e: unknown) => stripWrapper((e as Error).message);
const SLOW = 'The trace took too long to read. Try again in a moment.';
/** Still being written: no end yet, and not one that stopped without finishing. */
const running = (r: RunInfo) => r.outcome === undefined && !r.interrupted;
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const k = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${n}`;
const tokensLabel = (r: RunInfo) =>
  `${k(r.tokens.input + r.tokens.output + r.tokens.cached)} tokens`;
const when = (iso: string) => formatWhen(iso);

export function TracePanel(props: {
  project?: string;
  /** Open on the "why" chain for this commit (from a change on stage). */
  why?: string;
  onClose: () => void;
}) {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState(props.project ?? '');
  // null until the first answer, so "No runs yet" never flashes while the list loads.
  const [groups, setGroups] = useState<RunGroup[] | null>(null);
  const [billing, setBilling] = useState<'subscription' | 'api'>('subscription');
  const [runId, setRunId] = useState('');
  const [run, setRun] = useState<{ info: RunInfo; items: TimelineItem[] } | null>(null);
  const [filter, setFilter] = useState<FlagFilter>('all');
  // The selected event by sequence number, so a refresh shows its latest state (a result or a
  // denial that arrived after it was clicked).
  const [pickedSeq, setPickedSeq] = useState<number | null>(null);
  const [whyRef, setWhyRef] = useState(props.why ?? '');
  const initialWhy = useRef(props.why);
  // A failed load shows where its content would be; a failed refresh keeps what's on screen.
  const [runsError, setRunsError] = useState('');
  const [runError, setRunError] = useState('');

  // Switching project clears the run in the same update, so no load ever pairs the new project
  // with the old project's run id.
  const changeProject = (p: string) => {
    setProject(p);
    setRunId('');
    setRun(null);
    setGroups(null);
    setRunsError('');
    setRunError('');
  };

  useEffect(() => {
    void api.listProjects().then((ps) => {
      setProjects(ps);
      setProject((p) => p || ps[0]?.name || '');
    });
  }, []);

  // What's selected right now. A response for anything else (a slow load from before a click,
  // or a poll that started before switching projects) is dropped instead of overwriting it.
  const current = useRef({ project, runId });
  current.current = { project, runId };

  const loadRuns = useCallback(async () => {
    if (!project) return;
    try {
      const r = await withTimeout(api.traceRuns(project), GIVE_UP_MS, SLOW);
      if (current.current.project !== project) return;
      setRunsError('');
      setGroups(r.groups);
      setBilling(r.billing);
      setRunId((id) => id || r.groups[0]?.run.runId || '');
    } catch (e) {
      if (current.current.project === project) setRunsError(errText(e));
    }
  }, [project]);

  const loadRun = useCallback(async () => {
    if (!project || !runId) return;
    const stale = () => current.current.project !== project || current.current.runId !== runId;
    try {
      const r = await withTimeout(api.traceRun(project, runId), GIVE_UP_MS, SLOW);
      if (stale()) return;
      setRun(r);
      setRunError('');
    } catch (e) {
      if (!stale()) setRunError(errText(e));
    }
  }, [project, runId]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  useEffect(() => {
    setPickedSeq(null);
    setRun((r) => (r && r.info.runId === runId ? r : null));
    setRunError('');
    // Opened from a change on stage: keep its "why" up until the first run has loaded.
    if (initialWhy.current) {
      setWhyRef(initialWhy.current);
      if (runId) initialWhy.current = undefined;
    } else {
      setWhyRef('');
    }
    void loadRun();
  }, [loadRun, runId]);

  // A run still being written (the meeting you're in, a build in progress) refreshes itself.
  const live = run !== null && running(run.info);
  // Keep refreshing while anything in the project is running (a meeting you've stopped looking
  // at, the build that starts after it), and for a few seconds after the selected run ends,
  // because the harness writes the meeting's commit and contract checks just after run.end.
  // A run that stopped without finishing doesn't count, or the viewer would poll it forever.
  const anyRunning = (groups ?? []).some((g) => running(g.run) || g.children.some(running));
  const endedAt =
    run?.info.durationMs !== undefined ? Date.parse(run.info.startedAt) + run.info.durationMs : 0;
  const settling = endedAt > 0 && Date.now() - endedAt < 15_000;
  const polling = live || anyRunning || settling;
  useEffect(() => {
    if (!polling) return;
    const t = setInterval(() => {
      void loadRun();
      void loadRuns();
    }, 2000);
    return () => clearInterval(t);
  }, [polling, loadRun, loadRuns]);

  // Modal like a sheet (focus in, Tab kept inside, the window behind inert, focus back on close),
  // and Esc is the trace's: the meeting under it keeps going but doesn't also stop Claude.
  const box = useRef<HTMLDivElement>(null);
  const onDialogKey = useDialog(box, props.onClose);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const i of run?.items ?? []) for (const f of i.flags) c[f] = (c[f] ?? 0) + 1;
    return c;
  }, [run]);
  const shown = useMemo(
    () =>
      (run?.items ?? []).filter((i) =>
        filter === 'all' ? i.kind !== 'usage' : i.flags.includes(filter as never),
      ),
    [run, filter],
  );

  const picked = run?.items.find((i) => i.seq === pickedSeq) ?? null;

  const follow = (ref: string) => {
    if (ref.startsWith('run_')) {
      setRunId(ref);
    } else if (ref.startsWith('fb_') || /^[0-9a-f]{7,40}$/.test(ref)) {
      setPickedSeq(null);
      setWhyRef(ref);
    }
  };

  return (
    <div
      ref={box}
      className="trace"
      role="dialog"
      aria-modal="true"
      aria-label="Trace viewer"
      tabIndex={-1}
      onKeyDown={onDialogKey}
    >
      <header className="trace-head" data-drag-region>
        <h2>Trace</h2>
        <MenuButton
          className="trace-project"
          label="Project"
          value={project}
          options={projects.map((p) => ({ value: p.name, label: p.title }))}
          onChange={changeProject}
        />
        <p className="trace-hint">
          Every meeting, live edit and build, and why each change was made.
        </p>
        <button type="button" className="trace-close" onClick={props.onClose}>
          Close <kbd>Esc</kbd>
        </button>
      </header>

      <nav className="trace-runs" aria-label="Runs">
        {groups === null &&
          (runsError ? (
            <LoadError className="trace-load-error" message={runsError} onRetry={loadRuns} raw />
          ) : (
            <Skeleton rows={4} className="trace-skel" label="Reading the runs" />
          ))}
        {groups?.length === 0 && <p className="trace-empty">No runs yet. Hold a meeting first.</p>}
        {groups?.map((g) => (
          <div key={g.run.runId} className="run-group">
            <RunRow run={g.run} on={runId === g.run.runId} onPick={setRunId} />
            {g.children.map((c) => (
              <RunRow key={c.runId} run={c} child on={runId === c.runId} onPick={setRunId} />
            ))}
          </div>
        ))}
      </nav>

      <section className="trace-main" aria-label="Timeline">
        {!run &&
          (runId || (groups === null && !runsError)) &&
          (runError ? (
            <LoadError className="trace-load-error" message={runError} onRetry={loadRun} raw />
          ) : (
            <Skeleton rows={6} className="trace-skel spine-skel" label="Reading this run" />
          ))}
        {run && (
          <>
            <div className="run-head">
              <h3>
                {ROLE_NAMES[run.info.role] ?? run.info.role}
                <span className="run-when">{when(run.info.startedAt)}</span>
                {live && <span className="run-live">Live</span>}
                {run.info.interrupted && <span className="run-stopped">Interrupted</span>}
              </h3>
              <p className="run-facts">
                <span>{run.info.model}</span>
                <span>{run.info.turns} turns</span>
                {run.info.durationMs !== undefined && <span>{secs(run.info.durationMs)}</span>}
                {/* Token totals arrive with the run's end; a live run doesn't have them yet. */}
                {!live && <span>{tokensLabel(run.info)}</span>}
                {billing === 'api' && <span>est. ${run.info.estUsd.toFixed(2)}</span>}
                {run.info.outcome && run.info.outcome !== 'success' && (
                  <span className="bad">{run.info.outcome}</span>
                )}
              </p>
              {run.info.interrupted && (
                <p className="run-note">
                  This run stopped before it finished, most likely because the app quit or the Mac
                  slept. Everything it did up to then is below.
                </p>
              )}
              <fieldset className="filters" aria-label="Show">
                {FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={filter === f.id}
                    onClick={() => setFilter(f.id)}
                    disabled={f.id !== 'all' && !counts[f.id]}
                  >
                    {f.label}
                    {f.id !== 'all' && <span className="count">{counts[f.id] ?? 0}</span>}
                  </button>
                ))}
              </fieldset>
            </div>
            <ol className="spine">
              {shown.map((i) => (
                <li key={i.seq}>
                  <button
                    type="button"
                    className={`ev ${i.kind} tone-${i.tone}${pickedSeq === i.seq ? ' on' : ''}`}
                    onClick={() => {
                      setPickedSeq(i.seq);
                      setWhyRef(i.kind === 'commit' ? (i.refs[0] ?? '') : '');
                    }}
                  >
                    <span className="ev-at">+{secs(i.at)}</span>
                    <span className="ev-dot" aria-hidden="true" />
                    <span className="ev-body">
                      <span className="ev-title">{i.title}</span>
                      {i.detail && <span className="ev-detail">{i.detail}</span>}
                    </span>
                    {i.flags.length > 0 && (
                      <span className="ev-flags">
                        {i.flags.map((f) => (
                          <span key={f} className={`flag ${f}`}>
                            {FILTERS.find((x) => x.id === f)?.label}
                          </span>
                        ))}
                      </span>
                    )}
                  </button>
                </li>
              ))}
              {shown.length === 0 && <li className="trace-empty">Nothing here</li>}
            </ol>
          </>
        )}
      </section>

      <aside className="trace-side" aria-label="Details">
        {whyRef ? (
          <WhyView project={project} ref_={whyRef} billing={billing} onFollow={follow} />
        ) : picked ? (
          <Inspector item={picked} onFollow={follow} />
        ) : (
          run && (
            <RunActions
              key={run.info.runId}
              project={project}
              info={run.info}
              onRated={() => void loadRuns()}
            />
          )
        )}
      </aside>
    </div>
  );
}

function RunRow(props: {
  run: RunInfo;
  child?: boolean;
  on: boolean;
  onPick: (id: string) => void;
}) {
  const r = props.run;
  const f = r.flags;
  return (
    <button
      type="button"
      className={`run-row${props.child ? ' child' : ''}${props.on ? ' on' : ''}`}
      aria-current={props.on ? 'true' : undefined}
      onClick={() => props.onPick(r.runId)}
    >
      <span className="run-title">
        {r.role === 'live_edit' ? r.title : (ROLE_NAMES[r.role] ?? r.title)}
      </span>
      <span className="run-sub">
        {props.child
          ? `${r.title === ROLE_NAMES[r.role] ? '' : `${ROLE_NAMES[r.role]}, `}${formatTime(r.startedAt)}`
          : when(r.startedAt)}
        {running(r) && ', running'}
        {r.interrupted && ', interrupted'}
        {r.isError && `, ${r.outcome ?? 'error'}`}
      </span>
      <span className="run-marks">
        {f.commits > 0 && <span className="mark commit">{f.commits} committed</span>}
        {f.denials > 0 && <span className="mark denial">{f.denials} denied</span>}
        {f.questions > 0 && <span className="mark question">{f.questions} asked</span>}
        {f.violations > 0 && <span className="mark violation">contract</span>}
        {r.rating && <span className="mark rating">rated {r.rating.score}/5</span>}
      </span>
    </button>
  );
}

function Refs({ refs, onFollow }: { refs: string[]; onFollow: (r: string) => void }) {
  const linkable = refs.filter((r) => /^(run_|fb_)/.test(r) || /^[0-9a-f]{40}$/.test(r));
  if (!linkable.length) return null;
  return (
    <p className="refs">
      {linkable.map((r) => (
        <button key={r} type="button" className="ref" onClick={() => onFollow(r)}>
          {r.startsWith('run_')
            ? `Open ${r.slice(0, 12)}…`
            : r.startsWith('fb_')
              ? `Why ${r}`
              : `Why ${r.slice(0, 8)}`}
        </button>
      ))}
    </p>
  );
}

function Inspector({ item, onFollow }: { item: TimelineItem; onFollow: (r: string) => void }) {
  const t = item.tool;
  return (
    <div className="inspector">
      <h4>{item.title}</h4>
      {t ? (
        <>
          <p className="said">{t.reason ?? 'No reason given.'}</p>
          <p className="meta">Reason {REASON_SOURCES[t.reasonSource] ?? t.reasonSource}</p>
          {t.denied && <p className="denied">Denied by the guard: {t.denied}</p>}
          <h5>Called with</h5>
          <pre>{JSON.stringify(t.input, null, 2).slice(0, 4000)}</pre>
          {t.result && (
            <>
              <h5>
                {t.result.isError ? 'Came back with an error' : 'Came back'}
                {t.result.latencyMs !== undefined && (
                  <span className="meta"> in {t.result.latencyMs} ms</span>
                )}
              </h5>
              <pre className={t.result.isError ? 'bad' : ''}>{t.result.content.slice(0, 4000)}</pre>
            </>
          )}
          {!t.result && <p className="meta">No result recorded</p>}
        </>
      ) : (
        item.detail && (
          <p className={item.kind === 'heard' || item.kind === 'said' ? 'said' : ''}>
            {item.detail}
          </p>
        )
      )}
      <Refs refs={item.refs} onFollow={onFollow} />
      <p className="meta">Event #{item.seq}</p>
    </div>
  );
}

function WhyView(props: {
  project: string;
  ref_: string;
  billing: 'subscription' | 'api';
  onFollow: (r: string) => void;
}) {
  const [w, setW] = useState<Why | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is Try again
  useEffect(() => {
    let alive = true;
    setW(null);
    setError('');
    withTimeout(api.traceWhy(props.project, props.ref_), GIVE_UP_MS, SLOW).then(
      (r) => alive && setW(r),
      (e) => alive && setError(errText(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.project, props.ref_, attempt]);
  if (error)
    return (
      <LoadError
        className="trace-load-error"
        message={error}
        onRetry={() => setAttempt((a) => a + 1)}
        raw
      />
    );
  if (!w) return <Pending className="trace-pending" label="Following the change back" />;
  if (!w.commits.length) {
    return (
      <div className="why">
        <h4>Why</h4>
        {w.feedback ? (
          <>
            <FeedbackLinks f={w.feedback} />
            <p className="meta">No change has addressed this feedback yet.</p>
          </>
        ) : (
          <p className="meta">Nothing in the traces leads to {props.ref_}.</p>
        )}
      </div>
    );
  }
  return (
    <div className="why">
      <h4>Why this change exists</h4>
      {w.commits.map((c) => (
        <ol key={c.sha} className="chain">
          {c.feedback.map((f) => (
            <FeedbackLinks key={f.feedbackId} f={f} />
          ))}
          {c.feedback.length === 0 && (
            <li className="link-step">
              <span className="step-kind">Asked for by</span>
              <span className="meta">No feedback is linked; this came from the plan.</span>
            </li>
          )}
          {c.taskId && (
            <li className="link-step">
              <span className="step-kind">Task</span>
              <span>{c.taskText ?? c.taskId}</span>
              <span className="meta mono">{c.taskId}</span>
            </li>
          )}
          <li className="link-step">
            <span className="step-kind">
              {c.role === 'live_edit' ? 'Live edit, during the meeting' : 'Build, between meetings'}
            </span>
            <ol className="steps">
              {c.steps.map((s, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: steps are a fixed, ordered list
                <li key={i} className={s.denied ? 'bad' : ''}>
                  <span className="mono">{s.tool}</span>
                  {s.target && <span className="meta mono"> {s.target}</span>}
                  {s.denied ? (
                    <span className="denied"> denied: {s.denied}</span>
                  ) : s.reason ? (
                    <span className="said"> {s.reason}</span>
                  ) : (
                    !s.readOnly && <span className="missing"> no reason given</span>
                  )}
                </li>
              ))}
            </ol>
            <button type="button" className="ref" onClick={() => props.onFollow(c.runId)}>
              Open this run
            </button>
          </li>
          <li className="link-step commit">
            <span className="step-kind">Committed</span>
            <span>{c.message.split('\n')[0]}</span>
            <span className="meta mono">
              {c.sha.slice(0, 8)}
              {c.files.length > 0 && `, ${c.files.join(', ')}`}
            </span>
            <span className="meta">
              Whole run: {c.usage.turns} turns,{' '}
              {k(c.usage.tokens.input + c.usage.tokens.output + c.usage.tokens.cached)} tokens
              {props.billing === 'api' && `, est. $${c.usage.estUsd.toFixed(2)}`}
            </span>
          </li>
        </ol>
      ))}
    </div>
  );
}

function FeedbackLinks({ f }: { f: NonNullable<Why['feedback']> }) {
  return (
    <>
      <li className="link-step">
        <span className="step-kind">You said</span>
        {f.said ? (
          <>
            <q className="said">{f.said.text}</q>
            {f.said.match === 'nearest' && (
              <span className="meta">The nearest thing said before the feedback was noted.</span>
            )}
          </>
        ) : (
          <span className="meta">No transcript line was recorded.</span>
        )}
      </li>
      <li className="link-step">
        <span className="step-kind">Feedback noted</span>
        <span>{f.text}</span>
        <span className="meta mono">
          {f.feedbackId}
          {f.target && `, at ${f.target}`}
        </span>
      </li>
    </>
  );
}

function RunActions(props: { project: string; info: RunInfo; onRated: () => void }) {
  const { info } = props;
  const [score, setScore] = useState(info.rating?.score ?? 0);
  const [note, setNote] = useState(info.rating?.note ?? '');
  const [status, setStatus] = useState('');
  const [caseName, setCaseName] = useState('');
  const f = info.flags;
  const replay = `npm run inloop -- replay ${info.runId}`;
  return (
    <div className="inspector">
      <h4>This run</h4>
      <ul className="facts">
        <li>{f.commits} committed</li>
        <li>{f.denials} denied by the guard</li>
        <li>{f.errors} errors</li>
        <li>{f.questions} questions queued</li>
        <li>{f.missingReasons} actions without a reason</li>
        {info.role === 'host' && <li>{f.rejectedPhases} phase changes refused</li>}
        {f.violations > 0 && <li className="bad">{f.violations} contract violations</li>}
      </ul>
      <p className="meta">Click any event for its details. Click a commit to see why it exists.</p>

      <h5>Rate it</h5>
      <p className="meta">A 1 or 2 makes it a candidate eval case.</p>
      <fieldset className="scores" aria-label="Rating, 1 to 5">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" aria-pressed={score === n} onClick={() => setScore(n)}>
            {n}
          </button>
        ))}
      </fieldset>
      <input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="What went wrong, or right?"
        aria-label="Note"
      />
      <button
        type="button"
        disabled={!score || running(info)}
        onClick={() =>
          api.rateRun(props.project, info.runId, score, note).then(
            (r) => {
              setStatus(r.candidate ? 'Saved as an eval candidate.' : 'Rating saved.');
              props.onRated();
            },
            (e) => setStatus(errText(e)),
          )
        }
      >
        Save rating
      </button>

      <h5>Make it an eval case</h5>
      <div className="row">
        <input
          value={caseName}
          onChange={(e) => setCaseName(e.target.value)}
          placeholder="host-books-without-asking"
          aria-label="Case name"
        />
        <button
          type="button"
          disabled={!caseName.trim() || running(info)}
          onClick={() =>
            api.promoteRun(props.project, info.runId, caseName.trim()).then(
              (dir) => setStatus(`Case written to ${dir}. Add its checks, then run npm run eval.`),
              (e) => setStatus(errText(e)),
            )
          }
        >
          Create
        </button>
      </div>

      <h5>Replay against today's prompts</h5>
      <p className="meta">A replay is a real run, so it uses your plan. Run it from the repo:</p>
      <div className="row">
        <code className="mono">{replay}</code>
        <button
          type="button"
          className="ghost"
          onClick={() => void navigator.clipboard.writeText(replay)}
        >
          Copy
        </button>
      </div>
      {status && (
        <p className="status" role="status">
          {status}
        </p>
      )}
    </div>
  );
}
