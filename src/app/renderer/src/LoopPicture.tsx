import { useCallback, useEffect, useId, useState } from 'react';
import {
  oneEmoji,
  patternSvg,
  type VisualChange,
  type VisualView,
} from '../../../core/visual/shared';
import type { InLoopApi, ProjectSummary } from '../../shared/ipc';
import { OpenO } from './brand';
import { messageOf } from './ErrorNote';
import { Sheet } from './Sheet';

/**
 * A loop's picture (ADR-080): Claude's drawing for that loop, the person's emoji or photo, or,
 * until there's one, the loop's colour with the Open O pattern made from its name. It sits where
 * the letter used to: the sidebar, and the hero, where clicking it opens the one place to change
 * it (the picture sheet below).
 */

const api = (): InLoopApi => window.inloop;

const svgUrl = (svg: string) => `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;

/** The picture's own source: the drawing, or the pattern. */
export function pictureSrc(p: Pick<ProjectSummary, 'name' | 'visual'>): string {
  return p.visual?.src ?? svgUrl(patternSvg(p.name));
}

export function LoopTile({
  project,
  size,
  className,
  children,
}: {
  project: Pick<ProjectSummary, 'name' | 'visual'>;
  size: number;
  className?: string;
  /** The status dot, or anything else that sits on the tile. */
  children?: React.ReactNode;
}) {
  return (
    <span
      className={`loop-tile${project.visual?.drawing ? ' is-drawing' : ''}${className ? ` ${className}` : ''}`}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.28) }}
      aria-hidden="true"
    >
      <img src={pictureSrc(project)} alt="" draggable={false} />
      {children}
    </span>
  );
}

/** The picture sheet: Claude's ideas, a colour, your own emoji or photo, keep it. */
export function PictureSheet({
  project,
  onClose,
}: {
  project: ProjectSummary;
  onClose: () => void;
}) {
  const [view, setView] = useState<VisualView | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [emoji, setEmoji] = useState('');
  const noteId = useId();
  const emojiId = useId();
  const load = useCallback(() => {
    void api()
      .visual?.(project.name)
      .then(setView)
      .catch((e) => setError(messageOf(e)));
  }, [project.name]);
  useEffect(() => {
    load();
    // Claude finishing a drawing (or the phone changing it) refreshes the sheet.
    return api().onEvent((e) => {
      if (e.type === 'projects-changed') load();
    });
  }, [load]);
  const change = async (c: VisualChange) => {
    setError('');
    setBusy(true);
    try {
      const v = await api().setVisual?.(project.name, c);
      if (v) setView(v);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const photo = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 1_500_000) {
      setError('That picture is over 1.5 MB.');
      return;
    }
    const r = new FileReader();
    r.onload = () => void change({ op: 'photo', image: String(r.result) });
    r.readAsDataURL(file);
  };
  const cur = view?.current;
  const drawing = !!cur?.drawing;
  const status = drawing
    ? 'Claude is drawing new ones…'
    : cur?.kind === 'pattern'
      ? 'Claude draws one once it knows what this loop is about.'
      : cur?.source === 'you'
        ? 'Your choice. Claude leaves it as it is.'
        : cur?.locked
          ? 'Claude drew this, and keeps it as it is.'
          : 'Claude drew this, and updates it as the work takes shape.';
  const validEmoji = oneEmoji(emoji);
  return (
    <Sheet
      title={project.title}
      className="loop-sheet picture-sheet"
      eyebrow={
        <>
          <OpenO size={16} tone="mono" /> Loop picture
        </>
      }
      onClose={onClose}
    >
      <div className="pic-now">
        <LoopTile project={{ name: project.name, ...(cur && { visual: cur }) }} size={112} />
        <div className="pic-now-words">
          {cur?.idea && cur.kind === 'drawn' && <p className="pic-idea">{cur.idea}</p>}
          <p className="pic-status" aria-live="polite">
            {drawing && <OpenO size={13} state="working" tone="mono" />} {status}
          </p>
          {view?.problem && !drawing && (
            <p className="pic-problem">The last try didn’t work: {view.problem}</p>
          )}
          <label className="pic-keep">
            <input
              type="checkbox"
              checked={cur?.locked ?? false}
              disabled={busy || !cur}
              onChange={(e) => void change({ op: 'lock', locked: e.target.checked })}
            />
            Keep this picture
            <span className="pic-hint">Claude stops changing it as the work grows.</span>
          </label>
        </div>
      </div>

      {view && view.variants.length > 0 && (
        <section className="pic-sec" aria-label="Claude’s ideas">
          <h3 className="pic-h">Claude’s ideas</h3>
          <div className="pic-variants">
            {view.variants.map((v) => (
              <button
                key={v.id}
                type="button"
                className="pic-variant"
                aria-pressed={v.chosen}
                disabled={busy}
                title={v.idea}
                onClick={() => void change({ op: 'pick', id: v.id })}
              >
                <img src={v.src} alt="" />
                <span>{v.idea}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {view && cur?.kind !== 'photo' && (
        <section className="pic-sec" aria-label="Colour">
          <h3 className="pic-h">Colour</h3>
          <div className="pic-colors">
            {view.colors.map((c) => (
              <button
                key={c.id}
                type="button"
                className="pic-color"
                style={{ background: c.hex }}
                aria-pressed={view.colorId === c.id}
                aria-label={c.name}
                title={c.name}
                disabled={busy}
                onClick={() => void change({ op: 'color', color: c.id })}
              />
            ))}
          </div>
        </section>
      )}

      <section className="pic-sec">
        <h3 className="pic-h">
          <label htmlFor={noteId}>Ask Claude for another</label>
        </h3>
        <form
          className="pic-row"
          onSubmit={(e) => {
            e.preventDefault();
            void change({ op: 'redo', ...(note.trim() && { note: note.trim() }) }).then(() =>
              setNote(''),
            );
          }}
        >
          <input
            id={noteId}
            type="text"
            value={note}
            maxLength={300}
            placeholder="More blue, a whisk instead of a loaf… or leave it empty"
            onChange={(e) => setNote(e.target.value)}
          />
          <button type="submit" className="quiet" disabled={busy || drawing}>
            Draw again
          </button>
        </form>
      </section>

      <section className="pic-sec">
        <h3 className="pic-h">
          <label htmlFor={emojiId}>Or use your own</label>
        </h3>
        <div className="pic-row">
          <input
            id={emojiId}
            className="pic-emoji"
            type="text"
            value={emoji}
            maxLength={16}
            placeholder="🍞"
            aria-label="An emoji"
            onChange={(e) => setEmoji(e.target.value)}
          />
          <button
            type="button"
            className="quiet"
            disabled={busy || !validEmoji}
            onClick={() => void change({ op: 'emoji', emoji: validEmoji ?? '' })}
          >
            Use emoji
          </button>
          <label className="quiet pic-file">
            Choose a photo…
            <input
              type="file"
              accept="image/jpeg,image/png,image/heic"
              onChange={(e) => photo(e.target.files?.[0])}
            />
          </label>
          {cur?.source === 'you' && (
            <button
              type="button"
              className="quiet"
              disabled={busy}
              onClick={() => void change({ op: 'claude' })}
            >
              Back to Claude’s
            </button>
          )}
        </div>
      </section>
      {error && (
        <p className="pic-problem" role="alert">
          {error}
        </p>
      )}
    </Sheet>
  );
}
