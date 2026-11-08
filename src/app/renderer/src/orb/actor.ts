/**
 * The orb on stage (#38): one actor drawn over the whole stage, so it can travel from a page to
 * a before/after to a decision card without disappearing in between. It is told what to do
 * (`update`) with targets already measured in its own coordinates, and it moves with the Web
 * Animations API on transforms and opacity only (the loop's stroke draws in with a dash offset).
 * Nothing runs per frame: each move is sampled once by `orb-motion.ts`.
 *
 * Layers: `pos` carries the move (translate, squash and stretch, size); `body` carries a lean
 * towards your pointer; `clay` breathes. The dot, the loop and the spotlight are their own layers.
 */

import { breakLength } from '../../../shared/open-o';
import type { OrbScene } from '../../../shared/orb';
import {
  type Box,
  celebrateFrames,
  circleFrames,
  clearSpot,
  fadeFrames,
  helloFrames,
  homeSpot,
  hopFrames,
  leanToward,
  listenSpot,
  loopPath,
  loopRestF,
  ORB_MOTION,
  orbitFrames,
  orbSize,
  type Pt,
  perchSpot,
  perim,
  rewindFrames,
  rewindOrbit,
  toKeyframes,
  travelFrames,
  turnFrames,
} from '../../../shared/orb-motion';

/** What the orb can be pointing at, measured in the overlay's coordinates. */
export interface OrbTarget {
  /** Changes when it's a different thing (a new anchor, the other side of a before/after). */
  key: string;
  shape: 'loop' | 'line' | 'near';
  /** The thing itself (for the spotlight and for perching beside it). */
  box: Box;
  /** For a loop: the path's rect and corner radius. */
  loop?: Box & { r: number };
  /** For a line: its ends and height. */
  line?: { x0: number; x1: number; y: number };
  /** For the smoke test and shots: the anchor's name. */
  label?: string;
  /**
   * Where it sits, when the thing has a place made for it (the charter's part keeps a seat in its
   * corner, ADR-106): the blob's centre. Otherwise it perches beside the box.
   */
  perch?: Pt;
  /** Beside it, but no spotlight: a board's title, where the dimming would hide what's read. */
  quiet?: boolean;
  /** A lighter spotlight: on a page of paper the rest still reads (the charter, ADR-106). */
  soft?: boolean;
}

export interface OrbUpdate {
  scene: OrbScene;
  /** The stage's size (the overlay). */
  stage: Box;
  /** The area the work occupies, where the spotlight dims. */
  work: Box;
  target: OrbTarget | null;
  /** Your pointer's ring, when you're pointing at something on the page. */
  you?: Pt;
  /** While it listens: where you are (your tile, or the type box), to turn towards. */
  listener?: Pt;
  /** What the orb and its dot never sit under: your self-view, the captions' lane, the stage's chip. */
  avoid?: Box[];
  /** Lines of text on the page near what it's on, which a listening orb doesn't park over. */
  text?: Box[];
}

type Shape = 'none' | 'home' | 'aside' | 'perch' | 'loop' | 'line';
interface Drawn {
  shape: Shape;
  /** The blob's centre, or the dot's resting place on a loop or line. */
  p: Pt;
  /** The blob's scale (diameter / 100px). */
  s: number;
  key: string;
  target?: OrbTarget;
  /** On a loop: where round it the dot rests (a fraction from the top edge's left end). */
  f?: number;
}

const BLOB = 100; // the clay's own size in px; the move's scale sets the real diameter
const DOT = 12;
const DOT_SCALE = DOT / BLOB;
/** The loop's stroke (styles.css: .orb-stroke) and its white halo underneath. */
const STROKE = 3;
const HALO = 5;
/**
 * The break the loop leaves round the dot (ADR-060: the dot sits in a break in the loop, never
 * on top of it). The Open O's clearance is half a stroke, but a 3 px stroke round a 12 px dot
 * needs a few px more for the break to read, so it's at least 3.5 px of clear space each side.
 */
const BREAK = breakLength(DOT / 2, STROKE, 3.5 / STROKE);
/** Closed (a decision): the arc sweeps shut round the dot, leaving a hairline each side. */
const BREAK_CLOSED = breakLength(DOT / 2, STROKE, 1.2 / STROKE);
/** Point by turning into a dot that draws round the part (ADR-029), instead of perching beside it. */
const POINT_BY_DRAWING = false;
const isBlob = (s: Shape) => s === 'home' || s === 'aside' || s === 'perch';

/** Home, kept clear of your self-view and the captions. */
function homeFor(u: OrbUpdate, size: number): Pt {
  return clearSpot(homeSpot(u.stage, size * BLOB), (size * BLOB) / 2 + 4, u.avoid ?? [], u.stage);
}

export class OrbActor {
  private root: HTMLElement;
  private spotClip: HTMLElement;
  private spot: HTMLElement;
  private svg: SVGSVGElement;
  private halo: SVGPathElement;
  private stroke: SVGPathElement;
  private pos: HTMLElement;
  private body: HTMLElement;
  private clay: HTMLElement;
  private dot: HTMLElement;
  readonly hit: HTMLButtonElement;
  private cur: Drawn = { shape: 'none', p: { x: 0, y: 0 }, s: 1, key: '' };
  private anims: Animation[] = [];
  private dotAnim: Animation | null = null;
  /** While it thinks on a loop, the break travels round with the dot. */
  private gapAnims: Animation[] = [];
  /** The loop's length and the break in it, as drawn (for the lap, the rewind and the close). */
  private loopLen = 0;
  private dotKey = '';
  private breath: Animation | null = null;
  private breathPace: 'fast' | 'rest' | 'listen' = 'rest';
  private leanAt = '';
  private seq = 0;
  private timers: number[] = [];
  /** A hello or a landing still playing: the next move waits for it. */
  private busyUntil = 0;
  private pending: OrbUpdate | null = null;
  private last: OrbUpdate | null = null;
  private hopSeen: number | undefined;
  private celebrateSeen: number | undefined;
  private greeted = false;
  /** When the trip under way lands (performance.now()); a celebration waits for it. */
  private landsAt = 0;
  private rideKey = '';
  private rideStart = 0;
  /** Turned towards you, listening; and what it was doing before, to go back to. */
  private listening = false;
  private beforeListen: Drawn | null = null;
  private rewindSeen: number | undefined;
  /** The spotlight was put out by a layout change; it fades back on the next placing. */
  private spotStale = false;
  /** It has stopped and started turning towards you (for the shell's log: voice-timing). */
  onListening?: () => void;
  /** Asks the overlay to measure again and send a fresh update (after a rewind). */
  requestMeasure?: () => void;
  /** Where it landed, for the app's tests and the smoke run. */
  onLanded?: (shape: string, label: string) => void;

  constructor(host: HTMLElement) {
    this.root = host;
    host.innerHTML = '';
    const el = (cls: string, parent: HTMLElement = host, tag = 'div') => {
      const e = document.createElement(tag);
      e.className = cls;
      parent.appendChild(e);
      return e;
    };
    this.spotClip = el('orb-spot-clip');
    this.spot = el('orb-spot', this.spotClip);
    const ns = 'http://www.w3.org/2000/svg';
    this.svg = document.createElementNS(ns, 'svg');
    this.svg.setAttribute('class', 'orb-loop');
    this.svg.setAttribute('aria-hidden', 'true');
    this.halo = document.createElementNS(ns, 'path');
    this.halo.setAttribute('class', 'orb-halo');
    this.stroke = document.createElementNS(ns, 'path');
    this.stroke.setAttribute('class', 'orb-stroke');
    this.svg.append(this.halo, this.stroke);
    host.appendChild(this.svg);
    this.pos = el('orb-pos');
    this.body = el('orb-body', this.pos);
    this.clay = el('orb-clay', this.body);
    this.hit = el('orb-hit', this.pos, 'button') as HTMLButtonElement;
    this.hit.type = 'button';
    this.dot = el('orb-dot');
    for (const e of [this.spot, this.svg, this.pos, this.dot] as (HTMLElement | SVGElement)[])
      e.style.opacity = '0';
  }

  destroy(): void {
    this.stopAll();
    this.breath?.cancel();
    this.root.innerHTML = '';
  }

  /**
   * The stage changed size (the panel opened, the window resized): what the spotlight showed is
   * somewhere else now, so it goes out at once and fades back in where the next measure puts it,
   * instead of leaving a bright hole over the wrong part for a frame or two.
   */
  layoutChanged(): void {
    if (this.spot.style.opacity === '0') return;
    this.spot.style.opacity = '0';
    this.spotStale = true;
  }

  /** What's drawn now, for tests. */
  state(): { shape: Shape; label: string } {
    return { shape: this.cur.shape, label: this.cur.target?.label ?? '' };
  }

  update(u: OrbUpdate): void {
    this.last = u;
    // You come first: listening never waits for a hello, a landing or a rewind to finish.
    if (u.scene.doing === 'listen' && !this.listening) {
      this.busyUntil = 0;
      this.apply(u);
      return;
    }
    if (performance.now() < this.busyUntil) {
      // Mid-hello or mid-landing: take the latest when it's done.
      this.pending = u;
      return;
    }
    this.apply(u);
  }

  // ── deciding ─────────────────────────────────────────────────────────────────────────────

  private want(u: OrbUpdate): Drawn {
    const size = orbSize(u.stage.w) / BLOB;
    const { scene, target } = u;
    if (scene.doing === 'think' && (this.cur.shape === 'loop' || isBlob(this.cur.shape))) {
      // Thinking holds where it is (the dot goes round).
      if (this.cur.shape !== 'aside') return { ...this.cur };
      // Done listening: back to what it was on (measured afresh), or where it rested.
      const was = this.beforeListen;
      if (was && target && target.key === was.key) return this.onTarget(target, u, size);
      if (was && (was.shape === 'home' || was.shape === 'perch')) return { ...was };
    }
    if (target && scene.doing !== 'think') return this.onTarget(target, u, size);
    return { shape: 'home', p: homeFor(u, size), s: size, key: 'home' };
  }

  /** Where it goes for something to point at. */
  private onTarget(target: OrbTarget, u: OrbUpdate, size: number): Drawn {
    // The ball stays a ball (the owner, Nov 7: "the clay blob becomes border outline"): it perches
    // beside the part while the spotlight shows which one. POINT_BY_DRAWING brings back the dot
    // that draws a loop round it or rides a line (ADR-029).
    if (target.shape === 'near' || !POINT_BY_DRAWING) {
      const s = size * 0.8;
      // Beside it, never on it, and never under your self-view or the captions. A seat made for
      // it is on it by design.
      const p = target.perch
        ? clearSpot(target.perch, (s * BLOB) / 2 + 2, u.avoid ?? [], u.stage)
        : clearSpot(
            perchSpot(target.box, u.stage, s * BLOB),
            (s * BLOB) / 2 + 4,
            [...(u.avoid ?? []), target.box],
            u.stage,
          );
      return { shape: 'perch', p, s, key: target.key, target };
    }
    if (target.shape === 'line' && target.line)
      return {
        shape: 'line',
        p: { x: target.line.x0, y: target.line.y },
        s: DOT_SCALE,
        key: target.key,
        target,
      };
    if (target.loop) {
      const l = target.loop;
      // The dot rests at the logo spot, or round the loop from it when something covers that.
      const f = loopRestF(l, u.avoid ?? [], DOT / 2 + 4);
      const [x, y] = perim(l.x, l.y, l.w, l.h, l.r, f);
      return { shape: 'loop', p: { x, y }, s: DOT_SCALE, key: target.key, target, f };
    }
    return { shape: 'home', p: homeFor(u, size), s: size, key: 'home' };
  }

  private apply(u: OrbUpdate): void {
    if (u.scene.doing === 'listen') {
      this.listen(u);
      return;
    }
    this.listening = false;
    // Put it back: a rewind first, then whatever comes next (the page as it was).
    // Counters start unset (0): the first bump after the orb shows is a real one.
    if ((u.scene.rewind ?? 0) !== this.rewindSeen) {
      const first = this.rewindSeen === undefined;
      this.rewindSeen = u.scene.rewind ?? 0;
      if (!first && !u.scene.reduced && this.cur.shape !== 'none') {
        this.rewind(u);
        return;
      }
    }
    // A sentence's ride is timed from when it started, not from when the orb lands after a trip.
    const say = u.scene.say;
    if (say && say.key !== this.rideKey) {
      this.rideKey = say.key;
      this.rideStart = performance.now();
    }
    const next = this.want(u);
    const prev = this.cur;
    const reduced = u.scene.reduced;
    this.pending = null;
    this.clay.classList.toggle('pale', next.shape === 'aside');
    this.hit.classList.toggle('live', u.scene.doing === 'speak' && u.scene.voice);
    const sameThing = next.shape === prev.shape && next.key === prev.key;
    const moved =
      Math.hypot(next.p.x - prev.p.x, next.p.y - prev.p.y) > 1 || Math.abs(next.s - prev.s) > 0.01;
    let travelling = false;
    if (prev.shape === 'none') {
      this.arrive(next, u);
      travelling = true;
    } else if (sameThing) {
      // The same thing, moved by scrolling or a resize: follow it at once.
      if (moved || next.target?.box !== prev.target?.box) this.place(next, u);
      else if (this.spotStale) this.setSpot(next, u);
    } else if (reduced) {
      this.fadeTo(next, u);
      travelling = true;
    } else {
      this.travel(prev, next, u);
      travelling = true;
    }
    this.cur = next;
    this.dotMode(u, travelling);
    this.breathe(u);
    this.lean(u);
    // A hop when Claude starts speaking, unless it's already off somewhere (travel has its own).
    if ((u.scene.hop ?? 0) !== this.hopSeen) {
      if (this.hopSeen !== undefined && !travelling && !reduced) this.hop(next, 12);
      this.hopSeen = u.scene.hop ?? 0;
    }
    if ((u.scene.celebrate ?? 0) !== this.celebrateSeen) {
      if (this.celebrateSeen !== undefined && !reduced) {
        // Answering often sends it somewhere too: it celebrates where it lands, not mid-air.
        const wait = this.landsAt - performance.now();
        if (travelling && wait > 0) this.later(wait + 60, () => this.celebrate(this.cur));
        else this.celebrate(next);
      }
      this.celebrateSeen = u.scene.celebrate ?? 0;
    }
    this.syncHit();
    const label = `${next.shape === 'perch' ? 'near' : next.shape === 'home' || next.shape === 'aside' ? (next.shape === 'aside' ? 'listen' : 'blob') : next.shape}:${next.target?.label ?? ''}`;
    if (!sameThing) this.onLanded?.(label.split(':')[0] as string, next.target?.label ?? '');
  }

  /** Stop is the blob itself: when it isn't showing (a loop, a line), nothing can be clicked there. */
  private syncHit(): void {
    const on = isBlob(this.cur.shape);
    this.hit.disabled = !on;
    this.hit.tabIndex = on ? 0 : -1;
  }

  // ── moves ────────────────────────────────────────────────────────────────────────────────

  private stopAll(): void {
    for (const a of this.anims) a.cancel();
    this.anims = [];
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  private run(el: Element, frames: Keyframe[], opts: KeyframeAnimationOptions): Animation {
    const a = el.animate(frames, { fill: 'forwards', ...opts });
    this.anims.push(a);
    return a;
  }

  private later(ms: number, fn: () => void): void {
    const n = this.seq;
    this.timers.push(
      window.setTimeout(() => {
        if (n === this.seq) fn();
      }, ms),
    );
  }

  /** Sets a shape's resting state at once: no motion. */
  private rest(d: Drawn, u: OrbUpdate): void {
    const t = (p: Pt, s: number) => `translate(${p.x}px,${p.y}px) scale(${s})`;
    if (isBlob(d.shape)) {
      this.pos.style.transform = t(d.p, d.s);
      this.pos.style.opacity = '1';
      this.svg.style.opacity = '0';
    } else {
      this.pos.style.opacity = '0';
    }
    if (d.shape === 'loop' || d.shape === 'line') {
      this.setPath(d, u);
      this.svg.style.opacity = '1';
      this.dot.style.transform = t(d.p, 1);
      this.dot.style.opacity = '1';
    } else if (u.scene.doing !== 'think') {
      this.dot.style.opacity = '0';
    }
    this.setSpot(d, u);
  }

  private place(d: Drawn, u: OrbUpdate): void {
    this.seq++;
    this.stopAll();
    this.rest(d, u);
  }

  /** The first time it shows: a bouncy hello at home, then off to whatever it's pointing at. */
  private arrive(d: Drawn, u: OrbUpdate): void {
    this.seq++;
    this.stopAll();
    const size = orbSize(u.stage.w) / BLOB;
    const home: Drawn = { shape: 'home', p: homeFor(u, size), s: size, key: 'home' };
    if (u.scene.reduced || this.greeted) {
      // No hello under reduced motion (or when it's coming back): it fades in where it belongs.
      this.rest(d, u);
      this.run(isBlob(d.shape) ? this.pos : this.svg, fadeFrames('in'), {
        duration: ORB_MOTION.fadeIn,
        fill: 'none',
      });
      return;
    }
    this.greeted = true;
    this.rest(home, u);
    this.run(this.pos, toKeyframes(helloFrames(home.p, home.s)), {
      duration: ORB_MOTION.hello,
      easing: 'linear',
    });
    if (d.shape === 'home') return;
    // Then it goes where it's needed, once it has said hello.
    this.cur = home;
    this.busyUntil = performance.now() + ORB_MOTION.hello + 120;
    this.later(ORB_MOTION.hello + 140, () => {
      this.busyUntil = 0;
      const latest = this.pending ?? this.last ?? u;
      this.pending = null;
      this.cur = home;
      this.apply(latest);
    });
  }

  /** Where the orb is on screen right now, mid-move or not: the blob's centre and scale, or the dot's. */
  private visualNow(): { p: Pt; s: number; blob: boolean } {
    const read = (el: HTMLElement) => {
      const t = getComputedStyle(el).transform;
      if (!t || t === 'none') return null;
      const m = new DOMMatrixReadOnly(t);
      return { p: { x: m.e, y: m.f }, s: Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) };
    };
    if (Number(getComputedStyle(this.pos).opacity) > 0.3) {
      const r = read(this.pos);
      if (r) return { ...r, blob: true };
    }
    if (Number(getComputedStyle(this.dot).opacity) > 0.3) {
      const r = read(this.dot);
      if (r) return { p: r.p, s: DOT_SCALE, blob: false };
    }
    return {
      p: this.cur.p,
      s: isBlob(this.cur.shape) ? this.cur.s : DOT_SCALE,
      blob: isBlob(this.cur.shape),
    };
  }

  /**
   * Turn and listen: you started talking or typing. It stops where it is (mid-flight too), turns
   * a short step towards you, and quiets: smaller, paler, a slower breath, no spotlight, and the
   * loop it was on stays faintly, so it can go back to it.
   */
  private listen(u: OrbUpdate): void {
    const now = this.visualNow();
    // Caught as the blob, it shrinks a little; caught as the dot, it grows only to a small blob,
    // so it doesn't swell over the words it was underlining.
    const size = (orbSize(u.stage.w) / BLOB) * (now.blob ? 0.74 : 0.56);
    const toward = u.listener ?? { x: u.stage.x + u.stage.w / 2, y: u.stage.y + u.stage.h + 40 };
    if (this.listening) {
      // Already listening: only the glance follows you (the tile dragged, the panel opened).
      this.lean(u);
      return;
    }
    this.listening = true;
    if (this.cur.shape !== 'aside') this.beforeListen = { ...this.cur };
    this.seq++;
    this.stopAll();
    this.stopDot();
    this.dotKey = '';
    this.busyUntil = 0;
    this.pending = null;
    const reduced = u.scene.reduced;
    // It stops where it is, but never parks on words, on the part it was pointing at, or under
    // your self-view or the captions: it settles into the nearest clear margin, your way.
    // The part it was on, with its underline (which stays as a faint mark while it listens).
    const t = this.cur.target;
    const was = t && {
      ...t.box,
      h: Math.max(t.box.h, (t.line ? t.line.y + 2 : 0) - t.box.y),
    };
    const q = clearSpot(
      reduced ? now.p : listenSpot(now.p, toward, u.stage, size * BLOB),
      // A clear margin round it, not a hair's breadth from the words.
      (size * BLOB) / 2 + 10,
      [...(u.avoid ?? []), ...(u.text ?? []), ...(was ? [was] : [])],
      u.stage,
      toward,
    );
    const step = Math.hypot(q.x - now.p.x, q.y - now.p.y);
    // Quiet: the spotlight lifts, the loop it was on stays as a faint mark, the dot tucks in.
    const fade = (el: HTMLElement | SVGElement, to: number, ms: number) => {
      const from = Number(el.style.opacity || '0');
      el.style.opacity = String(to);
      if (from !== to && !reduced)
        this.run(el, [{ opacity: from }, { opacity: to }], { duration: ms, fill: 'none' });
    };
    fade(this.spot, 0, ORB_MOTION.turn);
    if (this.svg.style.opacity !== '0') fade(this.svg, 0.22, ORB_MOTION.turn);
    this.dot.style.opacity = '0';
    this.clay.classList.add('pale');
    this.pos.style.opacity = '1';
    this.pos.style.transform = `translate(${q.x}px,${q.y}px) scale(${size})`;
    if (!reduced)
      this.run(this.pos, toKeyframes(turnFrames(now.p, q, now.s, size)), {
        // A longer step off the words takes a little longer, still well under half a second.
        duration: Math.round(Math.min(440, ORB_MOTION.turn + Math.max(0, step - 30) * 1.1)),
        easing: 'linear',
      });
    else if (!now.blob)
      // Reduced motion, caught as the dot: the small blob fades in where it was.
      this.run(this.pos, fadeFrames('in'), { duration: ORB_MOTION.fadeIn, fill: 'none' });
    this.cur = { shape: 'aside', p: q, s: size, key: 'listen' };
    this.leanAt = '';
    this.breathe(u);
    this.lean(u);
    this.syncHit();
    this.hopSeen = u.scene.hop ?? 0;
    this.celebrateSeen = u.scene.celebrate ?? 0;
    this.rewindSeen = u.scene.rewind ?? 0;
    this.onListening?.();
    this.onLanded?.('listen', '');
  }

  /**
   * Put it back: a small rewind where it is. On a loop the dot runs backwards round it once and
   * the loop unwinds behind it; as the blob it does one small loop backwards. What comes next
   * (the page as it was) waits for it.
   */
  private rewind(u: OrbUpdate): void {
    this.seq++;
    this.stopAll();
    this.stopDot();
    this.dotKey = '';
    const d = this.cur;
    const ms = ORB_MOTION.rewind;
    if (this.spot.style.opacity !== '0') {
      this.run(this.spot, [{ opacity: 1 }, { opacity: 0 }], { duration: ms * 0.6, fill: 'none' });
      this.spot.style.opacity = '0';
    }
    if (d.shape === 'loop' && d.target?.loop) {
      const l = d.target.loop;
      const pts = rewindOrbit(l.x, l.y, l.w, l.h, l.r, 40, d.f);
      this.dot.style.opacity = '1';
      this.run(
        this.dot,
        pts.map(([x, y]) => ({ transform: `translate(${x}px,${y}px) scale(1)` })),
        { duration: ms, easing: 'linear' },
      );
      // The loop unwinds behind the dot, back into it.
      const length = Number.parseFloat(this.stroke.style.strokeDasharray) || 1; // less the break
      for (const p of [this.halo, this.stroke])
        this.run(p, [{ strokeDashoffset: 0 }, { strokeDashoffset: length }], {
          duration: ms,
          easing: 'cubic-bezier(.45,0,.2,1)',
        });
    } else if (isBlob(d.shape)) {
      this.run(this.pos, toKeyframes(rewindFrames(d.p, 16 * (d.s / 0.7), d.s)), {
        duration: ms,
        easing: 'linear',
      });
      // The dot goes round it backwards, once, and tucks away.
      const r = (d.s * BLOB) / 2 + 9;
      const pts = circleFrames(d.p, r, 30).reverse();
      this.run(
        this.dot,
        pts.map(([x, y], i) => ({
          transform: `translate(${x}px,${y}px) scale(.75)`,
          opacity: i === 0 || i === pts.length - 1 ? 0 : 1,
        })),
        { duration: ms, easing: 'cubic-bezier(.45,0,.2,1)', fill: 'none' },
      );
    } else if (d.shape === 'line') {
      this.hop(d, 8);
    }
    this.busyUntil = performance.now() + ms;
    this.later(ms + 20, () => {
      this.busyUntil = 0;
      // Settled as it was, then whatever came in meanwhile (the page as it was) takes over.
      // A loop that unwound stays unwound (cancelling its animation would redraw it), and draws
      // in again if it's still what's on stage.
      if (!isBlob(d.shape)) this.svg.style.opacity = '0';
      this.cur = isBlob(d.shape) ? d : { ...d, key: `${d.key}:rewound` };
      this.pending = null;
      // What came in meanwhile was measured mid-wipe: measure afresh (the page as it was).
      if (this.requestMeasure) this.requestMeasure();
      else this.apply(this.last ?? u);
    });
  }

  /** Reduced motion: out where it was, in where it goes. */
  private fadeTo(d: Drawn, u: OrbUpdate): void {
    this.seq++;
    this.stopAll();
    const out = [this.pos, this.svg, this.dot, this.spot];
    for (const e of out)
      if ((e as HTMLElement).style.opacity !== '0')
        this.run(e, fadeFrames('out'), { duration: ORB_MOTION.fadeOut, fill: 'none' });
    for (const e of out) (e as HTMLElement).style.opacity = '0';
    this.later(ORB_MOTION.fadeOut, () => {
      this.rest(d, u);
      for (const e of [
        isBlob(d.shape) ? this.pos : this.svg,
        ...(isBlob(d.shape) ? [] : [this.dot]),
      ])
        this.run(e, fadeFrames('in'), { duration: ORB_MOTION.fadeIn, fill: 'none' });
    });
  }

  /**
   * From what's drawn to the next spot. The blob (or the dot, on a loop or line) travels on an
   * arc; into a loop or line it shrinks into the dot, and the stroke draws out of it on landing.
   */
  private travel(prev: Drawn, next: Drawn, u: OrbUpdate): void {
    this.seq++;
    this.stopAll();
    const fromBlob = isBlob(prev.shape);
    const toBlob = isBlob(next.shape);
    const { duration, frames } = travelFrames(
      prev.p,
      next.p,
      fromBlob ? prev.s : DOT_SCALE,
      toBlob ? next.s : DOT_SCALE,
    );
    this.landsAt = performance.now() + duration;
    // Take-off. On a walk from one part to the next, the spotlight glides along with the orb and
    // the rest of the work stays dimmed; otherwise it lifts. Any old stroke gives way.
    const glide = this.spotGeom(next, u);
    if (this.spot.style.opacity === '1' && glide) this.glideSpot(glide, duration);
    else if (this.spot.style.opacity !== '0') {
      this.run(this.spot, [{ opacity: 1 }, { opacity: 0 }], {
        duration: ORB_MOTION.spot,
        fill: 'none',
      });
      this.spot.style.opacity = '0';
    }
    const svgFrom = Number(this.svg.style.opacity || '0');
    if (svgFrom > 0)
      this.run(this.svg, [{ opacity: svgFrom }, { opacity: 0 }], { duration: 180, fill: 'none' });
    this.svg.style.opacity = '0';
    const kf = toKeyframes(frames);
    if (fromBlob || toBlob) {
      // The blob carries the trip (out of the dot, or into it).
      this.dot.style.opacity = '0';
      this.pos.style.opacity = '1';
      this.pos.style.transform = `translate(${next.p.x}px,${next.p.y}px) scale(${toBlob ? next.s : DOT_SCALE})`;
      this.run(this.pos, kf, { duration, easing: 'linear' });
    } else {
      // Loop to loop: the dot hops across.
      this.pos.style.opacity = '0';
      this.dot.style.opacity = '1';
      this.dot.style.transform = `translate(${next.p.x}px,${next.p.y}px) scale(1)`;
      const dotKf = toKeyframes(frames.map((f) => ({ ...f, size: 1 })));
      this.run(this.dot, dotKf, { duration, easing: 'linear' });
    }
    if (toBlob) {
      this.later(duration, () => this.setSpot(next, u));
      return;
    }
    // Landing on a loop or line: the blob becomes the dot, and the stroke draws out of it.
    this.busyUntil = performance.now() + duration;
    this.later(duration, () => {
      this.busyUntil = 0;
      this.pos.style.opacity = '0';
      this.dot.style.transform = `translate(${next.p.x}px,${next.p.y}px) scale(1)`;
      this.dot.style.opacity = '1';
      const length = this.setPath(next, u);
      this.svg.style.opacity = '1';
      for (const p of [this.halo, this.stroke])
        this.run(p, [{ strokeDashoffset: length + 2 }, { strokeDashoffset: 0 }], {
          duration: ORB_MOTION.draw,
          easing: 'ease-out',
        });
      this.setSpot(next, u);
      if (this.last) this.dotMode(this.last, false);
      if (this.pending) {
        const p = this.pending;
        this.pending = null;
        this.apply(p);
      }
    });
  }

  private hop(d: Drawn, height: number): void {
    if (isBlob(d.shape)) {
      this.run(this.pos, toKeyframes(hopFrames(d.p, height * (d.s / 0.7), d.s)), {
        duration: ORB_MOTION.hop,
        easing: 'linear',
        fill: 'none',
      });
    } else if (d.shape === 'loop' || d.shape === 'line') {
      // On a loop, the dot does the hop.
      const at = this.dotRest(d);
      this.run(this.dot, toKeyframes(hopFrames(at, 7, 1)), {
        duration: ORB_MOTION.hop,
        easing: 'linear',
        fill: 'none',
      });
    }
  }

  /** A decision was made: a happy little hop, and the amber dot pops up and back. */
  private celebrate(d: Drawn): void {
    if (d.shape === 'loop' && this.loopLen) {
      // Close the loop: the arc sweeps shut round the dot (a pattern one loop long, so the
      // dash wraps past the path's start), then the dot hops.
      const L = this.loopLen;
      const shut = (BREAK - BREAK_CLOSED) / 2;
      // A lap under way (it was thinking) stops first, so the dot is back in the break the arc
      // closes round; the next update starts it again if it's still thinking.
      this.stopDot();
      this.dotKey = '';
      this.dot.style.transform = `translate(${d.p.x}px,${d.p.y}px) scale(1)`;
      this.dot.style.opacity = '1';
      const reduced = this.last?.scene.reduced;
      for (const p of [this.halo, this.stroke])
        this.run(
          p,
          [
            { strokeDasharray: `${L - BREAK} ${BREAK}`, strokeDashoffset: 0 },
            { strokeDasharray: `${L - BREAK_CLOSED} ${BREAK_CLOSED}`, strokeDashoffset: shut },
          ],
          { duration: reduced ? 1 : ORB_MOTION.draw, easing: 'cubic-bezier(.3,.7,.2,1)' },
        );
      if (!reduced) this.later(ORB_MOTION.draw * 0.6, () => this.hop(d, 14));
      return;
    }
    if (!isBlob(d.shape)) {
      this.hop(d, 14);
      return;
    }
    this.run(this.pos, toKeyframes(celebrateFrames(d.p, d.s)), {
      duration: ORB_MOTION.celebrate,
      easing: 'linear',
      fill: 'none',
    });
    const r = (d.s * BLOB) / 2;
    const top = { x: d.p.x + r * 0.55, y: d.p.y - r * 0.55 };
    this.run(
      this.dot,
      [
        { transform: `translate(${d.p.x}px,${d.p.y}px) scale(.4)`, opacity: 0 },
        {
          transform: `translate(${top.x}px,${top.y - r * 0.9}px) scale(1.25)`,
          opacity: 1,
          offset: 0.45,
        },
        { transform: `translate(${top.x}px,${top.y}px) scale(1)`, opacity: 1, offset: 0.8 },
        { transform: `translate(${top.x}px,${top.y}px) scale(1)`, opacity: 0 },
      ],
      { duration: ORB_MOTION.celebrate + 240, easing: 'ease-out', fill: 'none' },
    );
  }

  // ── the dot, the loop, the spotlight, the breath ────────────────────────────────────────

  private stopDot(): void {
    this.dotAnim?.cancel();
    this.dotAnim = null;
    for (const a of this.gapAnims) a.cancel();
    this.gapAnims = [];
  }

  private dotRest(d: Drawn): Pt {
    return d.p;
  }

  /** The dot's job: rest at the logo spot, ride a line, or go round while thinking. */
  private dotMode(u: OrbUpdate, travelling: boolean): void {
    const d = this.cur;
    const reduced = u.scene.reduced;
    // Unchanged (a re-measure while it holds still): leave the dot's lap or ride running.
    const key = `${u.scene.doing}|${d.shape}|${d.key}|${u.scene.say?.key ?? ''}|${reduced}|${Math.round(d.p.x)},${Math.round(d.p.y)}`;
    if (!travelling && key === this.dotKey && this.dotAnim) return;
    this.dotKey = travelling ? '' : key;
    this.stopDot();
    if (travelling) return;
    if (u.scene.doing === 'think' && !reduced) {
      let pts: [number, number][];
      if (d.shape === 'loop' && d.target?.loop) {
        const l = d.target.loop;
        pts = orbitFrames(l.x, l.y, l.w, l.h, l.r, 48, d.f);
        // The break goes round with it: a dash pattern one loop long, moved along the path.
        const L = this.loopLen;
        if (L > BREAK) {
          const dash = `${L - BREAK} ${BREAK}`;
          for (const p of [this.halo, this.stroke])
            this.gapAnims.push(
              p.animate(
                [
                  { strokeDasharray: dash, strokeDashoffset: 0 },
                  { strokeDasharray: dash, strokeDashoffset: -L },
                ],
                {
                  duration: ORB_MOTION.lap,
                  iterations: Number.POSITIVE_INFINITY,
                  easing: 'linear',
                },
              ),
            );
        }
      } else if (isBlob(d.shape)) {
        pts = circleFrames(d.p, (d.s * BLOB) / 2 + 9, 36);
      } else return;
      this.dot.style.opacity = '1';
      this.dotAnim = this.dot.animate(
        pts.map(([x, y]) => ({
          transform: `translate(${x}px,${y}px) scale(${isBlob(d.shape) ? 0.75 : 1})`,
        })),
        { duration: ORB_MOTION.lap, iterations: Number.POSITIVE_INFINITY, easing: 'linear' },
      );
      return;
    }
    if (isBlob(d.shape)) {
      this.dot.style.opacity = '0';
      return;
    }
    if (d.shape === 'line' && d.target?.line) {
      const { x0, x1, y } = d.target.line;
      const say = u.scene.say;
      if (reduced || !say) {
        this.dot.style.transform = `translate(${say ? x1 : x0}px,${y}px) scale(1)`;
        return;
      }
      const delay = -(performance.now() - this.rideStart);
      const end = say.ms ? x1 : x0 + (x1 - x0) * 0.9;
      this.dotAnim = this.dot.animate(
        [
          { transform: `translate(${x0}px,${y}px) scale(1)` },
          { transform: `translate(${end}px,${y}px) scale(1)` },
        ],
        {
          duration: say.ms ? Math.max(400, Math.min(30000, say.ms)) : 6000,
          delay,
          easing: say.ms ? 'linear' : 'cubic-bezier(.2,.6,.3,1)',
          fill: 'forwards',
        },
      );
    }
  }

  /** The loop or line's path, in the overlay; returns its length for the draw-in. */
  private setPath(d: Drawn, u: OrbUpdate): number {
    this.svg.setAttribute('width', String(Math.ceil(u.stage.w)));
    this.svg.setAttribute('height', String(Math.ceil(u.stage.h)));
    let path = '';
    let length = 1;
    let gap = 0;
    if (d.shape === 'loop' && d.target?.loop) {
      const l = d.target.loop;
      // The path starts half a break past the dot and ends half a break before it, so the dot
      // sits in a clean break (and the stroke draws in from beside it, never under it).
      const whole = loopPath(l.x, l.y, l.w, l.h, l.r, d.f).length;
      gap = whole > BREAK * 3 ? BREAK : 0;
      const from = d.f ?? 0;
      const p = loopPath(l.x, l.y, l.w, l.h, l.r, (from + gap / 2 / whole) % 1);
      path = p.d;
      length = p.length;
    } else if (d.shape === 'line' && d.target?.line) {
      const { x0, x1, y } = d.target.line;
      path = `M${x0} ${y}H${x1}`;
      length = Math.max(1, x1 - x0);
    }
    this.loopLen = gap ? length : 0;
    for (const p of [this.halo, this.stroke]) {
      p.setAttribute('d', path);
      // One dash the loop's length less the break, then a gap longer than the loop (no repeat).
      p.style.strokeDasharray = gap ? `${length - gap} ${length + gap}` : String(length + 2);
      p.style.strokeDashoffset = '0';
    }
    return length;
  }

  /**
   * The spotlight: once it has landed on something, the rest of the work dims a little. Not
   * while it's thinking or you're talking, and only inside the work.
   */
  /** The spotlight's hole for what it's on, in the work's coordinates, or null for none. */
  private spotGeom(
    d: Drawn,
    u: OrbUpdate,
  ): { x: number; y: number; w: number; h: number; r: number } | null {
    const on =
      Boolean(d.target) && u.scene.doing === 'speak' && d.shape !== 'home' && d.shape !== 'aside';
    if (!on || !d.target || d.target.quiet) return null;
    const b = d.target.loop ?? { ...d.target.box, r: 8 };
    const pad = d.target.loop ? 2 : 6;
    return {
      x: b.x - u.work.x - pad,
      y: b.y - u.work.y - pad,
      w: b.w + pad * 2,
      h: b.h + pad * 2,
      r: b.r + pad,
    };
  }

  /** The spotlight glides to the next part with the orb, instead of going out and coming back. */
  private glideSpot(g: { x: number; y: number; w: number; h: number; r: number }, ms: number) {
    const s = this.spot.style;
    const from = {
      transform: s.transform,
      width: s.width,
      height: s.height,
      borderRadius: s.borderRadius,
    };
    s.transform = `translate(${g.x}px,${g.y}px)`;
    s.width = `${g.w}px`;
    s.height = `${g.h}px`;
    s.borderRadius = `${g.r}px`;
    this.run(
      this.spot,
      [
        from,
        { transform: s.transform, width: s.width, height: s.height, borderRadius: s.borderRadius },
      ],
      // Eased like the flight, and arriving a little before the orb does.
      { duration: ms * ORB_MOTION.spotGlide, easing: 'cubic-bezier(.45,0,.2,1)', fill: 'none' },
    );
  }

  private setSpot(d: Drawn, u: OrbUpdate): void {
    this.spotStale = false;
    const clip = this.spotClip.style;
    clip.transform = `translate(${u.work.x}px,${u.work.y}px)`;
    clip.width = `${u.work.w}px`;
    clip.height = `${u.work.h}px`;
    const g = this.spotGeom(d, u);
    if (!g) {
      if (this.spot.style.opacity !== '0' && !u.scene.reduced)
        this.run(this.spot, [{ opacity: 1 }, { opacity: 0 }], {
          duration: ORB_MOTION.spot,
          fill: 'none',
        });
      this.spot.style.opacity = '0';
      return;
    }
    this.spot.classList.toggle('soft', Boolean(d.target?.soft));
    const s = this.spot.style;
    s.transform = `translate(${g.x}px,${g.y}px)`;
    s.width = `${g.w}px`;
    s.height = `${g.h}px`;
    s.borderRadius = `${g.r}px`;
    if (s.opacity !== '1') {
      s.opacity = '1';
      if (!u.scene.reduced)
        this.run(this.spot, [{ opacity: 0 }, { opacity: 1 }], {
          duration: ORB_MOTION.spot,
          easing: 'ease-out',
          fill: 'none',
        });
    }
  }

  /** A soft breath while it rests as the blob; a little quicker while the voice plays. */
  private breathe(u: OrbUpdate): void {
    const on = isBlob(this.cur.shape) && !u.scene.reduced;
    // Three paces: speaking, resting, and listening (slower and smaller: it's paying attention).
    const pace = this.cur.shape === 'aside' ? 'listen' : u.scene.voice ? 'fast' : 'rest';
    if (on && this.breath && pace === this.breathPace) return;
    this.breath?.cancel();
    this.breath = null;
    if (!on) return;
    this.breathPace = pace;
    const fast = pace === 'fast';
    // Big enough to read as alive from across the room (the owner found 2% looked still), with a
    // small rise on the in-breath; still calm next to a hop or a flight.
    const amp = fast ? [1.06, 0.955] : pace === 'listen' ? [1.035, 0.978] : [1.045, 0.97];
    const rise = fast ? 2.5 : pace === 'listen' ? 2 : 3;
    this.breath = this.clay.animate(
      [
        { transform: 'translateY(0) scale(1)' },
        { transform: `translateY(-${rise}%) scale(${amp[0]},${amp[1]})`, offset: 0.4 },
        { transform: `translateY(${rise / 3}%) scale(${amp[1]},${amp[0]})`, offset: 0.75 },
        { transform: 'translateY(0) scale(1)' },
      ],
      {
        duration: fast
          ? ORB_MOTION.breathSpeaking
          : pace === 'listen'
            ? ORB_MOTION.breathListening
            : ORB_MOTION.breath,
        iterations: Number.POSITIVE_INFINITY,
        easing: 'ease-in-out',
      },
    );
  }

  /** It glances towards what you're pointing at: a lean, never a move. */
  private lean(u: OrbUpdate): void {
    const d = this.cur;
    // Listening, it faces you; otherwise it glances at what you point at.
    const toward = u.scene.reduced
      ? null
      : d.shape === 'aside' && u.scene.doing === 'listen'
        ? (u.listener ?? null)
        : u.you && isBlob(d.shape) && d.shape !== 'aside'
          ? u.you
          : null;
    const key = toward ? `${Math.round(toward.x / 8)},${Math.round(toward.y / 8)},${d.key}` : '';
    if (key === this.leanAt) return;
    this.leanAt = key;
    const l = toward ? leanToward(d.p, toward) : { dx: 0, dy: 0, angle: 0 };
    const t = toward
      ? `translate(${l.dx}px,${l.dy}px) rotate(${l.angle}deg) scale(1.06,.95) rotate(${-l.angle}deg)`
      : 'none';
    this.body.animate(
      [{ transform: getComputedStyle(this.body).transform || 'none' }, { transform: t }],
      {
        duration: 320,
        easing: 'cubic-bezier(.3,1.4,.5,1)',
        fill: 'forwards',
      },
    );
  }
}
