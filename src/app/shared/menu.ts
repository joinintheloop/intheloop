/**
 * The keyboard for the window's one menu button (N1), as a pure function the component and the
 * tests share. It follows a macOS pop-up button and the WAI listbox pattern: arrows, Enter or
 * Space open it on the chosen item; inside, arrows move (without wrapping), Home and End jump,
 * typing a letter finds the next item that starts with it, Enter or Space chooses, Esc closes,
 * and Tab closes and lets focus move on.
 */

export interface MenuState {
  open: boolean;
  /** The highlighted item while open; -1 for none. */
  active: number;
}

export type MenuEffect =
  /** Nothing to do beyond the new state. */
  | 'none'
  /** Choose `state.active`, close, and put focus back on the button. */
  | 'choose'
  /** Closed without choosing; focus goes back to the button. */
  | 'close'
  /** Closed by Tab; focus moves on by itself. */
  | 'blur';

export interface MenuKeyResult {
  state: MenuState;
  effect: MenuEffect;
  /** The key was the menu's: the caller prevents its default and stops it propagating. */
  handled: boolean;
  /** The typeahead buffer after this key (letters typed within a moment of each other). */
  typed: string;
}

export interface MenuKeyContext {
  /** The items' labels, in order. */
  labels: readonly string[];
  /** The chosen item, or -1. */
  selected: number;
  /** Letters typed just before this key (the caller clears it after a pause). */
  typed?: string;
}

const clamp = (n: number, count: number) => Math.max(0, Math.min(count - 1, n));

/** The next item at or after `from` (wrapping) whose label starts with `query`; -1 if none. */
export function typeahead(labels: readonly string[], from: number, query: string): number {
  const q = query.toLocaleLowerCase();
  if (!q || !labels.length) return -1;
  for (let i = 0; i < labels.length; i++) {
    const at = (from + i) % labels.length;
    if (labels[at]!.toLocaleLowerCase().startsWith(q)) return at;
  }
  return -1;
}

export function menuKey(state: MenuState, key: string, ctx: MenuKeyContext): MenuKeyResult {
  const count = ctx.labels.length;
  const typed = ctx.typed ?? '';
  const result = (
    next: MenuState,
    effect: MenuEffect = 'none',
    handled = true,
    buffer = '',
  ): MenuKeyResult => ({ state: next, effect, handled, typed: buffer });

  if (!state.open) {
    if (!count) return result(state, 'none', false);
    const start = ctx.selected >= 0 ? ctx.selected : key === 'ArrowUp' ? count - 1 : 0;
    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ')
      return result({ open: true, active: start });
    return result(state, 'none', false);
  }

  switch (key) {
    case 'ArrowDown':
      return result({ open: true, active: state.active < 0 ? 0 : clamp(state.active + 1, count) });
    case 'ArrowUp':
      return result({
        open: true,
        active: state.active < 0 ? count - 1 : clamp(state.active - 1, count),
      });
    case 'Home':
    case 'PageUp':
      return result({ open: true, active: 0 });
    case 'End':
    case 'PageDown':
      return result({ open: true, active: count - 1 });
    case 'Enter':
    case ' ':
      // A space while typing a name is part of the name ("Mac m…").
      if (key === ' ' && typed) return typeKey(state, key, ctx, typed);
      return state.active >= 0
        ? result({ open: false, active: state.active }, 'choose')
        : result({ open: false, active: -1 }, 'close');
    case 'Escape':
      return result({ open: false, active: -1 }, 'close');
    case 'Tab':
      // Not handled: the browser moves focus on, and the menu closes behind it.
      return result({ open: false, active: -1 }, 'blur', false);
    default:
      if (key.length === 1) return typeKey(state, key, ctx, typed);
      return result(state, 'none', false);
  }
}

function typeKey(state: MenuState, key: string, ctx: MenuKeyContext, typed: string): MenuKeyResult {
  const buffer = typed + key;
  // A repeated single letter cycles through the items that start with it, as in a Mac menu.
  const cycling = buffer.length > 1 && [...buffer].every((c) => c === key);
  const query = cycling ? key : buffer;
  const from = cycling || buffer.length === 1 ? state.active + 1 : Math.max(state.active, 0);
  const hit = typeahead(ctx.labels, Math.max(from, 0) % Math.max(ctx.labels.length, 1), query);
  return {
    state: hit >= 0 ? { open: true, active: hit } : state,
    effect: 'none',
    handled: true,
    typed: buffer,
  };
}

/** The top and bottom of a box, in window pixels. */
export interface Span {
  top: number;
  bottom: number;
}

/**
 * Where an open menu goes: below its button unless there's more room above, inside `bounds` (the
 * window, or the nearest box that clips it, such as a sheet's scrolling body), and no taller than
 * the room it gets, so it scrolls instead of being cut off.
 */
export function placeMenu(
  button: Span,
  listHeight: number,
  bounds: Span,
  margin = 12,
): { up: boolean; maxHeight: number } {
  const below = bounds.bottom - button.bottom - margin;
  const above = button.top - bounds.top - margin;
  const up = listHeight > below && above > below;
  return { up, maxHeight: Math.max(0, Math.floor(up ? above : below)) };
}
