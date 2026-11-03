import qrcode from 'qrcode-generator';
import type { ConnectView, PhoneEntry } from '../../shared/ipc.js';

/**
 * The words Settings › Your phone and the window use for the companion phone, kept apart from
 * the components so they can be tested without a window.
 */

/** "just now", "4 min ago", "3 hours ago", "yesterday", "12 Oct". */
export function ago(iso: string | undefined, now = Date.now()): string {
  const t = iso ? Date.parse(iso) : Number.NaN;
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? 'an hour ago' : `${h} hours ago`;
  const d = Math.round(h / 24);
  if (d === 1) return 'yesterday';
  if (d < 7) return `${d} days ago`;
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** One phone's line under its name: whether it's here now, and where it can reach the Mac. */
export function phoneLine(p: PhoneEntry, connectOn = false, now = Date.now()): string {
  // With Connect on, a phone paired before it was on needs pairing again to use it away.
  const where = p.away
    ? 'On Wi-Fi and away from home'
    : connectOn
      ? 'Wi-Fi only. Pair it again to use it away from home'
      : 'On Wi-Fi';
  if (p.connected) return `Connected · ${where}`;
  if (p.lastSeen) return `Last seen ${ago(p.lastSeen, now)} · ${where}`;
  return p.id.startsWith('c:') ? 'Away from home, through Connect' : `Not seen yet · ${where}`;
}

/** The line under Connect's switch, once it's on (or turning on or off). */
export function connectLine(c: ConnectView, now = Date.now()): string {
  if (c.busy === 'on') return 'Turning Connect on…';
  if (c.busy === 'off') return 'Turning Connect off and deleting what this Mac kept in the relay…';
  if (!c.on) return '';
  if (c.problem) return `Connect on · ${c.problem}`;
  if (!c.running) return 'Connect on · starting…';
  return c.lastSync ? `Connect on · last sync ${ago(c.lastSync, now)}` : 'Connect on';
}

/** "for 9 more minutes" until a pairing code stops working. */
export function codeLeft(expiresAt: number, now = Date.now()): string {
  const m = Math.ceil((expiresAt - now) / 60_000);
  if (m <= 1) return 'for about a minute more';
  return `for ${m} more minutes`;
}

/** The phone-meeting banner's line: which meeting, and that the Mac is quiet meanwhile. */
export function bannerLine(live: { project: string; title?: string }): string {
  return `${live.title || live.project} · Claude’s voice is off on the Mac`;
}

/**
 * A QR code for `text`, as one SVG path (crisp at any size, no canvas) in a square of `size`
 * modules, the standard four-module quiet zone included. Error correction M suits a link shown on
 * a screen; the version grows with the text.
 */
export function qrPath(text: string): { size: number; d: string } {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!qr.isDark(r, c)) continue;
      // A run of dark modules on a row is one rectangle.
      let w = 1;
      while (c + w < n && qr.isDark(r, c + w)) w++;
      d += `M${c + 4} ${r + 4}h${w}v1h-${w}z`;
      c += w - 1;
    }
  }
  return { size: n + 8, d };
}
