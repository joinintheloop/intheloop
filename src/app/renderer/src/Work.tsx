import { useCallback, useEffect, useRef, useState } from 'react';
import type { GoogleExport, InLoopApi, ProjectSummary, WorkItem } from '../../shared/ipc';
import { LoadError, Skeleton, Spinner, useLoad, Waiting } from './Loading';
import { anchorFor, type Look, toLook } from './look';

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
        <button type="button" aria-label="Back" disabled={!props.canBack} onClick={props.onBack}>
          ‹
        </button>
        <button
          type="button"
          aria-label="Forward"
          disabled={!props.canForward}
          onClick={props.onForward}
        >
          ›
        </button>
        <button type="button" aria-label="Reload" onClick={props.onReload}>
          ↻
        </button>
      </div>
      <label className="wb-pick">
        <span className="sr-only">Show on stage</span>
        <select
          value={file ?? ''}
          onChange={(e) => props.onOpen(e.target.value)}
          aria-label="Show on stage"
        >
          {!current && file && <option value={file}>{file}</option>}
          {props.items.map((i) => (
            <option key={i.path} value={i.path}>
              {KIND_LABEL[i.kind]}: {i.title}
            </option>
          ))}
        </select>
      </label>
      {isDeck && props.slide && (
        <fieldset className="wb-slides" aria-label="Slides">
          <button type="button" aria-label="Previous slide" onClick={() => props.onSlide('prev')}>
            ‹
          </button>
          <span>
            {props.slide.n} / {props.slide.total}
          </span>
          <button type="button" aria-label="Next slide" onClick={() => props.onSlide('next')}>
            ›
          </button>
        </fieldset>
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

/** The work list, grouped by what it is. */
export function WorkShelf({
  items,
  page,
  onOpen,
}: {
  items: WorkItem[];
  page: string | undefined;
  onOpen: (path: string) => void;
}) {
  if (!items.length)
    return (
      <p className="shelf-empty">Nothing here yet. Claude's work shows up after the first build.</p>
    );
  const order: WorkItem['kind'][] = ['page', 'slides', 'doc', 'sheet', 'pdf', 'image'];
  return (
    <div className="shelf">
      {order
        .filter((k) => items.some((i) => i.kind === k))
        .map((k) => (
          <div key={k} className="shelf-group">
            <p className="shelf-h">{GROUP_LABEL[k]}</p>
            <ul>
              {items
                .filter((i) => i.kind === k)
                .map((i) => (
                  <li key={i.path}>
                    <button
                      type="button"
                      className={`shelf-item${i.path === page?.split('#')[0] ? ' on' : ''}`}
                      aria-current={i.path === page?.split('#')[0] ? 'page' : undefined}
                      onClick={() => onOpen(i.path)}
                    >
                      <span className={`shelf-kind k-${i.kind}`} aria-hidden="true" />
                      <span className="shelf-title">{i.title}</span>
                      <span className="shelf-meta">
                        {i.kind === 'slides' && i.count
                          ? `${i.count} slides`
                          : i.kind === 'sheet' && i.count !== undefined
                            ? `${i.count} rows`
                            : i.path}
                      </span>
                    </button>
                  </li>
                ))}
            </ul>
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

/**
 * A Google copy of the open document, sheet or deck, made through the person's own Google
 * connectors in Claude (ADR-022). The file here stays the original; each copy is fresh.
 */
export function GoogleCopy({ project, item }: { project: string; item: WorkItem | undefined }) {
  const [copies, setCopies] = useState<Record<string, GoogleExport>>({});
  const [busy, setBusy] = useState(false);
  // An error belongs to the piece of work it happened on.
  const [error, setError] = useState<{ path: string; text: string } | null>(null);
  useEffect(() => {
    void api()
      .workExports(project)
      .then(setCopies)
      .catch(() => {});
  }, [project]);
  const app = item && GOOGLE_APP[item.kind];
  if (!item || !app) return null;
  const copy = copies[item.path];
  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api().workExport(project, item.path);
      setCopies((c) => ({ ...c, [item.path]: r }));
    } catch (e) {
      setError({
        path: item.path,
        text: (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''),
      });
    } finally {
      setBusy(false);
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
          <button type="button" className="link" disabled={busy} onClick={() => void make()}>
            {busy ? (
              <>
                <Spinner /> Copying
              </>
            ) : (
              'Make a fresh copy'
            )}
          </button>
          <p className="google-when">
            Copied{' '}
            {new Date(copy.exportedAt).toLocaleString([], {
              dateStyle: 'medium',
              timeStyle: 'short',
            })}
            . Later changes here aren't in it.
          </p>
        </>
      ) : (
        <button type="button" className="quiet" disabled={busy} onClick={() => void make()}>
          {busy ? (
            <>
              <Spinner /> Copying to {app}
            </>
          ) : (
            `Copy to ${app}`
          )}
        </button>
      )}
      {error?.path === item.path && <p className="error small">{error.text}</p>}
    </div>
  );
}

/**
 * Between meetings: browse everything Claude made, pin any part of it, and leave a note. The note
 * becomes feedback with its screenshot, so the next build or meeting picks it up.
 */
export function WorkView({ project, onBack }: { project: ProjectSummary; onBack: () => void }) {
  const [items, setItems] = useState<WorkItem[]>([]);
  const [device, setDevice] = useState<Device>('desktop');
  const [pointing, setPointing] = useState(false);
  const [pinned, setPinned] = useState<Look | null>(null);
  const [note, setNote] = useState('');
  const [sent, setSent] = useState('');
  const [error, setError] = useState('');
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
    if (loaded[0]) history.push(loaded[0].path);
  }, [loaded, history.push]);
  const origin = preview.status === 'ready' ? (preview.data?.origin ?? '') : '';

  // Pins come back from the previewed page (untrusted: validated by toLook).
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      const d = e.data as Record<string, unknown> | null;
      if (d?.type !== 'inloop:pointed' || !pointing) return;
      const look = d ? toLook(d) : null;
      if (look?.selector) {
        setPinned(look);
        setPointing(false);
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [pointing]);
  useEffect(() => {
    frame.current?.contentWindow?.postMessage({ type: 'inloop:point-mode', on: pointing }, '*');
  }, [pointing]);

  const open = (path: string) => {
    history.push(path);
    setPinned(null);
    slides.setSlide(null);
  };
  const send = async () => {
    setError('');
    try {
      const r = await api().workNote(
        project.name,
        note,
        pinned ? anchorFor(pinned, true) : undefined,
      );
      setSent(
        `${pinned ? `Noted on “${pinned.text || pinned.selector}”.` : 'Noted.'} ${r.building ? 'Claude is starting on it now.' : 'Claude picks it up in the next build.'}`,
      );
      setNote('');
      setPinned(null);
      frame.current?.contentWindow?.postMessage({ type: 'inloop:clear-pin' }, '*');
    } catch (e) {
      setError(
        (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''),
      );
    }
  };
  const src = origin && history.page ? `${origin}/${history.page}` : '';
  // Each page shows a skeleton until it has loaded, and Try again if it never does.
  const frameKey = `${src}#${reload}`;
  const [loadedKey, setLoadedKey] = useState('');
  const failed = list.status === 'error' ? list : preview.status === 'error' ? preview : undefined;

  return (
    <div className="work-view">
      <aside className="work-side">
        <button type="button" className="link" onClick={onBack}>
          ‹ Home
        </button>
        <h1>{project.title}</h1>
        <p className="work-sub">
          Everything Claude has made. Open anything, pin a part, leave a note.
        </p>
        {list.status === 'loading' ? (
          <Skeleton rows={4} className="shelf-skel" label="Loading Claude's work" />
        ) : (
          list.status === 'ready' && <WorkShelf items={items} page={history.page} onOpen={open} />
        )}
        <GoogleCopy
          project={project.name}
          item={items.find((i) => i.path === history.page?.split('#')[0])}
        />
      </aside>
      <main className="work-main">
        <WorkBar
          items={items}
          page={history.page}
          onOpen={open}
          device={device}
          onDevice={setDevice}
          canBack={history.canBack}
          canForward={history.canForward}
          onBack={() => {
            if (history.back()) setPinned(null);
          }}
          onForward={() => {
            if (history.forward()) setPinned(null);
          }}
          onReload={() => setReload((r) => r + 1)}
          slide={slides.slide}
          onSlide={slides.go}
        />
        <div className={`work-frame ${device}`}>
          {failed ? (
            <LoadError className="frame-wait" message={failed.error} onRetry={failed.retry} />
          ) : loaded && !loaded.length ? (
            <p className="frame-wait shelf-empty">Nothing to show yet.</p>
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
                frame.current?.contentWindow?.postMessage({ type: 'inloop:embedded' }, '*');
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
            onClick={() => setPointing((p) => !p)}
          >
            {pointing ? 'Click a part to pin it' : 'Pin a part'}
          </button>
          {pinned && (
            <span className="note-pin">
              Pinned <q>{pinned.text || pinned.selector}</q>
              <button type="button" className="link" onClick={() => setPinned(null)}>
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
          <button type="submit" className="join" disabled={!note.trim()}>
            Send to Claude
          </button>
          {sent && (
            <span className="note-sent" role="status">
              {sent}
            </span>
          )}
          {error && <span className="error small">{error}</span>}
        </form>
      </main>
    </div>
  );
}
