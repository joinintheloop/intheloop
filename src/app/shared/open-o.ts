/**
 * The Open O's geometry (ADR-060), shared by everything in the apps that draws the mark: the
 * brand mark and wordmark, the spinner, the after screen's closing loop and the orb's loops on
 * stage. The numbers are generated from brand/tools/openo.py (`open-o-data.ts`); this is the same
 * construction as gen.py's `open_o_geom`, so a mark drawn here matches the icons and the brand.
 *
 * The construction: a ring of outer diameter D and stroke `stroke * D`; the amber dot (diameter
 * `dot * stroke`) sits on the ring's centreline at half past one, and the ring has a break round
 * it with `clear * stroke` of clear space between the dot and each round end of the arc.
 */
import { OPEN_O, WORDMARK } from './open-o-data.js';

export { OPEN_O, WORDMARK };

export interface OpenOGeom {
  /** Stroke width. */
  sw: number;
  /** The ring's centreline radius. */
  rc: number;
  /** The dot's radius. */
  rd: number;
  /** Degrees from the break's centre to each arc end's centre. */
  half: number;
}

export function openOGeom(
  D: number,
  clear: number = OPEN_O.clear,
  sw: number = OPEN_O.stroke * D,
  dot: number = OPEN_O.dot,
): OpenOGeom {
  const rc = (D - sw) / 2;
  const rd = (dot * sw) / 2;
  const d = rd + sw / 2 + clear * sw;
  const half = (2 * Math.asin(Math.min(1, d / (2 * rc))) * 180) / Math.PI;
  return { sw, rc, rd, half };
}

/** A point at clock angle `a` (degrees, 0 is twelve o'clock, clockwise) on a circle. */
export function clockPoint(a: number, r: number, cx: number, cy: number): [number, number] {
  const t = (a * Math.PI) / 180;
  return [cx + r * Math.sin(t), cy - r * Math.cos(t)];
}

/**
 * The arc as a dash on an SVG circle of radius `rc` (which starts at three o'clock and runs
 * clockwise): the dash's length, the circle's circumference, and the rotation (degrees) that
 * starts the dash at the break's far side. Animating `dash` and `rotate` together from one
 * geometry to another keeps the break centred on the dot.
 */
export function openODash(g: OpenOGeom, theta: number = OPEN_O.theta) {
  const circ = 2 * Math.PI * g.rc;
  return {
    circ,
    dash: (circ * (360 - 2 * g.half)) / 360,
    rotate: theta + g.half - 90,
  };
}

/**
 * The break's length along a stroke of width `sw` round a dot of radius `rd`, for loops that
 * aren't circles (the orb's loop round the work): the dot, a round cap and the clear space on
 * each side. On a straight edge this is exact; on a corner it's within a pixel.
 */
export function breakLength(rd: number, sw: number, clear: number = OPEN_O.clear): number {
  return 2 * (rd + sw / 2 + clear * sw);
}
