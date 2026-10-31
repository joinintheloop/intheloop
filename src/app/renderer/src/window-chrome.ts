/**
 * Tells the native Mac app where the window can be dragged from (see
 * src/app/shared/window-regions.ts for the model and mac/Sources/InLoop/Chrome.swift for the
 * hit test). WKWebView ignores `-webkit-app-region`, and the shell has to decide on the
 * mouse-down itself, before WebKit sees it, so the regions are sent ahead of time whenever the
 * layout changes. Electron has no `chrome` handler; it uses the CSS in window.css.
 */
import {
  type Box,
  DRAG_SELECTOR,
  NO_DRAG_SELECTOR,
  type Rect,
  regionsFrom,
} from '../../shared/window-regions';
import './window.css';

interface ChromeWindow {
  webkit?: { messageHandlers?: Record<string, { postMessage(m: unknown): void } | undefined> };
  /** Set by the shell: the title bar's height in points. */
  __inloopChrome?: { strip?: number };
}

/** Where an element is, and whether it's what you'd actually click at its centre. */
function box(el: Element, r = el.getBoundingClientRect()): Box {
  const x = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1);
  const y = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1);
  const hit = document.elementFromPoint(x, y);
  const rect: Rect = [r.left, r.top, r.width, r.height];
  return { rect, onTop: hit !== null && (hit === el || el.contains(hit)) };
}

function measure(strip: number) {
  const headers = [...document.querySelectorAll(DRAG_SELECTOR)].map((el) => box(el));
  // Only clickables in the draggable band matter.
  const band = Math.max(strip, ...headers.filter((h) => h.onTop).map((h) => h.rect[1] + h.rect[3]));
  const clickables: Box[] = [];
  for (const el of document.querySelectorAll(NO_DRAG_SELECTOR)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && r.top < band && r.bottom > 0) clickables.push(box(el, r));
  }
  return regionsFrom({ strip, width: window.innerWidth, headers, clickables });
}

export function startWindowChrome(): void {
  const w = window as unknown as ChromeWindow;
  const handler = w.webkit?.messageHandlers?.chrome;
  if (!handler) return;
  let last = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastRun = 0;
  const run = () => {
    timer = undefined;
    lastRun = performance.now();
    const fullscreen = document.documentElement.hasAttribute('data-fullscreen');
    const regions = measure(fullscreen ? 0 : (w.__inloopChrome?.strip ?? 28));
    const json = JSON.stringify(regions);
    if (json === last) return;
    last = json;
    handler.postMessage({ type: 'regions', ...regions });
  };
  // At most every 100 ms: the meeting changes the page many times a second (levels, captions).
  const schedule = () => {
    if (timer !== undefined) return;
    const wait = Math.max(0, 100 - (performance.now() - lastRun));
    timer = setTimeout(() => requestAnimationFrame(run), wait);
  };
  new MutationObserver(schedule).observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
  });
  for (const type of ['resize', 'inloop-chrome']) window.addEventListener(type, schedule);
  for (const type of ['scroll', 'transitionend', 'animationend']) {
    document.addEventListener(type, schedule, { capture: true, passive: true });
  }
  void document.fonts?.ready.then(schedule);
  schedule();
}
