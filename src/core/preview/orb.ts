/**
 * The orb presenter's eyes in the page (#38, ADR-029 as revised). The orb itself is drawn by the
 * app, over the whole stage, so it can travel between pages, before/afters and cards without
 * vanishing on every page load. Only the page can see its own elements, so this measures: the
 * app says what to aim at (`inloop:orb` with an anchor name or Claude's highlight selector), and
 * this answers where it is and which shape fits (`inloop:orb-geo`), again whenever it moves
 * (scrolling, a resize, a slide change, the page reflowing), coalesced to one frame.
 *
 * Shapes it picks (it downgrades, never guesses):
 * - loop: Claude's ring on the element's border (ring.ts geometry), for anything boxy or longer
 *   than one line.
 * - line: an underline under one line of text.
 * - near: beside the element (asked for, or your own ring is on it, so the orb steps aside).
 * - none: nothing to aim at, it's hidden, or it's not on screen.
 *
 * It also reports where your ring is (`you`), so the orb can glance towards what you point at,
 * and where the words near the part are (`text`), so a listening orb doesn't park on them.
 * Plain JS strings, because they run in the page.
 */

export const ORB_CLIENT = `(() => {
  if (window.__inloopOrb) return;
  const R = () => window.__inloopRing;
  const embedded = parent !== window;
  let aim = null;     // { key, at?, selector?, move? } from the app, or null
  let last = '';      // the last geometry sent, so only changes go out
  let sent = null;
  let frame = 0;
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const b = el.getBoundingClientRect();
    if (b.width < 1 || b.height < 1) return false;
    if (getComputedStyle(el).visibility === 'hidden') return false;
    return true;
  };
  const onScreen = (b) => b.bottom > 4 && b.right > 4 && b.top < innerHeight - 4 && b.left < innerWidth - 4;
  const find = (a) => {
    if (a.at) {
      for (const el of document.querySelectorAll('[data-anchor="' + a.at + '"]')) if (visible(el)) return el;
      return null;
    }
    if (a.selector) { try { const el = document.querySelector(a.selector); return visible(el) ? el : null; } catch { return null; } }
    return null;
  };
  const boxy = (el) => {
    if (/^(IMG|SVG|CANVAS|VIDEO|BUTTON|INPUT|SELECT|TEXTAREA|TABLE|UL|OL|IFRAME)$/i.test(el.tagName)) return true;
    const st = getComputedStyle(el);
    const fill = st.backgroundColor !== 'transparent' && st.backgroundColor !== 'rgba(0, 0, 0, 0)';
    return fill || parseFloat(st.borderTopWidth) > 0 || st.backgroundImage !== 'none';
  };
  /** The lines of text in el, and the rect round them. */
  const lines = (el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const tops = [];
    for (const r of range.getClientRects()) if (r.width > 1 && !tops.some((t) => Math.abs(t - r.top) < r.height / 2)) tops.push(r.top);
    return { count: tops.length, rect: range.getBoundingClientRect() };
  };
  const n = (v) => Math.round(v * 10) / 10;
  const rect = (b) => ({ x: n(b.left), y: n(b.top), w: n(b.width), h: n(b.height) });
  /** Where your ring is, as a point, for the orb's glance. */
  const you = () => { const r = R() && R().rect('you'); return r ? { x: n(r.left + r.width / 2), y: n(r.top + r.height / 2) } : null; };
  /**
   * The lines of text on screen near the part (up to 80), so a listening orb settles beside the
   * words rather than on them. Text nodes only: the rings live in their own shadow root.
   */
  const textNear = (b) => {
    const out = [], pad = 260;
    const x0 = b.left - pad, x1 = b.right + pad, y0 = Math.max(0, b.top - pad), y1 = Math.min(innerHeight, b.bottom + pad);
    const walk = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let seen = 0, node;
    while ((node = walk.nextNode()) && seen++ < 4000 && out.length < 80) {
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) {
        if (r.width < 2 || r.height < 2 || r.right < x0 || r.left > x1 || r.bottom < y0 || r.top > y1) continue;
        out.push(rect(r));
        if (out.length >= 80) break;
      }
    }
    return out;
  };
  const measure = () => {
    if (!aim) return null;
    const out = { key: aim.key, shape: 'none', vw: innerWidth, vh: innerHeight };
    const y = you();
    if (y) out.you = y;
    const el = find(aim);
    if (!el) return out;
    const b0 = el.getBoundingClientRect();
    if (!onScreen(b0)) return out;
    out.anchor = el.getAttribute('data-anchor') || null;
    out.text = textNear(b0);
    let shape = aim.move === 'near' || aim.move === 'line' || aim.move === 'loop' ? aim.move : '';
    const text = !boxy(el) ? lines(el) : { count: 0 };
    if (!shape) shape = text.count === 1 ? 'line' : 'loop';
    if (shape === 'line' && text.count !== 1) shape = 'loop';
    // You're pointing at it: your ring has it, and the orb steps beside it.
    const mine = R() && R().target('you');
    if (mine && (mine === el || el.contains(mine) || mine.contains(el))) shape = 'near';
    out.shape = shape;
    if (shape === 'line') {
      const t = text.rect, gap = Math.max(5, t.height * 0.14);
      out.line = { x0: n(Math.max(4, t.left)), x1: n(Math.min(innerWidth - 4, t.right)), y: n(Math.min(innerHeight - 4, t.bottom + gap)) };
      out.box = rect(t);
    } else if (shape === 'near') {
      // A heading that spans the page is beside its words, not at the page's edge.
      out.box = rect((R() && R().textRect && R().textRect(el, b0)) || b0);
    } else {
      // ring.ts gives the stroke's outer box for Claude's ring; the path runs down its middle.
      const b = R().box(el, 'claude');
      if (!b) { out.shape = 'none'; return out; }
      out.box = { x: n(b.x + 1.5), y: n(b.y + 1.5), w: n(b.w - 3), h: n(b.h - 3), r: n(Math.max(0, b.r - 1.5)) };
    }
    return out;
  };
  const send = () => {
    frame = 0;
    const g = measure();
    const key = JSON.stringify(g);
    if (key === last) return;
    last = key;
    sent = g;
    if (embedded && g) parent.postMessage(Object.assign({ type: 'inloop:orb-geo' }, g), '*');
  };
  const follow = () => { if (aim && !frame) frame = requestAnimationFrame(send); };
  addEventListener('scroll', follow, { capture: true, passive: true });
  addEventListener('resize', follow);
  addEventListener('hashchange', follow);
  const watch = new MutationObserver(follow);
  const NAME = /^[a-z][a-z0-9-]{0,30}$/;
  const clean = (m) => {
    if (!m || typeof m !== 'object' || m.on !== true || !m.aim || typeof m.aim !== 'object') return null;
    const a = m.aim;
    if (typeof a.key !== 'string') return null;
    const s = { key: a.key.slice(0, 80) };
    if (typeof a.at === 'string' && NAME.test(a.at)) s.at = a.at;
    else if (typeof a.selector === 'string' && a.selector.length < 400) s.selector = a.selector;
    if (['loop', 'line', 'near'].includes(a.move)) s.move = a.move;
    return s;
  };
  window.__inloopOrb = {
    /** What the app wants measured; anything else (off, nothing to aim at) stops measuring. */
    set(m) {
      const next = clean(m);
      const fresh = next && (!aim || next.key !== aim.key || next.at !== aim.at || next.selector !== aim.selector);
      aim = next;
      if (!aim) { watch.disconnect(); last = ''; sent = null; return; }
      watch.observe(document.documentElement, { attributes: true, childList: true, subtree: true, characterData: true });
      // A new thing to point at that's scrolled out of sight: bring it into view (gently), and
      // the geometry follows the scroll.
      if (fresh) {
        const el = find(aim);
        if (el && !onScreen(el.getBoundingClientRect())) {
          const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
          el.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'center' });
        }
        last = '';
      }
      send();
    },
    refresh: follow,
    /** The last geometry sent, for tests. */
    state() { return sent; },
  };
})();`;
