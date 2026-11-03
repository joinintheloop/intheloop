import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { kindOf, sheetCells, splitSlides } from './render.js';

/**
 * The text a visitor would read: tags dropped, entities decoded, whitespace collapsed, so
 * "1234&nbsp;NE Alberta" or "&#36;12" can't slip past a fact check.
 */
export function renderedText(html: string): string {
  const named: Record<string, string> = {
    nbsp: ' ',
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    dollar: '$',
  };
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => named[n.toLowerCase()] ?? m)
    .replace(/[\s ]+/g, ' ');
}

/**
 * What the person reads on a page of the work as it is now: a deck's slide (`deck.slides.md#3`),
 * a document, a sheet, or a page's text, without anchor marks, at most `max` characters. The host
 * is given it with the stage, so it can answer "is our phone number on there?" from the page
 * instead of saying it can't see it (ADR-049). Undefined when there's no such page.
 */
export function pageText(siteDir: string, page: string, max = 1200): string | undefined {
  const [path = '', hash = ''] = page.split('#');
  let file: string;
  let source: string;
  try {
    // Inside the site, as the site server serves it: links and `..` resolved first, and a folder
    // means its index.html (Codex review).
    const root = realpathSync(siteDir);
    file = realpathSync(join(root, path.replace(/^\/+/, '')));
    if (statSync(file).isDirectory()) file = realpathSync(join(file, 'index.html'));
    if (file !== root && !file.startsWith(root + sep)) return undefined;
    source = readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  const kind = kindOf(file);
  let text: string;
  if (kind === 'slides') {
    const slides = splitSlides(source);
    const n = Math.min(Math.max(Number.parseInt(hash, 10) || 1, 1), slides.length);
    text = `slide ${n} of ${slides.length}: ${slides[n - 1]?.body ?? ''}`;
  } else if (/\.html?$/i.test(file)) text = renderedText(source);
  // A sheet as it reads on stage: formulas as their values (ADR-058, Codex review).
  else if (kind === 'sheet')
    text = sheetCells(file, source)
      .map((r) => r.map((c) => c.text).join(', '))
      .join('\n');
  else text = source;
  const plain = text
    .replace(/\s*\{@[a-z][a-z0-9-]*\}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? `${plain.slice(0, max)}…` : plain;
}

/**
 * The whole text of one piece of work (every slide of a deck, a page, a document, a sheet),
 * without anchor marks, at most `max` characters. The presentation judge gets it as part of what
 * was built: a builder's commit says "a short deck for the staff briefing", and without the
 * slides themselves the judge marked "doors open at 7am" as an unsupported detail. Undefined for
 * anything that isn't text the person reads.
 */
export function workText(path: string, source: string, max = 1500): string | undefined {
  const kind = kindOf(path);
  let text: string;
  if (kind === 'slides')
    text = splitSlides(source)
      .map((s, i) => `slide ${i + 1}: ${s.body}`)
      .join(' / ');
  else if (kind === 'page') text = renderedText(source);
  else if (kind === 'doc' || kind === 'sheet') text = source;
  else return undefined;
  const plain = text
    .replace(/\s*\{@[a-z][a-z0-9-]*\}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return undefined;
  return plain.length > max ? `${plain.slice(0, max)}…` : plain;
}
