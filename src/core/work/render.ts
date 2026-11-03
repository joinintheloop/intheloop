import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { marked, type Token, type Tokens } from 'marked';
import { type Cell, type SheetLoader, Workbook } from './formulas.js';
import { docCss, openRing, sheetCss, slidesCss } from './looks.js';
import {
  fileLook,
  isLook,
  isSerif,
  projectOf,
  readLoopLook,
  type Theme,
  themeCss,
  themeFor,
} from './theme.js';

/**
 * Turns the work Claude makes in `site/` into pages the stage can show, pin and screenshot, all
 * through the same site server: a Markdown document, a slide deck (`*.slides.md`, slides split by
 * `---`), or a spreadsheet (`*.csv`). HTML pages, images and PDFs are shown as they are. Every
 * part a person might point at has a stable id (`#slide-3`, `#cell-B4`, `#para-7`), so a pin names
 * it plainly.
 */

export type WorkKind = 'page' | 'slides' | 'doc' | 'sheet' | 'image' | 'pdf';

export function kindOf(path: string): WorkKind | undefined {
  const p = path.toLowerCase();
  if (p.endsWith('.slides.md')) return 'slides';
  if (p.endsWith('.md')) return 'doc';
  if (p.endsWith('.csv')) return 'sheet';
  if (p.endsWith('.html') || p.endsWith('.htm')) return 'page';
  if (/\.(png|jpe?g|webp|gif|svg)$/.test(p)) return 'image';
  if (p.endsWith('.pdf')) return 'pdf';
  return undefined;
}

/** True for files the server renders into HTML rather than sending as they are. */
export const rendered = (path: string) => ['slides', 'doc', 'sheet'].includes(kindOf(path) ?? '');

export interface RenderOptions {
  /**
   * The loop whose look to use. By default it's the folder holding the file's `site/`; a
   * revision exported to a temp folder (before/after) names the real loop here.
   */
  projectDir?: string;
  /** A theme already worked out (tests, previews). */
  theme?: Theme;
}

/**
 * The look a piece of work renders in (ADR-063): the file's own `<!-- theme: … -->`, else the
 * loop's (charter, moodboard), else In the Loop's default. `INLOOP_WORK_LOOK` forces a look, for
 * trying them (`scripts/work-shots.ts --look`).
 */
export function themeOf(path: string, source: string, opts: RenderOptions = {}): Theme {
  if (opts.theme) return opts.theme;
  const forced = process.env.INLOOP_WORK_LOOK;
  const own = kindOf(path) === 'sheet' ? undefined : fileLook(source);
  const project = opts.projectDir ?? projectOf(path);
  let loop = {};
  try {
    if (project) loop = readLoopLook(project);
  } catch {
    // An unreadable loop renders in the default look.
  }
  return themeFor(loop, isLook(forced) ? forced : own);
}

export function renderWork(path: string, source: string, opts: RenderOptions = {}): string {
  const kind = kindOf(path);
  const theme = themeOf(path, source, opts);
  if (kind === 'slides') return renderSlides(path, source, theme);
  if (kind === 'sheet') return renderSheet(path, source, theme);
  return renderDoc(path, source, theme);
}

// ── shared ──────────────────────────────────────────────────────────────────────────────────

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const page = (theme: Theme, title: string, css: string, body: string, script = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>${themeCss(theme)}${css}</style></head><body class="look-${theme.look}">${body}${script ? `<script>${script}</script>` : ''}</body></html>`;

/**
 * Gives block elements stable ids, so pins on a document or slide read "#para-4". `count` carries
 * the numbering across the blocks of one slide or document, rendered one at a time, so the ids
 * are the ones the whole would get.
 */
function withIds(html: string, prefix: string, count = { n: 0 }): string {
  return html.replace(
    /<(p|h[1-6]|li|blockquote|table|pre)(\s|>)/g,
    (_m, tag: string, rest: string) => {
      count.n++;
      return `<${tag} id="${prefix}-${count.n}"${rest}`;
    },
  );
}

/**
 * Wide tables scroll inside their own box instead of widening the page on a phone (ADR-061). The
 * table keeps its id, so pins and anchors on it and its cells are unchanged.
 */
const scrollTables = (html: string) =>
  html
    .replace(/<table\b/g, '<div class="table-wrap"><table')
    .replace(/<\/table>/g, '</table></div>');

/**
 * Turns `{@name}` at the end of a rendered heading, paragraph, bullet, quote or cell into
 * `data-anchor="name"` on that element (the marker itself is removed). For decks and documents.
 */
export function annotateAnchors(html: string): string {
  const block = 'h[1-6]|p|li|blockquote|td|th';
  const re = new RegExp(
    `<(${block})\\b([^>]*)>((?:(?!<\\/?(?:${block})\\b)[\\s\\S])*?)\\s*\\{@([a-z][a-z0-9-]{0,30})\\}`,
    'g',
  );
  let out = html;
  // A bullet with a nested list can carry its own marker and its children's: repeat until none.
  for (let i = 0; i < 4 && re.test(out); i++) {
    re.lastIndex = 0;
    out = out.replace(
      re,
      (_m, tag: string, attrs: string, inner: string, name: string) =>
        `<${tag}${attrs.includes('data-anchor=') ? attrs : `${attrs} data-anchor="${name}"`}>${inner}`,
    );
  }
  // Markers that weren't on a block (inside inline code, say) are left out of view.
  return out.replace(/\s*\{@[a-z][a-z0-9-]{0,30}\}/g, '');
}

const titleOf = (md: string, path: string) =>
  /^#\s+(.+)$/m
    .exec(md)?.[1]
    ?.replace(/\s*\{@[a-z][a-z0-9-]{0,30}\}/g, '')
    .trim() ?? basename(path).replace(/\.(slides\.)?md$|\.csv$/i, '');

// ── blocks: the top-level parts of a slide or document, each rendered alone ─────────────────

interface Block {
  token: Token;
  html: string;
  /** Its words, without Markdown or anchor marks. */
  text: string;
}

const wordsOf = (s: string) =>
  s
    .replace(/\s*\{@[a-z][a-z0-9-]{0,30}\}/g, '')
    .replace(/[*_`]/g, '')
    .trim();

/**
 * Lexes Markdown into top-level blocks and renders each with the ids, anchors, table boxes and
 * table tidying the whole would get, so a layout can arrange them without changing an id.
 */
function blocksOf(md: string, prefix: string): Block[] {
  const count = { n: 0 };
  return marked
    .lexer(md)
    .filter((t) => t.type !== 'space')
    .map((token) => {
      // A list that starts at 4 keeps counting from 4 under the looks' own counters.
      const raw = marked
        .parser([token])
        .replace(
          /<ol start="(\d+)"/g,
          (m, n: string) => `${m} style="counter-reset:n ${Number(n) - 1}"`,
        );
      const html = annotateAnchors(
        scrollTables(tidyTables(callouts(typeset(withIds(raw, prefix, count))))),
      );
      return { token, html, text: wordsOf('text' in token ? String(token.text) : '') };
    });
}

const isHeading = (b: Block, max = 6) =>
  b.token.type === 'heading' && (b.token as Tokens.Heading).depth <= max;

/** A paragraph that is only pictures, or a block of raw SVG or <img>/<figure>. */
function isMedia(b: Block): 'photo' | 'art' | undefined {
  const t = b.token;
  if (t.type === 'paragraph') {
    const parts = ((t as Tokens.Paragraph).tokens ?? []).filter(
      (x) => !(x.type === 'text' && !x.raw.trim()) && x.type !== 'br',
    );
    if (!parts.length || !parts.every((x) => x.type === 'image')) return undefined;
    return parts.every((x) => /\.svg(\?|#|$)/i.test((x as Tokens.Image).href)) ? 'art' : 'photo';
  }
  if (t.type === 'html') {
    const h = (t as Tokens.HTML).text.trim();
    if (/^<svg\b[\s\S]*<\/svg>$/i.test(h)) return 'art';
    if (/^<(img|picture|figure|video)\b/i.test(h) && !/<\/?(div|section|p)\b/i.test(h))
      return 'art';
  }
  return undefined;
}

/** A short number on its own: "$117k", "31%", "2,400", "19 months". */
const BIG =
  /^[~≈<>+]?\s?[$€£¥]?\s?\d[\d,.]*\s?(%|x|×|k|m|bn|b|h|hrs?|mins?|days?|weeks?|months?|years?|yrs?)?\+?$/i;
const isBig = (b: Block) => b.token.type === 'paragraph' && b.text.length <= 16 && BIG.test(b.text);

/** A list of two to four "**number** what it is" items. */
const isStats = (b: Block) => {
  if (b.token.type !== 'list') return false;
  const items = (b.token as Tokens.List).items;
  return (
    items.length >= 2 &&
    items.length <= 4 &&
    items.every(
      (i) =>
        /^\s*\*\*[^*]{1,16}\*\*/.test(i.raw.replace(/^\s*[-*+]\s+|^\s*\d+[.)]\s+/, '')) &&
        /\d/.test(i.raw),
    )
  );
};

const isCite = (b: Block) => b.token.type === 'paragraph' && /^(—|–|--)\s*\S/.test(b.text);
const isColumnBreak = (b: Block) =>
  b.token.type === 'html' &&
  /^<!--\s*col(umn)?\s*-->\s*$/i.test((b.token as Tokens.HTML).text.trim());

/**
 * Typographer's quotes and apostrophes in the words (never inside tags, code or raw scripts):
 * "we'd" reads "we’d", as a designed page would set it.
 */
function typeset(html: string): string {
  let skip = 0;
  return html.replace(
    /(<[^>]+>)|([^<]+)/g,
    (_m, tag: string | undefined, text: string | undefined) => {
      if (tag) {
        if (/^<(code|pre|script|style|svg)\b/i.test(tag)) skip++;
        else if (/^<\/(code|pre|script|style|svg)>/i.test(tag)) skip = Math.max(0, skip - 1);
        return tag;
      }
      if (skip || !text) return text ?? '';
      return text
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/(\w)'(\w)/g, '$1’$2')
        .replace(/(^|[\s([—–-])'(?=\S)/g, '$1‘')
        .replace(/'/g, '’')
        .replace(/(^|[\s([—–-])"(?=\S)/g, '$1“')
        .replace(/"/g, '”');
    },
  );
}

/**
 * GitHub's alert syntax (`> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`,
 * `> [!CAUTION]`) as a callout box. Any other quote is a pull quote.
 */
function callouts(html: string): string {
  return html.replace(
    /<blockquote([^>]*)>\s*<p([^>]*)>\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(?:<br>)?\s*/g,
    (_m, qa: string, pa: string, kind: string) => {
      const warn = kind === 'WARNING' || kind === 'CAUTION' || kind === 'IMPORTANT';
      const label = kind.charAt(0) + kind.slice(1).toLowerCase();
      return `<blockquote${qa} class="callout${warn ? ' warn' : ''}"><div class="callout-label">${label}</div><p${pa}>`;
    },
  );
}

const numericCell = (s: string) =>
  /^[-+(]?\s?[$€£¥]?\s?[\d,]*\.?\d+\s?(%|k|m|bn)?\)?$/i.test(s.trim()) && s.trim() !== '';

/**
 * In a Markdown table: number columns aligned right (on tabular figures), and a "Total" row
 * marked so it can be set off.
 */
function tidyTables(html: string): string {
  return html.replace(/<table\b[\s\S]*?<\/table>/g, (table) => {
    const cell = /<(t[hd])([^>]*)>([\s\S]*?)<\/t[hd]>/g;
    const rows = [...table.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((r) =>
      [...r[1]!.matchAll(cell)].map((c) => ({ tag: c[1]!, text: c[3]!.replace(/<[^>]+>/g, '') })),
    );
    const cols = Math.max(0, ...rows.map((r) => r.length));
    const isNum = Array.from({ length: cols }, (_, i) => {
      const vals = rows.map((r) => r[i]).filter((c) => c?.tag === 'td' && c.text.trim());
      return vals.length > 0 && vals.every((c) => numericCell(c!.text));
    });
    return table.replace(/<tr>([\s\S]*?)<\/tr>/g, (_row, inner: string) => {
      let i = 0;
      const total = /^\s*<td[^>]*>\s*(?:<strong>)?\s*(total|sum|grand total)\b/i.test(inner);
      const cells = inner.replace(cell, (m, tag: string, attrs: string, text: string) =>
        isNum[i++] && !attrs.includes('align') ? `<${tag} class="n"${attrs}>${text}</${tag}>` : m,
      );
      return `<tr${total ? ' class="total"' : ''}>${cells}</tr>`;
    });
  });
}

const htmlOf = (bs: Block[]) => bs.map((b) => b.html).join('');

// ── documents ───────────────────────────────────────────────────────────────────────────────

/**
 * A document reads like an edited piece: its title and opening paragraph are a cover, quotes are
 * pull quotes, `> [!NOTE]` is a callout, tables are ruled with numbers aligned.
 */
function renderDoc(path: string, md: string, theme: Theme): string {
  const blocks = blocksOf(md.replace(/^\s*<!--\s*theme\s*:[^>]*-->\s*/i, ''), 'para');
  let cover = 0;
  if (blocks[0] && isHeading(blocks[0], 1)) {
    cover = 1;
    while (cover < 3 && blocks[cover]?.token.type === 'paragraph' && !isMedia(blocks[cover]!))
      cover++;
  }
  const head = cover
    ? `<header class="cover">${openRing(7)}${htmlOf(blocks.slice(0, cover))}</header>`
    : '';
  return page(
    theme,
    titleOf(md, path),
    docCss(theme.look, isSerif(theme.display)),
    `${head}<article>${htmlOf(blocks.slice(cover))}</article>`,
  );
}

// ── slide decks ─────────────────────────────────────────────────────────────────────────────

export type SlideLayout =
  | 'title'
  | 'plain'
  | 'section'
  | 'big'
  | 'quote'
  | 'image'
  | 'columns'
  | 'closing';

/** The words a builder can write in `<!-- layout: … -->`, and what each means. */
const LAYOUT_WORDS: Record<string, SlideLayout> = {
  cover: 'title',
  title: 'title',
  section: 'section',
  divider: 'section',
  number: 'big',
  big: 'big',
  stat: 'big',
  stats: 'big',
  quote: 'quote',
  image: 'image',
  picture: 'image',
  photo: 'image',
  columns: 'columns',
  'two-column': 'columns',
  compare: 'columns',
  closing: 'closing',
  close: 'closing',
  end: 'closing',
  ask: 'closing',
  plain: 'plain',
  text: 'plain',
};

const HINT = /^[ \t]*<!--\s*(layout|theme)\s*:\s*([a-z-]+)\s*-->[ \t]*$/gim;

/**
 * `*.slides.md`: slides split by a line of `---`. A slide's first heading is its title; a line
 * starting `Note:` (and everything after it on that slide) is speaker notes, kept out of view but
 * in the page for the host. A `<!-- layout: quote -->` line picks the slide's layout (ADR-063)
 * and is taken out of the body, so exports and the host's page text never show it.
 */
export function splitSlides(md: string): { body: string; notes: string; layout?: SlideLayout }[] {
  return md
    .split(/^\s*---\s*$/m)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      let layout: SlideLayout | undefined;
      const text = s
        .replace(HINT, (_m, what: string, word: string) => {
          if (what.toLowerCase() === 'layout') layout ??= LAYOUT_WORDS[word.toLowerCase()];
          return '';
        })
        .trim();
      const i = text.search(/^Note:/im);
      const parts =
        i < 0
          ? { body: text, notes: '' }
          : {
              body: text.slice(0, i).trim(),
              notes: text
                .slice(i)
                .replace(/^Note:\s*/i, '')
                .trim(),
            };
      return layout ? { ...parts, layout } : parts;
    });
}

/** The layout a slide's content suggests, when it doesn't name one. */
function inferLayout(blocks: Block[], i: number): SlideLayout {
  if (i === 0) return 'title';
  const rest = blocks.filter((b) => !isHeading(b, 2));
  const titled = blocks.some((b) => isHeading(b, 2));
  if (
    titled &&
    (rest.length === 0 ||
      (rest.length === 1 &&
        rest[0]!.token.type === 'paragraph' &&
        rest[0]!.text.length <= 120 &&
        !isMedia(rest[0]!) &&
        !isBig(rest[0]!)))
  )
    return 'section';
  if (
    rest.some((b) => b.token.type === 'blockquote' && !b.html.includes('class="callout')) &&
    rest.every((b) => b.token.type === 'blockquote' || isCite(b))
  )
    return 'quote';
  if (rest.some(isBig) || (rest.length === 1 && isStats(rest[0]!))) return 'big';
  if (rest.some(isMedia)) return 'image';
  if (
    blocks.filter((b) => b.token.type === 'heading' && (b.token as Tokens.Heading).depth === 3)
      .length >= 2
  )
    return 'columns';
  return 'plain';
}

/** A slide's frame: its layout's arrangement of its blocks, and the classes that pick the CSS. */
function arrange(
  blocks: Block[],
  layout: SlideLayout,
): { layout: SlideLayout; cls: string[]; html: string } {
  let n = 0;
  while (n < blocks.length && isHeading(blocks[n]!, 2)) n++;
  const head = blocks.slice(0, n);
  let rest = blocks.slice(n);
  const headHtml = head.length ? `<div class="head">${htmlOf(head)}</div>` : '';
  const stack = (body: Block[], extra = '') =>
    `${headHtml}${body.length || extra ? `<div class="body">${htmlOf(body)}${extra}</div>` : ''}`;

  if (layout === 'image') {
    const media = blocks.filter((b) => isMedia(b));
    if (!media.length) return arrange(blocks, 'plain');
    const copy = blocks.filter((b) => !isMedia(b));
    const art = media.some((b) => isMedia(b) === 'art');
    const cls = [blocks[0] && isMedia(blocks[0]) ? 'media-left' : '', copy.length ? '' : 'no-copy'];
    const copyHtml = copy.length
      ? `<div class="copy">${copy.map((b) => (isHeading(b, 2) ? `<div class="head">${b.html}</div>` : b.html)).join('')}</div>`
      : '';
    return {
      layout,
      cls: cls.filter(Boolean),
      html: `${copyHtml}<figure class="${art ? 'art' : 'photo'}">${htmlOf(media)}</figure>`,
    };
  }
  if (layout === 'big') {
    let found = false;
    const body = rest.map((b) => {
      if (found) return b;
      if (isBig(b)) {
        found = true;
        // Long figures get smaller type, so "1,000,000,000" still fits its slide (Codex review).
        return {
          ...b,
          html: b.html.replace(/^<p\b/, `<p class="big" style="--len:${b.text.length}"`),
        };
      }
      if (isStats(b)) {
        found = true;
        const k = (b.token as Tokens.List).items.length;
        return { ...b, html: b.html.replace(/^<ul\b/, `<ul class="stats" style="--k:${k}"`) };
      }
      return b;
    });
    if (!found) return arrange(blocks, 'plain');
    return { layout, cls: [], html: stack(body) };
  }
  if (layout === 'quote') {
    if (!rest.some((b) => b.token.type === 'blockquote')) return arrange(blocks, 'plain');
    // The attribution's dash is drawn as a rule, so the typed one goes.
    const cite = (h: string) => h.replace(/<p([^>]*)>\s*(?:—|–|--)\s*/g, '<p class="cite"$1>');
    const body = rest.map((b) =>
      isCite(b) || b.token.type === 'blockquote' ? { ...b, html: cite(b.html) } : b,
    );
    return { layout, cls: [], html: stack(body) };
  }
  if (layout === 'columns') {
    const raw = rest.some((b) => b.token.type === 'html' && !isColumnBreak(b));
    const breaks = rest.filter(
      (b) =>
        isColumnBreak(b) || (b.token.type === 'heading' && (b.token as Tokens.Heading).depth === 3),
    );
    let cols: Block[][] = [];
    let intro: Block[] = [];
    if (!raw && breaks.length >= 1) {
      let cur: Block[] | undefined;
      for (const b of rest) {
        if (isColumnBreak(b)) {
          cur = [];
          cols.push(cur);
        } else if (b.token.type === 'heading' && (b.token as Tokens.Heading).depth === 3) {
          // A heading right after a column break belongs to that column.
          if (!cur || cur.length) {
            cur = [];
            cols.push(cur);
          }
          cur.push(b);
        } else if (cur) cur.push(b);
        else intro.push(b);
      }
      // Text before the first break is the first column when the breaks are markers.
      if (rest.some(isColumnBreak) && intro.length) {
        cols.unshift(intro);
        intro = [];
      }
      cols = cols.filter((c) => c.length);
    } else if (!raw && rest.length >= 2) {
      const half = Math.ceil(rest.length / 2);
      cols = [rest.slice(0, half), rest.slice(half)];
    }
    if (cols.length < 2) return arrange(blocks, 'plain');
    rest = intro;
    return {
      layout,
      cls: [],
      html: stack(
        rest,
        `<div class="cols" style="--n:${Math.min(cols.length, 4)}">${cols.map((c) => `<div class="col">${htmlOf(c)}</div>`).join('')}</div>`,
      ),
    };
  }
  if (layout === 'plain') {
    // Side by side only when the points are short: a table, code, raw HTML or a long list stacks.
    const items = rest.reduce(
      (k, b) => k + (b.token.type === 'list' ? (b.token as Tokens.List).items.length : 1),
      0,
    );
    const words = rest.reduce((k, b) => k + b.token.raw.length, 0);
    const dense =
      rest.some((b) => ['table', 'code', 'html'].includes(b.token.type) || isMedia(b)) ||
      items > 5 ||
      words > 340;
    const cls = [dense ? 'dense' : '', !head.length || !rest.length ? 'solo' : ''];
    return { layout, cls: cls.filter(Boolean), html: stack(rest) };
  }
  return { layout, cls: [], html: stack(rest) };
}

/**
 * When a deck lays out as phone cards instead of a scaled 16:9 slide (ADR-061): a narrow screen,
 * or a tall one. The same media query is in the deck's CSS and its script, and the fit check and
 * the phone's stage pictures look for the stacked layout it produces.
 */
export const PHONE_DECK_QUERY = '(max-width:700px),(max-aspect-ratio:4/5)';

function renderSlides(path: string, md: string, theme: Theme): string {
  const slides = splitSlides(md);
  const deck = titleOf(md, path);
  let part = 0;
  const sections = slides
    .map((s, i) => {
      const blocks = blocksOf(s.body, `s${i + 1}`);
      const { layout, cls, html } = arrange(blocks, s.layout ?? inferLayout(blocks, i));
      const classes = ['slide', layout === 'plain' ? 'plain' : layout, ...cls].join(' ');
      const partAttr =
        layout === 'section' ? ` data-part="${String(++part).padStart(2, '0')}"` : '';
      const mark =
        layout === 'title' ? '' : `<span class="mark" aria-hidden="true">${esc(deck)}</span>`;
      // Decoration (a ring, a colour block) lives in its own clipped layer, so it never counts
      // as content overflowing the slide.
      const ring = layout === 'title' || layout === 'closing' ? openRing() : '';
      const deco = `<i class="deco" aria-hidden="true"${partAttr}>${ring}</i>`;
      return `<section class="${classes}" id="slide-${i + 1}" data-n="${i + 1}" data-layout="${layout}"><div class="frame"${partAttr}>${deco}${mark}${html}<span class="num">${i + 1} / ${slides.length}</span></div>${s.notes ? `<aside class="notes">${esc(s.notes.replace(/\s*\{@[a-z][a-z0-9-]{0,30}\}/g, ''))}</aside>` : ''}</section>`;
    })
    .join('');
  return page(
    theme,
    deck,
    // Wide: one 1280×720 slide at a time, scaled to fit. Narrow or tall (a phone, the stage's
    // phone toggle): every slide is a full-width card a screen tall, designed as a card. One
    // markup, so ids and anchors are the same in both.
    slidesCss(theme.look, PHONE_DECK_QUERY, isSerif(theme.display)),
    `${sections}<nav><button type="button" data-go="prev" aria-label="Previous slide">‹</button><button type="button" data-go="next" aria-label="Next slide">›</button></nav>`,
    // `show` is where a deck is: the hash (kept across reloads), the app's slide counter and, on
    // a phone, the card in view. `go` also scrolls a phone to the card, and the cards it passes on
    // the way aren't reported as slides the person moved to. The phone's card height is
    // the screen's, set once per width so neither the URL bar nor a native full-page screenshot
    // (which grows the view to the page) resizes the cards. `?card` shows only the slide's own
    // card: the phone's stage pictures, so slide 9 isn't past a full-page shot's height limit.
    `(()=>{const s=[...document.querySelectorAll('.slide')];let n=Math.max(1,Math.min(s.length,parseInt(location.hash.slice(1))||1));
const mq=matchMedia(${JSON.stringify(PHONE_DECK_QUERY)});const root=document.documentElement;let cw=0,ch=0;
if(/(^|[?&])card(&|=|$)/.test(location.search.slice(1)))root.classList.add('one-card');
const size=()=>{const w=innerWidth,h=innerHeight;if(w!==cw||(Math.abs(h-ch)>150&&h<ch*1.5)){cw=w;ch=h;root.style.setProperty('--card-h',h+'px')}};
const fit=()=>{size();const k=Math.min(innerWidth/1340,innerHeight/780);document.querySelectorAll('.frame').forEach(f=>f.style.transform='scale('+k+')')};
const show=i=>{n=Math.max(1,Math.min(s.length,i));s.forEach((x,j)=>x.classList.toggle('on',j===n-1));history.replaceState(null,'','#'+n);parent!==window&&parent.postMessage({type:'inloop:slide-at',n,total:s.length},'*')};
let going=0,goTimer=0;const go=(i,smooth)=>{show(i);if(!mq.matches)return;going=n;clearTimeout(goTimer);goTimer=setTimeout(()=>{going=0},1500);s[n-1].scrollIntoView({behavior:smooth?'smooth':'instant',block:'start'})};
let raf=0;addEventListener('scroll',()=>{if(!mq.matches||raf)return;raf=requestAnimationFrame(()=>{raf=0;const mid=innerHeight/2;const i=s.findIndex(x=>{const r=x.getBoundingClientRect();return r.top<=mid&&r.bottom>mid});if(i<0)return;if(going){if(i+1===going)going=0;return}if(i+1!==n)show(i+1)})},{passive:true});
mq.addEventListener('change',()=>{fit();go(n)});
addEventListener('resize',fit);fit();go(n);
addEventListener('keydown',e=>{if(e.key==='ArrowRight'||e.key===' '||e.key==='PageDown'){e.preventDefault();go(n+1,true)}if(e.key==='ArrowLeft'||e.key==='PageUp'){e.preventDefault();go(n-1,true)}});
document.querySelector('nav').addEventListener('click',e=>{const g=e.target.closest('button')?.dataset.go;if(g)go(n+(g==='next'?1:-1),true)});
addEventListener('hashchange',()=>go(parseInt(location.hash.slice(1))||1));
addEventListener('message',e=>{const m=e.data||{};if(m.type==='inloop:slide'){go(m.go==='next'?n+1:m.go==='prev'?n-1:Number(m.go)||n,true)}if(m.type==='inloop:embedded')document.body.classList.add('inloop-embedded')});})();`,
  );
}

// ── spreadsheets ────────────────────────────────────────────────────────────────────────────

/** RFC 4180-ish: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text: string, keepEmptyRows = false): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  // Sheets keep blank rows, so a formula's B4 is the B4 any spreadsheet app sees (Codex review).
  return keepEmptyRows ? rows : rows.filter((r) => r.some((c) => c.trim()));
}

export const colName = (i: number): string =>
  i < 26 ? String.fromCharCode(65 + i) : colName(Math.floor(i / 26) - 1) + colName(i % 26);
const numeric = (s: string) => /^[-+]?[$€£]?\s?[\d,]*\.?\d+%?$/.test(s.trim()) && s.trim() !== '';

/**
 * Sibling sheets a formula can name (`assumptions!B3` is `assumptions.csv` in the same folder).
 * Only plain names, and only files that really are in that folder (no links out of it).
 */
export function siblingSheets(path: string): SheetLoader {
  const dir = dirname(path);
  return (name) => {
    if (!/^[\w-][\w.-]*$/.test(name)) return undefined;
    const file = join(dir, `${name}.csv`);
    try {
      if (!existsSync(file) || !realpathSync(file).startsWith(realpathSync(dir) + sep))
        return undefined;
      return parseCsv(readFileSync(file, 'utf8'), true);
    } catch {
      return undefined;
    }
  };
}

const csvField = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/**
 * The sheet for another spreadsheet app: formulas within the sheet stay formulas, and ones that
 * name another sheet become their worked-out value, since a single exported sheet has no
 * siblings to read (ADR-058).
 */
export function portableCsv(
  path: string,
  csv: string,
  load: SheetLoader = siblingSheets(path),
): string {
  const raw = parseCsv(csv, true);
  const cells = sheetCells(path, csv, load);
  return `${raw
    .map((r, ri) =>
      r
        .map((v, ci) =>
          csvField(v.trim().startsWith('=') && v.includes('!') ? (cells[ri]![ci]!.exact ?? v) : v),
        )
        .join(','),
    )
    .join('\n')}\n`;
}

const sheetName = (path: string) => basename(path).replace(/\.csv$/i, '');

export type SheetCell = Cell;

/** A sheet's cells as shown: formulas worked out (ADR-058), everything else as written. */
export function sheetCells(
  path: string,
  csv: string,
  load: SheetLoader = siblingSheets(path),
): SheetCell[][] {
  const rows = parseCsv(csv, true);
  const book = new Workbook(sheetName(path), rows, load);
  return rows.map((r, ri) =>
    r.map((raw, ci) => {
      if (!raw.trim().startsWith('=')) return { text: raw, numeric: numeric(raw) };
      return book.cell(ri, ci);
    }),
  );
}

/**
 * A typed number as a sheet app would show it: thousands grouped ("1200" → "1,200"), except
 * years, ids and codes. Formula results are already formatted (formulas.ts).
 */
export function formatNumber(text: string, header = ''): string {
  const t = text.trim();
  const m = /^([-+]?)([$€£¥]?)(\d{4,})(\.\d+)?(%?)$/.exec(t);
  if (!m) return text;
  const n = Number(m[3]);
  if (/\b(year|yr|id|code|zip|postcode|phone|tel|no\.?|number|#|ref|pin|account)\b/i.test(header))
    return text;
  if (!m[2] && !m[4] && n >= 1900 && n <= 2100) return text;
  return `${m[1]}${m[2]}${m[3]!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${m[4] ?? ''}${m[5]}`;
}

const negative = (s: string) => /^\s*(-|−|\()\s?[$€£¥]?\s?\d/.test(s);

function renderSheet(path: string, csv: string, theme: Theme): string {
  const rows = sheetCells(path, csv);
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const head = rows[0] ?? [];
  const body = rows.slice(1);
  // Number columns: their header aligns right too.
  const numCol = Array.from({ length: width }, (_, i) => {
    const vals = body.map((r) => r[i]).filter((c) => c?.text.trim());
    return vals.length > 0 && vals.filter((c) => c!.numeric).length >= vals.length * 0.8;
  });
  const attrs = (c: { text: string; numeric: boolean; formula?: string; error?: string }) => {
    // A long text cell wraps on a phone instead of stretching its column (ADR-061).
    const long = !c.numeric && c.text.length > 40;
    const cls = [
      c.numeric && 'num',
      c.numeric && negative(c.text) && 'neg',
      long && 'long',
      c.formula && 'f',
      c.error && 'err',
    ]
      .filter(Boolean)
      .join(' ');
    return `${cls ? ` class="${cls}"` : ''}${c.formula ? ` title="${esc(c.formula)}" data-formula="${esc(c.formula)}"` : ''}`;
  };
  const th = (c: { text: string }, i: number) =>
    `<th id="cell-${colName(i)}1" scope="col"${numCol[i] ? ' class="num-col"' : ''}>${esc(c.text)}</th>`;
  const tr = (r: ReturnType<typeof sheetCells>[number], ri: number) => {
    const total = /^(total|sum|grand total)\b/i.test(r[0]?.text ?? '');
    return `<tr${total ? ' class="total"' : ''}><th class="rn" scope="row">${ri + 2}</th>${Array.from(
      { length: width },
      (_, i) => {
        const c = r[i] ?? { text: '', numeric: false };
        const shown = c.numeric && !c.formula ? formatNumber(c.text, head[i]?.text) : c.text;
        return `<td id="cell-${colName(i)}${ri + 2}"${attrs(c)}>${esc(shown)}</td>`;
      },
    ).join('')}</tr>`;
  };
  // On a phone the first column (the labels) stays put while the rest scroll, but only when
  // it's short enough: a long URL frozen there would cover every other column (Codex review).
  const freeze = rows.every((r) => (r[0]?.text ?? '').length <= 24);
  const title = basename(path)
    .replace(/\.csv$/i, '')
    .replace(/[-_]+/g, ' ');
  return page(
    theme,
    title,
    sheetCss(theme.look, isSerif(theme.display)),
    `<main><h1>${esc(title)}</h1><p class="meta">${body.length} rows · ${width} columns</p><div class="wrap"><table${freeze ? ' class="freeze"' : ''}><thead><tr class="letters"><th class="rn"></th>${Array.from({ length: width }, (_, i) => `<th>${colName(i)}</th>`).join('')}</tr><tr><th class="rn" scope="row">1</th>${head.map(th).join('')}</tr></thead><tbody>${body.map(tr).join('')}</tbody></table></div></main>`,
  );
}
