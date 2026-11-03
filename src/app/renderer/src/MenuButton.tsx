/**
 * The window's one menu button (N1): a pill that names the current choice, and a menu of the
 * others under it, like a macOS pop-up button. It replaces WebKit's <select> wherever a person
 * picks one thing from a list (devices, voices, the page on stage, the trace's project). The
 * keyboard lives in `shared/menu.ts`.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { type MenuState, menuKey, placeMenu, type Span } from '../../shared/menu';
import { CheckIcon, ChevronIcon } from './icons';

export interface MenuOption<T extends string = string> {
  value: T;
  /** What the button and the menu show. */
  label: string;
  /** A dimmed note after the label in the menu ("System default"). */
  hint?: string;
  /** Items with the same group sit under one heading, in the order given. */
  group?: string;
}

const TYPEAHEAD_MS = 700;
/** The tallest a menu gets when there's room (the stylesheet's max-height). */
const LIST_MAX_PX = 320;

/** The window, narrowed to the nearest ancestor that clips what overflows it (a sheet's body). */
function clipBounds(el: HTMLElement | null): Span {
  let top = 0;
  let bottom = window.innerHeight;
  for (let node = el?.parentElement; node && node !== document.body; node = node.parentElement) {
    const o = getComputedStyle(node).overflowY;
    if (o !== 'visible') {
      const r = node.getBoundingClientRect();
      top = Math.max(top, r.top);
      bottom = Math.min(bottom, r.bottom);
    }
  }
  return { top, bottom };
}

export function MenuButton<T extends string>(props: {
  /** The accessible name of what's being picked ("Microphone"). */
  label: string;
  value: T;
  options: readonly MenuOption<T>[];
  onChange: (value: T) => void;
  /** Shown before the value, inside the pill. */
  icon?: React.ReactNode;
  /** Shown when the value isn't one of the options. */
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  /** A tooltip on the button (N3), for a compact one that shows no label. */
  tip?: string;
}) {
  const { options } = props;
  const [state, setState] = useState<MenuState>({ open: false, active: -1 });
  const [place, setPlace] = useState<{ up: boolean; maxHeight?: number }>({ up: false });
  const typed = useRef('');
  const typedAt = useRef(0);
  // Opened from the keyboard, focus goes back to the button on close; from a click, it doesn't
  // need to, so no ring is left behind (K3).
  const byKeyboard = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const selected = options.findIndex((o) => o.value === props.value);
  const current = options[selected];
  const labels = options.map((o) => o.label);

  const close = (refocus: boolean) => {
    setState({ open: false, active: -1 });
    typed.current = '';
    if (refocus) button.current?.focus();
  };
  const choose = (i: number) => {
    const o = options[i];
    close(byKeyboard.current);
    if (o && o.value !== props.value) props.onChange(o.value);
  };
  const openAt = (active: number, keyboard: boolean) => {
    byKeyboard.current = keyboard;
    setState({ open: true, active });
  };

  // Open: focus the list (it owns the keys), flip above the button when there's no room below,
  // and keep the highlighted item in view.
  useLayoutEffect(() => {
    if (!state.open) return;
    // Opened inside something that clips (a sheet's scrolling body), the menu must fit in there.
    const b = button.current?.getBoundingClientRect();
    const h = Math.min(list.current?.scrollHeight ?? 0, LIST_MAX_PX);
    if (b) {
      const p = placeMenu(b, h, clipBounds(root.current));
      setPlace({ up: p.up, maxHeight: Math.min(p.maxHeight, LIST_MAX_PX) });
    }
    list.current?.focus({ preventScroll: true });
  }, [state.open]);
  useEffect(() => {
    if (!state.open || state.active < 0) return;
    list.current
      ?.querySelector<HTMLElement>(`[data-index="${state.active}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [state.open, state.active]);

  // A click anywhere else closes it, without taking focus anywhere.
  useEffect(() => {
    if (!state.open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  });

  const onKey = (e: React.KeyboardEvent) => {
    const now = Date.now();
    if (now - typedAt.current > TYPEAHEAD_MS) typed.current = '';
    const r = menuKey(state, e.key, { labels, selected, typed: typed.current });
    if (r.handled) {
      // The menu's keys stop here: Esc doesn't also close a sheet or stop Claude, arrows don't
      // move the meeting on.
      e.preventDefault();
      e.stopPropagation();
    }
    typed.current = r.typed;
    if (r.typed) typedAt.current = now;
    // Moving through the menu with the keys makes it a keyboard visit, wherever it began.
    if (state.open && r.handled && r.effect === 'none') byKeyboard.current = true;
    if (!state.open && r.state.open) {
      openAt(r.state.active, true);
      return;
    }
    if (r.effect === 'choose') choose(r.state.active);
    else if (r.effect === 'close') close(byKeyboard.current);
    else if (r.effect === 'blur') close(false);
    else setState(r.state);
  };

  // Group headings, in the order the groups first appear.
  const rows: ({ kind: 'group'; name: string } | { kind: 'item'; i: number })[] = [];
  let group: string | undefined;
  options.forEach((o, i) => {
    if (o.group && o.group !== group) rows.push({ kind: 'group', name: o.group });
    group = o.group;
    rows.push({ kind: 'item', i });
  });

  return (
    <div
      ref={root}
      className={`menu-button${state.open ? ' open' : ''}${props.className ? ` ${props.className}` : ''}`}
    >
      <button
        ref={button}
        type="button"
        className="mb-trigger"
        aria-haspopup="listbox"
        aria-expanded={state.open}
        aria-controls={state.open ? `${id}-list` : undefined}
        aria-label={`${props.label}: ${current?.label ?? props.placeholder ?? 'none'}`}
        data-tip={state.open ? undefined : props.tip}
        disabled={props.disabled || options.length === 0}
        onClick={(e) => {
          if (state.open) close(false);
          // detail is 0 for a keyboard "click" (Enter or Space on the button).
          else openAt(Math.max(selected, 0), e.detail === 0);
        }}
        onKeyDown={onKey}
      >
        {props.icon && (
          <span className="mb-icon" aria-hidden="true">
            {props.icon}
          </span>
        )}
        <span className="mb-value">{current?.label ?? props.placeholder ?? ''}</span>
        <span className="mb-chevron" aria-hidden="true">
          <ChevronIcon dir="down" size={14} />
        </span>
      </button>
      {state.open && (
        <div
          ref={list}
          id={`${id}-list`}
          className={`mb-list${place.up ? ' up' : ''}`}
          style={place.maxHeight ? { maxHeight: place.maxHeight } : undefined}
          role="listbox"
          aria-label={props.label}
          tabIndex={-1}
          aria-activedescendant={state.active >= 0 ? `${id}-${state.active}` : undefined}
          onKeyDown={onKey}
        >
          {rows.map((r) =>
            r.kind === 'group' ? (
              <div key={`g-${r.name}`} className="mb-group" role="presentation">
                {r.name}
              </div>
            ) : (
              // The list owns the keys (aria-activedescendant); an item only takes the pointer.
              // biome-ignore lint/a11y/useKeyWithClickEvents: keys are handled by the listbox
              <div
                key={options[r.i]!.value}
                id={`${id}-${r.i}`}
                data-index={r.i}
                role="option"
                tabIndex={-1}
                aria-selected={r.i === selected}
                className={`mb-option${r.i === state.active ? ' active' : ''}`}
                onPointerMove={() => {
                  if (state.active !== r.i) setState({ open: true, active: r.i });
                }}
                onClick={() => choose(r.i)}
              >
                <span className="mb-check" aria-hidden="true">
                  {r.i === selected && <CheckIcon size={14} />}
                </span>
                <span className="mb-label">{options[r.i]!.label}</span>
                {options[r.i]!.hint && <span className="mb-hint">{options[r.i]!.hint}</span>}
              </div>
            ),
          )}
        </div>
      )}
    </div>
  );
}
