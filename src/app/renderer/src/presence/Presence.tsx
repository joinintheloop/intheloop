import { useEffect, useRef, useState } from 'react';
import type { Presence as PresenceState } from '../../../shared/ipc';
import './option-1.css';
import './option-2.css';
import './option-3.css';
import './option-4.css';
import './option-5.css';
import './presence.css';

/**
 * How the AI appears in a meeting. Model-agnostic on purpose (any AI can use this harness), in
 * the app's soft-clay language. Five styles drawn by Codex; the person picks one, the clay orb
 * by default. Each has idle, listening, thinking and speaking motion, driven by `data-state` and
 * a `--level` (0..1) the app feeds from the mic or the voice.
 */

export const PRESENCE_STYLES = [
  {
    id: 'orb',
    name: 'Clay orb',
    blurb: 'A soft sphere that breathes, ripples and bounces with speech.',
  },
  {
    id: 'portrait',
    name: 'Portrait halo',
    blurb: 'The voice’s portrait, with a halo that carries the conversation.',
  },
  { id: 'petals', name: 'Sound petals', blurb: 'Rounded petals that open with the voice.' },
  { id: 'blob', name: 'Clay blob', blurb: 'A warm form that leans in and reshapes as it talks.' },
  {
    id: 'pebbles',
    name: 'Pebbles',
    blurb: 'Three pebbles that take turns with the rhythm of speech.',
  },
] as const;
export type PresenceStyle = (typeof PRESENCE_STYLES)[number]['id'];

const KEY = 'inloop.presence';
export function savedPresenceStyle(): PresenceStyle {
  try {
    const v = localStorage.getItem(KEY);
    return PRESENCE_STYLES.some((s) => s.id === v) ? (v as PresenceStyle) : 'orb';
  } catch {
    return 'orb';
  }
}
export function savePresenceStyle(s: PresenceStyle): void {
  try {
    localStorage.setItem(KEY, s);
  } catch {
    // Not remembered; the clay orb shows next time.
  }
}

const PETALS: [number, number, number, string?][] = [
  [0, -28, 0.8],
  [23, -17, 1.05],
  [29, 9, 0.65],
  [13, 29, 0.9, '#d4bd8f'],
  [-13, 29, 0.75],
  [-29, 9, 1.1],
  [-23, -17, 0.85],
];

function Stage({ style, face }: { style: PresenceStyle; face?: string }) {
  switch (style) {
    case 'orb':
      return (
        <>
          <div className="orb-ring" />
          <div className="orb-ring second" />
          <div className="orb-orbit" />
          <div className="orb-body" />
        </>
      );
    case 'portrait':
      return (
        <>
          <div className="portrait-halo" />
          <div className="portrait-arc" />
          <div className="portrait-shell">{face && <img src={face} alt="" />}</div>
        </>
      );
    case 'petals':
      return (
        <div className="petals">
          {PETALS.map(([x, y, gain, clay]) => (
            <div
              key={`${x},${y}`}
              className="petal"
              style={
                {
                  '--x': `${x}px`,
                  '--y': `${y}px`,
                  '--gain': gain,
                  ...(clay && { '--clay': clay }),
                } as React.CSSProperties
              }
            >
              <span className="petal-clay" />
            </div>
          ))}
        </div>
      );
    case 'blob':
      return (
        <div className="blob-float">
          <div className="blob-clay" />
        </div>
      );
    case 'pebbles':
      return (
        <div className="pebbles">
          <div className="pebble" />
          <div className="pebble" />
          <div className="pebble" />
        </div>
      );
  }
}

const CLASS: Record<PresenceStyle, string> = {
  orb: 'presence-1',
  portrait: 'presence-2',
  petals: 'presence-3',
  blob: 'presence-4',
  pebbles: 'presence-5',
};

/**
 * The AI's presence, filling its container. `level` is the person's mic level while listening;
 * while speaking, a natural-looking envelope stands in for the voice's own level.
 */
export function Presence({
  style,
  state,
  level = 0,
  face,
}: {
  style: PresenceStyle;
  state: PresenceState;
  level?: number;
  face?: string;
}) {
  const voice = useSpeechEnvelope(state === 'speaking');
  const shown = state === 'speaking' ? voice : state === 'listening' ? Math.min(level * 6, 1) : 0;
  return (
    <div
      className={`presence-host ${CLASS[style]}`}
      data-state={state}
      style={{ '--level': shown.toFixed(3) } as React.CSSProperties}
      aria-hidden="true"
    >
      <div className="presence-stage">
        <Stage style={style} {...(face && { face })} />
      </div>
    </div>
  );
}

/** Syllable-like peaks with short pauses between phrases, smoothed. Zero when not speaking. */
function useSpeechEnvelope(on: boolean): number {
  const [v, setV] = useState(0);
  const target = useRef(0);
  useEffect(() => {
    // Reduced motion: the forms hold still, so there's nothing to animate.
    const still =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!on || still) {
      setV(on ? 0.4 : 0);
      return;
    }
    let raf = 0;
    let next = 0;
    let pauseUntil = 0;
    let cur = 0;
    const tick = (t: number) => {
      if (t > next) {
        if (t > pauseUntil && Math.random() < 0.08) {
          pauseUntil = t + 250 + Math.random() * 350;
          target.current = 0.05;
        } else if (t > pauseUntil) {
          target.current = 0.35 + Math.random() * 0.65;
        }
        next = t + 90 + Math.random() * 110;
      }
      cur += (target.current - cur) * 0.25;
      setV(cur);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [on]);
  return v;
}
