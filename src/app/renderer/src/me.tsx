import { useEffect, useRef, useSyncExternalStore } from 'react';
import {
  type Appearance,
  colorOf,
  DEFAULT_APPEARANCE,
  type LookStyle,
  toAppearance,
} from '../../../core/appearance';
import type { Me } from '../../shared/ipc';
import { NOISE, smoothLevel } from '../../shared/self-level';
import { reducedMotion } from './motion';

/**
 * The person's own tile when the camera is off: their look (#23), by default their initial on a
 * sky disc, like a call app's avatar, instead of the word "You". The name comes from the Mac
 * account; the look from `~/InTheLoop/config.json`, so it's the same in every meeting and loop.
 */

let me: Me = { name: '', appearance: DEFAULT_APPEARANCE };
let pending: Promise<void> | undefined;
// A look picked before the saved one arrived is newer, so the arrival doesn't undo it.
let chosen = false;
const listeners = new Set<() => void>();

function publish(next: Me): void {
  me = next;
  paint(next.appearance);
  for (const l of listeners) l();
}

/**
 * The look's colour, as `--you` (and `--you-deep`, the shade the disc fades to) on the page, so
 * everything in the person's colour follows it: their disc, their tile's frame, the pin chip.
 */
function paint(a: Appearance): void {
  const c = colorOf(a.color);
  const root = document.documentElement.style;
  root.setProperty('--you', c.hex);
  root.setProperty('--you-deep', c.deep);
}

function load(): Promise<void> {
  pending ??= (window.inloop.getMe?.() ?? Promise.resolve(me))
    .then((m) =>
      publish({
        name: typeof m?.name === 'string' ? m.name.trim() : '',
        appearance: chosen ? me.appearance : toAppearance(m?.appearance),
      }),
    )
    .catch(() => undefined);
  return pending;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  void load();
  return () => listeners.delete(fn);
}

const snapshot = () => me;

/** The person, loaded once: their name ('' until it's known) and their look. */
export function useMe(): Me {
  return useSyncExternalStore(subscribe, snapshot);
}

/** The person's full name, or '' until it's known (or if the Mac doesn't say). */
export function useMyName(): string {
  return useMe().name;
}

/** Their look now, for code that isn't a component (what's sent to the stage page). */
export const currentAppearance = (): Appearance => me.appearance;

/**
 * Changes the look everywhere at once and saves it as the default for every future meeting. If
 * saving fails, the look still changes for now.
 */
export function saveAppearance(patch: Partial<Appearance>): void {
  const appearance = toAppearance({ ...me.appearance, ...patch });
  chosen = true;
  publish({ ...me, appearance });
  void window.inloop
    .setMe?.({ appearance })
    .then((m) => {
      // A newer choice made while this one saved wins.
      if (m && me.appearance === appearance)
        publish({ ...me, appearance: toAppearance(m.appearance) });
    })
    .catch(() => undefined);
}

export const firstName = (name: string) => name.split(/\s+/)[0] ?? '';

/** The first letter a person would write for their name ("Jack" → "J"), or '' without one. */
export function initialOf(name: string): string {
  const first = [...firstName(name)].find((c) => /\p{L}|\p{N}/u.test(c));
  return first ? first.toLocaleUpperCase() : '';
}

export function MyAvatar({
  className,
  level = 0,
  hearing = false,
  style,
}: {
  className: string;
  /** Mic level 0–1: the look moves with your voice. */
  level?: number;
  hearing?: boolean;
  /** Shows this look instead of the saved one (the picker's previews). */
  style?: LookStyle;
}) {
  const { name, appearance } = useMe();
  const look = style ?? appearance.style;
  const initial = initialOf(name);
  const ref = useSmoothedLevel(level);
  return (
    <span
      ref={ref}
      className={`my-avatar look-${look} ${className}${hearing ? ' hearing' : ''}`}
      role="img"
      aria-label={name ? `${name}, camera off` : 'You, camera off'}
    >
      {look === 'bloom' ? (
        <span className="bloom" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      ) : (
        initial || <PersonGlyph />
      )}
    </span>
  );
}

function useSmoothedLevel(level: number) {
  const ref = useRef<HTMLSpanElement>(null);
  const target = useRef(level);
  const cur = useRef(0);
  const frame = useRef(0);
  target.current = level;
  useEffect(() => {
    let last = performance.now();
    const step = (now: number) => {
      const goal = Math.min(target.current, 1);
      cur.current = reducedMotion()
        ? goal < NOISE
          ? 0
          : goal
        : smoothLevel(cur.current, goal, Math.min(now - last, 100));
      last = now;
      ref.current?.style.setProperty('--lvl', cur.current.toFixed(3));
      frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame.current);
    };
  }, []);
  return ref;
}

function PersonGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="44%" height="44%" aria-hidden="true">
      <circle cx="12" cy="8.5" r="4" fill="currentColor" />
      <path d="M4.5 20.5c.8-4 3.9-6.5 7.5-6.5s6.7 2.5 7.5 6.5z" fill="currentColor" />
    </svg>
  );
}
