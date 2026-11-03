import { useEffect, useRef, useState } from 'react';
import { LOOK_COLORS, LOOK_STYLES } from '../../../core/appearance';
import { MyAvatar, saveAppearance, useMe } from './me';

/**
 * "Your look" on the pre-join tile (#23), where Meet keeps "Apply visual effects" and FaceTime its
 * Memoji: a small button that opens a card of three looks and six colours. A pick shows on the
 * tile at once and is saved as the default for every future meeting; there's nothing to confirm.
 */
export function YourLook() {
  const [open, setOpen] = useState(false);
  const { appearance } = useMe();
  const card = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  // Opened from the keyboard, Esc puts focus back on the button; opened with a click it lets go,
  // so no ring is left behind (K3).
  const byKeyboard = useRef(false);
  // Esc, a click anywhere else, or tabbing away closes it, like a menu. It opens on the look
  // you have, so the arrows and Space start from there (Codex 05).
  useEffect(() => {
    if (!open) return;
    card.current?.querySelector<HTMLElement>('.pj-look-style[aria-pressed="true"]')?.focus();
    const inside = (t: EventTarget | null) =>
      card.current?.contains(t as Node) || button.current?.contains(t as Node);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      if (byKeyboard.current) button.current?.focus();
      else (document.activeElement as HTMLElement | null)?.blur();
    };
    const onDown = (e: PointerEvent) => {
      if (!inside(e.target)) setOpen(false);
    };
    const onFocus = (e: FocusEvent) => {
      if (!inside(e.target)) setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('focusin', onFocus, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('focusin', onFocus, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`pj-look-button${open ? ' open' : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={(e) => {
          byKeyboard.current = e.detail === 0;
          setOpen(!open);
        }}
      >
        {/* What it changes: a tiny copy of your tile (P5), not an "effects" sparkle. */}
        <span aria-hidden="true" className="pj-look-chip-wrap">
          <MyAvatar className="pj-look-chip" />
        </span>
        Your look
      </button>
      {open && (
        <div ref={card} className="pj-look" role="dialog" aria-label="Your look">
          <p className="pj-look-copy">
            Shows when your camera is off, in every meeting. Your pointer uses this colour too.
          </p>
          <fieldset className="pj-look-styles">
            <legend className="sr-only">Look</legend>
            {LOOK_STYLES.map((s) => (
              <button
                key={s.id}
                type="button"
                className="pj-look-style"
                aria-pressed={appearance.style === s.id}
                onClick={() => saveAppearance({ style: s.id })}
              >
                <MyAvatar className="pj-look-avatar" style={s.id} />
                <span>{s.name}</span>
              </button>
            ))}
          </fieldset>
          <fieldset className="pj-look-colors">
            <legend className="sr-only">Colour</legend>
            {LOOK_COLORS.map((c) => (
              <button
                key={c.id}
                type="button"
                className="pj-look-color"
                aria-pressed={appearance.color === c.id}
                aria-label={c.name}
                data-tip={c.name}
                style={{ '--swatch': c.hex } as React.CSSProperties}
                onClick={() => saveAppearance({ color: c.id })}
              />
            ))}
          </fieldset>
        </div>
      )}
    </>
  );
}
