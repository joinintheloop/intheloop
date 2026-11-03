/**
 * The orb's motion (#38, ADR-029 as revised): one small physics helper, so every move it makes
 * shares one character. Pure maths that turns "go from here to there" into keyframes for the Web
 * Animations API: transforms and opacity only, sampled once per move (never per frame).
 *
 * The character, in four rules:
 * - **Travel** is an arc with anticipation (a little crouch and lean back), stretch along the
 *   flight, a squash on landing and a spring that overshoots once and settles.
 * - **Hops** (starting to speak, hello, a decision) are short: 350 to 600 ms.
 * - **One spring** drives every settle, so the overshoot always feels the same.
 * - **Calm:** nothing loops except a soft breath, and reduced motion is a cross-fade.
 */

/** Motion tokens: durations in ms. The renderer's CSS mirrors the easing (`--orb-ease`). */
export const ORB_MOTION = {
  /** A hop in place as Claude starts to speak. */
  hop: 420,
  /** Travel between spots: scales with the distance, within these. */
  travelMin: 420,
  travelMax: 600,
  /** The bouncy hello on joining. */
  hello: 600,
  /** The little hop when a decision is made. */
  celebrate: 560,
  /** The loop drawing in after landing. */
  draw: 380,
  /** The spotlight fading in after landing, and out on take-off. */
  spot: 260,
  /** Reduced motion: out, then in, at the new spot. */
  fadeOut: 120,
  fadeIn: 180,
  /** One breath at rest; a quicker one while the voice plays. */
  breath: 3600,
  breathSpeaking: 2400,
  /** The dot going once round while thinking. */
  lap: 2400,
  /** Thinking and listening settle this long first, so the orb doesn't flicker between sentences. */
  settle: 350,
  /** Turn and listen: it stops where it is and turns towards you, this fast (under half a second). */
  turn: 300,
  /** A slower, smaller breath while it listens. */
  breathListening: 4400,
  /** Put it back: the dot runs backwards round once, and the loop unwinds. */
  rewind: 640,
  /** The spotlight gliding from one part to the next on a walk, as a share of the trip. */
  spotGlide: 0.9,
} as const;

/** The one spring: a little under-damped, so it overshoots once (about 8%) and settles. */
export const ORB_SPRING = { stiffness: 210, damping: 17, mass: 1 } as const;

/** The flight's ease, for CSS that moves alongside (the dot, the spotlight). */
export const ORB_EASE = 'cubic-bezier(.3,.7,.2,1)';

export interface Pt {
  x: number;
  y: number;
}

/** One keyframe of a move: where the orb's centre is, its squash and stretch, and its opacity. */
export interface OrbFrame {
  offset: number;
  x: number;
  y: number;
  /** Scale along the motion's direction and across it (1, 1 at rest). */
  along: number;
  across: number;
  /** The direction the squash and stretch line up with, in degrees. */
  angle: number;
  /** Overall size (the orb's own scale). */
  size: number;
  opacity?: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (n: number, p = 100) => Math.round(n * p) / p;

/**
 * The spring's step response at time t (seconds): 0 at the start, 1 at rest, overshooting once.
 * Closed form for an under-damped oscillator, so it's exact and cheap.
 */
export function spring(
  t: number,
  s: { stiffness: number; damping: number; mass: number } = ORB_SPRING,
): number {
  if (t <= 0) return 0;
  const w0 = Math.sqrt(s.stiffness / s.mass);
  const zeta = s.damping / (2 * Math.sqrt(s.stiffness * s.mass));
  if (zeta >= 1) return 1 - (1 + w0 * t) * Math.exp(-w0 * t);
  const wd = w0 * Math.sqrt(1 - zeta * zeta);
  return 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t));
}

/** How long the spring takes to come within 1% of rest, in seconds. */
export function springSettle(s = ORB_SPRING): number {
  for (let t = 0.02; t < 3; t += 0.01) {
    let calm = true;
    for (let u = t; u < t + 0.4; u += 0.02) if (Math.abs(spring(u, s) - 1) > 0.01) calm = false;
    if (calm) return round(t);
  }
  return 3;
}

/** A point on the arc from a to b, lifted by `lift` px at the top (a quadratic Bézier). */
export function arcPoint(a: Pt, b: Pt, lift: number, u: number): Pt {
  const c = { x: (a.x + b.x) / 2, y: Math.min(a.y, b.y) - lift };
  const v = 1 - u;
  return {
    x: v * v * a.x + 2 * v * u * c.x + u * u * b.x,
    y: v * v * a.y + 2 * v * u * c.y + u * u * b.y,
  };
}

/** How long a trip of `distance` px takes: farther is longer, always within one hop's span. */
export function travelDuration(distance: number): number {
  return Math.round(
    clamp(ORB_MOTION.travelMin + distance * 0.22, ORB_MOTION.travelMin, ORB_MOTION.travelMax),
  );
}

/** How high the arc rises for a trip: a hop, not a throw. */
export function arcLift(distance: number): number {
  return round(clamp(distance * 0.22, 14, 90), 10);
}

/** Smooth start and end for the flight (ease in-out), so the stretch peaks mid-air. */
const flight = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);

/**
 * A trip from a to b: anticipation (crouch and lean back), the arc with stretch along it, a squash
 * on landing, and the spring's overshoot past b before it settles. `size` scales from s0 to s1
 * on the way (the orb grows or shrinks to the next spot). Squash and stretch keep the area.
 */
export function travelFrames(
  a: Pt,
  b: Pt,
  s0 = 1,
  s1 = s0,
): { duration: number; frames: OrbFrame[] } {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const duration = travelDuration(dist);
  const lift = arcLift(dist);
  /** The flight's direction at u (the arc's tangent), in degrees, and as a unit vector. */
  const tangent = (u: number) => {
    const p = arcPoint(a, b, lift, Math.max(0, u - 0.01));
    const q = arcPoint(a, b, lift, Math.min(1, u + 0.01));
    const d = Math.hypot(q.x - p.x, q.y - p.y);
    return d > 1e-6
      ? {
          angle: round((Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI, 10),
          ux: (q.x - p.x) / d,
          uy: (q.y - p.y) / d,
        }
      : { angle: -90, ux: 0, uy: 0 };
  };
  const keep = (along: number) => ({ along: round(along), across: round(1 / along) });
  const start = tangent(0);
  const end = tangent(1);
  const frames: OrbFrame[] = [];
  // Anticipation: 0 to 14%. A crouch (short along the take-off, wide across) and a lean back.
  const T_ANT = 0.14;
  const T_LAND = 0.72;
  frames.push({ offset: 0, x: a.x, y: a.y, ...keep(1), angle: start.angle, size: s0 });
  frames.push({
    offset: T_ANT,
    x: round(a.x - start.ux * 5, 10),
    y: round(a.y - start.uy * 5 + 2, 10),
    ...keep(0.86),
    angle: start.angle,
    size: s0,
  });
  // Flight: 14% to 72%, along the arc, stretched along its direction, most of all mid-air.
  const steps = 7;
  for (let i = 1; i <= steps; i++) {
    const u = i / steps;
    const eu = flight(u);
    const p = arcPoint(a, b, lift, eu);
    frames.push({
      offset: round(T_ANT + (T_LAND - T_ANT) * u, 1000),
      x: round(p.x, 10),
      y: round(p.y, 10),
      // Touch-down squashes it against where it lands.
      ...keep(i === steps ? 0.84 : 1 + 0.16 * Math.sin(Math.PI * u)),
      angle: tangent(eu).angle,
      size: round(s0 + (s1 - s0) * eu, 1000),
    });
  }
  // Landing: 72% to 100%. The spring carries it a little past b and back (along the way it was
  // going), and the squash springs out to round, overshooting once into a slight stretch.
  const settle = springSettle();
  const springSteps = 6;
  for (let i = 1; i <= springSteps; i++) {
    const k = spring((settle * i) / springSteps);
    const over = Math.max(0, k - 1);
    frames.push({
      offset: round(T_LAND + (1 - T_LAND) * (i / springSteps), 1000),
      x: round(b.x + end.ux * over * 40, 10),
      y: round(b.y + end.uy * over * 40, 10),
      ...keep(1 - 0.16 * (1 - Math.min(1, k)) + over * 0.6),
      angle: end.angle,
      size: s1,
    });
  }
  frames[frames.length - 1] = {
    offset: 1,
    x: b.x,
    y: b.y,
    along: 1,
    across: 1,
    angle: end.angle,
    size: s1,
  };
  return { duration, frames };
}

/**
 * A hop in place: a crouch, a short jump with a stretch, a squash on landing, and the spring
 * settles it. `height` is how high it goes (px).
 */
export function hopFrames(at: Pt, height = 12, size = 1): OrbFrame[] {
  const f = (offset: number, dy: number, along: number): OrbFrame => ({
    offset,
    x: at.x,
    y: round(at.y - dy, 10),
    along: round(along),
    across: round(1 / along),
    // A vertical hop: "along" is up.
    angle: -90,
    size,
  });
  return [
    f(0, 0, 1),
    f(0.16, -2, 0.86),
    f(0.42, height, 1.12),
    f(0.66, 0, 0.88),
    f(0.82, 1.5, 1.05),
    f(1, 0, 1),
  ];
}

/** The hello: it pops in from nothing at its spot, overshoots once on the spring, then a small hop. */
export function helloFrames(at: Pt, size = 1): OrbFrame[] {
  const out: OrbFrame[] = [];
  const settle = springSettle();
  const n = 8;
  for (let i = 0; i <= n; i++) {
    const k = spring((settle * i) / n);
    out.push({
      offset: round((i / n) * 0.7, 1000),
      x: at.x,
      y: at.y,
      along: 1,
      across: 1,
      angle: -90,
      size: round(size * k, 1000),
      opacity: round(Math.min(1, (i / n) * 3), 100),
    });
  }
  // The hop's last bit, small: it's saying hello, not jumping about.
  out.push({
    offset: 0.82,
    x: at.x,
    y: round(at.y - 8, 10),
    along: 1.08,
    across: round(1 / 1.08),
    angle: -90,
    size,
    opacity: 1,
  });
  out.push({
    offset: 0.92,
    x: at.x,
    y: at.y,
    along: 0.92,
    across: round(1 / 0.92),
    angle: -90,
    size,
    opacity: 1,
  });
  out.push({ offset: 1, x: at.x, y: at.y, along: 1, across: 1, angle: -90, size, opacity: 1 });
  return out;
}

/** A decision was made: a slightly higher hop than speaking's. The dot pops alongside (renderer). */
export function celebrateFrames(at: Pt, size = 1): OrbFrame[] {
  return hopFrames(at, 20, size);
}

/** Reduced motion: no travel at all, the orb fades out where it was and in where it goes. */
export function fadeFrames(phase: 'out' | 'in'): Keyframe[] {
  return phase === 'out' ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 0 }, { opacity: 1 }];
}

/** The transform for a frame: move, then squash and stretch along its angle, then size. */
export function frameTransform(f: OrbFrame): string {
  const squash =
    f.along === 1 && f.across === 1
      ? ''
      : ` rotate(${f.angle}deg) scale(${f.along},${f.across}) rotate(${-f.angle}deg)`;
  return `translate(${f.x}px,${f.y}px)${squash} scale(${f.size})`;
}

/** Keyframes for the Web Animations API. */
export function toKeyframes(frames: OrbFrame[]): Keyframe[] {
  return frames.map((f) => ({
    offset: f.offset,
    transform: frameTransform(f),
    ...(f.opacity !== undefined && { opacity: f.opacity }),
  }));
}

// ── Where it sits ────────────────────────────────────────────────────────────────────────────

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The orb's diameter on a stage this wide: a confident presence, not a corner speck. */
export function orbSize(stageWidth: number): number {
  return Math.round(clamp(stageWidth * 0.058, 56, 88));
}

/**
 * Home: where it rests when there's nothing to point at. On the right, a third of the way
 * down, like a presenter standing beside the slide (clear of your self-view in the top corner
 * and of the captions at the bottom).
 */
export function homeSpot(stage: Box, size: number): Pt {
  const margin = Math.max(24, stage.w * 0.035);
  return {
    x: round(stage.x + stage.w - margin - size / 2, 10),
    y: round(stage.y + stage.h * 0.36, 10),
  };
}

/** Listening: it steps aside, lower and smaller, out of the way of what you're looking at. */
export function asideSpot(stage: Box, size: number): Pt {
  const margin = Math.max(18, stage.w * 0.022);
  return {
    x: round(stage.x + stage.w - margin - size / 2, 10),
    y: round(stage.y + stage.h * 0.62, 10),
  };
}

/**
 * Beside something it points at (`near`): off its upper right, never on it (a choice stays
 * visible and clickable), kept inside the stage.
 */
export function perchSpot(target: Box, stage: Box, size: number): Pt {
  const r = size / 2;
  let x = target.x + target.w + r + 8;
  let y = target.y - r * 0.4;
  if (x > stage.x + stage.w - r - 8) {
    x = Math.min(target.x + target.w - r, stage.x + stage.w - r - 8);
    y = target.y - r - 8;
  }
  if (y < stage.y + r + 6) y = Math.min(target.y + target.h + r + 8, stage.y + stage.h - r - 6);
  return { x: round(clamp(x, stage.x + r, stage.x + stage.w - r), 10), y: round(y, 10) };
}

/** A small lean towards something (your pointer's ring): a few px and a tilt, never more. */
export function leanToward(from: Pt, toward: Pt): { dx: number; dy: number; angle: number } {
  const dx = toward.x - from.x;
  const dy = toward.y - from.y;
  const d = Math.hypot(dx, dy);
  if (d < 1) return { dx: 0, dy: 0, angle: 0 };
  return {
    dx: round((dx / d) * 6, 10),
    dy: round((dy / d) * 6, 10),
    angle: round((Math.atan2(dy, dx) * 180) / Math.PI, 10),
  };
}

// ── The loop (Claude's ring on an element's border) ─────────────────────────────────────────

/**
 * The point a fraction f round a rounded rect, clockwise from the top edge's left end.
 */
export function perim(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  f: number,
): [number, number] {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  const sw = w - 2 * r;
  const sh = h - 2 * r;
  const arc = (Math.PI * r) / 2;
  const segs = [sw, arc, sh, arc, sw, arc, sh, arc];
  let d = (((f % 1) + 1) % 1) * segs.reduce((p, q) => p + q, 0);
  const arcPt = (cx: number, cy: number, a0: number, t: number): [number, number] => {
    const a = a0 + (t / (arc || 1)) * (Math.PI / 2);
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  };
  for (let k = 0; k < 8; k++) {
    if (d <= (segs[k] as number) || k === 7) {
      switch (k) {
        case 0:
          return [x + r + d, y];
        case 1:
          return arcPt(x + w - r, y + r, -Math.PI / 2, d);
        case 2:
          return [x + w, y + r + d];
        case 3:
          return arcPt(x + w - r, y + h - r, 0, d);
        case 4:
          return [x + w - r - d, y + h];
        case 5:
          return arcPt(x + r, y + h - r, Math.PI / 2, d);
        case 6:
          return [x, y + h - r - d];
        default:
          return arcPt(x + r, y + r, Math.PI, d);
      }
    }
    d -= segs[k] as number;
  }
  return [x, y];
}

/** Where the dot rests on a loop: the middle of the upper-right corner (the logo's spot). */
export function logoF(w: number, h: number, r: number): number {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  const sw = w - 2 * r;
  const sh = h - 2 * r;
  const arc = (Math.PI * r) / 2;
  const total = 2 * sw + 2 * sh + 4 * arc;
  return (sw + arc / 2) / (total || 1);
}

/** The loop as an SVG path that starts and ends at the logo spot, so it draws out of the dot. */
export function loopPath(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  /** Where it starts and ends, as a fraction round from the top edge's left end (default: the logo spot). */
  from?: number,
): { d: string; length: number } {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  if (from !== undefined && Math.abs(from - logoF(w, h, r)) > 1e-6)
    return loopPathFrom(x, y, w, h, r, from);
  const k = Math.SQRT1_2;
  const f = (n: number) => Math.round(n * 100) / 100;
  const sx = x + w - r + r * k;
  const sy = y + r - r * k;
  const a = (ex: number, ey: number) => `A${f(r)} ${f(r)} 0 0 1 ${f(ex)} ${f(ey)}`;
  const d = `M${f(sx)} ${f(sy)}${a(x + w, y + r)}V${f(y + h - r)}${a(x + w - r, y + h)}H${f(x + r)}${a(x, y + h - r)}V${f(y + r)}${a(x + r, y)}H${f(x + w - r)}${a(sx, sy)}`;
  const length = 2 * (w - 2 * r) + 2 * (h - 2 * r) + 2 * Math.PI * r;
  return { d, length };
}

/** The loop drawn from any point round it (the dot's resting place when the logo spot is covered). */
function loopPathFrom(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  from: number,
): { d: string; length: number } {
  const sw = w - 2 * r;
  const sh = h - 2 * r;
  const arc = (Math.PI * r) / 2;
  const segs = [sw, arc, sh, arc, sw, arc, sh, arc];
  const total = segs.reduce((p, q) => p + q, 0) || 1;
  const f = (n: number) => Math.round(n * 100) / 100;
  // Where each segment ends, clockwise from the top edge's left end.
  const ends: [number, number][] = [
    [x + w - r, y],
    [x + w, y + r],
    [x + w, y + h - r],
    [x + w - r, y + h],
    [x + r, y + h],
    [x, y + h - r],
    [x, y + r],
    [x + r, y],
  ];
  const to = (k: number, [ex, ey]: [number, number]) =>
    k % 2 ? `A${f(r)} ${f(r)} 0 0 1 ${f(ex)} ${f(ey)}` : `L${f(ex)} ${f(ey)}`;
  let d0 = (((from % 1) + 1) % 1) * total;
  let k = 0;
  while (k < 7 && d0 > (segs[k] as number)) {
    d0 -= segs[k] as number;
    k++;
  }
  const start = perim(x, y, w, h, r, from);
  let d = `M${f(start[0])} ${f(start[1])}${to(k, ends[k]!)}`;
  for (let j = 1; j < 8; j++) d += to((k + j) % 8, ends[(k + j) % 8]!);
  if (d0 > 0.01) d += to(k, start);
  return { d, length: 2 * sw + 2 * sh + 2 * Math.PI * r };
}

/** n+1 points once round a loop from the logo spot (or `from`): the dot's lap while thinking. */
export function orbitFrames(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  n: number,
  from?: number,
): [number, number][] {
  const start = from ?? logoF(w, h, r);
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) out.push(perim(x, y, w, h, r, start + i / n));
  return out;
}

/** n+1 points once round a circle (the dot orbiting the orb while it thinks). */
export function circleFrames(c: Pt, radius: number, n: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const a = -Math.PI / 4 + (i / n) * Math.PI * 2;
    out.push([round(c.x + radius * Math.cos(a), 10), round(c.y + radius * Math.sin(a), 10)]);
  }
  return out;
}

// ── Turn and listen ──────────────────────────────────────────────────────────────────────────

/**
 * Where it listens from: a short step from where it stopped towards you (your tile, or the type
 * box), never more than `maxStep` px, and kept inside the stage. It doesn't go to you: it stays
 * with the work and faces you, like someone turning round in their chair.
 */
export function listenSpot(from: Pt, toward: Pt, stage: Box, size: number, maxStep = 26): Pt {
  const dx = toward.x - from.x;
  const dy = toward.y - from.y;
  const d = Math.hypot(dx, dy);
  const step = Math.min(maxStep, d * 0.12);
  const r = size / 2 + 6;
  const x = d > 1 ? from.x + (dx / d) * step : from.x;
  const y = d > 1 ? from.y + (dy / d) * step : from.y;
  return {
    x: round(clamp(x, stage.x + r, stage.x + stage.w - r), 10),
    y: round(clamp(y, stage.y + r, stage.y + stage.h - r), 10),
  };
}

/**
 * The turn: from wherever it was caught (mid-flight, or the dot on a loop) to its listening spot.
 * No anticipation, no arc: it brakes (a squash along the way it was going), eases the last few
 * px and settles on the spring, growing or shrinking to its listening size on the way.
 */
export function turnFrames(a: Pt, b: Pt, s0: number, s1: number): OrbFrame[] {
  const angle =
    Math.hypot(b.x - a.x, b.y - a.y) > 0.5
      ? (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
      : -90;
  const at = (u: number) => ({
    x: round(a.x + (b.x - a.x) * u, 10),
    y: round(a.y + (b.y - a.y) * u, 10),
  });
  const keep = (along: number) => ({ along: round(along), across: round(1 / along) });
  const ang = round(angle, 10);
  const size = (u: number) => round(s0 + (s1 - s0) * u, 1000);
  return [
    { offset: 0, ...at(0), ...keep(1), angle: ang, size: s0 },
    // Braking: the body squashes against the stop.
    { offset: 0.22, ...at(0.35), ...keep(0.9), angle: ang, size: size(0.45) },
    { offset: 0.55, ...at(0.9), ...keep(1.05), angle: ang, size: size(0.9) },
    { offset: 0.8, ...at(1.02), ...keep(0.98), angle: ang, size: s1 },
    { offset: 1, ...at(1), along: 1, across: 1, angle: ang, size: s1 },
  ];
}

// ── Put it back ──────────────────────────────────────────────────────────────────────────────

/**
 * The blob's rewind: one small loop backwards (anticlockwise, up and to the left and round),
 * stretched along the way it goes, back where it started. `radius` px.
 */
export function rewindFrames(at: Pt, radius = 14, size = 1, n = 10): OrbFrame[] {
  const out: OrbFrame[] = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const t = flight(u) * Math.PI * 2;
    // A circle through `at`, its centre above it; anticlockwise on screen means x goes left first.
    const x = at.x - radius * Math.sin(t);
    const y = at.y - radius * (1 - Math.cos(t));
    const tx = -Math.cos(t);
    const ty = -Math.sin(t);
    out.push({
      offset: round(u, 1000),
      x: round(x, 10),
      y: round(y, 10),
      along: round(1 + 0.12 * Math.sin(Math.PI * u)),
      across: round(1 / (1 + 0.12 * Math.sin(Math.PI * u))),
      angle: round((Math.atan2(ty, tx) * 180) / Math.PI, 10),
      size,
    });
  }
  out[n] = { offset: 1, x: at.x, y: at.y, along: 1, across: 1, angle: out[n]!.angle, size };
  return out;
}

/** n+1 points once round a loop backwards from the logo spot (or `from`): the dot rewinding. */
export function rewindOrbit(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  n: number,
  from?: number,
): [number, number][] {
  const start = from ?? logoF(w, h, r);
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) out.push(perim(x, y, w, h, r, start - flight(i / n)));
  return out;
}

// ── Keeping clear (#38 polish) ───────────────────────────────────────────────────────────────

/** Whether a circle at `p` with radius `r` overlaps box `b`. */
export function overlaps(p: Pt, r: number, b: Box): boolean {
  const dx = Math.max(b.x - p.x, 0, p.x - (b.x + b.w));
  const dy = Math.max(b.y - p.y, 0, p.y - (b.y + b.h));
  return dx * dx + dy * dy < r * r;
}

/**
 * The nearest place for a circle of radius `r` at or near `p` that covers none of `blocks` (text,
 * the part it was on, your self-view, the captions) and stays inside the stage. With `toward`,
 * spots in that direction cost less, so a listening orb leans into the margin on your side.
 * Looks up to `reach` px away; with nothing clear by then it stays at `p` (inside the stage).
 */
export function clearSpot(
  p: Pt,
  r: number,
  blocks: Box[],
  stage: Box,
  toward?: Pt,
  reach = 180,
): Pt {
  const lo = { x: stage.x + r, y: stage.y + r };
  const hi = { x: stage.x + stage.w - r, y: stage.y + stage.h - r };
  const fits = (q: Pt) => q.x >= lo.x && q.x <= hi.x && q.y >= lo.y && q.y <= hi.y;
  const free = (q: Pt) => fits(q) && !blocks.some((b) => overlaps(q, r, b));
  const start = {
    x: clamp(p.x, lo.x, Math.max(lo.x, hi.x)),
    y: clamp(p.y, lo.y, Math.max(lo.y, hi.y)),
  };
  if (free(start)) return { x: round(start.x, 10), y: round(start.y, 10) };
  const tx = toward ? toward.x - start.x : 0;
  const ty = toward ? toward.y - start.y : 0;
  const td = Math.hypot(tx, ty);
  let best: Pt | null = null;
  let bestCost = Number.POSITIVE_INFINITY;
  const N = 24;
  for (let d = 6; d <= reach; d += 6) {
    // Once something is clear, look a little further only for a better direction.
    if (best && d > bestCost) break;
    for (let k = 0; k < N; k++) {
      const a = (k / N) * Math.PI * 2;
      const ux = Math.cos(a);
      const uy = Math.sin(a);
      const q = { x: start.x + ux * d, y: start.y + uy * d };
      if (!free(q)) continue;
      const away = td > 1 ? (1 - (ux * tx + uy * ty) / td) / 2 : 0;
      const cost = d * (1 + 0.6 * away);
      if (cost < bestCost) {
        bestCost = cost;
        best = q;
      }
    }
  }
  const q = best ?? start;
  return { x: round(q.x, 10), y: round(q.y, 10) };
}

/**
 * Where the dot rests on a loop: the logo spot, unless something sits over it (your self-view,
 * the captions); then the nearest point round the loop that's clear, either way.
 */
export function loopRestF(l: Box & { r: number }, avoid: Box[], dotR = 9): number {
  const f0 = logoF(l.w, l.h, l.r);
  const clear = (f: number) => {
    const [x, y] = perim(l.x, l.y, l.w, l.h, l.r, f);
    return !avoid.some((b) => overlaps({ x, y }, dotR, b));
  };
  if (!avoid.length || clear(f0)) return f0;
  const steps = 240;
  for (let i = 1; i < steps / 2; i++)
    for (const f of [f0 + i / steps, f0 - i / steps]) if (clear(f)) return (f + 1) % 1;
  return f0;
}
