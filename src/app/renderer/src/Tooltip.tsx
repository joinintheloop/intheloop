/**
 * The window's one tooltip (N3), for icon buttons: the control bar, the stage's bar, the panel's
 * close. A button opts in with `data-tip="Mute"` (and `data-tip-key="⌘D"` for its shortcut); its
 * `aria-label` still names it for VoiceOver. After a 400 ms rest under the pointer, or on keyboard
 * focus, a small dark label appears above it (below, near the top edge), as in Meet. It never
 * shows during a press, and Esc or any key hides it. One layer serves the whole window, so a
 * button needs no wrapper and keeps its place in the layout.
 */
import { useEffect, useRef, useState } from 'react';

const DELAY_MS = 400;

interface Tip {
  text: string;
  shortcut: string;
  x: number;
  y: number;
  below: boolean;
}

const tipTarget = (t: EventTarget | null) =>
  t instanceof Element ? t.closest<HTMLElement>('[data-tip]') : null;

export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const target = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const hide = () => {
      clearTimeout(timer.current);
      target.current = null;
      setTip(null);
    };
    const show = (el: HTMLElement, delay: number) => {
      clearTimeout(timer.current);
      target.current = el;
      timer.current = setTimeout(() => {
        if (target.current !== el || !el.isConnected) return;
        const text = el.dataset.tip;
        if (!text) return;
        const r = el.getBoundingClientRect();
        const below = r.top < 56;
        setTip({
          text,
          shortcut: el.dataset.tipKey ?? '',
          x: r.left + r.width / 2,
          y: below ? r.bottom + 8 : r.top - 8,
          below,
        });
      }, delay);
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const el = tipTarget(e.target);
      if (el === target.current) return;
      if (!el) return hide();
      // Moving from one tipped button to the next shows the next at once, as a toolbar does.
      show(el, tip ? 0 : DELAY_MS);
    };
    const out = (e: PointerEvent) => {
      const el = tipTarget(e.target);
      if (el && !el.contains(e.relatedTarget as Node | null)) hide();
    };
    const focusIn = (e: FocusEvent) => {
      const el = tipTarget(e.target);
      if (el?.matches(':focus-visible')) show(el, DELAY_MS);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') hide();
    };
    window.addEventListener('pointerover', over, true);
    window.addEventListener('pointerout', out, true);
    window.addEventListener('pointerdown', hide, true);
    window.addEventListener('focusin', focusIn, true);
    window.addEventListener('focusout', hide, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener('pointerover', over, true);
      window.removeEventListener('pointerout', out, true);
      window.removeEventListener('pointerdown', hide, true);
      window.removeEventListener('focusin', focusIn, true);
      window.removeEventListener('focusout', hide, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('blur', hide);
    };
  }, [tip]);

  // Kept inside the window: measured after it renders, then nudged in from the edges.
  const box = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);
  // Re-measured whenever the tip moves.
  useEffect(() => {
    const w = box.current?.offsetWidth ?? 0;
    if (!tip || !w) return setShift(0);
    const left = tip.x - w / 2;
    setShift(
      left < 8
        ? 8 - left
        : left + w > window.innerWidth - 8
          ? window.innerWidth - 8 - (left + w)
          : 0,
    );
  }, [tip]);

  if (!tip) return null;
  return (
    <div
      ref={box}
      className={`tooltip${tip.below ? ' below' : ''}`}
      role="tooltip"
      style={{ left: tip.x + shift, top: tip.y }}
    >
      {tip.text}
      {tip.shortcut && <kbd>{tip.shortcut}</kbd>}
    </div>
  );
}
