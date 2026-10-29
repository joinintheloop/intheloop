import { basename } from 'node:path';
import { marked } from 'marked';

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

export function renderWork(path: string, source: string): string {
  const kind = kindOf(path);
  if (kind === 'slides') return renderSlides(path, source);
  if (kind === 'sheet') return renderSheet(path, source);
  return renderDoc(path, source);
}

// ── shared look (the app's design language: quiet surfaces, pine for action) ────────────────

const BASE = `
:root{--surface:#ffffff;--paper:#f3f5f2;--ink:#17201d;--ink-2:#4a5752;--ink-3:#6b7772;--hair:#e3e7e1;--line:#d5dbd4;--pine:#2f6f62;--pine-soft:#cfe0da;--amber:#e0a422;--amber-soft:#fbefd2;
--ui:system-ui,-apple-system,"SF Pro Text",sans-serif;--serif:ui-serif,"New York",Georgia,serif;color-scheme:light}
*{box-sizing:border-box}html,body{margin:0}body{background:var(--paper);color:var(--ink);font:16px/1.6 var(--ui);-webkit-font-smoothing:antialiased}
a{color:var(--pine)}code{font:0.92em ui-monospace,Menlo,monospace;background:var(--paper);padding:.1em .3em;border-radius:4px}
table{border-collapse:collapse}img{max-width:100%}
`;

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const page = (title: string, css: string, body: string, script = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>${BASE}${css}</style></head><body>${body}${script ? `<script>${script}</script>` : ''}</body></html>`;

/** Gives block elements stable ids, so pins on a document or slide read "#para-4". */
function withIds(html: string, prefix: string): string {
  let n = 0;
  return html.replace(
    /<(p|h[1-6]|li|blockquote|table|pre)(\s|>)/g,
    (_m, tag: string, rest: string) => {
      n++;
      return `<${tag} id="${prefix}-${n}"${rest}`;
    },
  );
}

const titleOf = (md: string, path: string) =>
  /^#\s+(.+)$/m.exec(md)?.[1]?.trim() ?? basename(path).replace(/\.(slides\.)?md$|\.csv$/i, '');

// ── documents ───────────────────────────────────────────────────────────────────────────────

function renderDoc(path: string, md: string): string {
  const html = withIds(marked.parse(md, { async: false }) as string, 'para');
  return page(
    titleOf(md, path),
    `main{max-width:720px;margin:40px auto 80px;padding:48px 56px;background:var(--surface);border-radius:18px;box-shadow:0 0 0 1px var(--hair)}
h1{font:600 34px/1.15 var(--ui);letter-spacing:-.01em;margin:0 0 18px}h2{font:600 22px/1.3 var(--ui);margin:34px 0 10px}h3{font:600 17px/1.4 var(--ui);margin:24px 0 6px}
p,li{font:17px/1.65 var(--serif);color:#26302c}ul,ol{padding-left:1.3em}blockquote{margin:18px 0;padding:10px 18px;background:var(--amber-soft);border-radius:10px}
table{width:100%;margin:18px 0;font:14px var(--ui)}th,td{padding:8px 10px;border-bottom:1px solid var(--hair);text-align:left}th{color:var(--ink-2);font-weight:600}
hr{border:0;border-top:1px solid var(--hair);margin:30px 0}
@media (max-width:720px){main{margin:0;border-radius:0;padding:28px 20px}}`,
    `<main>${html}</main>`,
  );
}

// ── slide decks ─────────────────────────────────────────────────────────────────────────────

/**
 * `*.slides.md`: slides split by a line of `---`. A slide's first heading is its title; a line
 * starting `Note:` (and everything after it on that slide) is speaker notes, kept out of view but
 * in the page for the host. The first slide is a title slide.
 */
export function splitSlides(md: string): { body: string; notes: string }[] {
  return md
    .split(/^\s*---\s*$/m)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const i = s.search(/^Note:/im);
      return i < 0
        ? { body: s, notes: '' }
        : {
            body: s.slice(0, i).trim(),
            notes: s
              .slice(i)
              .replace(/^Note:\s*/i, '')
              .trim(),
          };
    });
}

function renderSlides(path: string, md: string): string {
  const slides = splitSlides(md);
  const sections = slides
    .map((s, i) => {
      const html = withIds(marked.parse(s.body, { async: false }) as string, `s${i + 1}`);
      return `<section class="slide${i === 0 ? ' title' : ''}" id="slide-${i + 1}" data-n="${i + 1}"><div class="frame">${html}<span class="num">${i + 1} / ${slides.length}</span></div>${s.notes ? `<aside class="notes">${esc(s.notes)}</aside>` : ''}</section>`;
    })
    .join('');
  return page(
    titleOf(md, path),
    `body{background:#1b2420;overflow:hidden;height:100vh}
.slide{position:absolute;inset:0;display:none;align-items:center;justify-content:center}.slide.on{display:flex}
.frame{position:relative;width:1280px;height:720px;flex:none;padding:72px 96px;background:var(--surface);border-radius:10px;transform-origin:center;box-shadow:0 30px 80px -30px rgba(0,0,0,.6);display:flex;flex-direction:column;justify-content:center;overflow:hidden}
.frame h1{font:600 60px/1.08 var(--ui);letter-spacing:-.02em;margin:0 0 28px}.frame h2{font:600 46px/1.12 var(--ui);letter-spacing:-.015em;margin:0 0 30px}
.frame p,.frame li{font:28px/1.45 var(--ui);color:#26302c}.frame li{margin:10px 0}.frame ul{padding-left:1.1em}.frame li::marker{color:var(--pine)}
.frame table{font:22px var(--ui);margin-top:10px}.frame th,.frame td{padding:10px 18px;border-bottom:1px solid var(--hair);text-align:left}
.frame img{max-height:420px;border-radius:12px}
.title .frame{background:var(--pine);color:#fff}.title .frame h1{font-size:76px}.title .frame p{color:#dbeee8;font:30px/1.4 var(--serif)}
.num{position:absolute;right:36px;bottom:24px;font:15px var(--ui);color:var(--ink-3)}.title .num{color:#bfe0d6}
.notes{display:none}
nav{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);display:flex;gap:8px;z-index:2}
nav button{font:14px var(--ui);padding:8px 16px;border-radius:999px;border:0;background:rgba(255,255,255,.12);color:#eef2ee;cursor:pointer}nav button:hover{background:rgba(255,255,255,.22)}
body.inloop-embedded nav{display:none}`,
    `${sections}<nav><button type="button" data-go="prev" aria-label="Previous slide">‹</button><button type="button" data-go="next" aria-label="Next slide">›</button></nav>`,
    `(()=>{const s=[...document.querySelectorAll('.slide')];let n=Math.max(1,Math.min(s.length,parseInt(location.hash.slice(1))||1));
const fit=()=>{const k=Math.min(innerWidth/1340,innerHeight/780);document.querySelectorAll('.frame').forEach(f=>f.style.transform='scale('+k+')')};
const show=i=>{n=Math.max(1,Math.min(s.length,i));s.forEach((x,j)=>x.classList.toggle('on',j===n-1));history.replaceState(null,'','#'+n);parent!==window&&parent.postMessage({type:'inloop:slide-at',n,total:s.length},'*')};
addEventListener('resize',fit);fit();show(n);
addEventListener('keydown',e=>{if(e.key==='ArrowRight'||e.key===' '||e.key==='PageDown')show(n+1);if(e.key==='ArrowLeft'||e.key==='PageUp')show(n-1)});
document.querySelector('nav').addEventListener('click',e=>{const g=e.target.closest('button')?.dataset.go;if(g)show(n+(g==='next'?1:-1))});
addEventListener('hashchange',()=>show(parseInt(location.hash.slice(1))||1));
addEventListener('message',e=>{const m=e.data||{};if(m.type==='inloop:slide'){show(m.go==='next'?n+1:m.go==='prev'?n-1:Number(m.go)||n)}if(m.type==='inloop:embedded')document.body.classList.add('inloop-embedded')});})();`,
  );
}

// ── spreadsheets ────────────────────────────────────────────────────────────────────────────

/** RFC 4180-ish: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text: string): string[][] {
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
  return rows.filter((r) => r.some((c) => c.trim()));
}

export const colName = (i: number): string =>
  i < 26 ? String.fromCharCode(65 + i) : colName(Math.floor(i / 26) - 1) + colName(i % 26);
const numeric = (s: string) => /^[-+]?[$€£]?\s?[\d,]*\.?\d+%?$/.test(s.trim()) && s.trim() !== '';

function renderSheet(path: string, csv: string): string {
  const rows = parseCsv(csv);
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const head = rows[0] ?? [];
  const body = rows.slice(1);
  const th = (c: string, i: number) => `<th id="cell-${colName(i)}1" scope="col">${esc(c)}</th>`;
  const tr = (r: string[], ri: number) => {
    const total = /^(total|sum|grand total)\b/i.test(r[0] ?? '');
    return `<tr${total ? ' class="total"' : ''}><th class="rn" scope="row">${ri + 2}</th>${Array.from(
      { length: width },
      (_, i) => {
        const v = r[i] ?? '';
        return `<td id="cell-${colName(i)}${ri + 2}"${numeric(v) ? ' class="num"' : ''}>${esc(v)}</td>`;
      },
    ).join('')}</tr>`;
  };
  const title = basename(path)
    .replace(/\.csv$/i, '')
    .replace(/[-_]+/g, ' ');
  return page(
    title,
    `main{padding:28px}h1{font:600 22px/1.3 var(--ui);margin:0 0 4px;text-transform:capitalize}.meta{margin:0 0 16px;color:var(--ink-3);font-size:13px}
.wrap{overflow:auto;background:var(--surface);border-radius:14px;box-shadow:0 0 0 1px var(--hair);max-height:calc(100vh - 120px)}
table{font:14px/1.4 var(--ui);font-variant-numeric:tabular-nums;min-width:100%}
th,td{padding:8px 14px;border-bottom:1px solid var(--hair);border-right:1px solid var(--hair);white-space:nowrap;text-align:left}
thead th{position:sticky;top:0;background:#f7f9f6;color:var(--ink-2);font-weight:600;z-index:1}
.letters th{top:0;color:var(--ink-3);font-weight:500;font-size:11px;text-align:center;background:#fbfcfa}.letters+tr th{top:29px}
th.rn{position:sticky;left:0;background:#fbfcfa;color:var(--ink-3);font-weight:500;font-size:11px;text-align:right;width:1%}
td.num{text-align:right}tr.total td,tr.total th{font-weight:600;background:var(--amber-soft)}`,
    `<main><h1>${esc(title)}</h1><p class="meta">${body.length} rows · ${width} columns</p><div class="wrap"><table><thead><tr class="letters"><th class="rn"></th>${Array.from({ length: width }, (_, i) => `<th>${colName(i)}</th>`).join('')}</tr><tr><th class="rn" scope="row">1</th>${head.map(th).join('')}</tr></thead><tbody>${body.map(tr).join('')}</tbody></table></div></main>`,
  );
}
