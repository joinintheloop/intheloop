/**
 * Starting points (ADR-065): someone else's loop, copied as your own. One sheet, three moments:
 *
 * - **Pick:** the featured gallery (reviewed by us) on paper, and a field on the pine to paste any
 *   public GitHub link;
 * - **Checking:** what's happening while it's fetched, pinned, cleaned and scanned;
 * - **Review:** a plain card before anything is created: what it is, where it came from, what was
 *   removed and why, and any warnings, with "Start my loop from this" and "Cancel".
 *
 * A blog post's `inloop://start?from=…` link and a GitHub URL pasted into the new-loop box open
 * the same sheet straight on its review.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { isRole } from '../../../core/project/role-info';
import { parseRepoRef } from '../../../core/starting/source';
import type { FeaturedCard, InLoopApi, ProjectSummary, StartingReview } from '../../shared/ipc';
import { OpenO } from './brand';
import { ErrorNote, messageOf } from './ErrorNote';
import { Glyph } from './glyphs';
import { SheetActions } from './Sheet';
import { uniqueSlug } from './start';

const api = (): InLoopApi => window.inloop;

/** What opened the sheet: nothing (the gallery), a featured one, or a link. */
export type StartingFrom = { featured: string } | { link: string } | undefined;

type Phase =
  | { kind: 'pick' }
  | { kind: 'checking'; from: NonNullable<StartingFrom> }
  | { kind: 'review'; review: StartingReview }
  | { kind: 'failed'; message: string; from: NonNullable<StartingFrom> };

export const START_TITLE = 'Start from a starting point';

const STEPS = [
  'Taking a pinned copy from GitHub',
  'Removing anything that can run',
  'Looking for keys and hidden instructions',
  'Reading what it is',
];

export function StartingPoints({
  projects,
  from,
  onCreated,
  onCancel,
  onTitle,
}: {
  projects: ProjectSummary[];
  from?: StartingFrom;
  onCreated: (p: ProjectSummary) => void;
  onCancel: () => void;
  /** The sheet's title follows the moment: pick, checking, review. */
  onTitle?: (title: string) => void;
}) {
  const [phase, setPhase] = useState<Phase>(from ? { kind: 'checking', from } : { kind: 'pick' });
  const [featured, setFeatured] = useState<FeaturedCard[] | null>(null);
  const [link, setLink] = useState(from && 'link' in from ? from.link : '');
  const review = phase.kind === 'review' ? phase.review : undefined;
  // Each moment starts at its top: a review opened from low in the gallery would otherwise
  // open part-way down.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on each new moment
  useLayoutEffect(() => {
    document.querySelector('.sp-sheet .sheet-body')?.scrollTo({ top: 0 });
  }, [phase.kind]);
  useEffect(() => {
    onTitle?.(
      phase.kind === 'checking'
        ? 'Checking it first'
        : review?.refused
          ? 'We stopped this one'
          : review
            ? 'Before you start'
            : START_TITLE,
    );
  }, [phase.kind, review, onTitle]);
  // A review left open is cancelled on the way out, so its quarantine never lingers.
  const open = useRef<string | undefined>(undefined);
  open.current = review?.id;
  useEffect(
    () => () => {
      if (open.current) void api().startingCancel?.(open.current);
    },
    [],
  );

  useEffect(() => {
    void api()
      .startingFeatured?.()
      .then(setFeatured)
      .catch(() => setFeatured([]));
  }, []);

  const check = async (f: NonNullable<StartingFrom>) => {
    setPhase({ kind: 'checking', from: f });
    try {
      const r = await api().startingReview!(f);
      setPhase({ kind: 'review', review: r });
    } catch (e) {
      setPhase({ kind: 'failed', message: messageOf(e), from: f });
    }
  };
  // Opened from a link or a pasted URL: straight to its review.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for what opened the sheet
  useEffect(() => {
    if (from) void check(from);
  }, []);

  const back = () => {
    if (review) void api().startingCancel?.(review.id);
    setPhase({ kind: 'pick' });
  };

  if (phase.kind === 'review')
    return (
      <ReviewCard
        review={phase.review}
        projects={projects}
        onBack={back}
        onCancel={onCancel}
        onCreated={(p) => {
          open.current = undefined;
          onCreated(p);
        }}
      />
    );
  if (phase.kind === 'checking') return <Checking from={phase.from} onCancel={back} />;

  const linkOk = Boolean(parseRepoRef(link));
  return (
    <div className="sp">
      <form
        className="sp-hero"
        onSubmit={(e) => {
          e.preventDefault();
          if (linkOk) void check({ link: link.trim() });
        }}
      >
        <p className="sp-lede">
          Copy someone’s loop and make it yours: the work so far, a charter to check, and the
          questions for your first meeting. Before anything is copied, In the Loop takes out
          anything that can run and shows you what’s in it.
        </p>
        <label className="sp-link">
          <span className="sr-only">A GitHub link</span>
          <input
            value={link}
            onChange={(e) => setLink(e.target.value)}
            placeholder="Paste a GitHub link: github.com/someone/their-starting-point"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
          <button type="submit" className="join" disabled={!linkOk}>
            Review it
          </button>
        </label>
        {phase.kind === 'failed' && (
          <ErrorNote error={phase.message} fallback="Couldn’t get that starting point." />
        )}
      </form>
      <div className="start-paper sp-paper">
        <section className="sp-gallery" aria-labelledby="sp-featured">
          <h3 id="sp-featured" className="start-gallery-label">
            Featured · reviewed by In the Loop
          </h3>
          <div className="sp-cards">
            {featured === null
              ? [0, 1].map((i) => <div key={i} className="sp-card skeleton" aria-hidden="true" />)
              : featured.map((f, i) => (
                  <button
                    key={f.id}
                    type="button"
                    className="sp-card"
                    style={{ '--i': i } as React.CSSProperties}
                    onClick={() => void check({ featured: f.id })}
                  >
                    <span className="sp-cover">
                      {f.picture ? (
                        <img src={f.picture} alt="" />
                      ) : (
                        <Glyph kind="template" id="starting-point" size={64} />
                      )}
                    </span>
                    <span className="sp-card-text">
                      <span className="sp-card-name">{f.name}</span>
                      <span className="start-card-promise">{f.promise}</span>
                      {f.after && (
                        <span className="start-card-after">After it: {lower(f.after)}</span>
                      )}
                      <span className="sp-card-from">{f.repo}</span>
                    </span>
                  </button>
                ))}
          </div>
          {featured?.length === 0 && (
            <p className="sp-quiet">No featured starting points in this version yet.</p>
          )}
        </section>
        <div className="start-actions">
          <SheetActions>
            <button type="button" className="quiet" onClick={onCancel}>
              Cancel
            </button>
          </SheetActions>
        </div>
      </div>
    </div>
  );
}

function Checking({ from, onCancel }: { from: NonNullable<StartingFrom>; onCancel: () => void }) {
  const [at, setAt] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setAt((n) => Math.min(n + 1, STEPS.length - 1)), 900);
    return () => clearInterval(t);
  }, []);
  const what = 'link' in from ? from.link.replace(/^https:\/\//, '') : 'the featured copy';
  return (
    <div className="sp" aria-busy="true">
      <div className="sp-hero">
        <p className="sp-lede">
          Checking <strong>{what}</strong> before anything is copied.
        </p>
      </div>
      <div className="start-paper sp-paper">
        <ol className="sp-steps" aria-live="polite">
          {STEPS.map((s, i) => (
            <li key={s} className={i < at ? 'done' : i === at ? 'now' : ''}>
              <span className="sp-step-mark" aria-hidden="true">
                {i < at ? <CheckMark /> : i === at ? <OpenO size={18} state="working" /> : null}
              </span>
              {s}
            </li>
          ))}
        </ol>
        <div className="start-actions">
          <SheetActions>
            <button type="button" className="quiet" onClick={onCancel}>
              Cancel
            </button>
          </SheetActions>
        </div>
      </div>
    </div>
  );
}

function ReviewCard({
  review: r,
  projects,
  onBack,
  onCancel,
  onCreated,
}: {
  review: StartingReview;
  projects: ProjectSummary[];
  onBack: () => void;
  onCancel: () => void;
  onCreated: (p: ProjectSummary) => void;
}) {
  const [name, setName] = useState(r.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const formId = useId();
  const folder = uniqueSlug(
    name,
    projects.map((p) => p.name),
  );
  const start = async () => {
    if (!folder || busy || r.refused) return;
    setBusy(true);
    setError('');
    try {
      onCreated(await api().startingStart!(r.id, { name: folder, title: name.trim() }));
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  };
  const stops = r.warnings.filter((w) => w.level === 'stop');
  const warns = r.warnings.filter((w) => w.level === 'warn');
  const notes = r.warnings.filter((w) => w.level === 'note');
  const parts = Object.keys(r.charter);
  const role = r.role && isRole(r.role.id) ? r.role : undefined;
  return (
    <form
      id={formId}
      className="sp sp-review"
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      <header className="sp-hero sp-head">
        <span className={`sp-tier ${r.tier}`}>
          {r.tier === 'featured' ? (
            <>
              <OpenO size={14} state="closed" /> Featured · reviewed {shortDate(r.reviewed?.date)}
            </>
          ) : (
            <>From a link · not reviewed by In the Loop</>
          )}
        </span>
        <h3 className="sp-name">{r.name}</h3>
        <p className="sp-promise">{r.promise}</p>
        {!r.refused && <p className="sp-digest">{digest(r)}</p>}
        <p className="sp-source">
          <span>
            {r.source.owner}/{r.source.repo}
          </span>
          <span title={r.source.sha}>Pinned to version {r.source.sha.slice(0, 7)}</span>
          {r.source.stars !== undefined && <span>★ {count(r.source.stars)}</span>}
          {r.source.updatedAt && <span>Updated {shortDate(r.source.updatedAt)}</span>}
          {r.license.kind !== 'none' && !r.refused && (
            <span className={`sp-license ${r.license.kind}`}>{r.license.name}</span>
          )}
          {r.author && <span>By {r.author}</span>}
        </p>
      </header>
      <div className={`start-paper sp-paper sp-columns${r.refused ? ' refused' : ''}`}>
        <section className="sp-col" aria-labelledby="sp-yours">
          <h4 id="sp-yours" className="start-gallery-label">
            What you’ll start with
          </h4>
          {r.refused ? (
            <p className="sp-quiet">Nothing was kept on your Mac.</p>
          ) : (
            <ul className="sp-have">
              {r.after && (
                <li className="sp-have-after">
                  <strong>After your first meeting:</strong> {lower(r.after)}
                </li>
              )}
              {role && (
                <li className="sp-have-role">
                  <Glyph kind="role" id={role.id} size={34} />
                  <span>
                    <strong>{role.label}</strong>, {role.step.toLowerCase()} at a time. You can
                    change it in your first meeting.
                  </span>
                </li>
              )}
              <li>
                <strong>
                  {r.kept.work.length
                    ? `The work so far (${r.kept.work.join(', ')})`
                    : 'No work yet'}
                </strong>
                , copied into your own folder with its own history.
              </li>
              {parts.length > 0 && (
                <li>
                  <strong>A charter draft</strong> ({parts.length} part
                  {parts.length === 1 ? '' : 's'}
                  ), marked to check in your first meeting.
                </li>
              )}
              {r.kickoff.length > 0 && (
                <li>
                  <strong>
                    {r.kickoff.length} question{r.kickoff.length === 1 ? '' : 's'}
                  </strong>{' '}
                  for your first meeting, like “{r.kickoff[0]}”
                </li>
              )}
              {r.moodboard.images > 0 && (
                <li>
                  <strong>
                    {r.moodboard.images} picture{r.moodboard.images === 1 ? '' : 's'}
                  </strong>{' '}
                  for your moodboard, copied in
                </li>
              )}
              {r.summary === 'readme' && (
                <li className="sp-quiet">Claude read the README to draft this; check it.</li>
              )}
            </ul>
          )}
          {!r.refused && (
            <label className="start-field start-name sp-called">
              <span>Called</span>
              <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
            </label>
          )}
        </section>
        <section className="sp-col sp-checked" aria-labelledby="sp-checked">
          <h4 id="sp-checked" className="start-gallery-label">
            Checked for you
          </h4>
          {[...stops, ...warns].map((w) => (
            <Warning key={w.title} w={w} />
          ))}
          {r.removed.length > 0 ? (
            <div className="sp-removed">
              <p className="sp-removed-head">
                <strong>Taken out</strong> before anything is copied:
              </p>
              <ul>
                {r.removed.map((g) => (
                  <li key={g.why}>
                    <code>
                      {g.paths.join(', ')}
                      {g.more ? ` and ${g.more} more` : ''}
                    </code>
                    <span>{g.why}.</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            !r.refused && (
              <p className="sp-clean">
                <OpenO size={16} state="closed" /> Nothing needed taking out: no programs, hooks,
                tool settings or hidden files.
              </p>
            )
          )}
          {notes.map((w) => (
            <Warning key={w.title} w={w} />
          ))}
        </section>
        <ErrorNote error={error} fallback="Couldn’t start the loop. Try again." />
        <div className="start-actions">
          <SheetActions>
            <button type="button" className="quiet" onClick={r.refused ? onBack : onCancel}>
              {r.refused ? 'Back' : 'Cancel'}
            </button>
            {!r.refused && (
              <button
                type="submit"
                form={formId}
                // With something to weigh, the go button steps back and says so.
                className={warns.length ? 'join caution' : 'join'}
                disabled={!folder}
                aria-busy={busy || undefined}
              >
                {warns.length ? 'Start my loop anyway' : 'Start my loop from this'}
              </button>
            )}
          </SheetActions>
        </div>
      </div>
    </form>
  );
}

function Warning({ w }: { w: StartingReview['warnings'][number] }) {
  return (
    <div className={`sp-warn ${w.level}`} role={w.level === 'stop' ? 'alert' : undefined}>
      <p>
        <strong>{w.title}.</strong> {w.detail}
      </p>
      {w.where && w.where.length > 0 && (
        <ul>
          {w.where.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One line under the promise: what there is to weigh, before any scrolling. */
function digest(r: StartingReview): string {
  const look = r.warnings.filter((w) => w.level === 'warn').length;
  const out = r.removed.reduce((n, g) => n + g.count, 0);
  return [
    look ? `${look} thing${look === 1 ? '' : 's'} to look at` : 'Nothing to worry about',
    out ? `${out} file${out === 1 ? '' : 's'} taken out` : 'nothing taken out',
    r.tier === 'featured' ? 'reviewed by In the Loop' : 'checked automatically',
  ].join(' · ');
}

const CheckMark = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <path
      d="M3.5 8.5l3 3 6-7"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const lower = (t: string) => (t ? t[0]!.toLowerCase() + t.slice(1) : t);

const count = (n: number) =>
  n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n);

function shortDate(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  if (Number.isNaN(d.getTime())) return '';
  const thisYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(!thisYear && { year: 'numeric' }),
  });
}
