/** Pins and what the person is looking at on the stage (see src/core/meeting/anchor.ts). */

/** An element on the site: what was pinned, or what's under the pointer. */
export type Look = {
  selector?: string;
  text: string;
  page: string;
  scroll?: number;
  /** A spot inside the element (a canvas, a video), as fractions of its size. */
  at?: { x: number; y: number };
  /** A choice the person selected on the page (`data-inloop="select"`), not a point. */
  chose?: boolean;
};

const unit = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1;

/** Messages from the previewed page are untrusted: keep only short, well-formed fields. */
export function toLook(d: Record<string, unknown>): Look | null {
  const page =
    typeof d.page === 'string' && /^[A-Za-z0-9._/-]{1,120}(#\d{1,3})?$/.test(d.page) ? d.page : '';
  if (!page) return null;
  const selector =
    typeof d.selector === 'string' && d.selector && d.selector.length <= 200
      ? d.selector
      : undefined;
  const at = d.at && typeof d.at === 'object' ? (d.at as Record<string, unknown>) : null;
  return {
    page,
    text: typeof d.text === 'string' ? d.text.slice(0, 120) : '',
    ...(selector && { selector }),
    ...(typeof d.scroll === 'number' && d.scroll >= 0 && d.scroll <= 1 && { scroll: d.scroll }),
    ...(at && unit(at.x) && unit(at.y) && { at: { x: at.x, y: at.y } }),
  };
}

export const anchorFor = (l: Look, pinned: boolean) => JSON.stringify({ ...l, pinned });
