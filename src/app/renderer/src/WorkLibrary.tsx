import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { InLoopApi, LibraryItem, ProjectSummary, WorkItem } from '../../shared/ipc';
import { formatWhen } from '../../shared/when';
import { OpenO } from './brand';
import { heroFor } from './home-logic';
import { ChevronIcon, CloseIcon, SearchIcon } from './icons';
import { Skeleton } from './Loading';
import { LoopTile } from './LoopPicture';
import { Sheet } from './Sheet';
import { ClaudeTip, useHesitation, useTip } from './Tips';
import { emptyWords, filterWork, KIND_NAME, mergeHits, workMeta } from './work-logic';

/**
 * Getting back to the work Claude made (ADR-084): the Work view's empty state, its search, the
 * library across every loop (a sheet over Home), and presenting a piece full screen.
 */

const api = (): InLoopApi => window.inloop;

/** A piece's key across loops. */
const key = (i: { path: string; project?: string }) => `${i.project}/${i.path}`;

/** The kinds, in the order the library's filter lists them. */
const FILTERS: { kind: WorkItem['kind']; label: string }[] = [
  { kind: 'slides', label: 'Decks' },
  { kind: 'page', label: 'Pages' },
  { kind: 'doc', label: 'Documents' },
  { kind: 'sheet', label: 'Sheets' },
  { kind: 'image', label: 'Images' },
  { kind: 'pdf', label: 'PDFs' },
];

// ── Nothing made yet ─────────────────────────────────────────────────────────────────────────

/** The kinds of work that can show up, drawn small, as a promise of what's coming. */
function KindRow() {
  return (
    <ul className="we-kinds" aria-label="What can show up here">
      {(['page', 'slides', 'doc', 'sheet', 'image'] as const).map((k) => (
        <li key={k}>
          <span className={`shelf-kind k-${k}`} aria-hidden="true" />
          {k === 'slides' ? 'Decks' : k === 'doc' ? 'Documents' : `${KIND_NAME[k]}s`}
        </li>
      ))}
    </ul>
  );
}

/**
 * The Work view before Claude has made anything: the loop's picture, name and goal on the field,
 * what will appear and when, the next meeting, and the one thing to do now (as Home offers it).
 */
export function WorkEmpty({ project, onJoin }: { project: ProjectSummary; onJoin?: () => void }) {
  const { line, when } = emptyWords(project);
  const hero = heroFor(project);
  const busy = project.status === 'building' || project.status === 'planning';
  return (
    <section className="work-empty" aria-labelledby="work-empty-title">
      <OpenO size={560} state={busy ? 'working' : 'rest'} className="oo-field we-field" />
      <div className="we-body">
        <LoopTile project={project} size={76} className="we-pic" />
        <p className="we-eyebrow">
          {busy ? <OpenO size={13} state="working" tone="mono" /> : <i aria-hidden="true" />}
          {busy ? 'Claude is making the first things' : 'Nothing made yet'}
        </p>
        <h2 id="work-empty-title">{project.title}</h2>
        {project.goal && <p className="we-goal">{project.goal}</p>}
        <p className="we-line">{line}</p>
        <KindRow />
        <div className="we-actions">
          {onJoin && (
            <button type="button" className={hero.join ? 'join' : 'quiet'} onClick={onJoin}>
              {hero.join ?? 'Join anyway'}
            </button>
          )}
          <span className="we-when">
            {when
              ? `Next meeting ${formatWhen(when, { midSentence: true })}`
              : 'No meeting booked yet'}
          </span>
        </div>
      </div>
    </section>
  );
}

/** The shelf's empty state in the sidebar, in the same voice. */
export function ShelfEmpty() {
  return (
    <div className="shelf-empty-card">
      <OpenO size={22} />
      <p className="sec-title">Nothing made yet</p>
      <p>Pages, decks, documents and sheets Claude makes land here.</p>
    </div>
  );
}

// ── Search ───────────────────────────────────────────────────────────────────────────────────

/**
 * What the service finds for these words, inside the work too (debounced, latest answer only).
 * Undefined until it answers, or when this shell can't search.
 */
export function useWorkSearch(query: string, project?: string): LibraryItem[] | undefined {
  const [found, setFound] = useState<{ q: string; items: LibraryItem[] } | undefined>();
  const q = query.trim();
  useEffect(() => {
    const search = api().workLibrary;
    if (!q || !search) return;
    let live = true;
    const t = setTimeout(() => {
      void search({ query: q, limit: 80, ...(project && { project }) })
        .then((r) => {
          if (live) setFound({ q, items: r.items });
        })
        .catch(() => {});
    }, 180);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, project]);
  return found && found.q === q ? found.items : undefined;
}

export function SearchField({
  value,
  onChange,
  placeholder,
  autoFocus,
  className,
  anchor,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  autoFocus?: boolean;
  className?: string;
  /** What a tip about searching points at (ADR-092). */
  anchor?: string;
}) {
  return (
    <label
      className={`work-search${className ? ` ${className}` : ''}`}
      {...(anchor && { 'data-tip-anchor': anchor })}
    >
      <SearchIcon size={14} />
      <input
        type="search"
        value={value}
        // biome-ignore lint/a11y/noAutofocus: the library sheet opens to search
        autoFocus={autoFocus}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.stopPropagation();
            onChange('');
          }
        }}
      />
      {value && (
        <button
          type="button"
          className="icon-only ws-clear"
          aria-label="Clear the search"
          onClick={() => onChange('')}
        >
          <CloseIcon size={12} />
        </button>
      )}
    </label>
  );
}

/** One piece in a list: its kind, title, what and when, New, and the words a search found. */
export function WorkRow({
  item,
  isNew,
  on,
  loop,
  onOpen,
  onPresent,
}: {
  item: WorkItem & { snippet?: string };
  isNew: boolean;
  on?: boolean;
  /** Across loops: the loop it's in. */
  loop?: Pick<ProjectSummary, 'name' | 'title' | 'visual'>;
  onOpen: () => void;
  onPresent?: () => void;
}) {
  return (
    <li className="work-row">
      <button
        type="button"
        className={`shelf-item${on ? ' on' : ''}`}
        aria-current={on ? 'page' : undefined}
        onClick={onOpen}
      >
        <span className={`shelf-kind k-${item.kind}`} aria-hidden="true" />
        <span className="shelf-title">
          {item.title}
          {isNew && <span className="new-pill">New</span>}
        </span>
        <span className="shelf-meta">
          {loop && (
            <>
              <span className="wr-loop">
                <LoopTile project={loop} size={14} />
                {loop.title}
              </span>
              {' · '}
            </>
          )}
          {workMeta(item)}
        </span>
        {item.snippet && <span className="wr-snippet">{item.snippet}</span>}
      </button>
      {onPresent && (
        <button
          type="button"
          className="quiet small wr-present"
          data-tip-anchor="work-present"
          aria-label={`Present ${item.title}`}
          onClick={onPresent}
        >
          Present
        </button>
      )}
    </li>
  );
}

// ── The library, across loops ────────────────────────────────────────────────────────────────

/**
 * Everything Claude made, in every loop, as a sheet over Home: search by title, kind, loop and
 * the words inside, filter by kind, what's new since each loop's last meeting first. A piece
 * opens in its loop's Work view; a deck can go straight to presenting.
 */
export function LibrarySheet({
  projects,
  onOpen,
  onClose,
}: {
  projects: ProjectSummary[];
  onOpen: (project: ProjectSummary, path: string, present?: boolean) => void;
  onClose: () => void;
}) {
  const [all, setAll] = useState<LibraryItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<WorkItem['kind'] | null>(null);
  const load = useCallback(() => {
    setFailed(false);
    const lib = api().workLibrary;
    if (!lib) return setAll([]);
    void lib({ limit: 500 })
      .then((r) => setAll(r.items))
      .catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);
  const byName = useMemo(() => new Map(projects.map((p) => [p.name, p])), [projects]);
  const found = useWorkSearch(query);
  const shown = useMemo(() => {
    if (!all) return [];
    const local = filterWork(all, query, (i) => i.projectTitle);
    return mergeHits(local, found, key).filter(
      (i): i is LibraryItem => 'project' in i && (!kind || i.kind === kind),
    );
  }, [all, query, found, kind]);
  const kinds = FILTERS.filter((f) => all?.some((i) => i.kind === f.kind));
  // The library's one tip (ADR-092): ⌘F after opening it the long way, searching inside the work
  // after a pause with nothing typed, and Present the first time a deck is listed.
  const tip = useTip('work', {
    hasWork: Boolean(all?.length),
    hasDeck: shown.some((i) => i.kind === 'slides'),
  });
  useHesitation('work-search', Boolean(all?.length) && !query, 7000);
  const searching = Boolean(query.trim());
  const fresh = searching ? [] : shown.filter((i) => i.isNew);
  const rest = searching ? shown : shown.filter((i) => !i.isNew);
  const open = (i: LibraryItem, present?: boolean) => {
    const p = byName.get(i.project);
    if (p) onOpen(p, i.path, present);
  };
  const rows = (list: LibraryItem[]) => (
    <ul className="lib-list">
      {list.map((i) => (
        <WorkRow
          key={key(i)}
          item={i}
          isNew={i.isNew}
          loop={byName.get(i.project) ?? { name: i.project, title: i.projectTitle }}
          onOpen={() => open(i)}
          {...(i.kind === 'slides' && { onPresent: () => open(i, true) })}
        />
      ))}
    </ul>
  );

  return (
    <Sheet
      title="Everything Claude made"
      className="loop-sheet library-sheet"
      eyebrow={
        <>
          <OpenO size={16} tone="mono" /> Your work
        </>
      }
      onClose={onClose}
    >
      <div className="lib-tools">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder="Search decks, pages, logos, words inside…"
          anchor="work-search"
          autoFocus
        />
        {kinds.length > 1 && (
          <fieldset className="lib-kinds" aria-label="Kind of work">
            <button type="button" aria-pressed={!kind} onClick={() => setKind(null)}>
              All
            </button>
            {kinds.map((f) => (
              <button
                key={f.kind}
                type="button"
                aria-pressed={kind === f.kind}
                onClick={() => setKind(kind === f.kind ? null : f.kind)}
              >
                {f.label}
              </button>
            ))}
          </fieldset>
        )}
      </div>
      <div className="lib-results" aria-live="polite">
        {failed ? (
          <p className="lib-none">
            Your work didn’t load.{' '}
            <button type="button" className="link" onClick={load}>
              Try again
            </button>
          </p>
        ) : !all ? (
          <Skeleton rows={5} className="shelf-skel" label="Loading your work" />
        ) : !all.length ? (
          <div className="lib-empty">
            <OpenO size={40} />
            <p className="sec-title">Nothing made yet</p>
            <p>
              Claude makes things between meetings. What it builds in each loop, the decks, pages,
              logos and documents, shows up here to open, present and search.
            </p>
          </div>
        ) : !shown.length ? (
          <p className="lib-none">
            Nothing matches “{query.trim()}”
            {kind ? ` in ${FILTERS.find((f) => f.kind === kind)?.label.toLowerCase()}` : ''}.
          </p>
        ) : (
          <>
            {fresh.length > 0 && (
              <section>
                <h3 className="lib-h">New since your last meeting</h3>
                {rows(fresh)}
              </section>
            )}
            {rest.length > 0 && (
              <section>
                {!searching && fresh.length > 0 && <h3 className="lib-h">Earlier</h3>}
                {rows(rest)}
              </section>
            )}
          </>
        )}
      </div>
      {tip && (
        <ClaudeTip
          tip={tip}
          prefer={tip.def.anchor === 'work-present' ? ['left', 'above'] : ['below']}
        />
      )}
    </Sheet>
  );
}

// ── Presenting ───────────────────────────────────────────────────────────────────────────────

/**
 * A piece of work on the whole window, full screen where the shell can (ADR-084): a deck with
 * slide controls and the arrow keys, anything else to read or show. The controls fade while the
 * pointer is still; Esc or Done comes back.
 */
export function Presenting({
  src,
  title,
  isDeck,
  onExit,
}: {
  src: string;
  title: string;
  isDeck: boolean;
  onExit: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [slide, setSlide] = useState<{ n: number; total: number } | null>(null);
  const [still, setStill] = useState(false);
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { type?: unknown; n?: unknown; total?: unknown } | null;
      if (e.source !== frame.current?.contentWindow || d?.type !== 'inloop:slide-at') return;
      if (typeof d.n === 'number' && typeof d.total === 'number' && d.total < 500)
        setSlide({ n: d.n, total: d.total });
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);
  const go = useCallback(
    (to: 'next' | 'prev') =>
      frame.current?.contentWindow?.postMessage({ type: 'inloop:slide', go: to }, '*'),
    [],
  );
  // Full screen while presenting, back after: the shell's window, or the page's own in a browser.
  useEffect(() => {
    const shell = api().app?.fullScreen;
    if (shell) void shell(true).catch(() => {});
    else void box.current?.requestFullscreen?.().catch(() => {});
    box.current?.focus();
    return () => {
      if (shell) void shell(false).catch(() => {});
      else if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onExit();
      } else if (isDeck && ['ArrowRight', 'PageDown', ' '].includes(e.key)) {
        e.preventDefault();
        go('next');
      } else if (isDeck && ['ArrowLeft', 'PageUp'].includes(e.key)) {
        e.preventDefault();
        go('prev');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isDeck, go, onExit]);
  // The controls fade after a few still seconds, like a call's bar.
  useEffect(() => {
    if (still) return;
    const t = setTimeout(() => setStill(true), 2600);
    return () => clearTimeout(t);
  }, [still]);

  return (
    <div
      ref={box}
      className={`presenting${still ? ' still' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={`Presenting ${title}`}
      tabIndex={-1}
      onMouseMove={() => setStill(false)}
      onKeyDown={() => setStill(false)}
    >
      <iframe
        ref={frame}
        title={title}
        src={src}
        sandbox="allow-scripts allow-same-origin allow-forms"
        onLoad={() => {
          // The deck's own arrows and number give way to the bar below.
          frame.current?.contentWindow?.postMessage({ type: 'inloop:embedded' }, '*');
          box.current?.focus();
        }}
      />
      <div className="present-bar">
        <span className="pb-title">{title}</span>
        {isDeck && (
          <fieldset className="pb-slides" aria-label="Slides">
            <button
              type="button"
              className="icon-only"
              aria-label="Previous slide"
              onClick={() => go('prev')}
            >
              <ChevronIcon dir="left" />
            </button>
            <span>{slide ? `${slide.n} / ${slide.total}` : '…'}</span>
            <button
              type="button"
              className="icon-only"
              aria-label="Next slide"
              onClick={() => go('next')}
            >
              <ChevronIcon dir="right" />
            </button>
          </fieldset>
        )}
        <button type="button" className="pb-done" onClick={onExit}>
          Done <kbd>esc</kbd>
        </button>
      </div>
    </div>
  );
}
