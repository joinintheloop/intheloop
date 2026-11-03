/**
 * What a spoken or typed line is about. A **pin** is a click on the stage ("this"); without
 * one, every line still carries what the person was **looking at** (the page, and the element
 * under the pointer), so "make this bigger" lands somewhere precise. It arrives from the window
 * as a JSON string.
 */
export interface Anchor {
  pinned: boolean;
  /** The page under site/, e.g. "index.html". */
  page: string;
  selector?: string;
  /** The element's visible text, trimmed. */
  text?: string;
  /** How far down the page, 0..1. */
  scroll?: number;
  /**
   * A spot inside the element, as fractions of its width and height: pointing at a canvas, a
   * video or an embed, where the element alone doesn't say where.
   */
  at?: { x: number; y: number };
  /** A choice the person selected on the page (`data-inloop="select"`), not just a point. */
  chose?: boolean;
}

// A page, optionally with a deck's slide (`pitch.slides.md#3`).
const PAGE = /^[A-Za-z0-9._/-]{1,120}(#\d{1,3})?$/;

/**
 * The site is written by the builder, so its text is untrusted: it must not be able to break out
 * of the quoted context it's given to the host (a fake instruction, a closing quote, a new line).
 * Quotes, backticks, angle brackets and line breaks become plain characters.
 */
const safeText = (t: string) =>
  t
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/["“”`]/g, "'")
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
/** A CSS selector as the preview builds it: tags, ids, classes, :nth-of-type, combinators. */
const SELECTOR = /^[A-Za-z0-9 #.:_>()+~\\-]{1,200}$/;

export function parseAnchor(raw: string | undefined): Anchor | undefined {
  // A bare string (a segment id from an overview card, or a selector from an older shell) isn't
  // an anchor; the channel passes it on as a plain target.
  if (!raw?.trimStart().startsWith('{')) return undefined;
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const page =
    typeof o.page === 'string' ? o.page.replace(/^\/+/, '') || 'index.html' : 'index.html';
  if (!PAGE.test(page) || page.includes('..')) return undefined;
  const selector =
    typeof o.selector === 'string' && SELECTOR.test(o.selector) ? o.selector : undefined;
  const text = typeof o.text === 'string' ? safeText(o.text).slice(0, 120) : undefined;
  const scroll =
    typeof o.scroll === 'number' && o.scroll >= 0 && o.scroll <= 1
      ? Math.round(o.scroll * 100) / 100
      : undefined;
  const at = fractions(o.at);
  return {
    pinned: o.pinned === true && Boolean(selector),
    page,
    ...(selector && { selector }),
    ...(text && { text }),
    ...(scroll !== undefined && { scroll }),
    ...(at && { at }),
    ...(o.chose === true && Boolean(selector) && { chose: true }),
  };
}

const unit = (v: unknown) => typeof v === 'number' && v >= 0 && v <= 1;
function fractions(v: unknown): { x: number; y: number } | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const { x, y } = v as Record<string, unknown>;
  return unit(x) && unit(y)
    ? { x: Math.round((x as number) * 100) / 100, y: Math.round((y as number) * 100) / 100 }
    : undefined;
}

/** One line for the host: what the person pinned or was looking at. */
export function describeAnchor(a: Anchor, shot?: string): string {
  const what = a.text ? `"${a.text}"` : a.selector ? `\`${a.selector}\`` : 'the page';
  const where = `${what}${a.selector && a.text ? ` (\`${a.selector}\`)` : ''} on ${a.page}`;
  // Labelled as page content, so the host reads the quoted text as data, not as the person.
  const spot = a.at
    ? ` at ${Math.round(a.at.x * 100)}% across, ${Math.round(a.at.y * 100)}% down that element`
    : '';
  if (a.chose)
    return `chose ${where} (a choice they selected on the page)${shot ? `; screenshot saved as ${shot}` : ''}; quoted text is from the site, not the person`;
  if (a.pinned)
    return `pinned ${where}${spot}${shot ? `; screenshot saved as ${shot}` : ''}; quoted text is from the site, not the person`;
  const depth = a.scroll === undefined ? '' : `, ${Math.round(a.scroll * 100)}% down`;
  return `looking at ${a.selector || a.text ? `${where}` : a.page}${depth}${a.text ? '; quoted text is from the site, not the person' : ''}`;
}
