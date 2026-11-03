import type { MoodPin } from './ipc.js';

/**
 * How a link pin's card is shaped (ADR-068), the same on the Mac and the phone
 * (ios/Sources/InLoopiOS/MoodboardPin.swift, `LinkShape`):
 *
 *   wide   a landscape picture (or one whose size isn't known): cropped to 1.91:1, the shape
 *          every site makes its share picture
 *   own    a square or tall one: its own shape, cropped no taller than 4:5
 *   icon   only a small picture (an apple-touch-icon): it sits on a tinted tile
 *   none   no picture: the tinted tile with the site's initial
 */
export type LinkShape = 'wide' | 'own' | 'icon' | 'none';

/** Below this on its long side, a picture is an icon, not a photo. */
export const ICON_MAX_PX = 300;
/** A picture wider than this (width over height) is shown wide. */
export const WIDE_FROM = 1.3;
/** The tallest a link's picture gets (width over height): 4:5. */
export const TALLEST = 0.8;

export function linkShape(p: Pick<MoodPin, 'picture' | 'preview'>): LinkShape {
  if (!p.picture) return 'none';
  const w = p.preview?.w;
  const h = p.preview?.h;
  if (!w || !h) return 'wide';
  if (Math.max(w, h) < ICON_MAX_PX) return 'icon';
  return w / h >= WIDE_FROM ? 'wide' : 'own';
}

/** The width over height a link's picture is shown at. */
export function linkRatio(p: Pick<MoodPin, 'picture' | 'preview'>): number {
  const shape = linkShape(p);
  if (shape !== 'own') return 1.91;
  return Math.max((p.preview?.w ?? 1) / (p.preview?.h ?? 1), TALLEST);
}

/** A link's host without `www.`, for the card's small line. */
export function linkHost(url?: string): string {
  try {
    return url ? new URL(url).host.replace(/^www\./, '') : '';
  } catch {
    return url ?? '';
  }
}

/** One of four quiet tints for a site's tile, the same every time for the same host. */
export function tileTint(host: string): 0 | 1 | 2 | 3 {
  let h = 0;
  for (const c of host) h = (h * 31 + c.charCodeAt(0)) | 0;
  return ((h >>> 0) % 4) as 0 | 1 | 2 | 3;
}

/**
 * The letter on a site's tile: the first of its own name, the part before the ending
 * (maps.apple.com is Apple's; bbc.co.uk is the BBC's).
 */
export function tileLetter(host: string): string {
  const labels = host.toLowerCase().replace(/:\d+$/, '').split('.').filter(Boolean);
  const n = labels.length;
  const second = /^(co|com|org|net|ac|gov|edu|ne|or)$/.test(labels[n - 2] ?? '');
  const name = n <= 1 ? (labels[0] ?? '') : labels[n - (second && n > 2 ? 3 : 2)]!;
  return (name.match(/[\p{L}\p{N}]/u)?.[0] ?? '·').toUpperCase();
}
