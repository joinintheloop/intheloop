import { useEffect, useState } from 'react';

/**
 * The person's own tile when the camera is off: their initial on a pine disc, like a call
 * app's avatar, instead of the word "You". The name comes from the Mac account.
 */

let pending: Promise<string> | undefined;
let known = '';

function loadName(): Promise<string> {
  pending ??= (window.inloop.getMe?.() ?? Promise.resolve({ name: '' }))
    .then((m) => {
      known = m.name.trim();
      return known;
    })
    .catch(() => '');
  return pending;
}

/** The person's full name, or '' until it's known (or if the Mac doesn't say). */
export function useMyName(): string {
  const [name, setName] = useState(known);
  useEffect(() => {
    let alive = true;
    void loadName().then((n) => alive && setName(n));
    return () => {
      alive = false;
    };
  }, []);
  return name;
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
}: {
  className: string;
  /** Mic level 0–1: a soft ring grows with your voice. */
  level?: number;
  hearing?: boolean;
}) {
  const name = useMyName();
  const initial = initialOf(name);
  return (
    <span
      className={`my-avatar ${className}${hearing ? ' hearing' : ''}`}
      style={{ '--lvl': Math.min(level, 1) } as React.CSSProperties}
      role="img"
      aria-label={name ? `${name}, camera off` : 'You, camera off'}
    >
      {initial || <PersonGlyph />}
    </span>
  );
}

function PersonGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="44%" height="44%" aria-hidden="true">
      <circle cx="12" cy="8.5" r="4" fill="currentColor" />
      <path d="M4.5 20.5c.8-4 3.9-6.5 7.5-6.5s6.7 2.5 7.5 6.5z" fill="currentColor" />
    </svg>
  );
}
