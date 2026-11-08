/**
 * Claude on stage (#38): the overlay that holds the orb, over the whole stage. It works out what
 * the orb points at, in its own coordinates, and hands that to the actor:
 * - on a live page, from the page's own measurements (`inloop:orb-geo`, untrusted, so clamped);
 * - in the window's own stage (a before/after, the decision card), from `data-orb-anchor`.
 * It re-measures when the page reports a move, when the stage resizes and when the stage's own
 * content shifts (the before/after's divider), coalesced to one frame.
 */
import { useEffect, useRef } from 'react';
import type { OrbScene } from '../../../shared/orb';
import type { Box, Pt } from '../../../shared/orb-motion';
import { OrbActor, type OrbTarget } from './actor';

/** One page measurement, as the page sends it (preview/orb.ts). */
interface PageGeo {
  key: string;
  shape: 'loop' | 'line' | 'near' | 'none';
  vw: number;
  vh: number;
  anchor?: string | null;
  box?: Box & { r?: number };
  line?: { x0: number; y: number; x1: number };
  you?: Pt;
  /** Lines of text near the part, so a listening orb doesn't park on them. */
  text?: Box[];
}

const num = (v: unknown, lo = -1e5, hi = 1e5): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null;

/** The page is builder-written: only well-formed numbers and a known shape get through. */
export function cleanGeo(d: Record<string, unknown>): PageGeo | null {
  if (d.type !== 'inloop:orb-geo' || typeof d.key !== 'string') return null;
  const shape = d.shape;
  if (shape !== 'loop' && shape !== 'line' && shape !== 'near' && shape !== 'none') return null;
  const vw = num(d.vw, 1, 20000);
  const vh = num(d.vh, 1, 20000);
  if (!vw || !vh) return null;
  const box = (b: unknown): (Box & { r?: number }) | undefined => {
    if (!b || typeof b !== 'object') return undefined;
    const o = b as Record<string, unknown>;
    const x = num(o.x);
    const y = num(o.y);
    const w = num(o.w, 0);
    const h = num(o.h, 0);
    if (x === null || y === null || w === null || h === null) return undefined;
    const r = num(o.r, 0, 2000);
    return { x, y, w, h, ...(r !== null && { r }) };
  };
  const out: PageGeo = { key: d.key.slice(0, 80), shape, vw, vh };
  const b = box(d.box);
  if (b) out.box = b;
  if (d.line && typeof d.line === 'object') {
    const l = d.line as Record<string, unknown>;
    const x0 = num(l.x0);
    const x1 = num(l.x1);
    const y = num(l.y);
    if (x0 !== null && x1 !== null && y !== null) out.line = { x0, x1, y };
  }
  if (d.you && typeof d.you === 'object') {
    const p = d.you as Record<string, unknown>;
    const x = num(p.x);
    const y = num(p.y);
    if (x !== null && y !== null) out.you = { x, y };
  }
  if (typeof d.anchor === 'string' && /^[a-z][a-z0-9-]{0,30}$/.test(d.anchor))
    out.anchor = d.anchor;
  if (Array.isArray(d.text)) {
    const text = d.text
      .slice(0, TEXT_MAX)
      .map(box)
      .filter((b): b is Box & { r?: number } => Boolean(b));
    if (text.length) out.text = text.map(({ x, y, w, h }) => ({ x, y, w, h }));
  }
  return out;
}

/** At most this many lines of text come from the page. */
const TEXT_MAX = 80;

/**
 * The page's measurement in the overlay's coordinates: shifted by where the frame sits and scaled
 * by how the frame is drawn. Something mostly outside the frame isn't pointed at.
 */
export function mapGeo(
  g: PageGeo,
  frame: Box,
): { target: OrbTarget | null; you?: Pt; text?: Box[] } {
  const k = frame.w / g.vw;
  const p = (x: number, y: number): Pt => ({ x: frame.x + x * k, y: frame.y + y * k });
  const you = g.you ? p(g.you.x, g.you.y) : undefined;
  const text = g.text?.map((b) => ({ ...p(b.x, b.y), w: b.w * k, h: b.h * k }));
  if (text) {
    const { text: _t, ...rest } = g;
    return { ...mapGeo(rest, frame), text };
  }
  if (g.shape === 'none' || !g.box) return { target: null, ...(you && { you }) };
  const o = p(g.box.x, g.box.y);
  const box = { x: o.x, y: o.y, w: g.box.w * k, h: g.box.h * k };
  const inside =
    Math.max(0, Math.min(box.x + box.w, frame.x + frame.w) - Math.max(box.x, frame.x)) *
    Math.max(0, Math.min(box.y + box.h, frame.y + frame.h) - Math.max(box.y, frame.y));
  if (box.w * box.h > 0 && inside / (box.w * box.h) < 0.4)
    return { target: null, ...(you && { you }) };
  const target: OrbTarget = {
    key: g.key,
    shape: g.shape,
    box,
    ...(g.anchor && { label: g.anchor }),
  };
  if (g.shape === 'loop') target.loop = { ...box, r: (g.box.r ?? 0) * k };
  if (g.shape === 'line' && g.line) {
    const a = p(g.line.x0, g.line.y);
    target.line = { x0: a.x, x1: frame.x + g.line.x1 * k, y: a.y };
  }
  return { target, ...(you && { you }) };
}

/**
 * Who it turns towards while it listens (#38): your tile for your voice, the type box for typing,
 * in the overlay's coordinates (often outside it: the panel is beside the stage). With neither on
 * screen, the bottom of the stage, where you are.
 */
function listenerAt(by: 'voice' | 'typing', lr: DOMRect): Pt {
  const el = document.querySelector<HTMLElement>(
    by === 'typing' ? '.panel:not(.closed) form.type textarea' : '.tile.you',
  );
  const r = el?.getBoundingClientRect();
  if (r && r.width > 4 && r.height > 4)
    return { x: r.left + r.width / 2 - lr.left, y: r.top + r.height / 2 - lr.top };
  return { x: lr.width / 2, y: lr.height + 40 };
}

/**
 * What the orb and its dot never sit under, in the overlay's coordinates: your self-view, the
 * captions' lane (where Claude's words show at the bottom, and the captions themselves when
 * they've moved to the top) and the stage's chip. The lane is fixed, not the captions' current
 * size, so the orb doesn't shuffle each time a caption comes and goes.
 */
export function avoidZones(lr: DOMRect, doc: ParentNode = document): Box[] {
  const out: Box[] = [];
  const add = (el: Element | null, pad = 6) => {
    const r = el?.getBoundingClientRect();
    if (!r || r.width < 2 || r.height < 2) return;
    const b = {
      x: r.left - lr.left - pad,
      y: r.top - lr.top - pad,
      w: r.width + pad * 2,
      h: r.height + pad * 2,
    };
    if (b.x < lr.width && b.y < lr.height && b.x + b.w > 0 && b.y + b.h > 0) out.push(b);
  };
  add(doc.querySelector('.tile.you'));
  // In the room (#54) the captions and the change's chip sit in the lane under the stage, and
  // this layer stops above it: there's nothing of theirs to keep clear of over the work.
  if (doc.querySelector('.stage > .lane')) return out;
  add(doc.querySelector('.stage-chip.bottom-left'));
  add(doc.querySelector('.captions.top'));
  out.push(captionLane(lr.width, lr.height));
  return out;
}

/** Where captions sit at the bottom of a stage this size (styles.css `.captions`). */
export function captionLane(w: number, h: number): Box {
  const cw = Math.min(760, w - 96);
  return { x: (w - cw) / 2 - 6, y: h - 22 - 84, w: cw + 12, h: 84 + 22 };
}

/**
 * A thing in the window's own stage, as the orb's target. A side of a before/after fills the
 * stage, so its loop sits just inside it (its stroke and dot aren't cut off at the edge); the
 * decision card and a board's title get a perch beside them; a charter part (ADR-106) is lit
 * with its own corners and has a seat for the orb in its corner (`data-orb-perch`).
 */
export function localTarget(
  local: string,
  raw: Box,
  node: Element,
  lr: { left: number; top: number },
): OrbTarget {
  if (local === 'decision') return { key: 'decision', shape: 'near', box: raw, label: 'decision' };
  if (local === 'board')
    return { key: 'board', shape: 'near', box: raw, label: 'board', quiet: true };
  if (local.startsWith('part:')) {
    const seat = node.querySelector('[data-orb-perch]')?.getBoundingClientRect();
    const radius = Number.parseFloat(getComputedStyle(node).borderTopLeftRadius) || 12;
    return {
      key: local,
      shape: 'loop',
      box: raw,
      loop: { ...raw, r: radius },
      label: local.slice(5),
      soft: true,
      ...(seat &&
        seat.width > 2 && {
          perch: {
            x: seat.left - lr.left + seat.width / 2,
            y: seat.top - lr.top + seat.height / 2,
          },
        }),
    };
  }
  const inset = 12;
  const box = {
    x: raw.x + inset,
    y: raw.y + inset,
    w: Math.max(4, raw.w - inset * 2),
    h: Math.max(4, raw.h - inset * 2),
  };
  return { key: local, shape: 'loop', box, loop: { ...box, r: 10 }, label: local };
}

/** How long the orb holds for the page to measure a new part before giving up on it. */
const GEO_WAIT_MS = 450;

const rel = (r: DOMRect, to: DOMRect): Box => ({
  x: r.left - to.left,
  y: r.top - to.top,
  w: r.width,
  h: r.height,
});

export function OrbStage(props: {
  scene: OrbScene;
  frame: React.RefObject<HTMLIFrameElement | null>;
  onStop: () => void;
  /** What it points at sits low on the stage, where the captions are: they move to the top. */
  onLow?: (low: boolean) => void;
  /** It has stopped and started turning to you (turn and listen), for the shell's log. */
  onListening?: () => void;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const actor = useRef<OrbActor | null>(null);
  const geo = useRef<PageGeo | null>(null);
  /** The frame that measurement came from: another page's words don't count. */
  const geoFrame = useRef<HTMLIFrameElement | null>(null);
  const sceneRef = useRef(props.scene);
  sceneRef.current = props.scene;
  const stopRef = useRef(props.onStop);
  stopRef.current = props.onStop;
  const lowRef = useRef(props.onLow);
  lowRef.current = props.onLow;
  const listeningRef = useRef(props.onListening);
  listeningRef.current = props.onListening;
  const wasLow = useRef(false);
  const raf = useRef(0);
  /** The aim waiting for the page's measurement, and since when. */
  const pendingAim = useRef<{ key: string; since: number; timer: number } | null>(null);
  /** True while it's worth waiting for `key`'s measurement; re-measures when the wait runs out. */
  const waitForGeo = (key: string): boolean => {
    const now = performance.now();
    const p = pendingAim.current;
    if (p?.key !== key) {
      if (p) clearTimeout(p.timer);
      pendingAim.current = {
        key,
        since: now,
        timer: window.setTimeout(() => schedule(), GEO_WAIT_MS + 10),
      };
      return true;
    }
    return now - p.since < GEO_WAIT_MS;
  };

  /** Works out the target from the latest measurements and tells the actor. */
  const measure = useRef(() => {
    raf.current = 0;
    const el = layer.current;
    const a = actor.current;
    if (!el || !a) return;
    const scene = sceneRef.current;
    const lr = el.getBoundingClientRect();
    if (lr.width < 1) return;
    const stage: Box = { x: 0, y: 0, w: lr.width, h: lr.height };
    const iframe = props.frame.current;
    const fr = iframe?.isConnected ? rel(iframe.getBoundingClientRect(), lr) : null;
    let target: OrbTarget | null = null;
    let you: Pt | undefined;
    let text: Box[] | undefined;
    if (scene.local) {
      const host = el.parentElement;
      const node = host?.querySelector<HTMLElement>(`[data-orb-anchor="${scene.local}"]`);
      const r = node?.getBoundingClientRect();
      // A side still being revealed (or rewound) isn't pointed at until the wipe has settled.
      // A part scrolled out of sight (a long charter on a short window) isn't pointed at: the orb
      // would perch at the stage's edge beside something else.
      const seen = r
        ? Math.max(0, Math.min(r.bottom, lr.bottom) - Math.max(r.top, lr.top)) *
          Math.max(0, Math.min(r.right, lr.right) - Math.max(r.left, lr.left))
        : 0;
      if (
        node &&
        r &&
        r.width > 2 &&
        r.height > 2 &&
        seen >= 0.4 * r.width * r.height &&
        !node.closest('[data-orb-wait]')
      )
        target = localTarget(scene.local, rel(r, lr), node, lr);
    } else if (scene.aim && fr && geo.current && geo.current.key === scene.aim.key) {
      const m = mapGeo(geo.current, fr);
      target = m.target;
      you = m.you;
      text = m.text;
    } else if (scene.aim && fr && waitForGeo(scene.aim.key)) {
      // A new part to point at, not measured yet (the page answers within a frame or two): the
      // orb holds where it is rather than starting home and turning round mid-air.
      return;
    } else if (fr && geo.current && geoFrame.current === iframe) {
      // Listening (no aim): the page's last measurement still says where its words are.
      const m = mapGeo(geo.current, fr);
      you = m.you;
      text = m.text;
    }
    const low =
      Boolean(target) &&
      scene.doing === 'speak' &&
      target!.box.y + target!.box.h / 2 > stage.h * (2 / 3);
    if (low !== wasLow.current) {
      wasLow.current = low;
      lowRef.current?.(low);
    }
    a.update({
      scene,
      stage,
      work: fr && !scene.local ? fr : stage,
      target,
      ...(you && { you }),
      ...(scene.listen && { listener: listenerAt(scene.listen, lr) }),
      avoid: avoidZones(lr),
      ...(text && { text }),
    });
  });
  const schedule = () => {
    if (!raf.current) raf.current = requestAnimationFrame(() => measure.current());
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: one actor for the overlay's life; it reads props through refs
  useEffect(() => {
    const el = layer.current;
    if (!el) return;
    const a = new OrbActor(el);
    actor.current = a;
    a.hit.setAttribute('aria-label', 'Stop Claude (Esc)');
    a.hit.dataset.tip = 'Stop Claude';
    a.hit.dataset.tipKey = 'Esc';
    a.hit.addEventListener('click', () => stopRef.current());
    a.onListening = () => listeningRef.current?.();
    a.requestMeasure = () => schedule();
    // Where it landed, on the stage, for the smoke run and the shots.
    a.onLanded = (shape, label) => {
      const stage = el.closest<HTMLElement>('.stage');
      if (!stage) return;
      stage.dataset.orb = `${shape}:${label}`;
      stage.dataset.orbSeen = [...(stage.dataset.orbSeen ?? '').split(' '), stage.dataset.orb]
        .filter(Boolean)
        .slice(-12)
        .join(' ');
    };
    const onMsg = (e: MessageEvent) => {
      if (!props.frame.current || e.source !== props.frame.current.contentWindow) return;
      const g = cleanGeo((e.data ?? {}) as Record<string, unknown>);
      if (!g) return;
      geo.current = g;
      geoFrame.current = props.frame.current;
      schedule();
    };
    window.addEventListener('message', onMsg);
    // A resize moves what the spotlight showed: it goes out now, and comes back once measured.
    let sized = false;
    const ro = new ResizeObserver(() => {
      if (sized) a.layoutChanged();
      sized = true;
      schedule();
    });
    ro.observe(el);
    // The window's own stage moving under the orb (the before/after's divider, a card growing).
    // Its own drawing is left out, or every move it makes would measure again.
    const mo = new MutationObserver((records) => {
      if (records.some((r) => !el.contains(r.target))) schedule();
    });
    // The charter scrolls on a short stage, and its parts grow into focus: the seat moves with
    // them (ADR-106).
    const host = el.parentElement;
    const moved = (e: Event) => {
      if (!(e.target instanceof Node) || !el.contains(e.target)) schedule();
    };
    host?.addEventListener('scroll', moved, true);
    host?.addEventListener('transitionend', moved);
    host?.addEventListener('animationend', moved);
    if (el.parentElement)
      mo.observe(el.parentElement, {
        attributes: true,
        attributeFilter: ['style', 'class', 'data-orb-wait'],
        subtree: true,
        childList: true,
        // A board's title changing in place (React keeps the element) moves what's pointed at.
        characterData: true,
      });
    schedule();
    return () => {
      window.removeEventListener('message', onMsg);
      host?.removeEventListener('scroll', moved, true);
      host?.removeEventListener('transitionend', moved);
      host?.removeEventListener('animationend', moved);
      ro.disconnect();
      mo.disconnect();
      cancelAnimationFrame(raf.current);
      raf.current = 0;
      if (pendingAim.current) clearTimeout(pendingAim.current.timer);
      a.destroy();
      actor.current = null;
    };
  }, []);

  const sceneKey = JSON.stringify(props.scene);
  const listening = props.scene.doing === 'listen';
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measured whenever the scene changes
  useEffect(() => {
    // You started talking: it turns now, not on the next frame.
    if (listening && raf.current) {
      cancelAnimationFrame(raf.current);
      raf.current = 0;
    }
    if (listening) measure.current();
    else schedule();
  }, [sceneKey]);

  return <div ref={layer} className="orb-layer" aria-hidden="false" />;
}
