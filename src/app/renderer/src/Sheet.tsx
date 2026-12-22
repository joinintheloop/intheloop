/**
 * The window's one sheet (S1, S2, K4): a titled card over a dimmed window, with × at its top
 * right, a body that scrolls, and a footer that doesn't, holding the actions right-aligned as a
 * Mac sheet does ([Cancel] [Primary]). Focus moves in when it opens (the first field, else the
 * sheet itself), Tab stays inside, Esc closes it, and focus goes back where it was. The window
 * behind is inert while it's up. The trace viewer follows the same rules through `useDialog`.
 *
 * Content puts its buttons in the footer with <SheetActions>; outside a sheet (the same form on
 * Home's first-run card) they render where they are.
 */
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon } from './icons';

/** Inside a sheet: its footer (null until it has mounted). Outside one: undefined. */
const Footer = createContext<{ slot: HTMLElement | null } | undefined>(undefined);

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
/** A field to type in comes first; a dialog that opens on one is ready to use. */
const FIELD =
  'input:not([disabled]):not([type="hidden"]):not([type="radio"]):not([type="checkbox"]), textarea:not([disabled])';

/**
 * Modal focus for a dialog (Codex 01, 02): on open, everything outside it goes inert and focus
 * moves in (to `initial`'s first field, else the dialog itself); Tab and Shift-Tab stay inside;
 * Esc closes it, once, before anything underneath sees the key; on close, the rest of the window
 * comes back and focus returns to whatever had it. Returns the dialog's onKeyDown.
 */
export function useDialog(
  box: React.RefObject<HTMLElement | null>,
  onClose: () => void,
  initial = '',
): (e: React.KeyboardEvent) => void {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Inert every sibling on the way up to <body>: the dialog may be portalled or in the tree.
    const made: Element[] = [];
    for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) {
      for (const sib of node.parentElement?.children ?? []) {
        if (sib !== node && !sib.hasAttribute('inert') && sib.tagName !== 'SCRIPT') {
          sib.setAttribute('inert', '');
          made.push(sib);
        }
      }
    }
    const first = initial ? el.querySelector<HTMLElement>(`${initial} :is(${FIELD})`) : null;
    (first ?? el).focus({ preventScroll: true });
    // Esc with focus outside the dialog (a field inside it disappeared), in the capture phase so
    // the meeting's own Esc (stop Claude) never runs as well.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (el.contains(e.target as Node) && e.target !== el) return;
      // Focus is in another dialog opened over this one (Settings ⌘, over the New project
      // sheet): that one's Esc, not this one's.
      if (e.target instanceof Element && e.target.closest('[role="dialog"]') && e.target !== el)
        return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      for (const sib of made) sib.removeAttribute('inert');
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [box, initial]);

  return (e: React.KeyboardEvent) => {
    const el = box.current;
    if (!el) return;
    if (e.key === 'Escape' && !e.defaultPrevented) {
      // Handled here, once: a meeting or a menu underneath never sees it. An inline editor or a
      // menu inside the dialog takes its own Esc first and stops it reaching here.
      e.preventDefault();
      e.stopPropagation();
      close.current();
      return;
    }
    if (e.key !== 'Tab') return;
    const all = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (x) => x.offsetParent !== null || x === document.activeElement,
    );
    if (!all.length) return;
    const first = all[0]!;
    const last = all[all.length - 1]!;
    const at = document.activeElement;
    if (e.shiftKey && (at === first || at === el)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (at === last || at === el)) {
      e.preventDefault();
      first.focus();
    }
  };
}

export function Sheet({
  title,
  onClose,
  children,
  className,
  eyebrow,
  busy,
}: {
  title: string;
  onClose: () => void;
  /** Something that can't be left half done is under way: Esc, × and the backdrop wait for it. */
  busy?: boolean;
  children: React.ReactNode;
  className?: string;
  /** A small line over the title, for a sheet with a header of its own (the new loop). */
  eyebrow?: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [foot, setFoot] = useState<HTMLDivElement | null>(null);
  const titleId = useId();
  const close = busy ? () => {} : onClose;
  const onKeyDown = useDialog(box, close, '.sheet-body');

  return createPortal(
    // Clicking the dimmed window closes the sheet, as Esc does.
    // biome-ignore lint/a11y/noStaticElementInteractions: the backdrop is a mouse convenience
    <div className="sheet-back" role="presentation" onClick={close}>
      <div
        ref={box}
        className={`sheet${className ? ` ${className}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <header className="sheet-head">
          {eyebrow ? (
            <div className="sheet-titles">
              <p className="sheet-eyebrow">{eyebrow}</p>
              <h2 id={titleId}>{title}</h2>
            </div>
          ) : (
            <h2 id={titleId}>{title}</h2>
          )}
          <button
            type="button"
            className="sheet-close icon-only"
            aria-label="Close"
            data-tip="Close"
            data-tip-key="Esc"
            disabled={busy}
            onClick={close}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="sheet-body">
          <Footer.Provider value={{ slot: foot }}>{children}</Footer.Provider>
        </div>
        <div className="sheet-foot" ref={setFoot} />
      </div>
    </div>,
    document.body,
  );
}

/** A sheet's actions, in its fixed footer; outside a sheet, right where they are. */
export function SheetActions({ children }: { children: React.ReactNode }) {
  const sheet = useContext(Footer);
  if (!sheet) return <>{children}</>;
  return sheet.slot ? createPortal(children, sheet.slot) : null;
}
