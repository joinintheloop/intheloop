import { useEffect, useRef, useState } from 'react';
import type { ArchivedLoop, DeleteFacts, InLoopApi, ProjectSummary } from '../../shared/ipc';
import { formatDay } from '../../shared/when';
import { OpenO } from './brand';
import { ErrorNote, messageOf } from './ErrorNote';
import { CloseIcon } from './icons';
import { MoreIcon } from './Layout';
import { cleanError } from './Loading';
import { deleteLines, itsMeeting } from './put-away-logic';
import { Sheet, SheetActions } from './Sheet';

/**
 * Putting a loop away (ADR-145): Archive and Delete in the menu on the loop's page, the archived
 * loops behind "Archived" under Home's list, and the line at the top of Home that says what was
 * just done and how to undo it.
 */

const api = (): InLoopApi => window.inloop;

// ── What was just done ──────────────────────────────────────────────────────────────────────

/** One line on Home about what was just done, with what can follow it. */
export interface Said {
  text: string;
  bad?: boolean;
  actions?: { label: string; run: () => unknown }[];
}

export function HomeNote({
  said,
  say,
  onClose,
}: {
  said: Said;
  say: (s: Said) => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div className={`home-note${said.bad ? ' bad' : ''}`} role={said.bad ? 'alert' : 'status'}>
      <OpenO size={18} tone="mono" />
      <p>{said.text}</p>
      {said.actions?.map((a) => (
        <button
          key={a.label}
          type="button"
          className="quiet small"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await a.run();
            } catch (e) {
              say({ text: cleanError(e), bad: true });
            } finally {
              setBusy(false);
            }
          }}
        >
          {a.label}
        </button>
      ))}
      <button
        type="button"
        className="quiet icon-only home-note-close"
        aria-label="Dismiss"
        onClick={onClose}
      >
        <CloseIcon />
      </button>
    </div>
  );
}

const offCalendar = (loop: string, id: string) => ({
  label: 'Take it off your calendar',
  run: () => api().addToCalendar(loop, id, 'cancelled'),
});

/** Archives a loop and says so, with Undo. */
export async function archiveLoop(
  p: Pick<ProjectSummary, 'name' | 'title'>,
  say: (s: Said) => void,
): Promise<void> {
  const r = await api().loops!.archive(p.name);
  say({
    text: [
      `“${p.title}” is archived, with everything in it.`,
      r.booking && `Its ${itsMeeting(r.booking.when)} is cancelled.`,
      r.stopped && 'Claude stopped working on it.',
    ]
      .filter(Boolean)
      .join(' '),
    actions: [
      { label: 'Undo', run: () => restoreLoop(p, say) },
      ...(r.booking ? [offCalendar(p.name, r.booking.id)] : []),
    ],
  });
}

export async function restoreLoop(
  p: Pick<ProjectSummary, 'name' | 'title'>,
  say: (s: Said) => void,
): Promise<void> {
  const r = await api().loops!.restore(p.name);
  say({
    text: `“${p.title}” is back.${r.booking ? ` Its ${itsMeeting(r.booking.when)} is booked again.` : ''}`,
    ...(r.booking && {
      actions: [
        {
          label: 'Update your calendar',
          run: () => api().addToCalendar(p.name, r.booking!.id, 'ics'),
        },
      ],
    }),
  });
}

// ── The loop's menu ─────────────────────────────────────────────────────────────────────────

/** The ⋯ at the end of the loop page's bar. Each choice says what it does before it's clicked. */
export function LoopMenu({
  title,
  onArchive,
  onDelete,
}: {
  title: string;
  onArchive: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('focusin', outside, true);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('focusin', outside, true);
    };
  }, [open]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) return;
    if (e.key === 'Escape') {
      setOpen(false);
      button.current?.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const i = items.indexOf(document.activeElement as HTMLElement);
      items[(i + step + items.length) % items.length]?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const pick = (fn: () => void) => () => {
    setOpen(false);
    button.current?.focus();
    fn();
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys belong to the menu inside
    <div className="loop-menu" ref={root} onKeyDown={onKeyDown} data-no-drag>
      <button
        ref={button}
        type="button"
        className="quiet icon-only"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`More for ${title}`}
        title="Archive or delete this loop"
        onClick={() => setOpen((o) => !o)}
      >
        <MoreIcon />
      </button>
      {open && (
        <div className="loop-menu-list" role="menu" aria-label={title}>
          <button type="button" role="menuitem" onClick={pick(onArchive)}>
            Archive
            <small>Off Home, with everything kept. Restore it any time.</small>
          </button>
          <button type="button" role="menuitem" className="is-delete" onClick={pick(onDelete)}>
            Delete…
            <small>To the Trash, after one question.</small>
          </button>
        </div>
      )}
    </div>
  );
}

// ── Deleting ────────────────────────────────────────────────────────────────────────────────

export function DeleteSheet({
  loop,
  say,
  onClose,
  onDeleted,
}: {
  loop: Pick<ProjectSummary, 'name' | 'title'>;
  say: (s: Said) => void;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [facts, setFacts] = useState<DeleteFacts>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    api()
      .loops!.beforeDelete(loop.name)
      .then(setFacts, (e) => setError(messageOf(e)));
  }, [loop.name]);
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(cleanError(e));
      setBusy(false);
    }
  };
  const remove = () =>
    act(async () => {
      const gone = await api().loops!.delete(loop.name);
      say({
        text: `“${gone.title}” is in the Trash.`,
        ...(gone.booking && { actions: [offCalendar(loop.name, gone.booking.id)] }),
      });
      onDeleted();
    });
  return (
    <Sheet
      title={`Delete “${loop.title}”?`}
      className="delete-sheet"
      onClose={busy ? () => {} : onClose}
    >
      {facts && (
        <ul className="delete-lines">
          {deleteLines(facts).map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
      {error && (
        <p className="delete-error" role="alert">
          {error}
        </p>
      )}
      <SheetActions>
        {facts && !facts.archived && (
          <button
            type="button"
            className="quiet delete-instead"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await archiveLoop(loop, say);
                onDeleted();
              })
            }
          >
            Archive it instead
          </button>
        )}
        <button type="button" className="quiet" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="danger"
          disabled={!facts || busy}
          aria-busy={busy || undefined}
          onClick={() => void remove()}
        >
          Move to Trash
        </button>
      </SheetActions>
    </Sheet>
  );
}

// ── The archived loops ──────────────────────────────────────────────────────────────────────

export function ArchivedSheet({
  loops,
  onRestore,
  onDelete,
  onClose,
}: {
  loops: ArchivedLoop[];
  onRestore: (l: ArchivedLoop) => Promise<void>;
  onDelete: (l: ArchivedLoop) => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  return (
    <Sheet title="Archived loops" className="archived-sheet" onClose={onClose}>
      <p className="archived-note">
        Off Home and at rest: Claude doesn’t work on these or remind you about them. Everything in
        them is kept.
      </p>
      <ul className="archived-list">
        {loops.map((l) => (
          <li key={l.name}>
            <span>
              <b>{l.title}</b>
              {l.at && <small>Archived {formatDay(l.at)}</small>}
            </span>
            <button
              type="button"
              className="quiet small"
              disabled={busy}
              aria-label={`Restore ${l.title}`}
              onClick={async () => {
                setBusy(true);
                setError(undefined);
                try {
                  await onRestore(l);
                } catch (e) {
                  setError(e);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Restore
            </button>
            <button
              type="button"
              className="quiet small danger-quiet"
              disabled={busy}
              aria-label={`Delete ${l.title}`}
              onClick={() => onDelete(l)}
            >
              Delete…
            </button>
          </li>
        ))}
      </ul>
      <ErrorNote error={error} fallback="Couldn’t restore it. Try again." />
    </Sheet>
  );
}
