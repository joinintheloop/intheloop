/**
 * The loop ring: the one look for "this, here" on the stage (#20, #38). Two kinds share it:
 * - `you`: the person's point. Thin, translucent, no dot, in the colour of their look (#23),
 *   pine teal by default. The window sends it; `color(hex)` sets it.
 * - `claude`: Claude's. A solid pine stroke with the amber dot at the loop's upper right, sitting in
 *   a clean break in the stroke (ADR-060), never on top of it.
 * Either way the stroke straddles the element's own border and follows its corner radius, so it
 * reads as part of the design rather than a box drawn over it.
 *
 * It runs inside the stage's page (the injected client in live.ts), drawn in a shadow root that
 * ignores the pointer and the page's own CSS. The orb presenter (#38) reuses `place` and `clear`
 * and adds motion on top.
 *
 * Plain JS strings, because they run in the page. `RING_BOX_JS` is evaluated by the tests, so the
 * geometry that ships is the geometry that's tested.
 */

/** The person's colour until the window says theirs (#23): the pine of the default look. */
export const YOU_TEAL = '#4a9a86';
export const CLAUDE_PINE = '#2f6f62';
export const CLAUDE_AMBER = '#e0a422';

/**
 * `ringBox(rect, radius, stroke, min)`: where to draw a ring of `stroke` width round `rect` (a
 * viewport rect) whose corners are `radius` px. Elements smaller than `min` are inflated, so a
 * ring round an icon is still a ring. Returns the border box, its corner radius, and the dot's
 * centre (on the stroke, at the loop's upper right).
 */
export const RING_BOX_JS = `function ringBox(rect, radius, stroke, min) {
  let x = rect.x, y = rect.y, w = rect.w, h = rect.h;
  if (w < min) { x -= (min - w) / 2; w = min; }
  if (h < min) { y -= (min - h) / 2; h = min; }
  const half = stroke / 2;
  const rc = Math.max(0, Math.min(radius || 0, w / 2, h / 2));
  const k = 1 - Math.SQRT1_2;
  return {
    x: x - half, y: y - half, w: w + stroke, h: h + stroke,
    r: rc + half,
    dot: { x: x + w - rc * k, y: y + rc * k },
  };
}`;

const CSS = `
:host{all:initial;--you:${YOU_TEAL}}
.ring{position:fixed;box-sizing:border-box;pointer-events:none;transition:opacity .4s ease,left .2s ease,top .2s ease,width .2s ease,height .2s ease}
.ring.you{border:1.5px solid rgb(74 154 134 / .7);border-color:color-mix(in srgb,var(--you) 70%,transparent);box-shadow:0 0 0 1px rgb(255 255 255 / .6)}
.ring.preview{border:1.5px solid rgb(74 154 134 / .35);border-color:color-mix(in srgb,var(--you) 35%,transparent);transition:opacity .15s ease}
.ring.claude{border:3px solid ${CLAUDE_PINE};box-shadow:0 0 0 1px rgb(255 255 255 / .6);-webkit-mask:radial-gradient(circle at var(--dx,100%) var(--dy,0),transparent 9.5px,#000 10px);mask:radial-gradient(circle at var(--dx,100%) var(--dy,0),transparent 9.5px,#000 10px)}
.dot{position:fixed;width:12px;height:12px;margin:-6px 0 0 -6px;border-radius:50%;background:${CLAUDE_AMBER};box-shadow:0 1px 4px rgb(0 0 0 / .25);pointer-events:none;transition:opacity .4s ease}
.out{opacity:0}
.hint{position:fixed;max-width:260px;padding:7px 12px;border-radius:12px;background:rgb(20 27 25 / .92);color:#eef2ee;font:500 13px/1.35 -apple-system,system-ui,sans-serif;box-shadow:0 4px 16px rgb(0 0 0 / .25);pointer-events:none;transition:opacity .3s ease}
@media (prefers-reduced-motion:reduce){.ring,.dot,.hint{transition:none}}
`;

/**
 * Defines `window.__inloopRing` in the page: `place(kind, target, at?)` rings an element (or,
 * with `at` = {x, y} fractions, a 56px circle at that spot of it), `clear(kind)` fades it out,
 * `hint(text)` shows a pill beside the person's ring, `rect(kind)` says where a ring is, and
 * `color(hex)` sets the person's colour.
 * Rings follow their element through scrolling, resizing and slide scaling.
 */
export const RING_CLIENT = `(() => {
  if (window.__inloopRing) return;
  ${RING_BOX_JS}
  const host = document.createElement('div');
  host.setAttribute('data-inloop-overlay', '');
  host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;overflow:visible;z-index:2147483647;pointer-events:none';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = '<style>${CSS.replace(/\n/g, '').replace(/'/g, "\\'")}</style>';
  const mount = () => { if (!host.isConnected) (document.body || document.documentElement).appendChild(host); };
  const rings = {};
  let hintEl = null, hintTimer = 0;
  const radiusOf = (el, scale) => {
    const v = getComputedStyle(el).borderTopRightRadius || '0';
    const n = parseFloat(v) || 0;
    return (v.endsWith('%') ? (n / 100) * el.offsetWidth : n) * scale;
  };
  // A heading or paragraph that spans the page is ringed round its words, not edge to edge.
  const textRect = (el, b) => {
    if (!/^(block|list-item|flex|grid|table-cell)$/.test(getComputedStyle(el).display)) return null;
    for (const c of el.children) if (getComputedStyle(c).display !== 'inline') return null;
    const range = document.createRange();
    range.selectNodeContents(el);
    const t = range.getBoundingClientRect();
    return t.width && t.width < b.width * 0.85 ? t : null;
  };
  const boxFor = (r) => {
    const el = r.el;
    if (!el.isConnected) return null;
    const b = el.getBoundingClientRect();
    if (!b.width && !b.height) return null;
    const words = !r.at && textRect(el, b);
    if (words) {
      const pad = 8;
      return ringBox({ x: words.left - pad, y: words.top - pad / 2, w: words.width + pad * 2, h: words.height + pad }, 10, r.kind === 'claude' ? 3 : 1.5, 24);
    }
    const stroke = r.kind === 'claude' ? 3 : 1.5;
    if (r.at) {
      const cx = b.left + r.at.x * b.width, cy = b.top + r.at.y * b.height;
      return ringBox({ x: cx - 28, y: cy - 28, w: 56, h: 56 }, 28, stroke, 24);
    }
    const scale = el.offsetWidth ? b.width / el.offsetWidth : 1;
    // A little air for the person's ring; Claude's sits right on the border (#38).
    const pad = r.kind === 'claude' ? 0 : 3;
    return ringBox({ x: b.left - pad, y: b.top - pad, w: b.width + pad * 2, h: b.height + pad * 2 }, radiusOf(el, scale) + (pad ? pad : 0), stroke, 24);
  };
  const draw = (r) => {
    const box = boxFor(r);
    r.node.style.display = box ? '' : 'none';
    if (r.dot) r.dot.style.display = box ? '' : 'none';
    if (!box) return;
    // Something as wide as the page is ringed just inside it, not cut off at the edges.
    if (box.x < 2) { box.w -= 2 - box.x; box.x = 2; }
    if (box.x + box.w > innerWidth - 2) box.w = innerWidth - 2 - box.x;
    Object.assign(r.node.style, { left: box.x + 'px', top: box.y + 'px', width: box.w + 'px', height: box.h + 'px', borderRadius: box.r + 'px' });
    if (r.dot) {
      Object.assign(r.dot.style, { left: box.dot.x + 'px', top: box.dot.y + 'px' });
      // The break in the stroke round the dot (a mask on the ring, centred on the dot).
      r.node.style.setProperty('--dx', (box.dot.x - box.x) + 'px');
      r.node.style.setProperty('--dy', (box.dot.y - box.y) + 'px');
    }
    if (r.kind === 'you' && hintEl) placeHint(box);
  };
  const placeHint = (box) => {
    const w = hintEl.offsetWidth, h = hintEl.offsetHeight, gap = 10;
    let x = box.x + box.w + gap, y = box.y + Math.max(0, (Math.min(box.h, 80) - h) / 2);
    // Low on the page the app's own controls (next, captions) sit over the corner: go above.
    const low = box.y + box.h / 2 > innerHeight * 2 / 3;
    if (low || x + w > innerWidth - 8) {
      x = Math.max(8, Math.min(box.x + box.w / 2 - w / 2, innerWidth - w - 8));
      y = low ? box.y - h - gap : box.y + box.h + gap;
    }
    if (y + h > innerHeight - 8) y = Math.max(8, box.y - h - gap);
    if (y < 8) y = box.y + box.h + gap;
    hintEl.style.left = x + 'px'; hintEl.style.top = y + 'px';
  };
  let frame = 0;
  const redraw = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => Object.values(rings).forEach(draw)); };
  addEventListener('scroll', redraw, { capture: true, passive: true });
  addEventListener('resize', redraw);
  // A deck changing slides, a menu opening, content loading: anything that moves or hides a
  // ringed element without scrolling. Only while a ring is up.
  const watch = new MutationObserver(() => { if (Object.keys(rings).length) redraw(); });
  const observe = () => watch.observe(document.documentElement, { attributes: true, childList: true, subtree: true, characterData: true });
  if (document.documentElement) observe();
  addEventListener('hashchange', redraw);
  const remove = (kind, now) => {
    const r = rings[kind];
    if (!r) return;
    delete rings[kind];
    const nodes = [r.node, r.dot].filter(Boolean);
    if (now) nodes.forEach((n) => n.remove());
    else { nodes.forEach((n) => n.classList.add('out')); setTimeout(() => nodes.forEach((n) => n.remove()), 420); }
    if (kind === 'you') hideHint();
  };
  const hideHint = () => { clearTimeout(hintTimer); if (hintEl) { const h = hintEl; hintEl = null; h.classList.add('out'); setTimeout(() => h.remove(), 320); } };
  window.__inloopRing = {
    textRect,
    place(kind, el, at) {
      mount();
      remove(kind, true);
      const node = document.createElement('div');
      node.className = 'ring ' + kind;
      const r = { kind, el, at, node };
      if (kind === 'claude') { r.dot = document.createElement('div'); r.dot.className = 'dot'; }
      rings[kind] = r;
      // Placed before it's attached, so it appears where it belongs instead of sliding in.
      draw(r);
      root.appendChild(node);
      if (r.dot) root.appendChild(r.dot);
      return r;
    },
    clear(kind) { remove(kind, kind === 'preview'); },
    has(kind) { return Boolean(rings[kind]); },
    target(kind) { return rings[kind] ? rings[kind].el : null; },
    rect(kind) { const r = rings[kind]; return r && r.node.style.display !== 'none' ? r.node.getBoundingClientRect() : null; },
    /** The person's colour (#23), as #rrggbb; anything else is ignored. */
    color(hex) { if (/^#[0-9a-f]{6}$/i.test(hex)) host.style.setProperty('--you', hex); },
    /** Where a ring of this kind would go round el (the orb's loop uses Claude's, #38). */
    box(el, kind) {
      const b = boxFor({ el, kind });
      if (!b) return null;
      if (b.x < 2) { b.w -= 2 - b.x; b.x = 2; }
      if (b.x + b.w > innerWidth - 2) b.w = innerWidth - 2 - b.x;
      return b;
    },
    hint(text, ms) {
      hideHint();
      const r = rings.you;
      if (!r || !text) return;
      hintEl = document.createElement('div');
      hintEl.className = 'hint';
      hintEl.setAttribute('role', 'status');
      hintEl.textContent = text;
      root.appendChild(hintEl);
      draw(r);
      hintTimer = setTimeout(hideHint, ms || 6000);
    },
    redraw,
  };
})();`;
