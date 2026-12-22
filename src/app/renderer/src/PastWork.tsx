import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  PastIdeas,
  PastReadEntry,
  PastSources,
  PastSuggestionView,
  PastUsage,
  PastWorkFound,
  PastWorkList,
  ProjectSummary,
} from '../../shared/ipc';
import { OpenO } from './brand';
import { Glyph } from './glyphs';
import { CheckIcon, ChevronIcon, FolderIcon, ShieldIcon, SparkIcon } from './icons';
import { cleanError } from './Loading';

/**
 * Finding past work with Claude (ADR-064), as a step of the first run and again from Settings ›
 * Past work. Consent comes first and in plain words; the person sees every folder before anything
 * in it is read, and nothing is made until they click Add on a suggestion. The ideas from what
 * Claude knows about them are a separate, labelled step with its own ticks.
 *
 * Designed as the loop flow is (loop-flow.css): the brand's pine field with the Open O drawn big
 * and faint, the question in Fraunces on it, and a paper panel over it holding the choices.
 * Adding a loop closes the loop on its card (the brand's gesture).
 */

const api = () => window.inloop;

type Phase =
  | { at: 'ask' }
  | { at: 'folders'; mode: 'all' | 'choose' }
  | { at: 'reading'; names: string[] }
  | { at: 'found' }
  | { at: 'ideas-ask' }
  | { at: 'thinking' }
  | { at: 'ideas' };

type CardState = { state: 'idle' | 'adding' | 'later' } | { state: 'added'; name: string };

/** Folders ticked for "Yes, look": the most recent ones, as many as one read takes. */
const PRESELECT = 8;
const MAX_PICK = 12;

/**
 * What to ask Claude on claude.ai, to bring its memory of the person over by hand: who they are,
 * how they like to work and learn, and what they've asked Claude to do or avoid. The answer comes
 * in one box so it copies in one click, and it skips what it doesn't know rather than guess.
 */
export const CLAUDE_AI_QUESTION = `I'm setting up In the Loop, an app where I work with Claude in short scheduled meetings. Write a profile of me from what you know (your memory of me, our past chats and any preferences or instructions I've set), so Claude there can work with me the way I like.

Use these headings, with short bullets under each:
- Who I am: my role, what I do, my background
- What I'm working on: current projects and goals, the most recent first
- How I like to work: decisions, check-ins, how much you do on your own, pace, level of detail
- How I like to learn and take in information: explanations, examples, visuals, length, tone
- What I've asked you to do or avoid: styles, formats, words, rules and customizations I've given you
- What I care about: priorities, taste, values
- Ideas I've mentioned but not started

Only include what you actually know; leave a heading out rather than guess. Leave out passwords, account numbers, health details and anything else private. Keep it under 500 words, and put the whole profile in one code block so I can copy it in one go.`;

/** claude.ai with the question filled in, ready to send. */
export const CLAUDE_AI_URL = `https://claude.ai/new?q=${encodeURIComponent(CLAUDE_AI_QUESTION)}`;

export function PastWorkFlow({
  top,
  onAdded,
  onDone,
  doneLabel = 'Continue',
}: {
  /** Above the eyebrow: the first run's step dots. */
  top?: React.ReactNode;
  onAdded?: (p: ProjectSummary) => void;
  onDone: () => void;
  doneLabel?: string;
}) {
  const pw = api().pastWork;
  const [phase, setPhase] = useState<Phase>({ at: 'ask' });
  const [list, setList] = useState<PastWorkList | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [found, setFound] = useState<PastWorkFound | null>(null);
  const [sources, setSources] = useState<PastSources | null>(null);
  const [ideas, setIdeas] = useState<PastIdeas | null>(null);
  const [cards, setCards] = useState<Record<string, CardState>>({});
  const [error, setError] = useState('');
  const [billing, setBilling] = useState<'api' | 'plan' | null>(null);
  useEffect(() => {
    void api()
      .account?.status()
      .then((s) => setBilling(s.mode === 'api-key' ? 'api' : 'plan'))
      .catch(() => undefined);
  }, []);
  if (!pw) return null;

  const look = async (mode: 'all' | 'choose') => {
    setError('');
    try {
      const l = list ?? (await pw.list());
      setList(l);
      setPicked(new Set(mode === 'all' ? l.folders.slice(0, PRESELECT).map((f) => f.id) : []));
      setPhase({ at: 'folders', mode });
    } catch (e) {
      setError(cleanError(e));
    }
  };
  const read = async () => {
    if (!list || !picked.size) return;
    const names = list.folders.filter((f) => picked.has(f.id)).map((f) => f.name);
    setError('');
    setPhase({ at: 'reading', names });
    try {
      const f = await pw.read([...picked]);
      setFound(f);
      setPhase({ at: 'found' });
    } catch (e) {
      setError(cleanError(e));
      setPhase({ at: 'folders', mode: 'choose' });
    }
  };
  const toIdeas = async () => {
    setError('');
    try {
      setSources(await pw.sources());
    } catch {
      setSources(null);
    }
    setPhase({ at: 'ideas-ask' });
  };
  const ask = async (req: Parameters<NonNullable<typeof pw>['ideas']>[0]) => {
    setError('');
    setPhase({ at: 'thinking' });
    try {
      setIdeas(await pw.ideas(req));
      setPhase({ at: 'ideas' });
    } catch (e) {
      setError(cleanError(e));
      setPhase({ at: 'ideas-ask' });
    }
  };
  const add = async (s: PastSuggestionView, pinNotes: boolean) => {
    setCards((c) => ({ ...c, [s.id]: { state: 'adding' } }));
    try {
      const p = await pw.add(s.id, { pinNotes });
      setCards((c) => ({ ...c, [s.id]: { state: 'added', name: p.title || s.title } }));
      onAdded?.(p);
    } catch (e) {
      setCards((c) => ({ ...c, [s.id]: { state: 'idle' } }));
      setError(cleanError(e));
    }
  };
  const later = (s: PastSuggestionView, undo = false) =>
    setCards((c) => ({ ...c, [s.id]: { state: undo ? 'idle' : 'later' } }));
  const cardProps = { cards, onAdd: add, onLater: later };

  switch (phase.at) {
    case 'ask':
      return (
        <Screen
          top={top}
          phase="ask"
          eyebrow="Your past work"
          title="Want me to look at what you’ve already been doing with Claude?"
          sub="You can pick up where you left off, as loops with meetings."
          art={<FoldersArt />}
          error={error}
          foot={
            <>
              <span className="pw-foot-note">
                About a minute
                {billing === 'api'
                  ? ', and a few cents of Claude.'
                  : billing === 'plan'
                    ? ', and a little of your Claude plan.'
                    : '.'}
              </span>
              <div className="pw-actions">
                <button type="button" className="link pw-skip" onClick={onDone}>
                  Skip
                </button>
                <button type="button" className="quiet" onClick={() => void look('choose')}>
                  Let me choose folders
                </button>
                <button type="button" className="join" onClick={() => void look('all')}>
                  Yes, look
                </button>
              </div>
            </>
          }
        >
          <ul className="pw-promises">
            <li>
              <span className="pw-promise-icon">
                <FolderIcon size={18} />
              </span>
              <span>
                <strong>I’ll read the list of folders you’ve worked in with Claude Code,</strong>{' '}
                and the notes Claude kept about them.
              </span>
            </li>
            <li>
              <span className="pw-promise-icon">
                <ShieldIcon size={18} />
              </span>
              <span>
                <strong>On this Mac only.</strong> You see every folder first and untick anything
                private. I never change or move your files.
              </span>
            </li>
            <li>
              <span className="pw-promise-icon dot">
                <OpenO size={20} />
              </span>
              <span>
                <strong>Only notes from the folders you pick leave your Mac.</strong> They go to
                Claude, on your account, to write a short summary. Passwords and keys are hidden
                first.
              </span>
            </li>
          </ul>
        </Screen>
      );

    case 'folders': {
      const folders = list?.folders ?? [];
      const n = picked.size;
      const toggle = (id: string) =>
        setPicked((p) => {
          const next = new Set(p);
          if (next.has(id)) next.delete(id);
          else if (next.size < MAX_PICK) next.add(id);
          return next;
        });
      return (
        <Screen
          top={top}
          phase="folders"
          eyebrow="Your past work"
          title={folders.length ? 'Pick the folders to look at' : 'No folders yet'}
          sub={
            folders.length
              ? 'These are the folders you’ve worked in with Claude Code. So far I’ve only read their names.'
              : 'Claude Code hasn’t worked in any folders on this Mac yet. You can still ask Claude for ideas.'
          }
          error={error}
          foot={
            <>
              <span className="pw-foot-note">
                {folders.length > 0 &&
                  'macOS may ask once to let In the Loop see a folder like Documents.'}
              </span>
              <div className="pw-actions">
                <button
                  type="button"
                  className="link pw-skip"
                  onClick={() => setPhase({ at: 'ask' })}
                >
                  Back
                </button>
                {folders.length ? (
                  <button type="button" className="join" disabled={!n} onClick={() => void read()}>
                    {n ? `Look at ${n === 1 ? 'this folder' : `these ${n}`}` : 'Pick a folder'}
                  </button>
                ) : (
                  <button type="button" className="join" onClick={() => void toIdeas()}>
                    Ask Claude for ideas
                  </button>
                )}
              </div>
            </>
          }
        >
          {folders.length > 0 && (
            <>
              <div className="pw-list-bar">
                <span>
                  {n} of {folders.length} picked
                  {n >= MAX_PICK && ` · up to ${MAX_PICK} at a time`}
                </span>
                <span className="pw-list-tools">
                  <button
                    type="button"
                    className="link"
                    onClick={() => setPicked(new Set(folders.slice(0, MAX_PICK).map((f) => f.id)))}
                  >
                    Pick {folders.length > MAX_PICK ? `the newest ${MAX_PICK}` : 'all'}
                  </button>
                  <button type="button" className="link" onClick={() => setPicked(new Set())}>
                    Clear
                  </button>
                </span>
              </div>
              <ul className="pw-folders">
                {folders.map((f, i) => {
                  const on = picked.has(f.id);
                  return (
                    <li key={f.id} style={{ '--i': Math.min(i, 12) } as React.CSSProperties}>
                      <label className={`pw-folder${on ? ' on' : ''}`}>
                        <input
                          type="checkbox"
                          className="pw-check-input"
                          checked={on}
                          onChange={() => toggle(f.id)}
                        />
                        <span className="pw-check" aria-hidden="true">
                          {on && <CheckIcon size={14} />}
                        </span>
                        <span className="pw-folder-tile" aria-hidden="true">
                          <FolderIcon size={18} />
                        </span>
                        <span className="pw-folder-text">
                          <span className="pw-folder-name">{f.name}</span>
                          <span className="pw-folder-path" title={f.path}>
                            {f.path}
                          </span>
                          <span className="pw-folder-meta">
                            {ago(f.lastUsed)} · {f.sessions} session{f.sessions === 1 ? '' : 's'}
                          </span>
                        </span>
                        {f.notes > 0 ? (
                          <span
                            className="pw-chip"
                            title="Claude Code kept notes about this folder"
                          >
                            Has notes
                          </span>
                        ) : (
                          <span />
                        )}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </Screen>
      );
    }

    case 'reading':
      return (
        <Working
          top={top}
          title="Reading the notes"
          sub={`On this Mac, then Claude writes a short summary of each. About a minute.`}
          names={phase.names}
        />
      );

    case 'found': {
      const f = found!;
      const any = f.suggestions.length > 0;
      return (
        <Screen
          top={top}
          phase="found"
          eyebrow="Your past work"
          title={any ? 'Here’s what I found' : 'Nothing to pick up yet'}
          sub={
            any
              ? 'Add the ones you want to keep working on. Nothing is made until you click Add.'
              : 'Those folders didn’t have anything to follow up. Claude can still suggest ideas.'
          }
          error={error}
          foot={
            <>
              <span className="pw-foot-note">
                <Usage usage={f.usage} />
              </span>
              <div className="pw-actions">
                <button type="button" className="link pw-skip" onClick={onDone}>
                  {doneLabel === 'Continue' ? 'Skip ideas' : doneLabel}
                </button>
                <button type="button" className="join" onClick={() => void toIdeas()}>
                  <SparkIcon size={16} /> Next: ideas for you
                </button>
              </div>
            </>
          }
        >
          {any && (
            <div className="pw-cards">
              {f.suggestions.map((s, i) => (
                <SuggestionCard key={s.id} s={s} i={i} {...cardProps} />
              ))}
            </div>
          )}
          <p className="pw-aside">
            {f.nothing.length > 0 && (
              <>Nothing to follow up in {list ? listWords(f.nothing) : f.nothing.join(', ')}. </>
            )}
            {f.failed.length > 0 && (
              <>
                Claude couldn’t read {listWords(f.failed)} this time; try them again from Settings.{' '}
              </>
            )}
          </p>
          <ReadLog entries={f.read} hidden={f.hidden} />
        </Screen>
      );
    }

    case 'ideas-ask':
      return (
        <IdeasAsk
          top={top}
          sources={sources}
          error={error}
          onAsk={(r) => void ask(r)}
          onSkip={onDone}
          skipLabel={doneLabel === 'Continue' ? 'Skip' : doneLabel}
        />
      );

    case 'thinking':
      return (
        <Working
          top={top}
          title="Asking Claude for ideas"
          sub="It’s reading only what you ticked. Half a minute or so."
          names={[]}
        />
      );

    case 'ideas': {
      const r = ideas!;
      return (
        <Screen
          top={top}
          phase="ideas"
          eyebrow="Ideas"
          title={r.ideas.length ? 'A few ideas for you' : 'No ideas this time'}
          sub={
            r.ideas.length
              ? 'From what you told Claude. Add any you like; each starts with a first meeting.'
              : 'Claude didn’t have enough to go on. Add a few lines to About me in Settings, then ask again.'
          }
          error={error}
          foot={
            <>
              <span className="pw-foot-note">
                {r.aboutMe && <KeptNote kept={r.aboutMe} />}
                <Usage usage={r.usage} />
              </span>
              <div className="pw-actions">
                <button type="button" className="join" onClick={onDone}>
                  {doneLabel}
                </button>
              </div>
            </>
          }
        >
          <div className="pw-cards">
            {r.ideas.map((s, i) => (
              <SuggestionCard key={s.id} s={s} i={i} {...cardProps} />
            ))}
          </div>
          <ReadLog entries={r.read} hidden={0} />
        </Screen>
      );
    }
  }
}

/** The field, the question on it, and the paper panel. */
function Screen({
  top,
  phase,
  eyebrow,
  title,
  sub,
  art,
  error,
  foot,
  children,
}: {
  top?: React.ReactNode;
  phase: string;
  eyebrow: string;
  title: string;
  sub: string;
  art?: React.ReactNode;
  error?: string;
  foot: React.ReactNode;
  children?: React.ReactNode;
}) {
  const head = useRef<HTMLHeadingElement>(null);
  // Each new step is announced and starts from the top, as a new page would.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on each new step only
  useEffect(() => {
    head.current?.focus({ preventScroll: true });
  }, [phase]);
  return (
    <main className={`pw pw-at-${phase}`}>
      <header className="pw-head" data-drag-region>
        {top}
        <div className="pw-head-row">
          <div className="pw-head-text">
            <p className="pw-eyebrow">
              <OpenO size={18} /> {eyebrow}
            </p>
            <h1 className="pw-title" ref={head} tabIndex={-1}>
              {title}
            </h1>
            <p className="pw-sub">{sub}</p>
          </div>
          {art}
        </div>
      </header>
      <section className="pw-paper" aria-label={title}>
        <div className="pw-body">
          {error && (
            <p className="pw-error" role="alert">
              {error}
            </p>
          )}
          {children}
        </div>
        <footer className="pw-foot">{foot}</footer>
      </section>
    </main>
  );
}

/** While reading and while Claude writes: the mark turning, and the folders it's on. */
function Working({
  top,
  title,
  sub,
  names,
}: {
  top?: React.ReactNode;
  title: string;
  sub: string;
  names: string[];
}) {
  return (
    <main className="pw pw-at-working" aria-busy="true">
      <header className="pw-head" data-drag-region>
        {top}
      </header>
      <div className="pw-working-body" role="status">
        <OpenO size={88} state="working" />
        <h1 className="pw-title">{title}</h1>
        <p className="pw-sub">{sub}</p>
        {names.length > 0 && (
          <ul className="pw-working-names" aria-label="Folders">
            {names.map((n, i) => (
              <li key={n} style={{ '--i': i } as React.CSSProperties}>
                <FolderIcon size={14} /> {n}
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}

/** One suggestion: where it came from, what it is, the first follow-up, and Add / Not now. */
function SuggestionCard({
  s,
  i,
  cards,
  onAdd,
  onLater,
}: {
  s: PastSuggestionView;
  i: number;
  cards: Record<string, CardState>;
  onAdd: (s: PastSuggestionView, pin: boolean) => void;
  onLater: (s: PastSuggestionView, undo?: boolean) => void;
}) {
  const st = cards[s.id] ?? (s.added ? { state: 'added', name: s.title } : { state: 'idle' });
  const [pin, setPin] = useState(false);
  if (st.state === 'later')
    return (
      <article className="pw-card later" style={{ '--i': i } as React.CSSProperties}>
        <span className="pw-later-title">{s.title}</span>
        <span className="pw-later-note">Not now</span>
        <button type="button" className="link" onClick={() => onLater(s, true)}>
          Undo
        </button>
      </article>
    );
  const added = st.state === 'added';
  return (
    <article
      className={`pw-card${added ? ' added' : ''}`}
      style={{ '--i': i } as React.CSSProperties}
      aria-label={s.title}
    >
      <header className="pw-card-head">
        <span className={`start-tile tone-${TILE_TONE[s.loop] ?? 'mist'}`}>
          <Glyph kind="template" id={s.loop} size="100%" />
        </span>
        <span className="pw-card-titles">
          <h3 className="pw-card-title">{s.title}</h3>
          {s.folder ? (
            <span className="pw-card-from" title={s.folder.path}>
              <FolderIcon size={13} /> {s.folder.path}
            </span>
          ) : (
            <span className="pw-card-from idea">
              <SparkIcon size={13} /> An idea from what you told Claude
            </span>
          )}
        </span>
        {added && <OpenO className="pw-card-check" size={26} state="close" />}
      </header>
      <p className="pw-card-what">{s.what}</p>
      {s.lastOn && <p className="pw-card-last">{s.lastOn}</p>}
      {s.why && <p className="pw-card-last">{s.why}</p>}
      <div className="pw-next">
        <span className="pw-next-label">First thing to do</span>
        <span className="pw-next-text">{s.followUp}</span>
      </div>
      <p className="pw-card-how">
        <Glyph kind="role" id={s.role} size={22} />
        <span>
          {s.roleLabel} · {s.loopLabel}
        </span>
      </p>
      {s.charter.length > 0 && (
        <details className="pw-charter">
          <summary>
            <ChevronIcon dir="right" size={12} /> What it starts with
          </summary>
          <dl>
            {s.charter.map((c) => (
              <div key={c.heading}>
                <dt>{c.heading}</dt>
                <dd>{c.text}</dd>
              </div>
            ))}
          </dl>
          <p className="pw-charter-note">
            Claude drafted it{s.folder ? ' from your past work' : ''}, so check it in the first
            meeting.
          </p>
          {!added && s.canPin && (
            <label className="pw-pin">
              <input type="checkbox" checked={pin} onChange={(e) => setPin(e.target.checked)} />
              Also keep this folder’s notes on the loop’s moodboard, for Claude to look at
            </label>
          )}
        </details>
      )}
      <footer className="pw-card-foot">
        {added ? (
          <p className="pw-added" role="status">
            Added. It’s on Home, ready for a first meeting.
          </p>
        ) : (
          <div className="pw-card-actions">
            <button type="button" className="quiet small" onClick={() => onLater(s)}>
              Not now
            </button>
            <button
              type="button"
              className="primary small"
              aria-busy={st.state === 'adding' || undefined}
              disabled={st.state === 'adding'}
              onClick={() => onAdd(s, pin)}
            >
              {st.state === 'adding' ? 'Adding…' : 'Add'}
            </button>
          </div>
        )}
      </footer>
    </article>
  );
}

/** The ideas step's consent: what Claude may read, ticked by the person, and claude.ai by hand. */
function IdeasAsk({
  top,
  sources,
  error,
  onAsk,
  onSkip,
  skipLabel,
}: {
  top?: React.ReactNode;
  sources: PastSources | null;
  error: string;
  onAsk: (r: {
    aboutMe: boolean;
    memory: boolean;
    claudeMd: boolean;
    folderNotes: boolean;
    pasted?: string;
    keepInAboutMe?: boolean;
  }) => void;
  onSkip: () => void;
  skipLabel: string;
}) {
  const rows = useMemo(
    () =>
      [
        {
          id: 'aboutMe' as const,
          on: sources?.aboutMe,
          label: 'About me',
          hint: 'What you wrote about yourself in In the Loop',
        },
        {
          id: 'memory' as const,
          on: sources?.memory,
          label: 'What In the Loop remembers',
          hint: 'How you like to work, learned in meetings',
        },
        {
          id: 'folderNotes' as const,
          on: Boolean(sources?.folderNotes),
          label: 'Claude Code’s notes from the folders you picked',
          hint: `${sources?.folderNotes ?? 0} folder${sources?.folderNotes === 1 ? '' : 's'}, already read`,
        },
        {
          id: 'claudeMd' as const,
          on: sources?.claudeMd,
          label: 'Your Claude Code instructions',
          hint: sources?.claudeMdPath ?? '~/.claude/CLAUDE.md',
          off: true,
        },
      ].filter((r) => r.on),
    [sources],
  );
  const [use, setUse] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(rows.map((r) => [r.id, !r.off])),
  );
  const [pasted, setPasted] = useState('');
  const [keep, setKeep] = useState(true);
  const anything = rows.some((r) => use[r.id]) || pasted.trim().length > 0;
  return (
    <Screen
      top={top}
      phase="ideas-ask"
      eyebrow="Ideas"
      title="Ask Claude for ideas, based on what it knows about you"
      sub="A separate step: Claude reads only what you tick here, and suggests two or three new loops."
      error={error}
      foot={
        <>
          <span className="pw-foot-note">
            {anything ? 'Half a minute or so.' : 'Tick something, or paste from claude.ai.'}
          </span>
          <div className="pw-actions">
            <button type="button" className="link pw-skip" onClick={onSkip}>
              {skipLabel}
            </button>
            <button
              type="button"
              className="join"
              disabled={!anything}
              onClick={() =>
                onAsk({
                  aboutMe: Boolean(use.aboutMe),
                  memory: Boolean(use.memory),
                  claudeMd: Boolean(use.claudeMd),
                  folderNotes: Boolean(use.folderNotes),
                  ...(pasted.trim() && { pasted: pasted.trim(), keepInAboutMe: keep }),
                })
              }
            >
              <SparkIcon size={16} /> Ask Claude for ideas
            </button>
          </div>
        </>
      }
    >
      {rows.length > 0 && (
        <fieldset className="pw-sources">
          <legend className="pw-label">What Claude may read</legend>
          {rows.map((r) => (
            <label key={r.id} className={`pw-source${use[r.id] ? ' on' : ''}`}>
              <input
                type="checkbox"
                className="pw-check-input"
                checked={Boolean(use[r.id])}
                onChange={(e) => setUse((u) => ({ ...u, [r.id]: e.target.checked }))}
              />
              <span className="pw-check" aria-hidden="true">
                {use[r.id] && <CheckIcon size={14} />}
              </span>
              <span className="pw-folder-text">
                <span className="pw-folder-name">{r.label}</span>
                <span className="pw-folder-path">{r.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <ClaudeAiSteps pasted={pasted} onPasted={setPasted} keep={keep} onKeep={setKeep} />
    </Screen>
  );
}

/**
 * Bringing in what Claude knows on claude.ai, in three numbered steps: open Claude with the
 * question already filled in (and on the clipboard, in case it isn't), copy its answer from the
 * one box it comes in, paste it back. It can be kept in About me so every loop reads it.
 */
function ClaudeAiSteps({
  pasted,
  onPasted,
  keep,
  onKeep,
}: {
  pasted: string;
  onPasted: (t: string) => void;
  keep: boolean;
  onKeep: (k: boolean) => void;
}) {
  const [opened, setOpened] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pasteHint, setPasteHint] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const words = pasted.trim() ? pasted.trim().split(/\s+/).length : 0;
  const copyQuestion = async () => {
    try {
      await navigator.clipboard.writeText(CLAUDE_AI_QUESTION);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const pasteAnswer = async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (t.trim()) {
        onPasted(t.trim());
        setPasteHint(false);
        return;
      }
    } catch {}
    setPasteHint(true);
    box.current?.focus();
  };
  return (
    <section className="pw-claudeai" aria-labelledby="pw-claudeai-title">
      <div className="pw-claudeai-intro">
        <h3 id="pw-claudeai-title">Bring in what Claude knows about you on claude.ai</h3>
        <p>
          Your chats, memory and preferences live on claude.ai, so In the Loop can’t see them. Ask
          Claude there for a profile of you and paste it back. About a minute; optional.
        </p>
      </div>
      <ol className="pw-steps">
        <li className={opened ? 'done' : ''}>
          <span className="pw-step-n" aria-hidden="true">
            {opened ? <CheckIcon size={14} /> : 1}
          </span>
          <div className="pw-step-body">
            <strong>Open Claude with the question filled in</strong>
            <span className="pw-step-hint">
              It opens in your browser with the question ready. Send it if Claude hasn’t started.
            </span>
            <div className="pw-step-actions">
              <a
                className="pw-open"
                href={CLAUDE_AI_URL}
                target="_blank"
                rel="noreferrer"
                onClick={() => {
                  setOpened(true);
                  void copyQuestion();
                }}
              >
                Open claude.ai <span aria-hidden="true">↗</span>
              </a>
              <details className="pw-question">
                <summary>See the question</summary>
                <pre className="pw-question-text">{CLAUDE_AI_QUESTION}</pre>
                <button type="button" className="quiet small" onClick={() => void copyQuestion()}>
                  {copied ? 'Copied' : 'Copy the question'}
                </button>
                <span className="pw-step-hint">
                  If the box on claude.ai is empty, paste it there with ⌘V.
                </span>
              </details>
            </div>
          </div>
        </li>
        <li>
          <span className="pw-step-n" aria-hidden="true">
            2
          </span>
          <div className="pw-step-body">
            <strong>Copy Claude’s answer</strong>
            <span className="pw-step-hint">
              It comes in one box. Click Copy at the box’s top right.
            </span>
          </div>
        </li>
        <li className={words ? 'done' : ''}>
          <span className="pw-step-n" aria-hidden="true">
            {words ? <CheckIcon size={14} /> : 3}
          </span>
          <div className="pw-step-body">
            <strong>Paste it here</strong>
            <div className="pw-step-actions">
              <button type="button" className="join small" onClick={() => void pasteAnswer()}>
                Paste Claude’s answer
              </button>
              {words > 0 && (
                <span className="pw-got" aria-live="polite">
                  Got it: {words} words
                </span>
              )}
              {pasteHint && !words && (
                <span className="pw-step-hint" aria-live="polite">
                  Nothing to paste yet. Copy Claude’s answer, then press ⌘V in the box.
                </span>
              )}
            </div>
            <textarea
              ref={box}
              id="pw-pasted"
              aria-label="Claude’s answer from claude.ai"
              className="pw-paste"
              rows={words ? 6 : 3}
              value={pasted}
              onChange={(e) => onPasted(e.target.value)}
              placeholder="Or press ⌘V here"
            />
            {words > 600 && (
              <span className="pw-step-hint" aria-live="polite">
                That’s long. Only the first part will be used; you could ask Claude for a shorter
                profile.
              </span>
            )}
            {words > 0 && (
              <label className="pw-keep">
                <input type="checkbox" checked={keep} onChange={(e) => onKeep(e.target.checked)} />
                <span>
                  Also keep it in About me, so every loop knows how you like to work.
                  <span className="pw-step-hint"> Edit it any time in Settings › About me.</span>
                </span>
              </label>
            )}
          </div>
        </li>
      </ol>
    </section>
  );
}

/** What was read, by path, with anything hidden or skipped. Never what the files said. */
function ReadLog({ entries, hidden }: { entries: PastReadEntry[]; hidden: number }) {
  if (!entries.length) return null;
  const files = entries.filter((e) => !e.skipped).length;
  return (
    <details className="pw-log">
      <summary>
        <ChevronIcon dir="right" size={12} /> What I read: {files} file{files === 1 ? '' : 's'}
        {hidden > 0 && `, ${hidden} secret${hidden === 1 ? '' : 's'} hidden`}
      </summary>
      <ReadLogList entries={entries} />
      <p className="pw-charter-note">
        Kept in a log on this Mac; see it any time in Settings › Past work.
      </p>
    </details>
  );
}

export function ReadLogList({ entries }: { entries: PastReadEntry[] }) {
  return (
    <ul className="pw-log-list">
      {entries.map((e, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: one run can read the same file twice
        <li key={`${e.at}-${e.path}-${i}`}>
          <span className="pw-log-what">
            {e.folder ? `${e.what}, ${e.folder}` : e.what}
            {e.skipped
              ? ` · not read: ${e.skipped}`
              : e.hidden
                ? ` · ${e.hidden} secret${e.hidden === 1 ? '' : 's'} hidden`
                : ''}
          </span>
          <span className="pw-log-path" title={e.path}>
            {e.path}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Whether the claude.ai profile made it into About me, said plainly. */
function KeptNote({ kept }: { kept: NonNullable<PastIdeas['aboutMe']> }) {
  const say = {
    kept: 'Your claude.ai profile is in About me.',
    shortened: 'Your claude.ai profile is in About me, shortened to fit.',
    'no-room': 'About me is full, so your claude.ai profile wasn’t kept there.',
  }[kept];
  return <>{say} </>;
}

export function Usage({ usage }: { usage: PastUsage }) {
  if (usage.billed === 'plan') return <>This used a little of your Claude plan.</>;
  return (
    <>
      This cost about {usage.costUsd < 0.01 ? 'a cent' : `$${usage.costUsd.toFixed(2)}`} of Claude.
    </>
  );
}

/**
 * The first run's last step when loops were added from past work: the loop closes, on the field,
 * and the new loops are named under it.
 */
export function PastWorkDone({
  top,
  added,
  onDone,
}: {
  top?: React.ReactNode;
  added: ProjectSummary[];
  onDone: () => void;
}) {
  return (
    <main className="pw pw-at-done">
      <header className="pw-head" data-drag-region>
        {top}
      </header>
      <div className="pw-working-body pw-done-body">
        <OpenO className="pw-done-mark" size={120} state="close" />
        <h1 className="pw-title">
          {added.length === 1 ? 'Your first loop is ready' : `${added.length} loops are ready`}
        </h1>
        <p className="pw-sub">
          Each starts with a first meeting, where you and Claude check what it drafted.
        </p>
        <ul className="pw-done-loops">
          {added.map((p, i) => (
            <li key={p.name} style={{ '--i': i } as React.CSSProperties}>
              <OpenO size={20} state="closed" />
              {p.title}
            </li>
          ))}
        </ul>
        <button type="button" className="pw-done-go" onClick={onDone}>
          See your loops
        </button>
      </div>
    </main>
  );
}

/** The ask screen's picture: three folders, fanned, inside the Open O. */
function FoldersArt() {
  return (
    <div className="pw-art" aria-hidden="true">
      <OpenO className="pw-art-o" size={232} state="rest" />
      <svg className="pw-art-folders" viewBox="0 0 220 180" aria-hidden="true">
        <g transform="rotate(-9 110 100)">
          <path
            className="pw-art-folder back"
            d="M46 62h38l10 10h70a8 8 0 0 1 8 8v62a8 8 0 0 1-8 8H46a8 8 0 0 1-8-8V70a8 8 0 0 1 8-8z"
          />
        </g>
        <g transform="rotate(6 110 100)">
          <path
            className="pw-art-folder mid"
            d="M50 58h38l10 10h66a8 8 0 0 1 8 8v64a8 8 0 0 1-8 8H50a8 8 0 0 1-8-8V66a8 8 0 0 1 8-8z"
          />
        </g>
        <path
          className="pw-art-folder front"
          d="M52 70h36l10 10h64a8 8 0 0 1 8 8v58a8 8 0 0 1-8 8H52a8 8 0 0 1-8-8V78a8 8 0 0 1 8-8z"
        />
        <path className="pw-art-line" d="M62 104h66M62 118h84M62 132h48" />
      </svg>
    </div>
  );
}

const TILE_TONE: Record<string, 'mist' | 'kraft' | 'amber'> = {
  website: 'mist',
  brand: 'kraft',
  event: 'amber',
  business: 'mist',
  'financial-model': 'kraft',
  coaching: 'mist',
  board: 'mist',
  hobby: 'kraft',
};

/** "3 days ago", "today", "in March". */
export function ago(ms: number, now = Date.now()): string {
  const days = Math.floor((now - ms) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

/** "a, b and c". */
function listWords(xs: string[]): string {
  return xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
}
