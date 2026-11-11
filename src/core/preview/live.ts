import type { Server, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { watch } from 'chokidar';
import { serveSite } from '../builder/screenshot.js';
import { ORB_CLIENT } from './orb.js';
import { RING_CLIENT, YOU_TEAL } from './ring.js';
import { SELECTOR_FOR } from './selector.js';

/**
 * The stage's live preview: the same contained site server the screenshots use, plus
 * - live reload: the page reloads whenever site/ changes (builder edits, live edits);
 * - point mode (on by default in a meeting, #20): a click drops your ring on an element and posts
 *   its selector and text to the app window, which attaches it to your next turn. Cmd-click uses
 *   the page, and a click on a choice (`data-inloop="select"`) selects it;
 * - highlight: the host can point at an element (`show_on_stage` with a selector), drawn as
 *   Claude's ring (ring.ts).
 */
export class LivePreview {
  origin = '';
  private server?: Server;
  private clients = new Set<ServerResponse>();
  private watcher?: ReturnType<typeof watch>;

  constructor(private projectDir: string) {}

  async start(): Promise<string> {
    if (this.origin) return this.origin;
    const site = join(this.projectDir, 'site');
    const { origin, server } = await serveSite(site, {
      extras: {
        inject: '<script src="/__inloop/client.js"></script>',
        handle: (path, _req, res) => {
          if (path === '/__inloop/client.js') {
            res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
            res.end(STAGE_CLIENT);
            return true;
          }
          if (path === '/__inloop/events') {
            res.writeHead(200, {
              'content-type': 'text/event-stream',
              'cache-control': 'no-store',
              connection: 'keep-alive',
            });
            res.write(': connected\n\n');
            this.clients.add(res);
            res.on('close', () => this.clients.delete(res));
            return true;
          }
          return false;
        },
      },
    });
    this.server = server;
    this.origin = origin;
    let timer: NodeJS.Timeout | undefined;
    this.watcher = watch(site, { ignoreInitial: true }).on('all', () => {
      clearTimeout(timer);
      timer = setTimeout(() => this.broadcast('reload'), 150);
    });
    return origin;
  }

  url(page = 'index.html'): string {
    return `${this.origin}/${page.replace(/^\/+/, '')}`;
  }

  private broadcast(event: string): void {
    for (const c of this.clients) c.write(`event: ${event}\ndata: {}\n\n`);
  }

  async stop(): Promise<void> {
    await this.watcher?.close();
    for (const c of this.clients) c.end();
    this.server?.close();
    this.origin = '';
  }
}

/**
 * The loop cursor: a clear circle in the person's colour (their look, #23), with a white halo for
 * dark pages.
 */
export const loopCursorSvg = (color: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="#fff" stroke-opacity=".85" stroke-width="4"/><circle cx="12" cy="12" r="9" fill="${color}" fill-opacity=".08" stroke="${color}" stroke-width="2"/></svg>`;
export const LOOP_CURSOR_SVG = loopCursorSvg(YOU_TEAL);

/**
 * Things that are themselves interactive: a plain click uses them, as on any page (the owner,
 * Nov 10: "the clicks require cmd + click to work, is that the best way?"). ⌥-click points at
 * one instead, to talk about it without pressing it.
 */
const INTERACTIVE =
  'a[href],button,input,select,textarea,label,summary,[role=button],[role=link],[role=tab],[role=checkbox],[contenteditable=""],[contenteditable=true],[onclick]';
/** Things meant to be chosen: a click selects them, with no ring (#20). `data-select` is #38's. */
const SELECT = '[data-inloop="select"],[data-select]';

/** Fields you type in: the text cursor, not the pointing one. */
const TEXT_FIELDS =
  'textarea,input:not([type]),input[type=text],input[type=search],input[type=email],input[type=url],input[type=tel],input[type=number],input[type=password],[contenteditable=""],[contenteditable=true]';

/**
 * Runs inside the previewed page. Plain JS, no dependencies. The ring itself is ring.ts.
 * In point mode a click on the work points (your ring lands, and the app hears what you pointed
 * at), while a click on a button, link or field just works; ⌥-click points at one of those, and
 * ⌘-click uses whatever is under it. A click on a choice selects it. Hover previews where a
 * point would land.
 */
export const STAGE_CLIENT = `${RING_CLIENT}
${ORB_CLIENT}
(() => {
  const R = window.__inloopRing;
  // Your ring moved: the orb steps beside what you're pointing at (#38).
  const orbRefresh = () => window.__inloopOrb && window.__inloopOrb.refresh();
  const embedded = parent !== window;
  const post = (m) => { if (embedded) parent.postMessage(m, '*'); };
  const es = new EventSource('/__inloop/events');
  // In the app, the app reloads the page in a fresh frame and keeps this one up until that has
  // painted (no blank flash), at the same page, slide and scroll; anywhere else the page reloads
  // itself.
  let appReloads = false;
  es.addEventListener('reload', () => {
    if (appReloads && embedded)
      post({ type: 'inloop:reload', x: scrollX, y: scrollY, href: location.pathname + location.search + location.hash });
    else location.reload();
  });
  let pointing = false, meta = false, alt = false, hints = { first: false, cmd: false }, pinned = null;
  // The cursor and the ring are in the person's colour, which the window sends with the mode.
  let you = '${YOU_TEAL}';
  const cursorSvg = ${JSON.stringify(loopCursorSvg('{c}'))};
  const cursorFor = (c) => 'url("data:image/svg+xml,' + encodeURIComponent(cursorSvg.split('{c}').join(c)).replace(/'/g, '%27') + '") 12 12, crosshair';
  const style = document.createElement('style');
  const css = () => 'html.__inloop-point,html.__inloop-point *{cursor:' + cursorFor(you) + '!important}'
    + 'html.__inloop-point :is(${SELECT}),html.__inloop-point :is(${SELECT}) *{cursor:pointer!important}'
    // Buttons, links and fields work with a plain click, so they look the way they do anywhere.
    + 'html.__inloop-point:not(.__inloop-alt) :is(${INTERACTIVE}),html.__inloop-point:not(.__inloop-alt) :is(${INTERACTIVE}) *{cursor:pointer!important}'
    + 'html.__inloop-point:not(.__inloop-alt) :is(${TEXT_FIELDS}){cursor:text!important}'
    + 'html.__inloop-embedded :is(${SELECT}){transition:translate .15s ease,filter .15s ease}'
    + 'html.__inloop-embedded :is(${SELECT}):hover{translate:0 -1px;filter:drop-shadow(0 6px 10px rgb(0 0 0 / .18))}';
  style.textContent = css();
  (document.head || document.documentElement).appendChild(style);
  const setColor = (c) => {
    if (typeof c !== 'string' || !/^#[0-9a-f]{6}$/i.test(c) || c === you) return;
    you = c;
    style.textContent = css();
    R.color(c);
  };
  if (embedded) document.documentElement.classList.add('__inloop-embedded');
  const INTERACTIVE = '${INTERACTIVE}';
  const SELECT = '${SELECT}';
  ${SELECTOR_FOR}
  const query = (s) => { try { return s ? document.querySelector(s) : null; } catch { return null; } };
  const elOf = (t) => t && t.nodeType === 1 ? t : t && t.parentElement;
  const page = () => (location.pathname.slice(1) || 'index.html') + (/.slides.md$/.test(location.pathname) && /^#\\d{1,3}$/.test(location.hash) ? location.hash : '');
  const depth = () => { const h = document.documentElement.scrollHeight - innerHeight; return h > 0 ? Math.min(1, scrollY / h) : 0; };
  const label = el => (el.innerText || el.alt || el.getAttribute('aria-label') || '').trim().slice(0, 120);
  const isMedia = (el) => /^(CANVAS|VIDEO|EMBED|OBJECT|IFRAME)$/.test(el.tagName);
  /** What a click on t points at: the link or button it's in, else its block (not a word in it). */
  const pick = (t) => {
    let el = elOf(t);
    if (!el) return null;
    const use = control(el);
    if (use) return use;
    while (el.parentElement && el !== document.body && !isMedia(el) && !/^(IMG|svg)$/.test(el.tagName) && getComputedStyle(el).display === 'inline') el = el.parentElement;
    return el;
  };
  /**
   * The page itself, a wrapper filling most of it, or a page-wide wrapper of other blocks (a
   * section's outer div): nothing in particular, so no ring, and a click there clears yours.
   */
  const isEmpty = (el) => {
    if (el === document.body || el === document.documentElement) return true;
    if (isMedia(el) || el.tagName === 'IMG' || el.matches(INTERACTIVE)) return false;
    const b = el.getBoundingClientRect();
    if (b.width * b.height >= 0.8 * innerWidth * innerHeight) return true;
    return b.width >= innerWidth * 0.95 && [...el.children].some((c) => getComputedStyle(c).display !== 'inline');
  };
  // Where your ring landed, told once per point (not while scrolling), so the captions pick a
  // side when it lands and hold it until it clears.
  const reportLow = () => {
    const r = R.rect('you');
    post({ type: 'inloop:ring-at', low: Boolean(r) && r.top + r.height / 2 > innerHeight * 2 / 3 });
  };
  const unpoint = (tell) => {
    R.clear('you');
    pinned = null;
    if (tell) post({ type: 'inloop:unpointed' });
    reportLow();
    orbRefresh();
  };
  const point = (el, at) => {
    R.clear('preview');
    pinned = el;
    R.place('you', el, at);
    post({ type: 'inloop:pointed', selector: selectorFor(el), text: label(el), page: page(), scroll: depth(), ...(at && { at }) });
    if (hints.first) { hints.first = false; R.hint('Talk about it. Buttons still work', 7000); }
    reportLow();
    orbRefresh();
  };
  let previewTimer = 0;
  const sync = () => {
    document.documentElement.classList.toggle('__inloop-point', pointing && !meta);
    if (!pointing || meta) { clearTimeout(previewTimer); R.clear('preview'); }
  };
  const setMeta = (v) => { if (v !== meta) { meta = v; sync(); } };
  // \u2325 held: buttons and links can be pointed at, so they show the pointing cursor again.
  const setAlt = (v) => { if (v !== alt) { alt = v; document.documentElement.classList.toggle('__inloop-alt', alt); } };
  // Pointing swallows the press too, so a click on a field or a drag handle doesn't reach the page.
  /**
   * The button, link or field a click lands on, if any. Not a page-wide wrapper that happens to
   * carry a handler (\`<body onclick>\`): that would make everything in it unpointable.
   */
  const control = (t) => {
    const c = t.closest(INTERACTIVE);
    if (!c || c === document.body || c === document.documentElement) return null;
    const b = c.getBoundingClientRect();
    return b.width * b.height >= 0.5 * innerWidth * innerHeight ? null : c;
  };
  /** A link to another site: followed, it would replace the work on stage with no way back. */
  const leaves = (c) => {
    const a = c.closest('a[href]');
    try { return Boolean(a) && new URL(a.href, location.href).origin !== location.origin; } catch { return true; }
  };
  /**
   * A click that uses the page: ⌘ held, or a plain click on a button, link or field. A plain
   * click on a link to another site points at it instead.
   */
  const uses = (e, t) => {
    if (e.metaKey) return true;
    const c = e.altKey ? null : control(t);
    return Boolean(c) && !leaves(c);
  };
  const swallow = (e) => {
    if (!pointing || e.button !== 0) return;
    const t = elOf(e.target);
    if (!t || t.closest(SELECT) || uses(e, t)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  ['pointerdown', 'mousedown', 'pointerup', 'mouseup'].forEach((type) => addEventListener(type, swallow, true));
  addEventListener('click', (e) => {
    const t = elOf(e.target);
    if (!t) return;
    const choice = t.closest(SELECT);
    if (choice) {
      // The page's own handler selects it; the app tells Claude which one.
      post({ type: 'inloop:selected', selector: selectorFor(choice), text: label(choice), page: page() });
      return;
    }
    if (uses(e, t)) {
      if (pointing && control(t)) post({ type: 'inloop:used' });
      // ⌘-click would open a new tab, which the stage doesn't have: open it here instead.
      const a = t.closest('a[href]');
      if (embedded && a && e.metaKey) {
        const u = new URL(a.href, location.href);
        if (u.origin === location.origin) { e.preventDefault(); location.assign(u.href); }
      }
      return;
    }
    if (!pointing || e.button !== 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const el = pick(t);
    if (!el || isEmpty(el)) { if (pinned) unpoint(true); return; }
    let at;
    if (isMedia(el)) {
      const b = el.getBoundingClientRect();
      at = { x: Math.round(((e.clientX - b.left) / b.width) * 1000) / 1000, y: Math.round(((e.clientY - b.top) / b.height) * 1000) / 1000 };
    } else if (el === pinned) { unpoint(true); return; }
    point(el, at);
  }, true);
  // Hover: a faint ring previews what a click would point at.
  addEventListener('mouseover', (e) => {
    if (!pointing || meta) return;
    clearTimeout(previewTimer);
    const t = elOf(e.target);
    previewTimer = setTimeout(() => {
      if (!pointing || meta || !t) return;
      // Nothing previews over a button or link: a click there presses it (⌥ held points).
      const over = alt ? null : control(t);
      const el = t.closest(SELECT) || (over && !leaves(over)) ? null : pick(t);
      if (!el || isEmpty(el) || isMedia(el) || el === pinned) R.clear('preview');
      else if (R.target('preview') !== el) R.place('preview', el);
    }, 120);
  }, true);
  document.documentElement.addEventListener('mouseleave', () => { clearTimeout(previewTimer); R.clear('preview'); });
  // The meeting's keys (src/app/shared/keys.ts): in a meeting the window owns next and back, the
  // mic and camera shortcuts, and push-to-talk, so they work the same with focus in here. The
  // page keeps its own fields and controls: a key in a text field, or Space on a button, is its.
  let hostKeys = { on: false, ptt: false };
  const deck = /\\.slides\\.md$/.test(location.pathname);
  const editing = () => { const a = document.activeElement; return Boolean(a) && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable); };
  const onControl = () => { const a = document.activeElement; return Boolean(a) && a !== document.body && Boolean(a.closest(INTERACTIVE)); };
  /** Whether the meeting takes this key; it's forwarded either way when it might be one of its. */
  // Space held for push-to-talk: its key-up is the meeting's too (a button's Space stays its own).
  let spaceHeld = false;
  const claims = (e, phase) => {
    const c = e.code, m = e.metaKey, other = e.ctrlKey || e.altKey;
    if (phase === 'up') { const was = c === 'Space' && spaceHeld; if (c === 'Space') spaceHeld = false; return was; }
    if (c === 'PageUp' || c === 'PageDown') return !m && !other && !e.shiftKey;
    if (c === 'ArrowLeft' || c === 'ArrowRight') return !other && !e.shiftKey && !editing() && (m || deck);
    if (c === 'Space') return (spaceHeld = hostKeys.ptt && !m && !other && !editing() && !onControl());
    if (c === 'KeyD' || c === 'KeyE') return m && !other;
    if (c === 'KeyC') return m && e.altKey && !e.ctrlKey;
    return false;
  };
  const forward = (e, phase) => {
    if (!hostKeys.on || e.isComposing) return false;
    const esc = e.key === 'Escape' && phase === 'down';
    const take = claims(e, phase);
    if (!take && !esc) return false;
    post({ type: 'inloop:key', phase, key: String(e.key).slice(0, 20), code: e.code, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, repeat: e.repeat, composing: e.isComposing, editing: editing(), control: onControl(), deck });
    // Esc still reaches the page (it may close its own menu); the rest are the meeting's alone.
    if (take) { e.preventDefault(); e.stopImmediatePropagation(); }
    return true;
  };
  // Losing focus mid-hold (the app switched away) lets go of push-to-talk.
  const letGo = () => { if (hostKeys.on) post({ type: 'inloop:key', phase: 'up', key: ' ', code: 'Space' }); };
  addEventListener('blur', () => { setMeta(false); setAlt(false); letGo(); });
  addEventListener('keydown', (e) => { if (e.key === 'Alt') setAlt(true); }, true);
  addEventListener('keyup', (e) => { if (e.key === 'Alt') setAlt(false); }, true);
  document.addEventListener('visibilitychange', () => { if (document.hidden) letGo(); });
  addEventListener('keyup', (e) => { if (e.key === 'Meta') setMeta(false); forward(e, 'up'); }, true);
  addEventListener('keydown', (e) => {
    if (e.key === 'Meta') { setMeta(true); return; }
    if (forward(e, 'down')) return;
    if (e.key === 'Escape') { post({ type: 'inloop:escape' }); return; }
    if (e.key !== 'Enter' || e.isComposing || !pointing) return;
    const a = document.activeElement;
    if (!a || a === document.body || a.closest(SELECT) || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable) return;
    if (e.metaKey) {
      if (a.matches('a[href]') && new URL(a.href, location.href).origin === location.origin) { e.preventDefault(); location.assign(a.href); }
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (a === pinned) unpoint(true); else point(a);
  }, true);
  // What the person is looking at, even without a pin: the element under the pointer and how
  // far down the page. Throttled; sent only when it changes.
  let lastLook = '', lookTimer = 0;
  const look = target => {
    clearTimeout(lookTimer);
    lookTimer = setTimeout(() => {
      const el = target && target.nodeType === 1 ? target : null;
      const msg = { type: 'inloop:looking', page: page(), scroll: Math.round(depth() * 20) / 20, ...(el && el !== document.body ? { selector: selectorFor(el), text: label(el).slice(0, 80) } : {}) };
      const key = JSON.stringify(msg);
      if (key !== lastLook) { lastLook = key; post(msg); }
    }, 350);
  };
  // The person is moving, scrolling or typing in the page: at most once a second, so the app's
  // control bar (which never sees the frame's own events) doesn't fade while they're busy here.
  // "looking" can't stand in for it: it waits for the pointer to stop and skips repeats.
  let lastActive = 0;
  const active = () => {
    const t = Date.now();
    if (t - lastActive < 1000) return;
    lastActive = t;
    post({ type: 'inloop:active' });
  };
  addEventListener('mousemove', (e) => { setMeta(e.metaKey); setAlt(e.altKey); look(e.target); active(); }, { capture: true, passive: true });
  addEventListener('scroll', () => { look(document.elementFromPoint(innerWidth / 2, innerHeight / 2)); active(); }, { passive: true });
  addEventListener('keydown', active, { capture: true, passive: true });
  // Which page this is, so the app restores your point only on the page it was made on (the
  // frame can follow a link the app doesn't see).
  post({ type: 'inloop:ready', page: page() });
  // A navigation inside the page (an anchor, history back, a route change) is told too, so the
  // app's bar and history and what goes with the next turn follow the page you're on.
  let lastPage = page();
  const navigated = () => { const p = page(); if (p !== lastPage) { lastPage = p; post({ type: 'inloop:navigated', page: p }); } };
  addEventListener('hashchange', navigated);
  addEventListener('popstate', navigated);
  const pushState = history.pushState;
  history.pushState = function (...args) { const r = pushState.apply(this, args); navigated(); return r; };
  // Painted at least once: the app can let the page before go (no blank frame between them).
  const painted = () => requestAnimationFrame(() => requestAnimationFrame(() => post({ type: 'inloop:painted' })));
  if (document.readyState === 'complete') painted();
  else addEventListener('load', painted, { once: true });
  addEventListener('message', (e) => {
    if (e.source !== parent) return;
    const m = e.data || {};
    if (m.type === 'inloop:host-keys') hostKeys = { on: Boolean(m.on), ptt: Boolean(m.ptt) };
    if (m.type === 'inloop:clear-pin') unpoint(false);
    if (m.type === 'inloop:pin') {
      const el = query(m.selector);
      const at = m.at && typeof m.at.x === 'number' && typeof m.at.y === 'number' ? { x: m.at.x, y: m.at.y } : undefined;
      if (el) { pinned = el; R.place('you', el, at); reportLow(); orbRefresh(); }
    }
    if (m.type === 'inloop:point-mode') {
      setColor(m.color);
      pointing = Boolean(m.on);
      hints = { first: Boolean(m.hints && m.hints.first), cmd: Boolean(m.hints && m.hints.cmd) };
      sync();
    }
    if (m.type === 'inloop:meta') setMeta(Boolean(m.on));
    if (m.type === 'inloop:hold-reloads') appReloads = true;
    if (m.type === 'inloop:scroll' && Number.isFinite(m.x) && Number.isFinite(m.y))
      scrollTo({ left: m.x, top: m.y, behavior: 'instant' });
    // The orb presenter's state (#38): validated inside, drawn in its own layer.
    if (m.type === 'inloop:orb' && window.__inloopOrb) window.__inloopOrb.set(m.state);
    if (m.type === 'inloop:highlight') {
      const el = query(m.selector);
      if (el) { R.place('claude', el); el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      else R.clear('claude');
    }
  });
})();`;
