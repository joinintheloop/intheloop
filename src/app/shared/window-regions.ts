/**
 * Where the window can be dragged from. The native Mac app's WKWebView ignores
 * `-webkit-app-region`, so the window reports these regions to the shell, which hit-tests the
 * mouse-down against them before WebKit sees it (mac/Sources/InLoop/Chrome.swift). Electron
 * gets the same behaviour from CSS (window.css).
 *
 * The model: the strip along the top of the window (as tall as the title bar) and every element
 * marked `data-drag-region` move the window, except where something you can click sits on top.
 * Pure geometry here, so it can be tested without a browser.
 */

/** x, y, width, height in CSS pixels from the window's top-left corner. */
export type Rect = [number, number, number, number];

export interface Regions {
  /** Areas that move the window. */
  drag: Rect[];
  /** Holes in them: things you can click. */
  holes: Rect[];
}

/** Header areas you can move the window by. */
export const DRAG_SELECTOR = '[data-drag-region]';

/** Anything you can click or type in; never a drag handle, even inside a header. */
export const NO_DRAG_SELECTOR = [
  'a[href]',
  'button',
  'input',
  'select',
  'textarea',
  'iframe',
  'video',
  // A label is only clickable when it's a whole radio or checkbox (a card, a toggle); a label
  // around a select in a header shouldn't stop the header dragging.
  'label:has(input[type="radio"], input[type="checkbox"])',
  'summary',
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="slider"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
  '[data-no-drag]',
].join(', ');

/** An element as the collector sees it: where it is, and whether it's visible there. */
export interface Box {
  rect: Rect;
  /** False when something else covers its centre (a sheet's backdrop, the trace viewer). */
  onTop: boolean;
}

const intersects = (a: Rect, b: Rect) =>
  a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];

const round = (r: Rect): Rect => [
  Math.floor(r[0]),
  Math.floor(r[1]),
  Math.ceil(r[2] + (r[0] - Math.floor(r[0]))),
  Math.ceil(r[3] + (r[1] - Math.floor(r[1]))),
];

/**
 * The regions for one layout. `strip` is the title bar's height (0 in full screen, where the
 * window can't move), `width` the window's.
 */
export function regionsFrom(args: {
  strip: number;
  width: number;
  headers: Box[];
  clickables: Box[];
}): Regions {
  const drag: Rect[] = [];
  if (args.strip > 0) drag.push([0, 0, args.width, args.strip]);
  for (const h of args.headers) {
    // A header under a sheet's backdrop is covered: clicking there should reach the backdrop.
    if (h.onTop && h.rect[2] > 0 && h.rect[3] > 0) drag.push(round(h.rect));
  }
  const holes: Rect[] = [];
  for (const c of args.clickables) {
    if (!c.onTop || c.rect[2] <= 0 || c.rect[3] <= 0) continue;
    if (drag.some((d) => intersects(d, c.rect))) holes.push(round(c.rect));
  }
  return { drag, holes };
}

const inside = (r: Rect, x: number, y: number) =>
  x >= r[0] && x < r[0] + r[2] && y >= r[1] && y < r[1] + r[3];

/** Whether a mouse-down at (x, y) moves the window. The shell does the same test natively. */
export function isDraggable(regions: Regions, x: number, y: number): boolean {
  return regions.drag.some((r) => inside(r, x, y)) && !regions.holes.some((r) => inside(r, x, y));
}
