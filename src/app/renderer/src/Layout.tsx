/**
 * The meeting's layout choices: the ⋯ menu in the control bar, which holds "Hide self-view",
 * where Claude presents, Claude's voice, how the app listens and the trace, and the drag that
 * moves the tiles to another corner of the stage. Also the bar's idle fade and the meeting's one
 * toast. The rules live in `shared/layout.ts` and `shared/meeting-ui.ts`.
 */
import { useEffect, useRef, useState } from 'react';
import { type Corner, type MeetingLayout, snapCorner } from '../../shared/layout';
import { IDLE_MS } from '../../shared/meeting-ui';

const Svg = ({ children }: { children: React.ReactNode }) => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
    {children}
  </svg>
);

export const MoreIcon = () => (
  <Svg>
    <circle cx="6" cy="12" r="1.9" fill="currentColor" />
    <circle cx="12" cy="12" r="1.9" fill="currentColor" />
    <circle cx="18" cy="12" r="1.9" fill="currentColor" />
  </Svg>
);
/**
 * The ⋯ button and the small menu above it, as in Meet's "More options". Esc or a click outside
 * closes it; while it's open, Esc and the arrow keys belong to the menu rather than the meeting
 * (which would otherwise stop Claude or go to the next step).
 */
export function MoreMenu(props: {
  layout: MeetingLayout;
  onLayout: (next: MeetingLayout) => void;
  /** How the app listens, with the mic's status line under it; left out without the mic. */
  listening?: React.ReactNode;
  /** Where Claude presents: off, it's the orb on the stage; on, its own tile (the fallback). */
  presenter?: { tile: boolean; onToggle: () => void };
  /** Claude's voice (the bar's speaker button before wave 2): off, you read the replies. */
  voice?: { on: boolean; onToggle: () => void };
  /** Opens the trace ("What Claude did"), which left the bar for ⌘⇧D and this menu. */
  onTrace?: () => void;
  /** A quiet line at the menu's foot: plan usage, while no limit is close. */
  foot?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  // Opened from the keyboard, Esc puts focus back on ⋯; opened with a click, it lets go, so no
  // focus ring is left on the button (K3).
  const byKeyboard = useRef(false);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    // Tabbing out of the menu closes it, as a popover does.
    const onFocus = (e: FocusEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // The menu's keys are its own only while focus is in it.
      if (!root.current?.contains(document.activeElement)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        if (byKeyboard.current) button.current?.focus();
        else (document.activeElement as HTMLElement | null)?.blur();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        byKeyboard.current = true;
        e.preventDefault();
        e.stopPropagation();
        const items = [
          ...(root.current?.querySelectorAll<HTMLButtonElement>('.more-menu button') ?? []),
        ];
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        const step = e.key === 'ArrowDown' ? 1 : -1;
        items[(at + step + items.length) % items.length]?.focus();
        return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') e.stopPropagation();
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('focusin', onFocus, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('focusin', onFocus, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  useEffect(() => {
    if (open) root.current?.querySelector<HTMLButtonElement>('.more-menu button')?.focus();
  }, [open]);

  const set = (patch: Partial<MeetingLayout>) => props.onLayout({ ...props.layout, ...patch });

  return (
    <div className="more" ref={root}>
      <button
        ref={button}
        type="button"
        className={`round${open ? ' on' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="More options"
        data-tip="More options"
        onClick={(e) => {
          // detail is 0 for Enter or Space on the button.
          byKeyboard.current = e.detail === 0;
          setOpen((o) => !o);
        }}
      >
        <MoreIcon />
      </button>
      {open && (
        <div className="more-menu" role="dialog" aria-label="More options">
          <button
            type="button"
            aria-pressed={!props.layout.selfView}
            className="more-toggle"
            onClick={() => set({ selfView: !props.layout.selfView })}
          >
            <span>Hide self-view</span>
            <i aria-hidden="true" />
          </button>
          {props.presenter && (
            <button
              type="button"
              aria-pressed={props.presenter.tile}
              className="more-toggle"
              onClick={props.presenter.onToggle}
            >
              <span>
                Claude in its tile
                <small>
                  {props.presenter.tile ? 'Claude presents from a tile' : 'Claude is on the stage'}
                </small>
              </span>
              <i aria-hidden="true" />
            </button>
          )}
          {props.voice && (
            <button
              type="button"
              aria-pressed={props.voice.on}
              className="more-toggle"
              onClick={props.voice.onToggle}
            >
              <span>
                Claude's voice
                <small>{props.voice.on ? 'Claude talks' : 'Off: you read the replies'}</small>
              </span>
              <i aria-hidden="true" />
            </button>
          )}
          {props.listening && (
            <>
              <hr />
              <p className="more-head">Listening</p>
              {props.listening}
            </>
          )}
          {props.onTrace && (
            <>
              <hr />
              <button
                type="button"
                className="more-item"
                onClick={() => {
                  setOpen(false);
                  props.onTrace?.();
                }}
              >
                <span>What Claude did and why</span>
                <kbd>⌘⇧D</kbd>
              </button>
            </>
          )}
          {props.foot && <div className="more-foot">{props.foot}</div>}
        </div>
      )}
    </div>
  );
}

/**
 * Drag the tiles to another corner of the stage, as FaceTime's picture in picture: they follow
 * the pointer, and on release snap to the corner nearest where it let go. A press on a button
 * inside (Claude's orb, to stop it) stays a click.
 */
export function useTileDrag(
  corner: Corner,
  onCorner: (corner: Corner) => void,
  stage: React.RefObject<HTMLElement | null>,
) {
  const [d, setD] = useState({ x: 0, y: 0 });
  const start = useRef<{ x: number; y: number; id: number } | null>(null);

  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, a, input')) return;
    start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const s = start.current;
    if (s?.id === e.pointerId) setD({ x: e.clientX - s.x, y: e.clientY - s.y });
  };
  const end = (e: React.PointerEvent<HTMLElement>) => {
    const s = start.current;
    if (!s || s.id !== e.pointerId) return;
    start.current = null;
    setD({ x: 0, y: 0 });
    // A cancelled drag (the window lost the pointer) goes back where it was.
    if (e.type === 'pointercancel') return;
    const box = stage.current?.getBoundingClientRect();
    if (!box) return;
    const next = snapCorner(corner, { startX: s.x, startY: s.y, x: e.clientX, y: e.clientY }, box);
    if (next !== corner) onCorner(next);
  };

  const moved = d.x !== 0 || d.y !== 0;
  return {
    dragging: moved,
    style: moved
      ? ({ transform: `translate(${d.x}px, ${d.y}px)` } as React.CSSProperties)
      : undefined,
    handlers: { onPointerDown, onPointerMove, onPointerUp: end, onPointerCancel: end },
  };
}

/**
 * Whether the pointer and keyboard have been still for a while (M3), so the control bar can fade
 * as Meet's does. Moving over the work counts too: the page is in a frame whose pointer events
 * don't reach this window, so anything it posts (it reports what you hover) wakes the bar.
 */
export function useIdle(enabled: boolean, frame: React.RefObject<HTMLIFrameElement | null>) {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setIdle(false);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wake = () => {
      setIdle(false);
      clearTimeout(timer);
      timer = setTimeout(() => setIdle(true), IDLE_MS);
    };
    const fromFrame = (e: MessageEvent) => {
      if (e.source && e.source === frame.current?.contentWindow) wake();
    };
    const events = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'focusin'] as const;
    for (const ev of events) window.addEventListener(ev, wake, { capture: true, passive: true });
    window.addEventListener('message', fromFrame);
    wake();
    return () => {
      clearTimeout(timer);
      for (const ev of events) window.removeEventListener(ev, wake, { capture: true });
      window.removeEventListener('message', fromFrame);
    };
  }, [enabled, frame]);
  return idle;
}

export interface ToastNote {
  /** A new id is a new toast: its timer starts again. */
  id: string;
  text: React.ReactNode;
  action?: { label: string; run: () => void };
  ms?: number;
}

/**
 * The meeting's one toast (M10, M20): a short line at the bar's left, over the clock, for a few
 * seconds, as Meet's notices sit at the bottom left. One at a time; a newer one replaces it, and
 * its action dismisses it.
 */
export function Toast({ note, onDone }: { note: ToastNote; onDone: () => void }) {
  const done = useRef(onDone);
  done.current = onDone;
  // A new note (a new object) starts the timer again.
  useEffect(() => {
    const t = setTimeout(() => done.current(), note.ms ?? 6000);
    return () => clearTimeout(t);
  }, [note]);
  return (
    <div className="toast" role="status">
      <span className="toast-text">{note.text}</span>
      {note.action && (
        <button
          type="button"
          className="toast-action"
          onClick={() => {
            note.action?.run();
            done.current();
          }}
        >
          {note.action.label}
        </button>
      )}
    </div>
  );
}
