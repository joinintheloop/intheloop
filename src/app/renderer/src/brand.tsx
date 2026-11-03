import { useEffect, useRef } from 'react';
import { clockPoint, OPEN_O, openODash, openOGeom, WORDMARK } from '../../shared/open-o';
import {
  hopFrames,
  ORB_EASE,
  ORB_MOTION,
  spring,
  springSettle,
  toKeyframes,
} from '../../shared/orb-motion';

/**
 * The brand in the app (ADR-060): the Open O mark and the wordmark, drawn from the same
 * geometry as the icons (`shared/open-o.ts`, generated from brand/tools/openo.py).
 *
 * The mark has three states, and one gesture:
 * - `rest`: the loop open at half past one, the dot waiting in the break (a meeting, the brand).
 * - `working`: Claude is working; the loop turns slowly with the dot riding in its break.
 * - `closed`: decided; the arc has swept shut round the dot, still never touching it.
 * - `close`: the gesture, played once when the mark mounts or `play` changes: the dot settles,
 *   the arc sweeps shut on the orb's spring, then a small hop. Reduced motion: a cross-fade.
 *
 * Colours come from CSS (`.oo` in styles.css): sage for the arc, amber for the dot, and the
 * `mono` tone draws both in the current text colour (the spinner, where amber would be noise).
 */

const BOX = 100;
const D = 84;
const C = BOX / 2;

export type OpenOState = 'rest' | 'working' | 'closed' | 'close';

export function OpenO({
  size = 24,
  state = 'rest',
  tone = 'brand',
  play,
  className,
  label,
}: {
  /** px, or any CSS length (the spinner uses 0.9em). */
  size?: number | string;
  state?: OpenOState;
  tone?: 'brand' | 'mono';
  /** For `close`: a new value plays the gesture again. */
  play?: unknown;
  className?: string;
  /** Leave empty for decoration (it's then hidden from assistive tech). */
  label?: string;
}) {
  const small = typeof size === 'number' ? size <= 32 : true;
  const open = openOGeom(D, small ? OPEN_O.clearSmall : OPEN_O.clear);
  const shut = openOGeom(D, OPEN_O.clearClosed);
  const rest = state === 'closed' || state === 'close' ? shut : open;
  const dash = openODash(rest);
  const [dx, dy] = clockPoint(OPEN_O.theta, open.rc, C, C);
  const svg = useRef<SVGSVGElement>(null);

  // Plays on mount and again when `play` changes (the geometry is fixed for a size).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `play` is the replay trigger
  useEffect(() => {
    if (state !== 'close') return;
    const el = svg.current;
    const arc = el?.querySelector<SVGCircleElement>('.oo-arc');
    const dot = el?.querySelector<SVGCircleElement>('.oo-dot');
    const hop = el?.querySelector<SVGGElement>('.oo-hop');
    if (!el || !arc || !dot || !hop) return;
    const a = openODash(open);
    const b = openODash(shut);
    const anims: Animation[] = [];
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      anims.push(el.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: ORB_MOTION.fadeIn }));
      return () => {
        for (const x of anims) x.cancel();
      };
    }
    // The dot settles into the break first.
    anims.push(
      dot.animate(
        [
          { transform: 'scale(1.25)', opacity: 0.6 },
          { transform: 'scale(1)', opacity: 1 },
        ],
        { duration: 220, easing: ORB_EASE, fill: 'backwards' },
      ),
    );
    // Then the arc sweeps shut round it, on the orb's spring (it overshoots a hair, never onto
    // the dot: the closed clearance is bigger than the overshoot).
    const settle = springSettle();
    const n = 14;
    const frames: Keyframe[] = [];
    for (let i = 0; i <= n; i++) {
      const k = spring((settle * i) / n);
      frames.push({
        offset: i / n,
        strokeDasharray: `${(a.dash + (b.dash - a.dash) * k).toFixed(2)} ${a.circ.toFixed(2)}`,
        transform: `rotate(${(a.rotate + (b.rotate - a.rotate) * k).toFixed(2)}deg)`,
      });
    }
    anims.push(
      arc.animate(frames, {
        duration: settle * 1000,
        delay: 160,
        easing: 'linear',
        fill: 'backwards',
      }),
    );
    // Then the small hop: the orb's decision hop, in the mark's own units (14% of its size).
    anims.push(
      // Half the blob's squash and stretch: a ring that squashes as much as clay looks rubbery.
      hop.animate(
        toKeyframes(
          hopFrames({ x: 0, y: 0 }, 14, 1).map((f) => ({
            ...f,
            along: 1 + (f.along - 1) / 2,
            across: 1 + (f.across - 1) / 2,
          })),
        ),
        {
          duration: ORB_MOTION.celebrate,
          delay: 160 + settle * 1000 * 0.7,
          easing: 'linear',
        },
      ),
    );
    return () => {
      for (const x of anims) x.cancel();
    };
  }, [state, play]);

  const dim = typeof size === 'number' ? `${size}px` : size;
  return (
    <svg
      ref={svg}
      className={`oo oo-${tone} oo-${state}${className ? ` ${className}` : ''}`}
      viewBox={`0 0 ${BOX} ${BOX}`}
      style={{ width: dim, height: dim }}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <g className="oo-hop">
        <g className="oo-turn">
          <circle
            className="oo-arc"
            cx={C}
            cy={C}
            r={open.rc}
            strokeWidth={open.sw}
            strokeDasharray={`${dash.dash.toFixed(2)} ${dash.circ.toFixed(2)}`}
            style={{ transform: `rotate(${dash.rotate.toFixed(2)}deg)` }}
          />
          <circle className="oo-dot" cx={dx} cy={dy} r={open.rd} />
        </g>
      </g>
    </svg>
  );
}

/**
 * The wordmark, "in the loop", in the surface's ink with the open o in sage and amber. Without a
 * `height`, CSS sizes it (its aspect ratio is set). Never under 96 px wide: use the mark instead.
 */
export function Wordmark({ height, className }: { height?: number; className?: string }) {
  const g = openOGeom(WORDMARK.outer, OPEN_O.wordClear, WORDMARK.stroke, OPEN_O.wordDot);
  const r1 = (WORDMARK.outer - WORDMARK.stroke) / 2;
  const a0 = OPEN_O.theta + g.half;
  const a1 = OPEN_O.theta - g.half + 360;
  const [x0, y0] = clockPoint(a0, g.rc, WORDMARK.o2, WORDMARK.cy);
  const [x1, y1] = clockPoint(a1, g.rc, WORDMARK.o2, WORDMARK.cy);
  const [dx, dy] = clockPoint(OPEN_O.theta, g.rc, WORDMARK.o2, WORDMARK.cy);
  const f = (n: number) => n.toFixed(1);
  return (
    <svg
      className={`wordmark${className ? ` ${className}` : ''}`}
      viewBox={`0 0 ${WORDMARK.w} ${WORDMARK.h}`}
      style={{
        aspectRatio: `${WORDMARK.w} / ${WORDMARK.h}`,
        ...(height !== undefined && { height, width: (height * WORDMARK.w) / WORDMARK.h }),
      }}
      role="img"
      aria-label="In the Loop"
    >
      <g className="wm-ink">
        {WORDMARK.glyphs.map((gl) => (
          <path key={gl.x} d={gl.d} transform={`translate(${gl.x} ${WORDMARK.base}) scale(1 -1)`} />
        ))}
        <circle
          cx={WORDMARK.o1}
          cy={WORDMARK.cy}
          r={r1}
          fill="none"
          stroke="currentColor"
          strokeWidth={WORDMARK.stroke}
        />
      </g>
      <path
        className="wm-arc"
        d={`M${f(x0)} ${f(y0)}A${f(g.rc)} ${f(g.rc)} 0 1 1 ${f(x1)} ${f(y1)}`}
        fill="none"
        strokeWidth={WORDMARK.stroke}
        strokeLinecap="round"
      />
      <circle className="wm-dot" cx={dx} cy={dy} r={g.rd} />
    </svg>
  );
}
