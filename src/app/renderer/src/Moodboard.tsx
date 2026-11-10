import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type {
  InLoopApi,
  MoodAdd,
  MoodboardHome,
  MoodboardKey,
  MoodboardView,
  MoodFiled,
  MoodPin,
  MoodPinKind,
} from '../../shared/ipc';
import { linkHost, linkRatio, linkShape, tileLetter, tileTint } from '../../shared/link-card';
import {
  applyFilter,
  FIND_FROM,
  filterOf,
  filterStorageKey,
  MOOD_FILTERS,
  type MoodFilter,
  visibleFilters,
} from '../../shared/mood-filter';
import { formatWhen } from '../../shared/when';
import { ErrorNote, messageOf } from './ErrorNote';
import { ChevronIcon, CloseIcon, PlusIcon, ReloadIcon, SearchIcon } from './icons';
import { Skeleton, Spinner } from './Loading';
import { MenuButton } from './MenuButton';
import { OuterOffer } from './OuterLoop';
import { Sheet, SheetActions } from './Sheet';
import { ClaudeTip, fireTip, SaveFromPhone, showPhoneTip, useTip } from './Tips';

/**
 * Moodboards (ADR-056): what the person likes, pinned up for Claude to work from. One per loop
 * and sub-loop, and "Everything you like" for the whole account; a sub-loop's Claude sees the
 * boards above it too. It's Home's, like the work shelf: a sidebar of boards (and the Inbox,
 * once there's something in it) beside one board, open.
 *
 * The board takes its cues from a cork board on a wall and from Pinterest: pins in a masonry of
 * columns, each a little crooked until you reach for it. Claude's reading of the board ("What
 * this moodboard says") is pinned on top. Anything can be dropped or pasted onto it.
 */

const api = (): InLoopApi => window.inloop;

/** A view of moodboards: one board, or the Inbox. */
export type MoodTarget = { board: MoodboardKey } | { inbox: true };

const keyId = (k: MoodboardKey) => k ?? '';

export function MoodboardScreen({ start, onBack }: { start: MoodTarget; onBack: () => void }) {
  const [target, setTarget] = useState<MoodTarget>(start);
  const [home, setHome] = useState<MoodboardHome | null>(null);
  const [error, setError] = useState('');

  const loadHome = useCallback(() => {
    void api()
      .moodboards?.()
      .then(setHome, (e) => setError(messageOf(e)));
  }, []);
  useEffect(() => {
    loadHome();
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = api().onEvent((e) => {
      if (e.type !== 'moodboard-changed' && e.type !== 'projects-changed') return;
      clearTimeout(t);
      t = setTimeout(loadHome, 120);
    });
    return () => {
      clearTimeout(t);
      off();
    };
  }, [loadHome]);

  const inboxCount = home ? home.inbox.waiting.length + home.inbox.filed.length : 0;
  const onInbox = 'inbox' in target;

  return (
    <div className="mood-screen">
      <aside className="work-side mood-side" aria-label="Moodboards">
        <button type="button" className="link back-link" onClick={onBack} data-drag-region>
          <ChevronIcon dir="left" size={14} />
          Home
        </button>
        <h1 data-drag-region>Moodboards</h1>
        <p className="work-sub">
          What you like, pinned up for Claude. It looks at these before it makes anything.
        </p>
        {!home && <Skeleton lines={4} label="Loading your moodboards" />}
        {home && (
          <nav className="mood-boards">
            {/* Only once something has come in: nothing sits there empty (ui-principles 6). */}
            {(inboxCount > 0 || onInbox) && (
              <button
                type="button"
                className={`mood-board-row inbox${onInbox ? ' on' : ''}`}
                aria-current={onInbox ? 'page' : undefined}
                onClick={() => setTarget({ inbox: true })}
              >
                <span className="mood-board-name">Inbox</span>
                <span className="mood-board-count">
                  {home.inbox.waiting.length
                    ? `${home.inbox.waiting.length} to sort`
                    : `${home.inbox.filed.length} sorted`}
                </span>
              </button>
            )}
            <ul>
              {home.boards.map((b) => {
                const on = !onInbox && keyId(target.board) === keyId(b.key);
                return (
                  <li key={keyId(b.key)} className={b.level}>
                    <button
                      type="button"
                      className={`mood-board-row${on ? ' on' : ''}`}
                      aria-current={on ? 'page' : undefined}
                      onClick={() => setTarget({ board: b.key })}
                    >
                      <span className="mood-board-name">{b.title}</span>
                      <span className="mood-board-count">{b.count || ''}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>
        )}
        <ErrorNote error={error} />
      </aside>
      <main className="mood-main">
        {'inbox' in target ? (
          <Inbox home={home} onOpen={(board) => setTarget({ board })} />
        ) : (
          <Board
            key={keyId(target.board)}
            boardKey={target.board}
            boards={home?.boards ?? []}
            onOpen={(board) => setTarget({ board })}
          />
        )}
      </main>
    </div>
  );
}

// ── One board ────────────────────────────────────────────────────────────────────────────────

type Composer = 'note' | 'color' | 'link' | null;

function Board({
  boardKey,
  boards,
  onOpen,
}: {
  boardKey: MoodboardKey;
  boards: MoodboardHome['boards'];
  onOpen: (k: MoodboardKey) => void;
}) {
  const [view, setView] = useState<MoodboardView | null>(null);
  const [error, setError] = useState('');
  const [composer, setComposer] = useState<Composer>(null);
  const [open, setOpen] = useState<MoodPin | null>(null);
  const [dropping, setDropping] = useState(false);
  const [busy, setBusy] = useState('');
  const [said, setSaid] = useState('');
  const [filter, setFilterState] = useState<MoodFilter>(() => rememberedFilter(boardKey));
  const [find, setFind] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const depth = useRef(0);
  const setFilter = useCallback(
    (f: MoodFilter) => {
      setFilterState(f);
      try {
        localStorage.setItem(filterStorageKey(boardKey), f);
      } catch {
        // Private storage off: the chip just isn't remembered.
      }
    },
    [boardKey],
  );

  const load = useCallback(() => {
    void api()
      .moodboard?.(boardKey)
      .then(
        (v) => {
          setView(v);
          setError('');
        },
        (e) => setError(messageOf(e)),
      );
  }, [boardKey]);
  useEffect(() => {
    load();
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = api().onEvent((e) => {
      if (e.type !== 'moodboard-changed') return;
      clearTimeout(t);
      t = setTimeout(load, 120);
    });
    return () => {
      clearTimeout(t);
      off();
    };
  }, [load]);

  const title = view?.title ?? boards.find((b) => keyId(b.key) === keyId(boardKey))?.title ?? '';

  /** Pins things, one after another, and says so once. */
  const pin = useCallback(
    async ({ adds, errors }: Converted): Promise<boolean> => {
      setError(errors.join(' '));
      if (!adds.length) return false;
      setBusy(adds.length === 1 ? 'Pinning it…' : `Pinning ${adds.length}…`);
      let done = 0;
      const pinned: MoodPin[] = [];
      try {
        for (const a of adds) {
          const p = await api().moodboardAdd?.(boardKey, a);
          if (p) pinned.push(p);
          done++;
        }
        setSaid(done === 1 ? `Pinned to ${title}.` : `Pinned ${done} to ${title}.`);
        // Something new is always in sight: a chip or a search that would hide it lets go.
        if (pinned.some((p) => (filter !== 'all' && filterOf(p) !== filter) || find)) {
          setFilter('all');
          setFind('');
        }
        load();
        return true;
      } catch (e) {
        setError([...errors, messageOf(e)].join(' '));
        if (done) load();
        return false;
      } finally {
        setBusy('');
      }
    },
    [boardKey, title, load, filter, find, setFilter],
  );

  // Paste anywhere on the board (not into a field): a picture, a link or words.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, [contenteditable], [role="dialog"]')) return;
      const dt = e.clipboardData;
      if (!dt) return;
      e.preventDefault();
      void fromTransfer(dt).then(pin);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [pin]);

  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(''), 4000);
    return () => clearTimeout(t);
  }, [said]);

  const inherits = view?.inherits ?? [];
  const fromAbove = view?.fromAbove ?? [];
  const empty = view && !view.pins.length && !fromAbove.length && !view.words.length;
  // The chips count and filter the loop's pins a sub-loop shows, too.
  const all = view ? [...view.pins, ...fromAbove] : [];
  const chips = visibleFilters(all);
  // A remembered chip this board no longer has (its last article taken down) is All.
  const active: MoodFilter = chips.some((c) => c.id === filter) ? filter : 'all';
  const showFind = all.length >= FIND_FROM;
  const finding = showFind ? find.trim() : '';
  const shown = applyFilter(all, active, finding);
  const narrowed = active !== 'all' || Boolean(finding);
  // A board filled only from the Mac gets one tip about saving from the iPhone (ADR-066).
  const pins = view?.pins ?? [];
  const macOnly =
    pins.filter((p) => p.addedBy === 'you').length >= 3 && !pins.some((p) => p.addedBy === 'phone');
  const tip = useTip('moodboard', { boardFromMacOnly: macOnly, boardHasPins: pins.length > 0 });

  return (
    <section
      className={`mood-board${dropping ? ' dropping' : ''}`}
      aria-labelledby="mood-title"
      onDragEnter={(e) => {
        if (!hasDroppable(e.dataTransfer)) return;
        e.preventDefault();
        depth.current++;
        setDropping(true);
      }}
      onDragOver={(e) => {
        if (!hasDroppable(e.dataTransfer)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1);
        if (!depth.current) setDropping(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        depth.current = 0;
        setDropping(false);
        void fromTransfer(e.dataTransfer).then(pin);
      }}
    >
      <header className="mood-head" data-drag-region>
        <div>
          <h2 id="mood-title">{title}</h2>
          <p className="mood-scope">
            {boardKey === null ? (
              'Shared by every loop.'
            ) : (
              <>
                Claude also sees{' '}
                {inherits.map((b, i) => (
                  <span key={keyId(b.key)}>
                    {i > 0 && (i === inherits.length - 1 ? ' and ' : ', ')}
                    <button type="button" className="link" onClick={() => onOpen(b.key)}>
                      {b.title}
                    </button>
                  </span>
                ))}
                .
              </>
            )}
          </p>
        </div>
        <div
          className="mood-add"
          role="toolbar"
          aria-label="Add to this moodboard"
          data-tip-anchor="mood-add"
        >
          <button type="button" className="quiet small" onClick={() => file.current?.click()}>
            <PlusIcon size={12} />
            Picture or file
          </button>
          <button
            type="button"
            className={`quiet small${composer === 'link' ? ' on' : ''}`}
            aria-expanded={composer === 'link'}
            onClick={() => setComposer(composer === 'link' ? null : 'link')}
          >
            Link
          </button>
          <button
            type="button"
            className={`quiet small${composer === 'note' ? ' on' : ''}`}
            aria-expanded={composer === 'note'}
            onClick={() => setComposer(composer === 'note' ? null : 'note')}
          >
            Note
          </button>
          <button
            type="button"
            className={`quiet small${composer === 'color' ? ' on' : ''}`}
            aria-expanded={composer === 'color'}
            onClick={() => setComposer(composer === 'color' ? null : 'color')}
          >
            Color
          </button>
          <input
            ref={file}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = '';
              // The long way round: dragging them onto the board does the same (ADR-092).
              if (files.length) fireTip('mood-drop');
              void fromFiles(files).then(pin);
            }}
          />
        </div>
      </header>

      {composer && (
        <ComposerForm
          // A fresh form per kind: a note's words never land in the color picker.
          key={composer}
          kind={composer}
          onCancel={() => setComposer(null)}
          onPin={async (a) => {
            // Closed only once it's pinned; a refusal keeps what they wrote.
            if (await pin({ adds: [a], errors: [] })) setComposer(null);
          }}
        />
      )}

      <p className="mood-status" role="status">
        {busy || said}
      </p>
      <ErrorNote error={error} />

      {!view && !error && <Skeleton lines={3} label="Loading the moodboard" />}

      {view && <Reading view={view} onRead={setView} />}

      {tip && (tip.def.id === 'mood-drop' || !empty) && (
        <ClaudeTip
          tip={tip}
          prefer={['below', 'left']}
          {...(tip.def.family === 'phone' && { onShowMe: () => showPhoneTip(tip) })}
        />
      )}

      {empty && (
        <div className="mood-empty">
          <p className="mood-empty-title">Pin what you like here.</p>
          <p>
            Drop pictures, screenshots, PDFs or links from Safari onto this board, paste them, or
            use the buttons above. Say why you like each one: Claude reads it, and the more you pin,
            the closer its first try lands.
          </p>
          <SaveFromPhone>
            {boardKey !== null &&
              'On your iPhone, share anything to In the Loop and it lands here or in your Inbox.'}
          </SaveFromPhone>
          {/* ADR-069: one quiet offer, gone once used or dismissed. */}
          {boardKey === null ? (
            <OuterOffer which="interview" link="Let Claude interview you, about 5 minutes">
              Rather talk it through?
            </OuterOffer>
          ) : (
            <OuterOffer which="dump" link="Brain dump">
              Or just say what you picture, in your own words, and Claude pins it.
            </OuterOffer>
          )}
        </div>
      )}

      {view && !empty && (chips.length > 0 || showFind) && (
        <Filters
          chips={chips}
          active={active}
          onPick={setFilter}
          find={showFind ? find : undefined}
          onFind={setFind}
        />
      )}

      {view && !empty && narrowed && !shown.length && (
        <div className="mood-none">
          <p>
            {finding
              ? `Nothing ${active === 'all' ? 'on this moodboard' : `in ${chipLabel(active)}`} matches “${finding}”.`
              : 'Nothing here now.'}
          </p>
          <button
            type="button"
            className="quiet small"
            onClick={() => {
              setFind('');
              setFilter('all');
            }}
          >
            Show everything
          </button>
        </div>
      )}

      {view && !empty && shown.length + (narrowed ? 0 : view.words.length) > 0 && (
        <ul className="mood-wall">
          {/* Claude's words are the board's, not a kind of pin: under All only. */}
          {(narrowed ? [] : view.words).map((w) => (
            <li key={w.label} className="pin words" style={tilt(w.label)}>
              <p className="pin-words-label">{w.label}</p>
              <ul>
                {w.lines.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
              <p className="pin-words-where">
                {boardKey === null
                  ? 'From About me in Settings.'
                  : 'From your meetings. Claude keeps these.'}
              </p>
            </li>
          ))}
          {shown.map((p) => (
            <li
              key={`${p.inheritedFrom?.key ?? ''}/${p.id}`}
              className={`pin k-${p.kind}${p.inheritedFrom ? ' inherited' : ''}`}
              style={tilt(p.id)}
            >
              <button
                type="button"
                className="pin-open"
                onClick={() => setOpen(p)}
                aria-label={`Open ${pinLabel(p)}${p.inheritedFrom ? `, from ${p.inheritedFrom.title}` : ''}`}
              >
                <PinFace boardKey={p.inheritedFrom?.key ?? boardKey} pin={p} />
              </button>
            </li>
          ))}
        </ul>
      )}

      {dropping && (
        <div className="mood-drop" aria-hidden="true">
          <p>Drop to pin it to {title}</p>
        </div>
      )}

      {open && (
        <PinSheet
          // A loop's pin shown on its sub-loop is changed where it's pinned.
          boardKey={open.inheritedFrom?.key ?? boardKey}
          // The board's latest copy of it, so a link's preview read while it's open shows up.
          pin={latest(view, open)}
          boards={boards}
          onClose={() => setOpen(null)}
          onChanged={(v, words) => {
            if (open.inheritedFrom) load();
            else setView(v);
            setOpen(null);
            if (words) setSaid(words);
          }}
        />
      )}
    </section>
  );
}

/** Claude's reading of the board, pinned on top. */
function Reading({ view, onRead }: { view: MoodboardView; onRead: (v: MoodboardView) => void }) {
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const s = view.summary;
  const count = view.pins.length;
  if (count < 2 && !s) return null;
  const read = async () => {
    setReading(true);
    setError('');
    try {
      const v = await api().moodboardRead?.(view.key);
      if (v) onRead(v);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setReading(false);
    }
  };
  const busy = reading || view.reading;
  return (
    <section className="mood-reading" aria-labelledby="mood-reading-h">
      <i className="pushpin" aria-hidden="true" />
      <div className="mood-reading-head">
        <h3 id="mood-reading-h">What this moodboard says</h3>
        {busy ? (
          <span className="mood-reading-busy">
            <Spinner /> Claude is looking at it…
          </span>
        ) : (
          <button
            type="button"
            className="quiet small"
            onClick={() => void read()}
            data-tip="Claude reads the board again now"
          >
            <ReloadIcon size={12} />
            Read again
          </button>
        )}
      </div>
      {s ? (
        <>
          <p className="mood-says">{s.oneLine}</p>
          <dl className="mood-says-parts">
            {s.style && (
              <>
                <dt>Style</dt>
                <dd>{s.style}</dd>
              </>
            )}
            {s.palette.length > 0 && (
              <>
                <dt>Palette</dt>
                <dd className="mood-palette">
                  {s.palette.map((c) =>
                    /^#[0-9a-f]{6}$/i.test(c) ? (
                      <span key={c} className="swatch" style={{ background: c }} title={c} />
                    ) : (
                      <span key={c} className="swatch-word">
                        {c}
                      </span>
                    ),
                  )}
                </dd>
              </>
            )}
            {s.references && (
              <>
                <dt>References</dt>
                <dd>{s.references}</dd>
              </>
            )}
            {s.avoid && (
              <>
                <dt>Avoid</dt>
                <dd>{s.avoid}</dd>
              </>
            )}
          </dl>
          {s.due && !busy && (
            <p className="mood-reading-note">
              You’ve added to it since. Claude reads it again soon.
            </p>
          )}
        </>
      ) : (
        !busy && <p className="mood-reading-note">Claude reads the board in a moment.</p>
      )}
      <ErrorNote error={error} />
    </section>
  );
}

/** What a pin shows on the board. */
function PinFace({ boardKey, pin: p }: { boardKey: MoodboardKey; pin: MoodPin }) {
  return (
    <>
      {p.inheritedFrom && <span className="pin-from">from {p.inheritedFrom.title}</span>}
      {p.fromBrain && !p.inheritedFrom && <span className="pin-from brain">from Brain</span>}
      {p.picture && p.kind !== 'link' && <PinPicture boardKey={boardKey} pin={p} />}
      {p.kind === 'color' && p.color && (
        <span className="pin-swatch" style={{ background: p.color }}>
          <span>{p.color}</span>
        </span>
      )}
      {p.kind === 'link' && <LinkFace boardKey={boardKey} pin={p} />}
      {p.kind === 'file' && !p.picture && <span className="pin-file">{p.name ?? 'File'}</span>}
      {(p.kind === 'note' || p.kind === 'quote') && p.text && (
        <span className={p.kind === 'quote' ? 'pin-quote' : 'pin-note'}>{p.text}</span>
      )}
      <span className="pin-words">
        {p.title && p.kind !== 'link' && <span className="pin-caption">{p.title}</span>}
        {p.why && <span className="pin-why">{p.why}</span>}
        {p.filed?.by === 'claude' && p.filed.reason && (
          <span className="pin-filed">Moved here by Claude because {p.filed.reason}.</span>
        )}
        {p.addedBy === 'claude' && !p.filed?.reason && (
          <span className="pin-filed">Pinned by Claude.</span>
        )}
      </span>
    </>
  );
}

/**
 * A link, the way a chat shows one shared (ADR-068): its page's picture big on top, then its
 * title (two lines at most), then where it's from, small. Without a picture, a tinted tile with
 * the site's initial; with only an icon, the icon on that tile.
 */
function LinkFace({ boardKey, pin: p }: { boardKey: MoodboardKey; pin: MoodPin }) {
  const host = hostOf(p.url);
  const shape = linkShape(p);
  const word = p.linkKind && p.linkKind !== 'page' ? LINK_WORDS[p.linkKind] : undefined;
  return (
    <span className={`pin-link shape-${shape}`}>
      {shape === 'wide' || shape === 'own' ? (
        <LinkPicture boardKey={boardKey} pin={p} ratio={linkRatio(p)} />
      ) : (
        <LinkTile boardKey={boardKey} pin={p} host={host} icon={shape === 'icon'} />
      )}
      <span className="pin-link-body">
        <span className="pin-link-title">{p.title || host}</span>
        <span className="pin-host">
          {word && <span className="pin-link-kind">{word}</span>}
          <span className="pin-host-name">{host}</span>
        </span>
      </span>
    </span>
  );
}

function LinkPicture({
  boardKey,
  pin,
  ratio,
}: {
  boardKey: MoodboardKey;
  pin: MoodPin;
  ratio: number;
}) {
  const src = usePicture(boardKey, pin.id);
  return (
    <span className="pin-link-picture" style={{ aspectRatio: String(ratio) }}>
      {src ? (
        <img src={src} alt="" />
      ) : (
        <span className={`pin-link-blank${src === undefined ? ' loading' : ''}`} />
      )}
      {pin.linkKind === 'video' && src && <span className="pin-link-play" aria-hidden="true" />}
    </span>
  );
}

/** The site's tile: one of four quiet tints, with its initial, or its icon when that's all it has. */
function LinkTile({
  boardKey,
  pin,
  host,
  icon,
}: {
  boardKey: MoodboardKey;
  pin: MoodPin;
  host: string;
  icon: boolean;
}) {
  return (
    <span className={`pin-link-tile tint-${tileTint(host)}`} aria-hidden="true">
      {icon ? <TileIcon boardKey={boardKey} pin={pin} host={host} /> : <TileLetter host={host} />}
    </span>
  );
}

function TileIcon({ boardKey, pin, host }: { boardKey: MoodboardKey; pin: MoodPin; host: string }) {
  const src = usePicture(boardKey, pin.id);
  return src ? <img className="pin-link-icon" src={src} alt="" /> : <TileLetter host={host} />;
}

const TileLetter = ({ host }: { host: string }) => (
  <span className="pin-link-letter">{tileLetter(host)}</span>
);

/** Pictures come as data URLs (the window shows no others), asked for once per pin. */
const pictures = new Map<string, Promise<string | null>>();
export function usePicture(
  boardKey: MoodboardKey,
  id: string,
  full = false,
  has = true,
): string | null | undefined {
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    // A pin with no picture yet (a link whose page is being read) isn't asked, so its "none"
    // isn't remembered once the picture arrives.
    if (!has) {
      setSrc(null);
      return;
    }
    const k = `${keyId(boardKey)}/${id}/${full ? 'full' : 'thumb'}`;
    let p = pictures.get(k);
    if (!p) {
      p = api().moodboardImage?.(boardKey, id, full) ?? Promise.resolve(null);
      pictures.set(k, p);
      p.catch(() => pictures.delete(k));
    }
    let alive = true;
    p.then(
      (s) => alive && setSrc(s),
      () => alive && setSrc(null),
    );
    return () => {
      alive = false;
    };
  }, [boardKey, id, full, has]);
  return src;
}

function PinPicture({
  boardKey,
  pin,
  big = false,
}: {
  boardKey: MoodboardKey;
  pin: MoodPin;
  big?: boolean;
}) {
  const src = usePicture(boardKey, pin.id);
  if (src === undefined) return <span className="pin-picture loading" />;
  if (!src)
    return (
      <span className="pin-file">
        {pin.name ?? 'Picture'}
        {big && ' (no preview here; it’s in the moodboard’s folder)'}
      </span>
    );
  return <img className={big ? 'pin-big' : 'pin-picture'} src={src} alt={pin.title ?? ''} />;
}

// ── Adding ───────────────────────────────────────────────────────────────────────────────────

function ComposerForm({
  kind,
  onPin,
  onCancel,
}: {
  kind: 'note' | 'color' | 'link';
  onPin: (a: MoodAdd) => Promise<void>;
  onCancel: () => void;
}) {
  const [main, setMain] = useState(kind === 'color' ? '#2f6f62' : '');
  const [title, setTitle] = useState('');
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const ok = kind === 'color' ? /^#[0-9a-f]{6}$/i.test(main) : main.trim().length > 0;
  const submit = async () => {
    if (!ok || busy) return;
    setBusy(true);
    try {
      await onPin(
        kind === 'note'
          ? { kind: 'note', text: main, ...(why.trim() && { why }) }
          : kind === 'color'
            ? {
                kind: 'color',
                color: main,
                ...(title.trim() && { title }),
                ...(why.trim() && { why }),
              }
            : {
                kind: 'link',
                url: /^https?:\/\//i.test(main.trim()) ? main.trim() : `https://${main.trim()}`,
                ...(title.trim() && { title }),
                ...(why.trim() && { why }),
              },
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="mood-composer"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
      }}
    >
      {kind === 'note' && (
        <label className="mood-field wide">
          <span>Note</span>
          <textarea
            // biome-ignore lint/a11y/noAutofocus: it opens because they asked to write one
            autoFocus
            rows={2}
            value={main}
            maxLength={5000}
            placeholder="Warm, like a bakery at 7am. Never stock photos."
            onChange={(e) => setMain(e.target.value)}
          />
        </label>
      )}
      {kind === 'link' && (
        <>
          <label className="mood-field wide">
            <span>Link</span>
            <input
              // biome-ignore lint/a11y/noAutofocus: it opens because they asked to add one
              autoFocus
              value={main}
              maxLength={2000}
              placeholder="tartinebakery.com"
              onChange={(e) => setMain(e.target.value)}
            />
          </label>
          <label className="mood-field">
            <span>Caption</span>
            <input value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} />
          </label>
        </>
      )}
      {kind === 'color' && (
        <>
          <label className="mood-field color">
            <span>Color</span>
            <input type="color" value={main} onChange={(e) => setMain(e.target.value)} />
          </label>
          <label className="mood-field">
            <span>Name</span>
            <input
              value={title}
              maxLength={300}
              placeholder="Shopfront green"
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
        </>
      )}
      <label className="mood-field">
        <span>Why you like it</span>
        <input
          value={why}
          maxLength={500}
          placeholder="Optional, and it helps Claude most"
          onChange={(e) => setWhy(e.target.value)}
        />
      </label>
      <div className="mood-composer-actions">
        <button type="button" className="quiet small" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="primary small" disabled={!ok || busy} aria-busy={busy}>
          Pin it
        </button>
      </div>
    </form>
  );
}

const MAX_DROP = 25 * 1024 * 1024;

/** A dropped, pasted or picked file, as a pin. */
async function fileAdd(f: File): Promise<MoodAdd> {
  if (f.size > MAX_DROP) throw new Error(`${f.name} is over 25 MB.`);
  const base64 = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error ?? new Error('That file couldn’t be read.'));
    r.readAsDataURL(f);
  });
  const kind: MoodPinKind = f.type.startsWith('image/') ? 'image' : 'file';
  return { kind, base64, name: f.name };
}

function hasDroppable(dt: DataTransfer): boolean {
  return [...dt.types].some((t) => t === 'Files' || t === 'text/uri-list' || t === 'text/plain');
}

/** Pins ready to send, and what couldn't be read (said, not dropped silently). */
type Converted = { adds: MoodAdd[]; errors: string[] };

async function fromFiles(files: File[]): Promise<Converted> {
  const settled = await Promise.allSettled(files.map(fileAdd));
  return {
    adds: settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])),
    errors: settled.flatMap((r) => (r.status === 'rejected' ? [messageOf(r.reason)] : [])),
  };
}

/** What was dropped or pasted, as pins: files first, else a link, else words. */
export async function fromTransfer(dt: DataTransfer): Promise<Converted> {
  const files = [...dt.files];
  if (files.length) return fromFiles(files);
  const uri = dt
    .getData('text/uri-list')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'));
  const text = dt.getData('text/plain').trim();
  const url = uri || (/^https?:\/\/\S+$/i.test(text) ? text : '');
  if (url) return { adds: [{ kind: 'link', url }], errors: [] };
  if (text) return { adds: [{ kind: 'note', text: text.slice(0, 5000) }], errors: [] };
  return { adds: [], errors: [] };
}

// ── One pin, open ────────────────────────────────────────────────────────────────────────────

function PinSheet({
  boardKey,
  pin: p,
  boards,
  onClose,
  onChanged,
}: {
  boardKey: MoodboardKey;
  pin: MoodPin;
  boards: MoodboardHome['boards'];
  onClose: () => void;
  onChanged: (v: MoodboardView, said?: string) => void;
}) {
  const [title, setTitle] = useState(p.title ?? '');
  // A title that arrives while the sheet is open (a link's page was read) fills the field unless
  // the person has typed in it; only what they changed is saved, so it can't be blanked.
  const seenTitle = useRef(p.title ?? '');
  useEffect(() => {
    const t = p.title ?? '';
    setTitle((cur) => (cur === seenTitle.current ? t : cur));
    seenTitle.current = t;
  }, [p.title]);
  const [why, setWhy] = useState(p.why ?? '');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const big = usePicture(boardKey, p.id, true, Boolean(p.picture));
  const run = async (
    change: Parameters<NonNullable<InLoopApi['moodboardChange']>>[1],
    said?: string,
  ) => {
    setBusy(true);
    setError('');
    try {
      const v = await api().moodboardChange?.(boardKey, change);
      if (v) onChanged(v, said);
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  };
  const others = boards.filter((b) => keyId(b.key) !== keyId(boardKey));
  const edits = {
    ...(title !== (p.title ?? '') && { title }),
    ...(why !== (p.why ?? '') && { why }),
  };
  const changed = Object.keys(edits).length > 0;
  return (
    <Sheet title={pinLabel(p)} onClose={onClose} className="pin-sheet">
      {p.picture &&
        (big ? (
          <img className="pin-big" src={big} alt={p.title ?? ''} />
        ) : big === null ? (
          // No full-size copy the window can show (a PDF, a HEIC, over 8 MB): the board's own.
          <PinPicture boardKey={boardKey} pin={p} big />
        ) : (
          <Skeleton lines={4} label="Loading the picture" />
        ))}
      {p.kind === 'color' && p.color && (
        <span className="pin-swatch big" style={{ background: p.color }} />
      )}
      {(p.kind === 'note' || p.kind === 'quote') && <p className="pin-sheet-text">{p.text}</p>}
      {p.kind === 'link' && (p.preview?.site || p.preview?.description) && (
        <div className="pin-sheet-card">
          {p.preview.site && <p className="pin-sheet-site">{p.preview.site}</p>}
          {p.preview.description && <p className="pin-sheet-desc">{p.preview.description}</p>}
        </div>
      )}
      {p.url && (
        <p className="pin-sheet-url">
          <a href={p.url} target="_blank" rel="noreferrer">
            {p.url}
          </a>
        </p>
      )}
      <p className="pin-sheet-meta">
        {[
          p.addedBy === 'claude'
            ? 'Pinned by Claude'
            : p.addedBy === 'phone'
              ? 'Saved from your phone'
              : 'Pinned by you',
          formatWhen(p.addedAt),
          p.source && p.addedBy !== 'phone' && `from ${p.source}`,
          p.inheritedFrom && `on ${p.inheritedFrom.title}’s moodboard`,
        ]
          .filter(Boolean)
          .join(', ')}
        .
        {p.filed?.by === 'claude' && p.filed.reason && (
          <> Moved here by Claude because {p.filed.reason}.</>
        )}
      </p>
      <label className="mood-field wide">
        <span>{p.kind === 'color' ? 'Name' : 'Caption'}</span>
        <input value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="mood-field wide">
        <span>Why you like it</span>
        <textarea rows={2} value={why} maxLength={500} onChange={(e) => setWhy(e.target.value)} />
      </label>
      {others.length > 0 && (
        <label className="mood-field wide">
          <span>Move to another moodboard</span>
          <select value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Keep it here</option>
            {others.map((b) => (
              <option key={keyId(b.key)} value={b.key ?? '@account'}>
                {b.level === 'sub' ? `   ${b.title}` : b.title}
              </option>
            ))}
          </select>
        </label>
      )}
      <ErrorNote error={error} />
      <SheetActions>
        <button
          type="button"
          className="quiet danger-quiet"
          disabled={busy}
          onClick={() => void run({ op: 'remove', id: p.id }, 'Taken down.')}
        >
          Take it down
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || (!changed && !to)}
          aria-busy={busy}
          onClick={async () => {
            if (!to) return run({ op: 'edit', id: p.id, ...edits }, 'Saved.');
            const dest = to === '@account' ? null : to;
            const name = boards.find((b) => keyId(b.key) === keyId(dest))?.title ?? '';
            setBusy(true);
            try {
              // Words first, then the move carries them with it.
              if (changed)
                await api().moodboardChange?.(boardKey, { op: 'edit', id: p.id, ...edits });
            } catch (e) {
              setError(messageOf(e));
              setBusy(false);
              return;
            }
            await run({ op: 'move', id: p.id, to: dest }, `Moved to ${name}.`);
          }}
        >
          {to ? 'Move it' : 'Save'}
        </button>
      </SheetActions>
    </Sheet>
  );
}

// ── The Inbox ────────────────────────────────────────────────────────────────────────────────

function Inbox({
  home,
  onOpen,
}: {
  home: MoodboardHome | null;
  onOpen: (k: MoodboardKey) => void;
}) {
  const [error, setError] = useState('');
  const [said, setSaid] = useState('');
  if (!home) return <Skeleton lines={4} label="Loading the inbox" />;
  const { waiting, filed } = home.inbox;
  const move = async (r: MoodFiled, raw: string) => {
    const to = raw === '@account' ? null : raw;
    setError('');
    try {
      await api().moodboardChange?.(r.board, { op: 'move', id: r.id, to });
      setSaid(`Moved. Claude will sort things like it that way next time.`);
    } catch (e) {
      setError(messageOf(e));
    }
  };
  return (
    <section className="mood-inbox" aria-labelledby="inbox-h">
      <header className="mood-head" data-drag-region>
        <div>
          <h2 id="inbox-h">Inbox</h2>
          <p className="mood-scope">
            What you save without picking a moodboard lands here, and Claude sorts it. Move anything
            it got wrong, and it learns how you sort.
          </p>
        </div>
      </header>
      <p className="mood-status" role="status">
        {said}
      </p>
      <ErrorNote error={error || home.inbox.error} />
      {waiting.length > 0 && (
        <ul className="inbox-list">
          {waiting.map((w) => (
            <li key={w.id} className="inbox-row waiting">
              <span className={`inbox-kind k-${w.kind}`} aria-hidden="true" />
              <span className="inbox-title">{w.title || kindWord(w.kind)}</span>
              <span className="inbox-reason">
                {home.inbox.sorting ? (
                  <>
                    <Spinner /> Claude is sorting it…
                  </>
                ) : (
                  'Waiting to be sorted.'
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {filed.length > 0 ? (
        <ul className="inbox-list">
          {filed.map((r) => (
            <li key={r.id} className="inbox-row">
              <span className={`inbox-kind k-${r.kind}`} aria-hidden="true" />
              <span className="inbox-title">{r.title || kindWord(r.kind)}</span>
              <span className="inbox-where">
                {r.movedTo !== undefined ? (
                  <>
                    You moved it to{' '}
                    <button
                      type="button"
                      className="link"
                      onClick={() => onOpen(r.movedTo ?? null)}
                    >
                      {home.boards.find((b) => keyId(b.key) === keyId(r.movedTo ?? null))?.title ??
                        'another board'}
                    </button>
                  </>
                ) : (
                  <button type="button" className="link" onClick={() => onOpen(r.board)}>
                    {r.boardTitle}
                  </button>
                )}
              </span>
              <span className="inbox-reason">
                {r.by !== 'claude'
                  ? r.reason
                  : r.movedTo !== undefined
                    ? `Claude had put it on ${r.boardTitle} because ${r.reason}.`
                    : `Moved here by Claude because ${r.reason}.`}
              </span>
              {r.movedTo === undefined && (
                <MenuButton
                  className="inbox-move"
                  label={`Move ${r.title || kindWord(r.kind)} to another moodboard`}
                  value=""
                  placeholder="Move…"
                  options={home.boards
                    .filter((b) => keyId(b.key) !== keyId(r.board))
                    .map((b) => ({
                      value: b.key ?? '@account',
                      label: b.title,
                      // A sub-loop is named with its loop, as the sidebar nests it.
                      ...(b.level === 'sub' && {
                        hint: `in ${home.boards.find((p) => p.key === b.parent)?.title ?? b.parent}`,
                      }),
                    }))}
                  onChange={(v) => void move(r, v)}
                />
              )}
            </li>
          ))}
        </ul>
      ) : (
        !waiting.length && (
          <div className="mood-empty">
            <p className="mood-empty-title">Nothing to sort.</p>
            <SaveFromPhone>
              Share a picture or a link to In the Loop on your iPhone and it shows up here.
            </SaveFromPhone>
          </div>
        )
      )}
    </section>
  );
}

// ── Filters ──────────────────────────────────────────────────────────────────────────────────

/** The chip the board showed last time, or All. */
function rememberedFilter(boardKey: MoodboardKey): MoodFilter {
  try {
    return (localStorage.getItem(filterStorageKey(boardKey)) as MoodFilter | null) ?? 'all';
  } catch {
    return 'all';
  }
}

function chipLabel(f: MoodFilter): string {
  return MOOD_FILTERS.find((x) => x.id === f)?.label ?? 'All';
}

/** The small word over a link's host, when it's more than a page. */
const LINK_WORDS: Record<string, string> = {
  article: 'Article',
  news: 'News',
  video: 'Video',
  product: 'Product',
  place: 'Place',
};

/**
 * The chips, one per kind of thing on the board, single-select: a radio group, so Tab reaches
 * the chosen one and the arrow keys move the choice. Find, on a big board, sits
 * at the end of the row; ⌘F reaches it and Esc clears it.
 */
function Filters({
  chips,
  active,
  onPick,
  find,
  onFind,
}: {
  chips: { id: MoodFilter; label: string; count: number }[];
  active: MoodFilter;
  onPick: (f: MoodFilter) => void;
  /** What's typed in Find; undefined: no Find on this board. */
  find: string | undefined;
  onFind: (s: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const group = useId();
  const hasFind = find !== undefined;
  useEffect(() => {
    if (!hasFind) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'f')
        return;
      // A sheet open over the board keeps its own keys.
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hasFind]);
  // The row sticks to the top as the board scrolls; only then does it get a strip behind it.
  const sentinel = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const el = sentinel.current;
    const root = el?.closest('.mood-main');
    if (!el || !root || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (e) setStuck(!e.isIntersecting && e.boundingClientRect.top < (e.rootBounds?.top ?? 0));
      },
      { root },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <>
      <div ref={sentinel} className="mood-filters-sentinel" aria-hidden="true" />
      <div className={`mood-filters${stuck ? ' stuck' : ''}`}>
        {chips.length > 0 && (
          // Real radios, dressed as chips: one Tab stop, and the arrow keys move the choice.
          <fieldset className="mood-chips">
            <legend className="sr-only">Show on this moodboard</legend>
            {chips.map((c) => {
              const on = c.id === active;
              return (
                <label key={c.id} className={`mood-chip${on ? ' on' : ''}`}>
                  <input
                    type="radio"
                    name={group}
                    value={c.id}
                    checked={on}
                    onChange={() => onPick(c.id)}
                  />
                  <span className="mood-chip-label">{c.label}</span>
                  <span className="mood-chip-count">{c.count}</span>
                </label>
              );
            })}
          </fieldset>
        )}
        {hasFind && (
          <label
            className={`mood-find${find ? ' on' : ''}`}
            data-tip="Find on this board"
            data-tip-key="⌘F"
          >
            <SearchIcon size={13} />
            <input
              ref={input}
              type="text"
              value={find}
              maxLength={120}
              placeholder="Find on this board"
              aria-label="Find on this moodboard"
              spellCheck={false}
              onChange={(e) => onFind(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && find) {
                  e.preventDefault();
                  e.stopPropagation();
                  onFind('');
                }
              }}
            />
            {find && (
              <button
                type="button"
                className="mood-find-clear"
                aria-label="Clear Find"
                onClick={() => {
                  onFind('');
                  input.current?.focus();
                }}
              >
                <CloseIcon size={11} />
              </button>
            )}
          </label>
        )}
      </div>
    </>
  );
}

// ── Small helpers ────────────────────────────────────────────────────────────────────────────

/** A slight, steady tilt per pin (from its id), between -1.4° and 1.4°. */
function tilt(id: string): React.CSSProperties {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0;
  return { '--tilt': `${(((h >>> 0) % 29) - 14) / 10}deg` } as React.CSSProperties;
}

const hostOf = linkHost;

/** An open pin as the board has it now (by id and where it's pinned), else as it was opened. */
function latest(view: MoodboardView | null, pin: MoodPin): MoodPin {
  const where = pin.inheritedFrom?.key ?? '';
  return (
    [...(view?.pins ?? []), ...(view?.fromAbove ?? [])].find(
      (p) => p.id === pin.id && (p.inheritedFrom?.key ?? '') === where,
    ) ?? pin
  );
}

function kindWord(kind: string): string {
  return (
    {
      image: 'A picture',
      link: 'A link',
      note: 'A note',
      quote: 'A quote',
      color: 'A color',
      file: 'A file',
      text: 'Some words',
    }[kind] ?? 'A save'
  );
}

function pinLabel(p: MoodPin): string {
  return (p.title ||
    (p.kind === 'link' ? hostOf(p.url) : '') ||
    (p.text ? p.text.slice(0, 60) : '') ||
    (p.kind === 'color' ? p.color : '') ||
    p.name ||
    kindWord(p.kind)) as string;
}
