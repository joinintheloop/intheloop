/**
 * Which page is on stage (Codex 22). The preview reports every committed navigation, including a
 * link followed inside the frame; the app's browser bar, history, reload and the context sent
 * with a turn all follow that page, not the one the app last asked for.
 */

/** A stage URL as a page: `menu.html`, or a deck at a slide, `pitch.slides.md#3`. */
export function pageOf(url: string): string {
  const u = new URL(url);
  return `${u.pathname.slice(1) || 'index.html'}${u.hash}`;
}

/** The file a page is, without its slide or anchor. */
export const fileOf = (page: string | undefined): string => (page ?? '').split('#')[0] ?? '';

/** Same page (a deck at another slide is the same page). */
export const samePage = (a: string | undefined, b: string | undefined): boolean =>
  Boolean(a && b) && fileOf(a) === fileOf(b);

/**
 * Whether a pin or what the pointer was over still describes the page showing now. Context from
 * an old page is dropped rather than sent with the next turn.
 */
export function onPage(look: { page: string } | null | undefined, shown: string | undefined) {
  return Boolean(look && shown && samePage(look.page, shown));
}
