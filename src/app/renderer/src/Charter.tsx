import { useEffect, useId, useRef, useState } from 'react';
import { isRole, ROLE_INFO } from '../../../core/project/role-info';
import { charterStage, fillWords } from '../../shared/charter-stage';
import type { CharterDrop, CharterPatch, CharterView } from '../../shared/ipc';
import { OpenO } from './brand';
import { ErrorNote, messageOf } from './ErrorNote';
import { Glyph, Say, StepLoop } from './glyphs';
import { FolderIcon, SparkIcon } from './icons';
import { SheetActions } from './Sheet';

/**
 * The loop charter (ADR-055): what a loop is, how Claude works with you, the goals, the look and
 * the details. In the kickoff meeting it's the stage, filling in as Claude saves each part, with
 * a drop zone for what you like the look of. Afterwards it opens from Home as a sheet you can
 * edit by hand. Both read the same `CharterView` from the service; the words are the service's,
 * so the window never guesses a label.
 */

const api = () => window.inloop;

/** The charter on stage in the kickoff: read-only, the part being talked about marked. */
export function CharterCard({
  view,
  focus,
  project,
}: {
  view: CharterView | null;
  focus?: string | undefined;
  /** The loop the drop zone saves to; none hides the zone. */
  project?: string;
}) {
  // Parts that just filled in get one soft wash, so the change is seen (UI principle 8).
  const before = useRef<Map<string, string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!view) return;
    const now = new Map(view.parts.map((p) => [p.field, p.text]));
    const was = before.current;
    before.current = now;
    if (!was) return;
    const changed = new Set(
      view.parts.filter((p) => p.text && p.text !== was.get(p.field)).map((p) => p.field),
    );
    if (!changed.size) return;
    setFresh(changed);
    const t = setTimeout(() => setFresh(new Set()), 1600);
    return () => clearTimeout(t);
  }, [view]);

  // On a short stage the charter scrolls: keep the part being talked about in view.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focus) return;
    // For the look, the drop zone under it, so both are in view.
    const el =
      box.current?.querySelector('.charter-drop.active') ?? box.current?.querySelector('.focus');
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el?.scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' });
  }, [focus]);

  if (!view) {
    return (
      <div className="board charter" aria-busy="true">
        <p className="charter-eyebrow">
          <OpenO size={18} state="working" /> Loop charter
        </p>
        <h2 data-orb-anchor="board">Setting up this loop</h2>
      </div>
    );
  }
  const part = (field: string) => view.parts.find((p) => p.field === field);
  const role = view.choices.roles.find((r) => r.id === view.role);
  const step = view.choices.steps.find((s) => s.id === view.step);
  const involve = view.choices.involves.find((s) => s.id === view.involve);
  const lay = charterStage(view.parts, focus);
  const show = (field: string, compact?: boolean) => {
    const p = part(field);
    return p ? (
      <CharterPart
        key={field}
        part={p}
        compact={Boolean(compact) && focus !== field}
        focus={focus === field}
        fresh={fresh.has(field)}
      />
    ) : null;
  };
  const roleFocus = focus === 'role' || focus === 'step';
  return (
    <div className={`board charter${focus ? ' asking' : ''}`} ref={box}>
      <header className="charter-head">
        <p className="charter-eyebrow">
          <OpenO size={18} /> Loop charter
          <span className="charter-count">
            {lay.written} of {lay.total} written
          </span>
        </p>
        <h2 data-orb-anchor="board">
          {part('what')?.text ? 'What we’re setting up' : 'Setting up this loop'}
        </h2>
      </header>
      <StartedFrom view={view} />
      <RoleBand view={view} focus={roleFocus} role={role} step={step} involve={involve} />
      <div className="charter-grid">
        <section aria-label="The loop and the details" className="charter-col">
          {lay.main.map((f) => show(f))}
          {lay.details.length > 0 && (
            <div className="charter-details">{lay.details.map((f) => show(f, true))}</div>
          )}
        </section>
        {/* The look on the right, where nothing sits under it: the meeting's tiles float over the
            stage's bottom right corner (the critique's catch). What's still to come waits
            under it, as one quiet list instead of a wall of blanks (ADR-106). */}
        <section aria-label="The look, and what's still to come" className="charter-col">
          {lay.look && show('look')}
          {project && lay.drop && <MoodboardDrop project={project} active />}
          {lay.later.length > 0 && (
            <div className="charter-later">
              <p className="charter-later-title">Still to talk about</p>
              <ul>
                {lay.later.map((f) => (
                  <li key={f}>{part(f)?.heading}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

/**
 * A loop that began as a starting point (ADR-065): where it came from, and while the charter is
 * still that starting point's draft, a plain "check it".
 */
export function StartedFrom({ view }: { view: CharterView }) {
  const from = view.startedFrom;
  if (!from) return null;
  // One mark for every source (ADR-064, ADR-065), worded for where the draft came from.
  const art =
    from.kind === 'starting-point' ? (
      <Glyph kind="template" id="starting-point" size={22} />
    ) : from.kind === 'past-work' ? (
      <span className="charter-from-icon">
        <FolderIcon size={16} />
      </span>
    ) : (
      <span className="charter-from-icon">
        <SparkIcon size={16} />
      </span>
    );
  let words: React.ReactNode;
  if (from.kind === 'starting-point')
    words = from.draft ? (
      <>
        <strong>From the starting point, check it.</strong> These parts came from{' '}
        {from.name ? `“${from.name}” ` : ''}({from.repo}) and are someone else’s words until you
        agree them.
      </>
    ) : (
      <>
        Started from {from.name ? `“${from.name}”, ` : ''}
        {from.repo}@{from.sha.slice(0, 7)}
      </>
    );
  else if (from.kind === 'past-work' && from.name)
    // A folder they picked (ADR-146), by name: its path stays on this Mac.
    words = from.draft ? (
      <>
        <strong>From your folder “{from.name}”, check it.</strong> Claude drafted these parts from
        some of the files there. That folder stays as it is.
      </>
    ) : (
      <>Started from your folder “{from.name}”</>
    );
  else if (from.kind === 'past-work')
    words = from.draft ? (
      <>
        <strong>From your past work, check it.</strong> Claude drafted these parts from your notes
        {from.folder && (
          <>
            {' '}
            in <span className="charter-from-path">{from.folder}</span>
          </>
        )}
        . That folder stays as it is.
      </>
    ) : (
      <>
        Started from your past work
        {from.folder && (
          <>
            {' '}
            in <span className="charter-from-path">{from.folder}</span>
          </>
        )}
      </>
    );
  else
    words = from.draft ? (
      <>
        <strong>From an idea Claude suggested, check it.</strong> These parts are Claude’s draft
        until you agree them.
      </>
    ) : (
      <>Started from an idea Claude suggested</>
    );
  return (
    <p className={`charter-from${from.draft ? ' draft' : ''}`}>
      {art}
      <span>{words}</span>
    </p>
  );
}

/**
 * How Claude works with you, as a band across the top of the charter: the role's picture and
 * name, the step size as a lap of the loop, and what you decide as dots. Suggested until picked.
 */
function RoleBand({
  view,
  focus,
  role,
  step,
  involve,
}: {
  view: CharterView;
  focus: boolean;
  role: CharterView['choices']['roles'][number] | undefined;
  step: CharterView['choices']['steps'][number] | undefined;
  involve: CharterView['choices']['involves'][number] | undefined;
}) {
  const say = (['taste', 'approve', 'everything'].indexOf(view.involve) + 1 || 1) as 1 | 2 | 3;
  const info = isRole(view.role) ? ROLE_INFO[view.role] : undefined;
  return (
    <section
      className={`charter-role${focus ? ' focus' : ''}${view.roleChosen ? ' chosen' : ''}`}
      aria-current={focus ? 'step' : undefined}
      data-orb-anchor="part:role"
      aria-label="How Claude works with you"
    >
      <div className="charter-role-who">
        <span className="charter-role-art">
          <Glyph kind="role" id={view.role} size={46} />
        </span>
        <div>
          <p className="charter-role-kicker">
            How Claude works with you
            {!view.roleChosen && <span className="role-badge inline">Suggested</span>}
          </p>
          <p className="charter-role-name">{role?.label}</p>
          <p className="charter-role-line">{role?.line ?? info?.card.claude}</p>
        </div>
      </div>
      <div className="charter-role-fact">
        <StepLoop at={view.step} />
        <div>
          <p className="charter-role-kicker">Checks in after</p>
          <p className="charter-role-value">{step?.label}</p>
        </div>
      </div>
      <div className="charter-role-fact">
        <Say n={say} />
        <div>
          <p className="charter-role-kicker">You decide</p>
          <p className="charter-role-value">{involve?.label}</p>
        </div>
      </div>
    </section>
  );
}

/**
 * One part of the charter on stage (ADR-106). Written: its heading and words, finished. Being
 * asked: lit, with the question in its place, a caret where the answer goes, and a seat in its
 * corner where Claude's orb sits (`data-orb-perch`). Just saved: the words arrive one by one.
 */
function CharterPart({
  part: p,
  compact,
  focus,
  fresh,
}: {
  part: CharterView['parts'][number];
  compact: boolean;
  focus: boolean;
  fresh: boolean;
}) {
  const text = p.text.trim();
  return (
    <div
      className={`charter-part${compact ? ' compact' : ''}${focus ? ' focus' : ''}${fresh ? ' fresh' : ''}${text ? ' written' : ' empty'}`}
      aria-current={focus ? 'step' : undefined}
      data-orb-anchor={`part:${p.field}`}
    >
      <h3>
        {text && !focus && <CheckMark />}
        {p.heading}
      </h3>
      {text ? (
        <p>
          {fresh
            ? fillWords(text).map((w, i) =>
                w.delay < 0 ? (
                  w.word
                ) : (
                  <span
                    // biome-ignore lint/suspicious/noArrayIndexKey: the words of one fixed line
                    key={i}
                    className="charter-word"
                    style={{ '--d': `${w.delay}ms` } as React.CSSProperties}
                  >
                    {w.word}
                  </span>
                ),
              )
            : text}
        </p>
      ) : (
        <p className="charter-ask">
          {p.hint}
          <span className="charter-caret" aria-hidden="true" />
        </p>
      )}
      {focus && (
        <span className="charter-seat" data-orb-perch aria-hidden="true">
          <OpenO size={22} state="working" />
        </span>
      )}
    </div>
  );
}

/** A written part's small tick, in the pine of the identity. */
function CheckMark() {
  return (
    <svg className="charter-check" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
      <path
        d="M2.5 6.4 5 8.8l4.6-5.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Pinned things sit a little crooked, like a real board's (ADR-056's pins do the same). */
const TILTS = [-2.5, 1.8, -1.2, 2.6, -0.6, 1.4];

/** Pictures larger than this are scaled down to a JPEG first, like a phone's save. */
const MAX_IMAGE_BYTES = 1_500_000;

/** A picture as base64 JPEG or PNG, scaled down when it's too big to send. */
async function imageData(file: Blob): Promise<string> {
  const raw = new Uint8Array(await file.arrayBuffer());
  const okType = file.type === 'image/jpeg' || file.type === 'image/png';
  if (okType && raw.length <= MAX_IMAGE_BYTES) return toBase64(raw);
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
  if (!blob) throw new Error('That picture couldn’t be read.');
  return toBase64(new Uint8Array(await blob.arrayBuffer()));
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const isUrl = (t: string) => /^https?:\/\/\S+$/i.test(t.trim());

/**
 * What a drop or a paste holds, as saves: picture files, then links, then words. Only what the
 * kickoff's zone takes: JPEG, PNG (or another picture, scaled to JPEG), web links and text.
 */
async function dropsFrom(data: DataTransfer): Promise<CharterDrop[]> {
  const out: CharterDrop[] = [];
  for (const f of Array.from(data.files).slice(0, 8)) {
    if (!f.type.startsWith('image/')) continue;
    out.push({ kind: 'image', title: f.name || 'Pasted picture', image: await imageData(f) });
  }
  if (out.length) return out;
  const uris = (data.getData('text/uri-list') || '')
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith('#'));
  const text = data.getData('text/plain').trim();
  for (const u of uris.length ? uris : isUrl(text) ? [text] : [])
    out.push({ kind: 'link', url: u.trim() });
  if (!out.length && text) out.push({ kind: 'text', text: text.slice(0, 5000) });
  return out;
}

/**
 * The kickoff's moodboard zone: drop or paste pictures and links, and they go to this loop's
 * Moodboard (through the save inbox; the moodboard track files them). Claude hears about them on
 * its next turn and notes what you like in the charter.
 */
export function MoodboardDrop({ project, active }: { project: string; active?: boolean }) {
  const [over, setOver] = useState(false);
  const [added, setAdded] = useState<{ label: string; src?: string }[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const hintId = useId();
  if (!api()?.dropOnCharter) return null;
  const take = async (data: DataTransfer | null) => {
    if (!data) return;
    setError('');
    setBusy(true);
    try {
      const drops = await dropsFrom(data);
      if (!drops.length) throw new Error('Drop a picture, a link or some words.');
      for (const d of drops) {
        await api().dropOnCharter!(project, d);
        setAdded((a) => [
          ...a,
          {
            label: d.title ?? d.url ?? d.text?.slice(0, 40) ?? 'Saved',
            ...(d.image && { src: `data:image/jpeg;base64,${d.image}` }),
          },
        ]);
      }
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a drop target; pasting works with the keyboard
    <div
      className={`charter-drop${over ? ' over' : ''}${active ? ' active' : ''}`}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: focusable so ⌘V pastes into it
      tabIndex={0}
      aria-describedby={hintId}
      aria-busy={busy || undefined}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void take(e.dataTransfer);
      }}
      onPaste={(e) => {
        e.preventDefault();
        void take(e.clipboardData);
      }}
    >
      <span className="charter-tape" aria-hidden="true" />
      <span className="charter-tape right" aria-hidden="true" />
      <p className="charter-drop-title">Pin what you like the look of</p>
      <p className="charter-drop-hint" id={hintId}>
        Drop pictures or links here, or click and paste. They go on this loop’s Moodboard.
      </p>
      {added.length > 0 && (
        <ul className="charter-drop-added" aria-label="Added to the Moodboard">
          {added.slice(-6).map((a, i) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: an append-only list
              key={i}
              title={a.label}
              style={{ '--tilt': `${TILTS[i % TILTS.length]}deg` } as React.CSSProperties}
            >
              {a.src ? <img src={a.src} alt={a.label} /> : <span>{a.label}</span>}
            </li>
          ))}
        </ul>
      )}
      <ErrorNote error={error} fallback="Couldn’t add that. Try again." />
    </div>
  );
}

/**
 * The charter as a sheet, to change by hand between meetings: how Claude works with you, and
 * every part. Saving writes `charter.md` and `project.json`; Claude reads them next time.
 */
export function CharterEditor({ project, onDone }: { project: string; onDone: () => void }) {
  const [view, setView] = useState<CharterView | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [role, setRole] = useState<CharterPatch>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const formId = useId();
  useEffect(() => {
    void api()
      .charter?.(project)
      .then(setView)
      .catch((e) => setError(messageOf(e)));
  }, [project]);
  if (!view)
    return error ? (
      <ErrorNote error={error} fallback="Couldn’t open the charter." />
    ) : (
      <p className="charter-hint">Opening the charter…</p>
    );
  const value = (field: string) =>
    draft[field] ?? view.parts.find((p) => p.field === field)?.text ?? '';
  const save = async () => {
    const parts = Object.fromEntries(
      Object.entries(draft).filter(([f, v]) => v !== view.parts.find((p) => p.field === f)?.text),
    );
    setBusy(true);
    setError('');
    try {
      await api().setCharter!(project, { ...role, parts });
      onDone();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const groups = [...new Set(view.parts.map((p) => p.group))];
  return (
    <form
      id={formId}
      className="charter-edit"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <StartedFrom view={view} />
      <fieldset className="charter-edit-role">
        <legend>How Claude works with you</legend>
        <div className="edit-roles" role="radiogroup" aria-label="Claude’s role">
          {view.choices.roles.map((r) => {
            const on = (role.role ?? view.role) === r.id;
            return (
              // biome-ignore lint/a11y/useSemanticElements: a picture card, not a bare radio
              <button
                key={r.id}
                type="button"
                role="radio"
                aria-checked={on}
                className={`edit-role${on ? ' on' : ''}`}
                // A new role brings its own step size and say, as in a meeting. The saved role
                // keeps the step and say saved with it (Codex: re-picking it mustn't show defaults).
                onClick={() =>
                  setRole((x) => {
                    if (r.id !== view.role) return { role: r.id };
                    const { role: _, ...kept } = x;
                    return kept;
                  })
                }
              >
                <Glyph kind="role" id={r.id} size={40} />
                <span>{isRole(r.id) ? ROLE_INFO[r.id].name : r.label}</span>
              </button>
            );
          })}
        </div>
        <p className="charter-line">
          {view.choices.roles.find((r) => r.id === (role.role ?? view.role))?.line}
        </p>
        <div className="edit-pair">
          <div className="edit-steps" role="radiogroup" aria-label="How far before checking in">
            <span className="edit-label">How far before checking in</span>
            {view.choices.steps.map((x) => {
              const on = (role.step ?? brought(view, role.role, 'step') ?? view.step) === x.id;
              return (
                // biome-ignore lint/a11y/useSemanticElements: a picture card, not a bare radio
                <button
                  key={x.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className={`edit-step${on ? ' on' : ''}`}
                  title={x.line}
                  onClick={() => setRole((r) => ({ ...r, step: x.id }))}
                >
                  <StepLoop at={x.id} />
                  <span>{x.label}</span>
                </button>
              );
            })}
          </div>
          <div className="edit-steps" role="radiogroup" aria-label="What you decide">
            <span className="edit-label">What you decide</span>
            {view.choices.involves.map((x, i) => {
              const on =
                (role.involve ?? brought(view, role.role, 'involve') ?? view.involve) === x.id;
              return (
                // biome-ignore lint/a11y/useSemanticElements: a picture card, not a bare radio
                <button
                  key={x.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className={`edit-step${on ? ' on' : ''}`}
                  title={x.line}
                  onClick={() => setRole((r) => ({ ...r, involve: x.id }))}
                >
                  <Say n={(i + 1) as 1 | 2 | 3} />
                  <span>{x.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </fieldset>
      {groups.map((g) => (
        <fieldset key={g} className="charter-edit-group">
          <legend>{g}</legend>
          {view.parts
            .filter((p) => p.group === g)
            .map((p) => (
              <label
                key={p.field}
                className={`charter-edit-part${WIDE.has(p.field) ? ' wide' : ''}`}
              >
                <span>{p.heading}</span>
                <textarea
                  // Tall enough for what's there, so nothing hides behind a scroll.
                  rows={Math.min(
                    6,
                    Math.max(2, Math.ceil(value(p.field).length / (WIDE.has(p.field) ? 80 : 38))),
                  )}
                  value={value(p.field)}
                  placeholder={p.hint}
                  maxLength={500}
                  onChange={(e) => setDraft((d) => ({ ...d, [p.field]: e.target.value }))}
                />
              </label>
            ))}
        </fieldset>
      ))}
      <p className="start-note">
        Claude reads this before every meeting and build, and keeps it up to date when you change
        something in a meeting.
      </p>
      <ErrorNote error={error} fallback="Couldn’t save the charter. Try again." />
      <SheetActions>
        <button type="button" className="quiet" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" form={formId} className="join" aria-busy={busy || undefined}>
          Save charter
        </button>
      </SheetActions>
    </form>
  );
}

/** Parts that take the sheet's whole width: the sentence that says what it is, and the look. */
const WIDE = new Set(['what', 'look']);

/** What a newly picked role brings, shown before saving: its own step size and say. */
const brought = (view: CharterView, role: string | undefined, key: 'step' | 'involve') =>
  role ? view.choices.roles.find((r) => r.id === role)?.[key] : undefined;
