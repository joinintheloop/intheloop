/**
 * The Outer Loop (ADR-069): the loop around all your loops. One sheet over the window, opened
 * from Home's sidebar card, from a quiet offer on an empty state, or after onboarding. It holds
 * the brain dump (say a lot at once; Claude sorts it), the set-me-up interview (five questions;
 * Claude proposes a starting setup), the review of what Claude sorted (Keep, Edit, Move, Skip per
 * item; nothing is written before Keep), and what Claude suggests next across loops.
 *
 * It isn't a fifth screen (ui-principles 1): it's a sheet, like the new loop and the charter, in
 * the same pine-field-and-paper language (loop-flow.css).
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  DEST_KEEP,
  DUMP_MAX,
  INTERVIEW,
  type InterviewAnswer,
  type OuterDumpView,
  type OuterProposal,
  type OuterView,
  PROPOSAL_MAX,
} from '../../../core/outer/shared';
import type { InLoopApi, ProjectSummary } from '../../shared/ipc';
import { formatWhen } from '../../shared/when';
import { OpenO } from './brand';
import { ErrorNote, messageOf } from './ErrorNote';
import { CheckIcon, CloseIcon } from './icons';
import { MenuButton } from './MenuButton';
import {
  dumpName,
  dumpTally,
  groupItems,
  moveOptions,
  moveTo,
  nextSteps,
  pendingTotal,
  toReview,
  whereKey,
} from './outer-logic';
import { Sheet, SheetActions } from './Sheet';

const api = (): InLoopApi => window.inloop;

// ── Opening it from anywhere ─────────────────────────────────────────────────────────────────

export type OuterStart = 'home' | 'dump' | 'interview';
const OUTER_EVENT = 'inloop:outer-loop';

/** Opens the Outer Loop: its page, focused on the brain dump, or the interview. */
export function showOuterLoop(start: OuterStart = 'home'): void {
  window.dispatchEvent(new CustomEvent(OUTER_EVENT, { detail: { start } }));
}

/** The Outer Loop as it is now, kept fresh as dumps are sorted and kept. */
export function useOuterView(): [OuterView | null, () => void] {
  const [view, setView] = useState<OuterView | null>(null);
  const load = useCallback(() => {
    const outer = api().outer;
    if (!outer) return;
    void outer.view().then(setView, () => undefined);
  }, []);
  useEffect(() => {
    load();
    return api().onEvent((e) => {
      if (e.type === 'outer-changed' || e.type === 'projects-changed') load();
    });
  }, [load]);
  return [view, load];
}

/**
 * The sheet, for the whole window. `onJoin` opens a loop's pre-join (a suggestion's Open);
 * `onPastWork` the past-work finder; `onOpen` lets the window close what's in the way (Settings).
 */
export function OuterLoopHost({
  onJoin,
  onPastWork,
  onOpen,
}: {
  onJoin?: (p: ProjectSummary) => void;
  onPastWork?: () => void;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState<{ start: OuterStart; n: number } | null>(null);
  const opened = useRef(onOpen);
  opened.current = onOpen;
  useEffect(() => {
    const handle = (e: Event) => {
      const start = (e as CustomEvent<{ start?: OuterStart }>).detail?.start ?? 'home';
      opened.current?.();
      setOpen({ start, n: Date.now() });
    };
    window.addEventListener(OUTER_EVENT, handle);
    return () => window.removeEventListener(OUTER_EVENT, handle);
  }, []);
  const close = useCallback(() => setOpen(null), []);
  if (!open || !api().outer) return null;
  return (
    <OuterSheet
      key={open.n}
      start={open.start}
      onClose={close}
      {...(onJoin && {
        onJoin: (p: ProjectSummary) => {
          setOpen(null);
          onJoin(p);
        },
      })}
      {...(onPastWork && {
        onPastWork: () => {
          setOpen(null);
          onPastWork();
        },
      })}
    />
  );
}

// ── The sheet ────────────────────────────────────────────────────────────────────────────────

function OuterSheet({
  start,
  onClose,
  onJoin,
  onPastWork,
}: {
  start: OuterStart;
  onClose: () => void;
  onJoin?: (p: ProjectSummary) => void;
  onPastWork?: () => void;
}) {
  const [mode, setMode] = useState<'home' | 'interview'>(
    start === 'interview' ? 'interview' : 'home',
  );
  const [view, reload] = useOuterView();
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  useEffect(() => {
    void api()
      .listProjects()
      .then(setProjects, () => setProjects([]));
  }, []);

  if (mode === 'interview')
    return (
      <Sheet
        title="Let Claude set you up"
        className="loop-sheet outer-sheet outer-interview-sheet"
        eyebrow={
          <>
            <OpenO size={16} tone="mono" /> Outer Loop
          </>
        }
        onClose={onClose}
      >
        <Interview
          onCancel={() => setMode('home')}
          onDone={() => {
            reload();
            setMode('home');
          }}
        />
      </Sheet>
    );

  const reviews = view ? toReview(view) : [];
  const earlier = view ? view.dumps.filter((d) => !reviews.includes(d)) : [];
  const steps = nextSteps(projects);
  return (
    <Sheet
      title="Your Outer Loop"
      className="loop-sheet outer-sheet"
      eyebrow={
        <>
          <OpenO size={16} tone="mono" /> Outer Loop
        </>
      }
      onClose={onClose}
    >
      <p className="outer-lede">
        You, and everything around your loops. Say a lot at once here and Claude sorts it: what to
        remember, what to pin, what to tell each loop. Nothing changes until you keep it.
      </p>
      <BrainDump autoFocus={start === 'dump'} onSent={reload} />
      <div className="outer-paper">
        {view && !view.interviewed && (
          <section className="outer-card outer-interview-card" aria-labelledby="outer-iv">
            <OpenO size={44} state="rest" className="outer-card-mark" />
            <div>
              <h3 id="outer-iv">Let Claude interview you</h3>
              <p>
                About 5 minutes. Five questions about what you do and what you like; then Claude
                suggests your About me, what to remember, a starting moodboard and a loop or two.
                You keep what fits.
              </p>
            </div>
            <button type="button" className="join" onClick={() => setMode('interview')}>
              Start the interview
            </button>
          </section>
        )}

        {reviews.map((d) => (
          <DumpReview key={d.id} dump={d} view={view!} onChanged={reload} />
        ))}

        {(steps.length > 0 || onPastWork) && (
          <section className="outer-next" aria-labelledby="outer-next-h">
            <h3 className="outer-h" id="outer-next-h">
              What’s next
            </h3>
            {steps.length > 0 && (
              <ul className="outer-steps">
                {steps.map((s) => {
                  const p = projects.find((x) => x.name === s.project);
                  return (
                    <li key={s.project} className={`outer-step tone-${s.tone}`}>
                      <i className="dot" aria-hidden="true" />
                      <span className="outer-step-text">
                        <strong>{s.title}</strong> {s.text}
                      </span>
                      {onJoin && p && (
                        <button type="button" className="quiet small" onClick={() => onJoin(p)}>
                          Open
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {onPastWork && api().pastWork && (
              <p className="outer-more">
                Worked with Claude before?{' '}
                <button type="button" className="link" onClick={onPastWork}>
                  Find loops in your past work
                </button>
              </p>
            )}
          </section>
        )}

        {view?.interviewed && (
          <p className="outer-more">
            Interviewed {formatWhen(view.interviewed)}.{' '}
            <button type="button" className="link" onClick={() => setMode('interview')}>
              Do the interview again
            </button>
          </p>
        )}

        {earlier.length > 0 && <Earlier dumps={earlier} view={view!} onChanged={reload} />}
      </div>
    </Sheet>
  );
}

// ── Brain dump ───────────────────────────────────────────────────────────────────────────────

/** Say a lot at once. Kept word for word in the Outer Loop's folder, then sorted by Claude. */
export function BrainDump({ autoFocus, onSent }: { autoFocus?: boolean; onSent?: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  useEffect(() => {
    if (autoFocus) box.current?.focus();
  }, [autoFocus]);
  const send = async () => {
    const outer = api().outer;
    if (!outer || !text.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      await outer.dump(text);
      setText('');
      onSent?.();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="outer-dump"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <label className="sr-only" htmlFor={id}>
        Brain dump
      </label>
      <textarea
        id={id}
        ref={box}
        className="start-box outer-dump-box"
        rows={4}
        value={text}
        maxLength={DUMP_MAX}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.metaKey) {
            e.preventDefault();
            void send();
          }
        }}
        placeholder="Everything on your mind: the bakery site needs Saturday hours, I want to learn watercolor, I hate long emails, I love sage green and old botanical prints…"
      />
      <div className="outer-dump-foot">
        <p className="outer-dump-hint">
          Type or paste, or press the Dictation key and talk. It can be about any of your loops.
        </p>
        <button type="submit" className="outer-dump-go" disabled={!text.trim()} aria-busy={busy}>
          Sort it
          <kbd>⌘↩</kbd>
        </button>
      </div>
      <ErrorNote error={error} className="outer-error" />
    </form>
  );
}

// ── The review ───────────────────────────────────────────────────────────────────────────────

function DumpReview({
  dump: d,
  view,
  onChanged,
}: {
  dump: OuterDumpView;
  view: OuterView;
  onChanged: () => void;
}) {
  const [error, setError] = useState('');
  const [retrying, setRetrying] = useState(false);
  const groups = groupItems(d.items);
  return (
    <section className={`outer-review is-${d.status}`} aria-label={dumpName(d)}>
      <header className="outer-review-head">
        <h3 className="outer-h">
          {dumpName(d)} <span className="outer-when">· {formatWhen(d.at)}</span>
        </h3>
        <p className="outer-excerpt">
          “{d.excerpt}
          {d.excerpt.length >= 160 ? '…' : ''}”
        </p>
      </header>
      {d.status === 'sorting' && (
        <p className="outer-sorting" role="status">
          <OpenO size={22} state="working" />
          Claude is sorting it into suggestions. This takes a few seconds; you can close this and
          come back.
        </p>
      )}
      {d.status === 'failed' && (
        <div className="outer-failed" role="alert">
          <p>{d.error ?? 'Claude couldn’t sort this yet.'} What you said is kept.</p>
          <button
            type="button"
            className="quiet small"
            aria-busy={retrying}
            onClick={() => {
              setRetrying(true);
              void api()
                .outer?.retry(d.id)
                .then(onChanged, (e: unknown) => setError(messageOf(e)))
                .finally(() => setRetrying(false));
            }}
          >
            Try again
          </button>
        </div>
      )}
      {d.status === 'sorted' && !d.items.length && (
        <p className="outer-none">Claude didn’t find anything new to keep in this one.</p>
      )}
      {groups.map((g) => (
        <div key={g.dest} className={`outer-group dest-${g.dest}`}>
          <h4 className="outer-group-h">{g.label}</h4>
          {d.status === 'sorted' && g.items.some((i) => i.state === 'pending') && (
            <p className="outer-group-says">Keep: {DEST_KEEP[g.dest]}</p>
          )}
          <ul className="outer-items">
            {g.items.map((p) => (
              <Proposal
                key={p.id}
                dump={d}
                item={p}
                view={view}
                onError={setError}
                onChanged={onChanged}
              />
            ))}
          </ul>
        </div>
      ))}
      <ErrorNote error={error} className="outer-error" />
    </section>
  );
}

function Proposal({
  dump,
  item: p,
  view,
  onChanged,
  onError,
}: {
  dump: OuterDumpView;
  item: OuterProposal;
  view: OuterView;
  onChanged: () => void;
  onError: (e: string) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const decide = async (decision: Parameters<NonNullable<InLoopApi['outer']>['decide']>[2]) => {
    const outer = api().outer;
    if (!outer || busy) return;
    setBusy(true);
    onError('');
    try {
      await outer.decide(dump.id, p.id, decision);
      setEditing(null);
      onChanged();
    } catch (e) {
      onError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const pending = p.state === 'pending';
  return (
    <li
      className={`outer-item is-${p.state}${p.dest === 'pin' ? ` pin-${p.pinKind ?? 'note'}` : ''}`}
    >
      {p.dest === 'pin' && p.pinKind === 'color' && p.color && (
        <span className="outer-swatch" style={{ background: p.color }} aria-hidden="true" />
      )}
      <div className="outer-item-body">
        {p.title && p.dest === 'loop' && <p className="outer-item-title">{p.title}</p>}
        {editing !== null ? (
          <textarea
            className="outer-item-edit"
            aria-label="Change the words, then keep it"
            value={editing}
            maxLength={PROPOSAL_MAX}
            rows={3}
            // biome-ignore lint/a11y/noAutofocus: Edit was just clicked; the words are what's next
            autoFocus
            onChange={(e) => setEditing(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                e.preventDefault();
                setEditing(null);
              }
            }}
          />
        ) : (
          <p className="outer-item-text">
            {p.memoryKind === 'dont' && <span className="outer-dont">Don’t: </span>}
            {p.text}
          </p>
        )}
        {p.url && (
          <p className="outer-item-url" title={p.url}>
            {p.url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60)}
          </p>
        )}
        <p className="outer-item-why">{p.why}</p>
        {p.state === 'kept' && (
          <p className="outer-item-done">
            <CheckIcon size={13} /> {p.result ?? 'Kept'}
          </p>
        )}
      </div>
      <div className="outer-item-actions">
        {pending && editing === null && (
          <>
            <MenuButton
              label="Where this goes"
              className="outer-where"
              value={whereKey(p)}
              options={moveOptions(view)}
              placeholder="Pick where it goes"
              tip="Move it somewhere else"
              onChange={(v) => {
                const to = moveTo(v);
                if (to) void decide({ action: 'move', to });
              }}
            />
            <span className="outer-item-buttons">
              <button
                type="button"
                className="quiet small"
                onClick={() => void decide({ action: 'skip' })}
              >
                Skip
              </button>
              <button type="button" className="quiet small" onClick={() => setEditing(p.text)}>
                Edit
              </button>
              <button
                type="button"
                className="join small"
                aria-busy={busy}
                data-tip={DEST_KEEP[p.dest]}
                onClick={() => void decide({ action: 'keep' })}
              >
                Keep
              </button>
            </span>
          </>
        )}
        {pending && editing !== null && (
          <span className="outer-item-buttons">
            <button type="button" className="quiet small" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="quiet small"
              data-tip="Saves the new words without keeping it, so you can move it first"
              onClick={() => void decide({ action: 'edit', text: editing })}
            >
              Save
            </button>
            <button
              type="button"
              className="join small"
              aria-busy={busy}
              onClick={() => void decide({ action: 'keep', text: editing })}
            >
              Keep
            </button>
          </span>
        )}
        {p.state === 'skipped' && (
          <span className="outer-item-buttons">
            <span className="outer-skipped">Skipped</span>
            <button
              type="button"
              className="link"
              onClick={() => void decide({ action: 'undo-skip' })}
            >
              Undo
            </button>
          </span>
        )}
      </div>
    </li>
  );
}

/** Dumps already gone through: a line each, opened on a click. */
function Earlier({
  dumps,
  view,
  onChanged,
}: {
  dumps: OuterDumpView[];
  view: OuterView;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className="outer-earlier" aria-labelledby="outer-earlier-h">
      <h3 className="outer-h" id="outer-earlier-h">
        Earlier
      </h3>
      <ul>
        {dumps.map((d) => (
          <li key={d.id}>
            <button
              type="button"
              className="outer-earlier-row"
              aria-expanded={open === d.id}
              onClick={() => setOpen(open === d.id ? null : d.id)}
            >
              <span className="outer-earlier-what">
                {dumpName(d)} · {formatWhen(d.at)}
              </span>
              <span className="outer-earlier-tally">{dumpTally(d)}</span>
            </button>
            {open === d.id && <DumpReview dump={d} view={view} onChanged={onChanged} />}
          </li>
        ))}
      </ul>
      <p className="outer-more">
        Everything you said is kept, word for word, in ~/InTheLoop/Outer Loop.
      </p>
    </section>
  );
}

// ── The interview ────────────────────────────────────────────────────────────────────────────

function Interview({ onCancel, onDone }: { onCancel: () => void; onDone: () => void }) {
  const [at, setAt] = useState(-1);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const q = INTERVIEW[at];
  useEffect(() => {
    if (at >= 0) box.current?.focus();
  }, [at]);
  const answered = INTERVIEW.filter((x) => answers[x.id]?.trim()).length;
  const finish = async () => {
    const outer = api().outer;
    if (!outer || busy) return;
    setBusy(true);
    setError('');
    try {
      const list: InterviewAnswer[] = INTERVIEW.map((x) => ({ q: x.id, a: answers[x.id] ?? '' }));
      await outer.interview(list);
      onDone();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const last = at === INTERVIEW.length - 1;
  const next = () => (last ? void finish() : setAt(at + 1));

  if (!q)
    return (
      <div className="outer-iv-intro">
        <p className="outer-lede">
          Five quick questions, about five minutes. Type your answers, or press the Dictation key
          and talk. Then Claude suggests:
        </p>
        <ul className="outer-iv-gets">
          <li>
            <b>About me</b>, in your words
          </li>
          <li>
            <b>A few things to remember</b>: how you like to work, what to avoid
          </li>
          <li>
            <b>A starting moodboard</b> of colors, places and links you love
          </li>
          <li>
            <b>One to three loops</b> to start
          </li>
        </ul>
        <p className="outer-iv-promise">Nothing is saved until you keep it.</p>
        <SheetActions>
          <button type="button" className="quiet" onClick={onCancel}>
            Not now
          </button>
          <button type="button" className="join" onClick={() => setAt(0)}>
            Start
          </button>
        </SheetActions>
      </div>
    );

  return (
    <form
      className="outer-iv"
      onSubmit={(e) => {
        e.preventDefault();
        next();
      }}
    >
      <ol className="outer-iv-dots" aria-label={`Question ${at + 1} of ${INTERVIEW.length}`}>
        {INTERVIEW.map((x, i) => (
          <li
            key={x.id}
            className={i < at ? 'done' : i === at ? 'now' : undefined}
            aria-hidden="true"
          />
        ))}
      </ol>
      <div className="outer-iv-ask">
        <OpenO size={40} state={busy ? 'working' : 'rest'} className="outer-iv-claude" />
        <div>
          <p className="outer-iv-q" id={`iv-${q.id}`}>
            {q.ask}
          </p>
          <p className="outer-iv-hint">{q.hint}</p>
        </div>
      </div>
      <textarea
        ref={box}
        className="start-box outer-iv-box"
        aria-labelledby={`iv-${q.id}`}
        rows={4}
        maxLength={3000}
        value={answers[q.id] ?? ''}
        onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.metaKey) {
            e.preventDefault();
            next();
          }
        }}
        placeholder={q.optional ? 'Optional' : 'A sentence or two is plenty.'}
      />
      <ErrorNote error={error} className="outer-error" />
      <SheetActions>
        <span className="outer-iv-count">
          {at + 1} of {INTERVIEW.length}
        </span>
        <button
          type="button"
          className="quiet"
          onClick={() => (at === 0 ? setAt(-1) : setAt(at - 1))}
        >
          Back
        </button>
        {!answers[q.id]?.trim() && !last && (
          <button type="button" className="quiet" onClick={() => setAt(at + 1)}>
            Skip this one
          </button>
        )}
        <button
          type="button"
          className="join"
          aria-busy={busy}
          disabled={last && answered === 0}
          onClick={next}
        >
          {last ? 'Done: let Claude sort it' : 'Next'}
        </button>
      </SheetActions>
    </form>
  );
}

// ── Home's entry, and the quiet offers ───────────────────────────────────────────────────────

/** Home's sidebar card: the Outer Loop, with Brain dump (and Set me up until it's done). */
export function OuterCard({ firstRun = false }: { firstRun?: boolean }) {
  const [view] = useOuterView();
  if (!api().outer) return null;
  // Before a first loop there's nothing for it to go around, so it waits, unless it's been used.
  if (firstRun && !view?.dumps.length && !view?.interviewed) return null;
  const pending = pendingTotal(view);
  const sorting = view?.dumps.some((d) => d.status === 'sorting');
  return (
    <section className="outer-row" aria-label="Outer Loop">
      <button type="button" className="outer-row-go" onClick={() => showOuterLoop('home')}>
        <span className="outer-row-mark" aria-hidden="true">
          <OpenO size={22} state={sorting ? 'working' : 'rest'} />
        </span>
        <span className="outer-row-text">
          <span className="outer-row-title">Outer Loop</span>
          <span className="outer-row-line">
            {sorting
              ? 'Claude is sorting your brain dump'
              : pending
                ? `${pending} ${pending === 1 ? 'suggestion' : 'suggestions'} to keep or skip`
                : 'You, and everything around your loops'}
          </span>
        </span>
      </button>
      <div className="outer-row-acts">
        <button
          type="button"
          className="outer-row-act"
          data-tip="Say a lot at once; Claude sorts it across your loops"
          onClick={() => showOuterLoop('dump')}
        >
          Brain dump
        </button>
        {view?.offers.interview && (
          <button
            type="button"
            className="outer-row-act"
            data-tip="Five questions; Claude suggests a starting setup"
            onClick={() => showOuterLoop('interview')}
          >
            Set me up
          </button>
        )}
      </div>
    </section>
  );
}

/**
 * One quiet line on an empty state (About me, a moodboard, the end of onboarding): what Claude
 * can do, a link, and × for "not now". Gone once used or dismissed, everywhere.
 */
export function OuterOffer({
  which,
  children,
  link,
  className,
  onGo,
}: {
  which: 'interview' | 'dump';
  children: React.ReactNode;
  link: string;
  className?: string;
  /** Before opening (onboarding finishes first). */
  onGo?: () => void;
}) {
  const [view, reload] = useOuterView();
  if (!api().outer || !view?.offers[which]) return null;
  return (
    <p className={`outer-offer${className ? ` ${className}` : ''}`}>
      <OpenO size={15} tone="mono" className="outer-offer-mark" />
      <span>
        {children}{' '}
        <button
          type="button"
          className="link"
          onClick={() => {
            onGo?.();
            showOuterLoop(which === 'interview' ? 'interview' : 'dump');
          }}
        >
          {link}
        </button>
      </span>
      <button
        type="button"
        className="outer-offer-x"
        aria-label="Not now"
        data-tip="Not now"
        onClick={() => void api().outer?.dismiss(which).then(reload, reload)}
      >
        <CloseIcon size={12} />
      </button>
    </p>
  );
}
