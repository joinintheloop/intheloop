import { useCallback, useEffect, useRef, useState } from 'react';
import { colorOf } from '../../../core/appearance';
import type { GoogleExport, InLoopApi, ProjectSummary, WorkItem } from '../../shared/ipc';
import { formatWhen } from '../../shared/when';
import { ErrorNote, messageOf } from './ErrorNote';
import { ChevronIcon, ReloadIcon } from './icons';
import { LoadError, Skeleton, Spinner, useLoad, Waiting } from './Loading';
import { anchorFor } from './look';
import { MenuButton } from './MenuButton';
import { useMe } from './me';
import { usePreviewPin } from './preview-pin';
import { SendCopy } from './SendCopy';
import {
  Presenting,
  SearchField,
  ShelfEmpty,
  useWorkSearch,
  WorkEmpty,
  WorkRow,
} from './WorkLibrary';
import { filterWork, isNew, mergeHits, newLine } from './work-logic';

/**
 * The work Claude made, on one stage: web pages, slide decks, documents, spreadsheets, images
 * and PDFs, all served (and pinnable) the same way. The bar over the stage is a small browser:
 * the Work menu, back and forward, phone or desktop width, and slide controls for a deck.
 */

const api = (): InLoopApi => window.inloop;

export const KIND_LABEL: Record<WorkItem['kind'], string> = {
  page: 'Page',
  slides: 'Slides',
  doc: 'Document',
  sheet: 'Sheet',
  image: 'Image',
  pdf: 'PDF',
};

const GROUP_LABEL: Record<WorkItem['kind'], string> = {
  page: 'Pages',
  slides: 'Slide decks',
  doc: 'Documents',
  sheet: 'Sheets',
  image: 'Images',
  pdf: 'PDFs',
};

/** The order kinds are listed in, on the shelf and in the stage's menu. */
const KIND_ORDER: WorkItem['kind'][] = ['page', 'slides', 'doc', 'sheet', 'pdf', 'image'];

export type Device = 'desktop' | 'phone';

/** Back/forward over the pages opened on the stage. */
export function useStageHistory() {
  const [h, setH] = useState<{ list: string[]; i: number }>({ list: [], i: -1 });
  const push = useCallback(
    (page: string) =>
      setH((x) =>
        x.list[x.i] === page ? x : { list: [...x.list.slice(0, x.i + 1), page], i: x.i + 1 },
      ),
    [],
  );
  const move = (d: number) => {
    const i = h.i + d;
    if (i < 0 || i >= h.list.length) return undefined;
    setH({ ...h, i });
    return h.list[i];
  };
  return {
    page: h.list[h.i],
    push,
    canBack: h.i > 0,
    canForward: h.i < h.list.length - 1,
    back: () => move(-1),
    forward: () => move(1),
  };
}

/** The deck's current slide, reported by the deck page itself. */
export function useSlides(frame: React.RefObject<HTMLIFrameElement | null>) {
  const [slide, setSlide] = useState<{ n: number; total: number } | null>(null);
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { type?: unknown; n?: unknown; total?: unknown } | null;
      if (e.source !== frame.current?.contentWindow || d?.type !== 'inloop:slide-at') return;
      if (typeof d.n === 'number' && typeof d.total === 'number' && d.total < 500)
        setSlide({ n: d.n, total: d.total });
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [frame]);
  const go = (to: 'next' | 'prev' | number) =>
    frame.current?.contentWindow?.postMessage({ type: 'inloop:slide', go: to }, '*');
  return { slide, setSlide, go };
}

export function WorkBar(props: {
  items: WorkItem[];
  page: string | undefined;
  onOpen: (path: string) => void;
  device: Device;
  onDevice: (d: Device) => void;
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  slide: { n: number; total: number } | null;
  onSlide: (go: 'next' | 'prev') => void;
  dark?: boolean;
  /** Shown in the bar after the page picker: in a meeting, what you're pointing at (#20). */
  extra?: React.ReactNode;
  /** Between meetings: the open piece on the whole screen (ADR-084). */
  onPresent?: () => void;
  /** Between meetings: Send a copy (ADR-150), beside Present. */
  send?: React.ReactNode;
}) {
  // A deck's page carries its slide (`pitch.slides.md#3`); the item is the file.
  const file = props.page?.split('#')[0];
  const current = props.items.find((i) => i.path === file);
  const isDeck = current?.kind === 'slides' || file?.endsWith('.slides.md');
  return (
    <div
      className={`work-bar${props.dark ? ' dark' : ''}`}
      data-drag-region={props.dark ? undefined : ''}
    >
      <div className="wb-nav">
        <button
          type="button"
          className="icon-only"
          aria-label="Back"
          data-tip="Back"
          disabled={!props.canBack}
          onClick={props.onBack}
        >
          <ChevronIcon dir="left" />
        </button>
        <button
          type="button"
          className="icon-only"
          aria-label="Forward"
          data-tip="Forward"
          disabled={!props.canForward}
          onClick={props.onForward}
        >
          <ChevronIcon dir="right" />
        </button>
        <button
          type="button"
          className="icon-only"
          aria-label="Reload"
          data-tip="Reload"
          onClick={props.onReload}
        >
          <ReloadIcon />
        </button>
      </div>
      <MenuButton
        className="wb-pick"
        label="Show on stage"
        value={file ?? ''}
        options={[
          ...(!current && file ? [{ value: file, label: file }] : []),
          // Grouped by kind, so the names need no "Page:" or "Slides:" in front.
          ...[...props.items]
            .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
            .map((i) => ({ value: i.path, label: i.title, group: GROUP_LABEL[i.kind] })),
        ]}
        onChange={props.onOpen}
      />
      {/* Always there when given (even empty), so pointing never reflows the bar. */}
      {props.extra !== undefined && <div className="wb-extra">{props.extra}</div>}
      {isDeck && props.slide && (
        <fieldset className="wb-slides" aria-label="Slides">
          <button
            type="button"
            className="icon-only"
            aria-label="Previous slide"
            data-tip="Previous slide"
            onClick={() => props.onSlide('prev')}
          >
            <ChevronIcon dir="left" />
          </button>
          <span>
            {props.slide.n} / {props.slide.total}
          </span>
          <button
            type="button"
            className="icon-only"
            aria-label="Next slide"
            data-tip="Next slide"
            onClick={() => props.onSlide('next')}
          >
            <ChevronIcon dir="right" />
          </button>
        </fieldset>
      )}
      {props.send}
      {props.onPresent && current && (
        <button type="button" className="wb-present" onClick={props.onPresent}>
          Present
        </button>
      )}
      <fieldset className="wb-device" aria-label="Width">
        <button
          type="button"
          aria-pressed={props.device === 'desktop'}
          onClick={() => props.onDevice('desktop')}
        >
          Desktop
        </button>
        <button
          type="button"
          aria-pressed={props.device === 'phone'}
          onClick={() => props.onDevice('phone')}
        >
          Phone
        </button>
      </fieldset>
    </div>
  );
}

/**
 * The work list, grouped by what it is, each with when it changed and New since the last meeting.
 * While searching, one list, best match first, with the words found inside.
 */
export function WorkShelf({
  items,
  page,
  onOpen,
  project,
  search,
}: {
  items: (WorkItem & { snippet?: string })[];
  page: string | undefined;
  onOpen: (path: string) => void;
  project: Pick<ProjectSummary, 'lastMeeting'>;
  /** The words searched for, when searching. */
  search?: string;
}) {
  const file = page?.split('#')[0];
  const row = (i: WorkItem & { snippet?: string }) => (
    <WorkRow
      key={i.path}
      item={i}
      isNew={isNew(i, project)}
      on={i.path === file}
      onOpen={() => onOpen(i.path)}
    />
  );
  if (search?.trim())
    return items.length ? (
      <div className="shelf">
        <ul>{items.map(row)}</ul>
      </div>
    ) : (
      <p className="shelf-empty">Nothing matches “{search.trim()}”.</p>
    );
  if (!items.length) return <ShelfEmpty />;
  return (
    <div className="shelf">
      {KIND_ORDER.filter((k) => items.some((i) => i.kind === k)).map((k) => (
        <div key={k} className="shelf-group">
          <p className="shelf-h">{GROUP_LABEL[k]}</p>
          <ul>{items.filter((i) => i.kind === k).map(row)}</ul>
        </div>
      ))}
    </div>
  );
}

const GOOGLE_APP: Partial<Record<WorkItem['kind'], string>> = {
  doc: 'Google Docs',
  sheet: 'Google Sheets',
  slides: 'Google Slides',
};

/** claude.ai's page for connecting Google Drive and the rest. */
const CONNECTORS_URL = 'https://claude.ai/settings/connectors';
/** The service's "connect Google first" message (CONNECT_GOOGLE in service.ts). */
const NEEDS_GOOGLE = /connect google/i;

/**
 * A Google copy of the open document, sheet or deck, made through the person's own Google
 * connectors in Claude (ADR-022). The file here stays the original; each copy is fresh. Each
 * piece of work keeps its own copy, progress and error (Codex 40), so moving to another one while
 * a copy runs never makes that one look busy; the copy under way is named instead.
 */
export function GoogleCopy({
  project,
  item,
  items,
}: {
  project: string;
  item: WorkItem | undefined;
  items: WorkItem[];
}) {
  const [copies, setCopies] = useState<Record<string, GoogleExport>>({});
  const [busy, setBusy] = useState<Record<string, true>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    setCopies({});
    setBusy({});
    setErrors({});
    void api()
      .workExports(project)
      .then(setCopies)
      .catch(() => {});
  }, [project]);
  const app = item && GOOGLE_APP[item.kind];
  // Another piece of work being copied: said by name, so the status keeps its subject.
  const elsewhere = Object.keys(busy).find((path) => path !== item?.path);
  const elsewhereTitle = elsewhere && (items.find((i) => i.path === elsewhere)?.title ?? elsewhere);
  if (!item || !app) {
    return elsewhereTitle ? (
      <p className="google-when" role="status">
        <Spinner /> Copying “{elsewhereTitle}” to Google…
      </p>
    ) : null;
  }
  const path = item.path;
  const copy = copies[path];
  const copying = Boolean(busy[path]);
  const error = errors[path];
  const make = async () => {
    setBusy((b) => ({ ...b, [path]: true }));
    setErrors(({ [path]: _, ...rest }) => rest);
    try {
      const r = await api().workExport(project, path);
      setCopies((c) => ({ ...c, [path]: r }));
    } catch (e) {
      setErrors((x) => ({ ...x, [path]: messageOf(e) }));
    } finally {
      setBusy(({ [path]: _, ...rest }) => rest);
    }
  };
  return (
    <div className="google-copy">
      {copy ? (
        <>
          {/* The shells open new windows' web links in the browser. */}
          <button
            type="button"
            className="join"
            onClick={() => window.open(copy.url, '_blank', 'noopener')}
          >
            Open in {app}
          </button>
          <button type="button" className="link" disabled={copying} onClick={() => void make()}>
            {copying ? (
              <>
                <Spinner /> Copying
              </>
            ) : (
              'Make a fresh copy'
            )}
          </button>
          <p className="google-when">
            Copied {formatWhen(copy.exportedAt, { midSentence: true })}. Later changes here aren't
            in it.
          </p>
        </>
      ) : (
        <button type="button" className="quiet" disabled={copying} onClick={() => void make()}>
          {copying ? (
            <>
              <Spinner /> Copying to {app}
            </>
          ) : (
            `Copy to ${app}`
          )}
        </button>
      )}
      {elsewhereTitle && (
        <p className="google-when" role="status">
          Copying “{elsewhereTitle}” to Google…
        </p>
      )}
      {error &&
        (NEEDS_GOOGLE.test(error) ? (
          // W2: only the failure is red; what to do about it is ordinary guidance with a link.
          <div className="google-guide" role="alert">
            <p className="error-line">Google isn’t connected in Claude yet.</p>
            <p className="google-when">
              Copies go through your own Google connectors in Claude, with Claude Code signed in to
              the same Claude account.{' '}
              <button
                type="button"
                className="link"
                onClick={() => window.open(CONNECTORS_URL, '_blank', 'noopener')}
              >
                Connect Google Drive in Claude
              </button>
            </p>
          </div>
        ) : (
          <ErrorNote error={error} fallback={`Couldn't copy it to ${app}. Try again.`} />
        ))}
    </div>
  );
}

/**
 * A note typed in the Work view and not sent, per project, kept when the person goes back Home
 * and put back when they return (Codex 11).
 */
const noteDrafts = new Map<string, string>();

/**
 * Between meetings: browse everything Claude made, pin any part of it, and leave a note. The note
 * becomes feedback with its screenshot, so the next build or meeting picks it up.
 */
export function WorkView({
  project,
  onBack,
  onJoin,
  start,
}: {
  project: ProjectSummary;
  onBack: () => void;
  /** The loop's meeting, as Home offers it (the empty state's one action). */
  onJoin?: () => void;
  /** Opened from the library: this piece first, and presenting it straight away. */
  start?: { path: string; present?: boolean };
}) {
  const [items, setItems] = useState<WorkItem[]>([]);
  const [query, setQuery] = useState('');
  const found = useWorkSearch(query, project.name);
  const [presenting, setPresenting] = useState(Boolean(start?.present));
  const [device, setDevice] = useState<Device>('desktop');
  const [note, setNoteState] = useState(() => noteDrafts.get(project.name) ?? '');
  const setNote = (text: string) => {
    setNoteState(text);
    if (text.trim()) noteDrafts.set(project.name, text);
    else noteDrafts.delete(project.name);
  };
  const [sent, setSent] = useState('');
  const [error, setError] = useState('');
  // Sent once: a second click while it's going would leave the note twice (Codex 07).
  const [sending, setSending] = useState(false);
  const [reload, setReload] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const history = useStageHistory();
  const slides = useSlides(frame);

  // The list and the preview server load side by side, each with a timeout and Try again.
  const list = useLoad(() => api().workList(project.name), project.name, {
    timeoutMessage: "Claude's work took too long to load. Try again in a moment.",
  });
  const preview = useLoad(() => api().workPreview(project.name, true), project.name, {
    timeoutMessage: "The preview didn't start. Try again in a moment.",
  });
  useEffect(() => () => void api().workPreview(project.name, false), [project.name]);
  const loaded = list.status === 'ready' ? list.data : null;
  useEffect(() => {
    if (!loaded) return;
    setItems(loaded);
    const first = (start && loaded.find((i) => i.path === start.path.split('#')[0])) || loaded[0];
    if (first) history.push(first === loaded[0] || !start ? first.path : start.path);
  }, [loaded, history.push, start]);
  const origin = preview.status === 'ready' ? (preview.data?.origin ?? '') : '';

  // Pinning follows the meeting stage's lifecycle (preview-pin.ts): told on every load, kept on
  // the same page, dropped on another, and cleared on the page and the screen together.
  const myColor = colorOf(useMe().appearance.color).hex;
  const pin = usePreviewPin(frame, { color: myColor });
  const { pinned, pointing } = pin;

  const open = (path: string) => {
    history.push(path);
    pin.clear();
    slides.setSlide(null);
  };
  const send = async () => {
    if (sending) return;
    setError('');
    setSending(true);
    const text = note;
    const sentPin = pinned;
    try {
      const r = await api().workNote(
        project.name,
        text,
        sentPin ? anchorFor(sentPin, true) : undefined,
      );
      setSent(
        `${sentPin ? `Noted on “${sentPin.text || sentPin.selector}”.` : 'Noted.'} ${r.building ? 'Claude is starting on it now.' : 'Claude picks it up in the next build.'}`,
      );
      // Only what was sent is cleared: words typed or a pin made while it was sending stay.
      setNoteState((n) => {
        if (n !== text) return n;
        noteDrafts.delete(project.name);
        return '';
      });
      pin.clearIf(sentPin);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setSending(false);
    }
  };
  const src = origin && history.page ? `${origin}/${history.page}` : '';
  // Each page shows a skeleton until it has loaded, and Try again if it never does.
  const frameKey = `${src}#${reload}`;
  const [loadedKey, setLoadedKey] = useState('');
  const failed = list.status === 'error' ? list : preview.status === 'error' ? preview : undefined;
  const fresh = newLine(items, project);
  const shelf = query.trim()
    ? mergeHits(
        filterWork(items, query),
        found?.filter((f) => f.project === project.name),
      )
    : items;
  const current = items.find((i) => i.path === history.page?.split('#')[0]);
  const empty = list.status === 'ready' && !items.length && loaded && !loaded.length;

  return (
    <div className="work-view">
      <aside className="work-side">
        <button type="button" className="link back-link" onClick={onBack}>
          <ChevronIcon dir="left" size={14} />
          Home
        </button>
        <h1>{project.title}</h1>
        <p className="work-sub">
          {items.length
            ? 'Everything Claude has made. Open anything, present it, pin a part, leave a note.'
            : 'What Claude makes for this loop lives here.'}
        </p>
        {items.length > 0 && (
          <SearchField value={query} onChange={setQuery} placeholder="Search this loop’s work" />
        )}
        {fresh && !query.trim() && <p className="work-new">{fresh}</p>}
        {list.status === 'loading' ? (
          <Skeleton rows={4} className="shelf-skel" label="Loading Claude's work" />
        ) : (
          list.status === 'ready' && (
            <WorkShelf
              items={shelf}
              page={history.page}
              onOpen={open}
              project={project}
              search={query}
            />
          )
        )}
        <GoogleCopy
          project={project.name}
          items={items}
          item={items.find((i) => i.path === history.page?.split('#')[0])}
        />
      </aside>
      {empty ? (
        <main className="work-main is-empty">
          <WorkEmpty project={project} {...(onJoin && { onJoin })} />
        </main>
      ) : (
        <main className="work-main">
          <WorkBar
            onPresent={() => setPresenting(true)}
            send={
              <SendCopy
                project={project.name}
                item={items.find((i) => i.path === history.page?.split('#')[0])}
              />
            }
            items={items}
            page={history.page}
            onOpen={open}
            device={device}
            onDevice={setDevice}
            canBack={history.canBack}
            canForward={history.canForward}
            onBack={() => {
              if (history.back()) pin.clear();
            }}
            onForward={() => {
              if (history.forward()) pin.clear();
            }}
            onReload={() => setReload((r) => r + 1)}
            slide={slides.slide}
            onSlide={slides.go}
          />
          <div className={`work-frame ${device}`}>
            {failed ? (
              <LoadError className="frame-wait" message={failed.error} onRetry={failed.retry} />
            ) : (
              loadedKey !== frameKey && (
                <div className="frame-wait">
                  <Waiting
                    key={frameKey}
                    message="This is taking a long time to open."
                    onRetry={() => {
                      if (src) setReload((r) => r + 1);
                      else preview.retry();
                    }}
                  >
                    <Skeleton lines={5} className="frame-skel" label="Opening the work" />
                  </Waiting>
                </div>
              )
            )}
            {src && (
              <iframe
                key={frameKey}
                ref={frame}
                title="Claude's work"
                src={src}
                sandbox="allow-scripts allow-same-origin allow-forms"
                className={pointing ? 'site pointing' : 'site'}
                onLoad={() => {
                  setLoadedKey(frameKey);
                  pin.onLoad();
                }}
              />
            )}
          </div>
          <form
            className="note-bar"
            onSubmit={(e) => {
              e.preventDefault();
              if (note.trim()) void send();
            }}
          >
            <button
              type="button"
              className={`quiet${pointing ? ' on' : ''}`}
              aria-pressed={pointing}
              onClick={() => pin.setPointing(!pointing)}
            >
              {pointing ? 'Click a part to pin it' : 'Pin a part'}
            </button>
            {pinned && (
              <span className="note-pin">
                Pinned <q>{pinned.text || pinned.selector}</q>
                <button type="button" className="link" onClick={pin.clear}>
                  Clear
                </button>
              </span>
            )}
            <input
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                setSent('');
              }}
              placeholder={pinned ? 'What should change here?' : 'Leave a note for Claude'}
              aria-label="Note for Claude"
            />
            <button type="submit" className="join" disabled={!note.trim() || sending}>
              {sending ? 'Sending…' : 'Send to Claude'}
            </button>
            {sent && (
              <span className="note-sent" role="status">
                {sent}
              </span>
            )}
            <ErrorNote error={error} fallback="Couldn't send the note. Try again." />
          </form>
        </main>
      )}
      {presenting && src && current && (
        <Presenting
          src={src}
          title={current.title}
          isDeck={current.kind === 'slides'}
          onExit={() => {
            setPresenting(false);
            // The deck may have moved on while presenting: show the same slide here.
            setReload((r) => r + 1);
          }}
        />
      )}
    </div>
  );
}
