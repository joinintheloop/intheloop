import type { CSSProperties } from 'react';
import { clockPoint, OPEN_O, openOGeom } from '../../shared/open-o';

/**
 * The new-loop flow's small pictures (ADR-055, Oct 31 addendum), all drawn from the Open O
 * (ADR-060): o's with the brand's stroke (0.19 of the diameter), the break at half past one, and
 * one rule for colour: sage is Claude, the amber dot is you. A role is a little scene of the two
 * (the board: three o's across a table from you; the intern: a small o and a dot at every step),
 * and a template is the thing it makes, drawn with the same pen.
 *
 * Colours come from CSS on the `.glyph` (`--g-claude`, `--g-you`, `--g-soft`), so a glyph on a
 * dark field or a picked card changes with it.
 */

const B = 96;
const f = (n: number) => n.toFixed(2);

/** An open o: the arc with the brand's break at half past one, and the dot in it (unless `bare`). */
function Loop({
  cx,
  cy,
  d,
  bare,
  sw,
}: {
  cx: number;
  cy: number;
  d: number;
  bare?: boolean;
  /** A stroke of its own, for loops drawn inside each other with one pen. */
  sw?: number;
}) {
  const g = openOGeom(d, d <= 32 ? OPEN_O.clearSmall : OPEN_O.clear, sw);
  const [x0, y0] = clockPoint(OPEN_O.theta + g.half, g.rc, cx, cy);
  const [x1, y1] = clockPoint(OPEN_O.theta - g.half + 360, g.rc, cx, cy);
  const [dx, dy] = clockPoint(OPEN_O.theta, g.rc, cx, cy);
  return (
    <>
      <path
        className="g-claude"
        d={`M${f(x0)} ${f(y0)}A${f(g.rc)} ${f(g.rc)} 0 1 1 ${f(x1)} ${f(y1)}`}
        strokeWidth={g.sw}
      />
      {!bare && <circle className="g-you-fill" cx={dx} cy={dy} r={g.rd} />}
    </>
  );
}

/** A whole o, in the brand's stroke: one of Claude's people. */
function Ring({
  cx,
  cy,
  d,
  soft,
  sw = OPEN_O.stroke * d,
}: {
  cx: number;
  cy: number;
  d: number;
  soft?: boolean;
  sw?: number;
}) {
  return (
    <circle
      className={soft ? 'g-soft' : 'g-claude'}
      cx={cx}
      cy={cy}
      r={(d - sw) / 2}
      strokeWidth={sw}
    />
  );
}

/** You: the amber dot, the size the brand gives it next to a stroke of `sw`. */
const You = ({ cx, cy, sw = 5 }: { cx: number; cy: number; sw?: number }) => (
  <circle className="g-you-fill" cx={cx} cy={cy} r={(OPEN_O.dot * sw) / 2} />
);

const ROLE_ART: Record<string, () => React.ReactNode> = {
  // You're the board: you at the head of the table, and Claude's one big lap, done.
  ceo: () => (
    <>
      <You cx={48} cy={16} sw={9} />
      <path className="g-soft" d="M24 31H72" strokeWidth={5} />
      <Loop cx={48} cy={64} d={48} sw={6} bare />
      <path className="g-claude" d="M38 64L45 71L59 57" strokeWidth={5} />
    </>
  ),
  // The advisory panel: three o's across a table, and you in front of them, presenting.
  board: () => (
    <>
      <Ring cx={22} cy={36} d={22} />
      <Ring cx={48} cy={28} d={22} />
      <Ring cx={74} cy={36} d={22} />
      <path className="g-soft" d="M14 58H82" strokeWidth={5} />
      <You cx={48} cy={76} sw={8} />
    </>
  ),
  // The steps Claude set with you; you on the first, and the next one marked out.
  manager: () => (
    <>
      <path className="g-claude" d="M12 80H34V62H54V44H74" strokeWidth={5} />
      <Ring cx={74} cy={24} d={24} />
      <You cx={23} cy={70} sw={8} />
    </>
  ),
  // Two o's side by side, overlapping; you in the middle, where it's decided.
  collaborator: () => (
    <>
      <Ring cx={34} cy={48} d={48} sw={6} />
      <Ring cx={62} cy={48} d={48} sw={6} />
      <You cx={48} cy={48} sw={7} />
    </>
  ),
  // Claude goes the whole loop and comes back with proof; you close it.
  employee: () => (
    <>
      <Loop cx={48} cy={48} d={64} sw={7} />
      <path className="g-claude" d="M37 49L45 57L60 41" strokeWidth={6} />
    </>
  ),
  // A small o, and a check-in with you at every short step.
  intern: () => (
    <>
      <Ring cx={16} cy={60} d={20} />
      <path className="g-claude" d="M30 56L36 52M50 46L56 42M70 36L76 32" strokeWidth={5} />
      <You cx={43} cy={48} sw={7} />
      <You cx={63} cy={38} sw={7} />
      <You cx={83} cy={28} sw={7} />
    </>
  ),
};

const TEMPLATE_ART: Record<string, () => React.ReactNode> = {
  // Someone's own loop: a page of their notes, with the dot where they left off.
  page: () => (
    <>
      <rect className="g-claude" x={22} y={14} width={52} height={68} rx={9} strokeWidth={5} />
      <path className="g-soft" d="M34 34H62M34 46H62M34 58H50" strokeWidth={4} />
      <You cx={60} cy={58} sw={6} />
    </>
  ),
  open: () => <Loop cx={48} cy={48} d={60} />,
  // Someone else's work behind, your own copy laid over it, and you on it (ADR-065).
  'starting-point': () => (
    <>
      <rect className="g-soft" x={12} y={10} width={46} height={58} rx={9} strokeWidth={5} />
      <rect
        className="g-claude"
        x={36}
        y={28}
        width={46}
        height={58}
        rx={9}
        strokeWidth={5}
        style={{ fill: 'var(--g-paper, #fffdf9)' }}
      />
      <path className="g-soft" d="M47 47H71M47 59H65" strokeWidth={4} />
      <You cx={70} cy={73} sw={6} />
    </>
  ),
  // A page in a window, and you at its button.
  website: () => (
    <>
      <rect className="g-claude" x={14} y={20} width={68} height={56} rx={9} strokeWidth={5} />
      <path className="g-claude" d="M14 34H82" strokeWidth={4} />
      <path className="g-soft" d="M26 48H58M26 58H48" strokeWidth={4} />
      <You cx={66} cy={64} sw={5.6} />
    </>
  ),
  // A mark on a card, tilted the way a sample sits on a desk.
  brand: () => (
    <>
      <rect
        className="g-soft"
        x={18}
        y={22}
        width={60}
        height={52}
        rx={8}
        strokeWidth={4}
        transform="rotate(-8 48 48)"
      />
      <Loop cx={48} cy={48} d={34} />
    </>
  ),
  // A month, and the day.
  event: () => (
    <>
      <rect className="g-claude" x={18} y={24} width={60} height={54} rx={9} strokeWidth={5} />
      <path className="g-claude" d="M34 16V28M62 16V28" strokeWidth={5} />
      <path
        className="g-soft"
        d="M32 46h.01M48 46h.01M64 46h.01M32 62h.01M64 62h.01"
        strokeWidth={6}
      />
      <You cx={48} cy={62} sw={6} />
    </>
  ),
  // From a small idea to the whole loop.
  business: () => (
    <>
      <Ring cx={20} cy={70} d={14} />
      <Ring cx={40} cy={60} d={22} />
      <Loop cx={68} cy={42} d={36} />
    </>
  ),
  // Three columns, rising, and you on top of the last.
  'financial-model': () => (
    <>
      <path className="g-soft" d="M14 80H82" strokeWidth={4} />
      <path className="g-claude" d="M28 70V56M48 70V44M68 70V32" strokeWidth={9} />
      <You cx={68} cy={17} sw={6} />
    </>
  ),
  // A winding road to the goal.
  coaching: () => (
    <>
      <path className="g-soft" d="M14 78C40 78 26 52 50 52S62 34 70 30" strokeWidth={5} />
      <Loop cx={74} cy={24} d={26} />
      <Ring cx={16} cy={78} d={14} />
    </>
  ),
  board: () => ROLE_ART.board!(),
  // Rings that grow, each a lap of practice.
  hobby: () => (
    <>
      <Loop cx={48} cy={48} d={72} sw={7} />
      <Loop cx={48} cy={48} d={50} sw={7} bare />
      <Loop cx={48} cy={48} d={28} sw={7} bare />
    </>
  ),
};

/** Who's who in a glyph, for anyone who can't see it: said once, on the card. */
export function Glyph({
  kind,
  id,
  size = 56,
  className,
  style,
}: {
  kind: 'role' | 'template';
  id: string;
  size?: number | string;
  className?: string;
  style?: CSSProperties;
}) {
  const art =
    (kind === 'role' ? ROLE_ART[id] : (TEMPLATE_ART[id] ?? ROLE_ART[id])) ?? TEMPLATE_ART.open!;
  const dim = typeof size === 'number' ? `${size}px` : size;
  return (
    <svg
      className={`glyph glyph-${kind}${className ? ` ${className}` : ''}`}
      viewBox={`0 0 ${B} ${B}`}
      style={{ width: dim, height: dim, ...style }}
      aria-hidden="true"
    >
      {art()}
    </svg>
  );
}

/**
 * How often Claude checks in, as dots along a line: one for the board (when you present), five
 * for the intern (before every step). The dots are you, so they're amber.
 */
export function Rhythm({ n, of = 5 }: { n: number; of?: number }) {
  const w = 120;
  const xs = Array.from({ length: n }, (_, i) =>
    n === 1 ? w - 10 : 10 + (i * (w - 20)) / (n - 1),
  );
  return (
    <svg className="rhythm" viewBox={`0 0 ${w} 12`} aria-hidden="true" data-n={n} data-of={of}>
      <path className="rhythm-line" d={`M4 6H${w - 4}`} />
      {xs.map((x) => (
        <circle key={x} className="rhythm-dot" cx={x} cy={6} r={4} />
      ))}
    </svg>
  );
}

/** What you decide, as three dots: one for taste and the big calls, three for everything. */
export function Say({ n }: { n: 1 | 2 | 3 }) {
  return (
    <svg className="say-dots" viewBox="0 0 40 12" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <circle key={i} className={i < n ? 'on' : 'off'} cx={6 + i * 14} cy={6} r={4.2} />
      ))}
    </svg>
  );
}

/** Where each step size stops along the loop, as a share of one lap (the break is the end). */
export const STEP_STOPS: Record<string, number> = { small: 0.3, day: 0.62, v1: 1 };

/**
 * The step size as a lap of the loop: Claude sets off from the break and goes round; the stops
 * are where it checks in with you, and the dot (you) waits at the one picked. A finished first
 * version is the whole lap, so its stop is the break itself: the dot sits where the brand puts
 * it, and the loop reads as closed (`closing` sweeps the rest of the lap in).
 */
export function StepLoop({ at, closing }: { at?: string | undefined; closing?: boolean }) {
  const C = 100;
  const sw = 14;
  const g = openOGeom(176, OPEN_O.clear, sw);
  const a0 = OPEN_O.theta + g.half;
  const aEnd = OPEN_O.theta + 360 - g.half;
  const p = (a: number) => clockPoint(a, g.rc, C, C).map(f).join(' ');
  // The road is the arc; the dot's path runs on into the break, where a finished lap ends.
  const road = `M${p(a0)}A${f(g.rc)} ${f(g.rc)} 0 1 1 ${p(aEnd)}`;
  const start = clockPoint(a0, g.rc, C, C);
  const share = (360 - 2 * g.half) / (360 - g.half);
  const t = at ? (STEP_STOPS[at] ?? 0) : 0;
  const done = Math.min(1, t / share);
  return (
    <svg
      className={`step-loop${closing ? ' closing' : ''}`}
      viewBox="0 0 200 200"
      aria-hidden="true"
    >
      <path className="step-road" d={road} pathLength={1} strokeWidth={sw} />
      <path
        className="step-done"
        d={road}
        pathLength={1}
        strokeWidth={sw}
        style={{ strokeDasharray: `${done.toFixed(3)} 2` }}
      />
      {Object.entries(STEP_STOPS)
        .filter(([id]) => id !== 'v1')
        .map(([id, s]) => {
          const [x, y] = clockPoint(a0 + (360 - g.half) * s, g.rc, C, C);
          return (
            <circle
              key={id}
              className={`step-stop${at && s <= t ? ' passed' : ''}`}
              cx={x}
              cy={y}
              r={sw * 0.3}
            />
          );
        })}
      {/* Turned round the centre rather than moved along a path, so it travels the arc in
          WebKit too (CSS motion paths on SVG aren't reliable there). */}
      <g
        className="step-you-turn"
        style={{ transform: `rotate(${((360 - g.half) * t).toFixed(1)}deg)` }}
      >
        <circle className="step-you" cx={start[0]} cy={start[1]} r={g.rd} />
      </g>
    </svg>
  );
}

/**
 * Settings' pane icons, with the same pen at sidebar size: a 24-unit grid, round ends, one stroke
 * weight for the whole set (a little heavier than the cards', since they're drawn at 16 to 20 px),
 * in a 16-unit optical box, sage for the thing, and the amber dot only where it means you: About
 * me, and the brand's own o at the foot.
 */
const PANE_SW = 2.2;
const PANE_ART: Record<string, () => React.ReactNode> = {
  // You: the dot, with shoulders.
  'about-me': () => (
    <>
      <path className="g-claude" d="M4.6 20.6C4.6 16.5 7.9 13.9 12 13.9S19.4 16.5 19.4 20.6" />
      <circle className="g-you-fill" cx={12} cy={7.4} r={4} />
    </>
  ),
  // Work you've done before: a loop gone round once, with a clock's hands (the break is where it
  // came back to). Not two loops: that's Connected tools.
  pastwork: () => (
    <>
      <Loop cx={12} cy={12} d={18} sw={PANE_SW} bare />
      <path className="g-claude" d="M12 7.6V12L14.8 13.8" />
    </>
  ),
  // Signing in to Claude: a key, its bow one of the brand's o's.
  account: () => (
    <>
      <Ring cx={8.5} cy={12} d={11} sw={PANE_SW} />
      <path className="g-claude" d="M14 12H20M17 12V15M20 12V14.5" />
    </>
  ),
  // Two o's linked, the back one paler so the front one passes over it.
  tools: () => (
    <>
      <Ring cx={14.6} cy={9.4} d={11.5} sw={PANE_SW} soft />
      <Ring cx={9.4} cy={14.6} d={11.5} sw={PANE_SW} />
    </>
  ),
  // Levels, as the pre-join's meter draws a voice.
  audio: () => <path className="g-claude" d="M4.5 9.5V14.5M9.5 6V18M14.5 3.5V20.5M19.5 8V16" />,
  // A phone. No dot: the pane is about the device, and amber is kept for you.
  phone: () => (
    <>
      <rect className="g-claude" x={6} y={3} width={12} height={18} rx={3.2} />
      <path className="g-claude" d="M10.6 17.4H13.4" />
    </>
  ),
  // A flask, for things still being tried out.
  beta: () => (
    <path
      className="g-claude"
      d="M9 3.6H15M10.2 3.6V9.4L5.4 17.8C4.7 19.1 5.6 20.6 7.1 20.6H16.9C18.4 20.6 19.3 19.1 18.6 17.8L13.8 9.4V3.6M7.6 15.4H16.4"
    />
  ),
  // The Open O: In the Loop itself, in the same pen as the rest.
  about: () => <Loop cx={12} cy={12} d={18} sw={PANE_SW} />,
};

/** A Settings pane's icon (Settings.tsx), drawn for its tile in the sidebar and its header. */
export function PaneGlyph({ id, size = 18 }: { id: string; size?: number }) {
  const art = PANE_ART[id] ?? PANE_ART.about!;
  return (
    <svg
      className="glyph glyph-pane"
      viewBox="0 0 24 24"
      style={{ width: size, height: size }}
      strokeWidth={PANE_SW}
      aria-hidden="true"
    >
      {art()}
    </svg>
  );
}
