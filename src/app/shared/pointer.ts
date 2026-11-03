/**
 * Pointing at the stage (#20), as pure functions the window and the tests share. A click on the
 * work points (your ring lands there); ⌘-click uses the page; things meant to be chosen select.
 */

/** ⌘-clicks on interactive things before the "⌘-click to …" hint stops showing. */
export const CMD_CLICKS_TO_RETIRE = 3;
export const HINT_FIRST_KEY = 'inloop.hint.point';
export const HINT_CMD_KEY = 'inloop.hint.cmdClick';

export interface PointHints {
  /** The one-time "Talk about it, or ⌘-click to use" (M16: six words at most) on the first point. */
  first: boolean;
  /** "⌘-click to open it / press it" when the point lands on a link, button or field. */
  cmd: boolean;
}

/**
 * Documents, decks and spreadsheets are rendered by the app and have nothing to use with
 * ⌘-click, so they never get the hints. Only a built page (`.html`) does.
 */
export function isSitePage(page: string): boolean {
  const file = page.split('#')[0]!.split('?')[0]!;
  return file === '' || file.endsWith('/') || /\.html?$/i.test(file);
}

export function hintsFor(at: { page: string; firstDone: boolean; cmdClicks: number }): PointHints {
  if (!isSitePage(at.page)) return { first: false, cmd: false };
  const cmd = at.cmdClicks < CMD_CLICKS_TO_RETIRE;
  return { first: !at.firstDone && cmd, cmd };
}

/** Reads the hint memory; storage that throws (a locked-down WebView) means "no hints". */
export function readHints(store: Pick<Storage, 'getItem'>): {
  firstDone: boolean;
  cmdClicks: number;
} {
  try {
    const n = Number(store.getItem(HINT_CMD_KEY) ?? 0);
    return {
      firstDone: store.getItem(HINT_FIRST_KEY) === '1',
      cmdClicks: Number.isFinite(n) && n > 0 ? Math.floor(n) : 0,
    };
  } catch {
    return { firstDone: true, cmdClicks: CMD_CLICKS_TO_RETIRE };
  }
}

/** One real ⌘-click on something interactive. Returns the new count. */
export function countCmdClick(store: Pick<Storage, 'getItem' | 'setItem'>): number {
  const { cmdClicks } = readHints(store);
  const next = Math.min(cmdClicks + 1, CMD_CLICKS_TO_RETIRE);
  try {
    store.setItem(HINT_CMD_KEY, String(next));
  } catch {
    // Not remembered: the hint just keeps showing a little longer.
  }
  return next;
}

export function markFirstPoint(store: Pick<Storage, 'setItem'>): void {
  try {
    store.setItem(HINT_FIRST_KEY, '1');
  } catch {
    // Not remembered.
  }
}

/** Esc stops Claude while it talks or writes; with Claude idle it takes your ring away. */
export function escAction(presence: string, pinned: boolean): 'stop' | 'clear' | null {
  if (presence === 'speaking' || presence === 'thinking') return 'stop';
  return pinned ? 'clear' : null;
}

/**
 * The words on the pin chip: what you pointed at, or the choice you made on the page (which
 * rides with your next turn rather than sending one, since the page is untrusted).
 */
export function pinLabel(text: string | undefined, chose = false): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return chose ? 'You chose this one' : 'Pointing at this part';
  const q = `“${t.length > 48 ? `${t.slice(0, 47)}…` : t}”`;
  return chose ? `You chose ${q}` : `Pointing at ${q}`;
}
