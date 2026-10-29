import type { Server, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { watch } from 'chokidar';
import { serveSite } from '../builder/screenshot.js';

/**
 * The stage's live preview: the same contained site server the screenshots use, plus
 * - live reload: the page reloads whenever site/ changes (builder edits, live edits);
 * - point mode: click any element to point at it while you talk. The page posts the element's
 *   CSS selector and text to the app window, which attaches it to your next turn;
 * - highlight: the host can point at an element (`show_on_stage` with a selector).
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
            res.end(CLIENT);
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

/** Runs inside the previewed page. Plain JS, no dependencies. */
const CLIENT = `(() => {
  const es = new EventSource('/__inloop/events');
  es.addEventListener('reload', () => location.reload());
  let pointing = false, hovered = null;
  const style = document.createElement('style');
  style.textContent = '.__inloop-hover{outline:2px dashed #e0a422!important;outline-offset:2px;cursor:crosshair!important}.__inloop-mark{outline:3px solid #e0a422!important;outline-offset:4px;transition:outline-color .3s}.__inloop-pin{outline:3px solid #e0a422!important;outline-offset:3px;box-shadow:0 0 0 9px rgba(224,164,34,.22)!important}';
  document.head.appendChild(style);
  function selectorFor(el) {
    if (el.id) return '#' + CSS.escape(el.id);
    const parts = [];
    while (el && el.nodeType === 1 && el !== document.body && parts.length < 4) {
      let part = el.tagName.toLowerCase();
      const cls = [...el.classList].filter(c => !c.startsWith('__inloop')).slice(0, 2);
      if (cls.length) part += '.' + cls.map(c => CSS.escape(c)).join('.');
      else if (el.parentElement) {
        const same = [...el.parentElement.children].filter(c => c.tagName === el.tagName);
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(el) + 1) + ')';
      }
      parts.unshift(part);
      if (el.id) break;
      el = el.parentElement;
    }
    return parts.join(' > ');
  }
  document.addEventListener('mouseover', e => {
    if (!pointing) return;
    hovered && hovered.classList.remove('__inloop-hover');
    hovered = e.target; hovered.classList.add('__inloop-hover');
  }, true);
  const page = () => (location.pathname.slice(1) || 'index.html') + (/.slides.md$/.test(location.pathname) && /^#d{1,3}$/.test(location.hash) ? location.hash : '');
  const depth = () => { const h = document.documentElement.scrollHeight - innerHeight; return h > 0 ? Math.min(1, scrollY / h) : 0; };
  const label = el => (el.innerText || el.alt || el.getAttribute('aria-label') || '').trim().slice(0, 120);
  let pinned = null;
  document.addEventListener('click', e => {
    if (!pointing) return;
    e.preventDefault(); e.stopPropagation();
    const el = e.target;
    el.classList.remove('__inloop-hover');
    pinned && pinned.classList.remove('__inloop-pin');
    pinned = el; el.classList.add('__inloop-pin');
    parent.postMessage({ type: 'inloop:pointed', selector: selectorFor(el), text: label(el), page: page(), scroll: depth() }, '*');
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
      if (key !== lastLook) { lastLook = key; parent.postMessage(msg, '*'); }
    }, 350);
  };
  document.addEventListener('mousemove', e => look(e.target), { passive: true });
  addEventListener('scroll', () => look(document.elementFromPoint(innerWidth / 2, innerHeight / 2)), { passive: true });
  window.addEventListener('message', e => {
    const m = e.data || {};
    if (m.type === 'inloop:clear-pin') { pinned && pinned.classList.remove('__inloop-pin'); pinned = null; }
    if (m.type === 'inloop:point-mode') {
      pointing = !!m.on;
      if (!pointing && hovered) hovered.classList.remove('__inloop-hover');
    }
    if (m.type === 'inloop:highlight') {
      document.querySelectorAll('.__inloop-mark').forEach(x => x.classList.remove('__inloop-mark'));
      const el = m.selector && document.querySelector(m.selector);
      if (el) { el.classList.add('__inloop-mark'); el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    }
  });
})();`;
