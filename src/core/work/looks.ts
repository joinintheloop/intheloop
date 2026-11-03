import { clockPoint, OPEN_O } from '../../app/shared/open-o.js';
import type { Look } from './theme.js';

/**
 * The paper look's motif: the Open O (ADR-060) drawn large and thin, the amber dot centred on
 * the ring's centreline in a clean break at half past one, never on the line. The ring is a thin
 * decorative stroke, so the clear space follows the dot: the mark's rule (0.5 x its stroke each
 * side, the dot being 1.3 x the stroke) gives 0.5 / 1.3 of the dot's diameter on each side.
 * In a 100-unit box; the stroke doesn't scale, so it stays a hairline at any size.
 */
export function openRing(dot = 5): string {
  const c = 50;
  const rc = 50 - dot;
  const rd = dot / 2;
  const clear = (OPEN_O.clear / OPEN_O.dot) * dot;
  // Centre of the dot to the centre of each round arc end (the stroke is ~0.45 units here).
  const d = rd + 0.25 + clear;
  const half = (2 * Math.asin(d / (2 * rc)) * 180) / Math.PI;
  const f = (n: number) => n.toFixed(2);
  const [x1, y1] = clockPoint(OPEN_O.theta + half, rc, c, c);
  const [x2, y2] = clockPoint(OPEN_O.theta - half, rc, c, c);
  const [dx, dy] = clockPoint(OPEN_O.theta, rc, c, c);
  return `<svg class="ring" viewBox="0 0 100 100" aria-hidden="true"><path d="M${f(x1)} ${f(y1)}A${rc} ${rc} 0 1 1 ${f(x2)} ${f(y2)}" fill="none" stroke-linecap="round" vector-effect="non-scaling-stroke"/><circle cx="${f(dx)}" cy="${f(dy)}" r="${rd}"/></svg>`;
}

/**
 * The CSS for the four looks (ADR-063), over the colour and font tokens `themeCss` sets. Shared
 * structure first (it works in every look), then each look's own touches: how a cover, a section
 * break, a quote and the close are drawn. Slides are a 1280×720 frame scaled to the window;
 * under the phone query (ADR-061) every slide is a card a screen tall, designed as a card rather
 * than reflowed, with the same markup so ids and anchors are unchanged.
 */

/** Per-look type settings the shared CSS reads. */
const VARS: Record<Look, string> = {
  paper: `--h-wght:600;--h-track:-.03em;--h-var:normal;--r:6px;--q-style:italic;--q-wght:340;--q-var:"SOFT" 50,"WONK" 0;--big-wght:600`,
  night: `--h-wght:600;--h-track:-.03em;--h-var:normal;--r:12px;--q-style:italic;--q-wght:300;--q-var:"SOFT" 100,"WONK" 0;--big-wght:550`,
  clean: `--h-wght:650;--h-track:-.035em;--h-var:normal;--r:14px;--q-style:normal;--q-wght:550;--q-var:normal;--big-wght:700`,
  bold: `--h-wght:800;--h-track:-.045em;--h-var:normal;--r:4px;--q-style:normal;--q-wght:750;--q-var:normal;--big-wght:850`,
};

/**
 * Headings are Figtree SemiBold by default (ADR-077). A loop that names a serif for its headings
 * (Fraunces, Didot…) gets the lighter serif weights paper and night had before, which suit it.
 */
const SERIF_HEADS: Partial<Record<Look, string>> = {
  paper: `--h-wght:380;--h-track:-.022em;--h-var:"SOFT" 50,"WONK" 0;--big-wght:300`,
  night: `--h-wght:320;--h-track:-.022em;--h-var:"SOFT" 100,"WONK" 0;--big-wght:250`,
};
const vars = (look: Look, serif: boolean) =>
  `${VARS[look]}${serif && SERIF_HEADS[look] ? `;${SERIF_HEADS[look]}` : ''}`;

const BASE = `
*{box-sizing:border-box}html,body{margin:0}
body{background:var(--bg);color:var(--ink);font:17px/1.6 var(--text);-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
a{color:var(--accent-ink);text-decoration-thickness:1px;text-underline-offset:3px}
code{font:.9em var(--mono);background:var(--accent-soft);color:var(--ink);padding:.1em .35em;border-radius:5px}
pre{overflow-x:auto;padding:16px 18px;background:var(--surface);border:1px solid var(--hair);border-radius:12px}pre code{background:none;padding:0}
table{border-collapse:collapse}img{max-width:100%}
.table-wrap{overflow-x:auto;max-width:100%;background:linear-gradient(to right,var(--wrap,var(--bg)) 30%,transparent) left/40px 100% no-repeat local,linear-gradient(to left,var(--wrap,var(--bg)) 30%,transparent) right/40px 100% no-repeat local,radial-gradient(farthest-side at 0 50%,#0003,#0000) left/12px 100% no-repeat scroll,radial-gradient(farthest-side at 100% 50%,#0003,#0000) right/12px 100% no-repeat scroll}
h1,h2,h3{text-wrap:balance}p,li{text-wrap:pretty}
`;

// ── slides ──────────────────────────────────────────────────────────────────────────────────

const SLIDES = `
body{background:var(--surround);overflow:hidden;height:100vh}
.slide{position:absolute;inset:0;display:none;align-items:center;justify-content:center}.slide.on{display:flex}
.frame{position:relative;width:1280px;height:720px;flex:none;padding:96px 104px 88px;background:var(--bg);color:var(--ink);border-radius:var(--r);transform-origin:center;box-shadow:0 40px 90px -40px rgba(0,0,0,.65);display:flex;flex-direction:column;justify-content:center;overflow:hidden;isolation:isolate}
.frame>.mark{position:absolute;left:104px;top:48px;right:240px;font:650 12.5px/1 var(--text);letter-spacing:.16em;text-transform:uppercase;color:var(--ink-3);opacity:.85;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.slide:is(.section,.closing) .mark{display:none}
.num{position:absolute;right:104px;top:48px;font:650 12.5px/1 var(--text);letter-spacing:.12em;color:var(--ink-3);opacity:.85;font-variant-numeric:tabular-nums}
.notes{display:none}
.deco{position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:-1;border-radius:inherit}
svg.ring{display:none}
.frame h1,.frame h2{font-family:var(--display);font-weight:var(--h-wght);font-variation-settings:var(--h-var);letter-spacing:var(--h-track);line-height:1.04;margin:0;color:inherit}
.frame h1{font-size:84px}.frame h2{font-size:60px}
.frame h3{font:650 23px/1.3 var(--text);margin:0 0 14px;letter-spacing:-.005em}
.frame p,.frame li{font-size:30px;line-height:1.4;color:var(--ink-2);margin:0}
.frame p+p,.frame p+ul,.frame ul+p,.frame p+ol{margin-top:18px}
.frame strong{color:var(--ink);font-weight:650}
.frame ul,.frame ol{list-style:none;margin:0;padding:0}
.frame li{position:relative;padding-left:40px}.frame li+li{margin-top:18px}
.frame ul>li::before{content:"";position:absolute;left:0;top:.7em;width:18px;height:2px;border-radius:2px;background:var(--accent)}
.frame ol{counter-reset:n}.frame ol>li{counter-increment:n}.frame ol>li::before{content:counter(n,decimal-leading-zero);position:absolute;left:0;top:.38em;font:700 .6em/1 var(--text);letter-spacing:.04em;color:var(--accent-ink)}
.frame li li{font-size:.86em;margin-top:8px}
.frame img{max-height:430px;border-radius:12px}
.frame blockquote{margin:0}
.head+.body{margin-top:40px}
.frame>:last-child,.body>:last-child{margin-bottom:0}
.frame table{width:100%;font:21px/1.35 var(--text);font-variant-numeric:tabular-nums lining-nums}
.frame th{font:700 13px/1.2 var(--text);letter-spacing:.12em;text-transform:uppercase;color:var(--ink-3);text-align:left;padding:0 22px 14px 0;border-bottom:2px solid var(--ink);white-space:nowrap}
.frame td{padding:15px 22px 15px 0;border-bottom:1px solid var(--hair);color:var(--ink-2)}
.frame td:first-child{color:var(--ink);font-weight:600}.frame tr:last-child td{border-bottom:0}
.frame .n{text-align:right}.frame th:last-child,.frame td:last-child{padding-right:0}
.frame .table-wrap{--wrap:var(--bg)}
.callout{background:var(--accent-soft);border-radius:14px;padding:22px 26px}.callout p{color:var(--ink)}
.callout-label{font:750 12.5px/1 var(--text);letter-spacing:.14em;text-transform:uppercase;color:var(--ink);margin-bottom:10px}
.callout.warn{background:var(--pop-soft)}

/* A heading and its points: side by side when there's room, stacked when it's dense. */
.slide.plain:not(.dense) .frame{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,6fr);column-gap:88px;align-content:center;align-items:start}
.slide.plain:not(.dense) .head+.body{margin-top:0}
.slide.plain:not(.dense) .body{padding-top:14px}
.slide.plain.solo .frame{display:flex}
.slide.dense .frame{justify-content:flex-start;padding-top:128px}
.slide.dense .frame h2{font-size:50px}.slide.dense .frame :is(p,li){font-size:26px}

/* Cover and close: a colour field. */
.slide.title .frame,.slide.closing .frame{background:var(--field);color:var(--on-field);justify-content:flex-end;padding-bottom:96px}
.slide.title .frame h1{font-size:92px;max-width:13.5ch}
.slide.title .body{margin-top:30px}.slide.title .body p{max-width:28ch}.slide.title .body p+p{max-width:44ch}
.slide.title .frame p,.slide.closing .frame p,.slide.closing .frame li{color:var(--on-field)}
.slide.title .body p:first-child{font:var(--q-style) var(--q-wght) 31px/1.32 var(--quote);font-variation-settings:var(--q-var)}
.slide.title .body p+p{margin-top:26px;font:650 13px/1.3 var(--text);letter-spacing:.14em;text-transform:uppercase;opacity:.82}
.slide.title .mark,.slide.title .num,.slide.closing .mark,.slide.closing .num{color:var(--on-field);opacity:.78}
.slide.closing .frame h2{font-size:68px;max-width:16ch}
.slide.closing .frame ul>li::before{background:var(--pop-on-field)}
.slide:is(.title,.closing) .frame strong{color:inherit}

/* Section break. */
.slide.section .frame{justify-content:center}
.slide.section .frame h2{font-size:80px;max-width:15ch}
.slide.section .frame::before{content:attr(data-part);display:block;font:var(--q-style) var(--q-wght) 30px/1 var(--quote);color:var(--accent-ink);margin-bottom:26px;font-variant-numeric:lining-nums}
.slide.section .body p{font-size:29px;max-width:34em}

/* One big number, or a row of them. */
.slide.big .frame{justify-content:center}
.slide.big .frame h2{font-size:34px;font-family:var(--text);font-weight:600;letter-spacing:-.01em;color:var(--ink-2);max-width:none}
.slide.big .head+.body{margin-top:18px}
.frame p.big{font:var(--big-wght) min(240px,calc(1700px / var(--len,6)))/.9 var(--display);font-variation-settings:var(--h-var);letter-spacing:-.045em;color:var(--accent-ink);margin:0 0 30px;font-variant-numeric:lining-nums}
.slide.big .body p:not(.big){max-width:34em}
.frame ul.stats{display:grid;grid-template-columns:repeat(var(--k,3),minmax(0,1fr));gap:56px;margin-top:12px}
.frame ul.stats>li{padding:30px 0 0;border-top:2px solid var(--ink);margin:0;font-size:24px;line-height:1.35}
.frame ul.stats>li::before{content:none}
.frame ul.stats>li>strong:first-child{display:block;font:var(--big-wght) min(132px,calc(336px / var(--k,3)))/.92 var(--display);font-variation-settings:var(--h-var);letter-spacing:-.04em;color:var(--accent-ink);margin-bottom:16px;font-variant-numeric:lining-nums}

/* A quote. */
.slide.quote .frame{padding-left:168px;padding-right:150px}
.slide.quote .frame h2{font:700 13px/1 var(--text);letter-spacing:.16em;text-transform:uppercase;color:var(--ink-3);margin-bottom:34px}
.slide.quote .head+.body{margin-top:0}
.slide.quote blockquote{position:relative}
.slide.quote blockquote::before{content:"\\201C";position:absolute;left:-.5em;top:-.16em;font:400 140px/1 var(--quote);color:var(--accent)}
.slide.quote blockquote p{max-width:24ch;font:var(--q-style) var(--q-wght) 56px/1.18 var(--quote);font-variation-settings:var(--q-var);letter-spacing:-.015em;color:var(--ink)}
.frame p.cite{margin-top:34px;font:650 14px/1.3 var(--text);letter-spacing:.14em;text-transform:uppercase;color:var(--ink-3)}
.frame p.cite::before{content:"";display:inline-block;width:28px;height:2px;background:var(--accent);vertical-align:middle;margin-right:14px}

/* Picture beside words. */
.slide.image .frame{padding:0;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
.slide.image .copy{padding:120px 72px 88px 104px;display:flex;flex-direction:column;justify-content:center;min-width:0}
.slide.image.media-left .copy{order:2;padding:120px 104px 88px 72px}
.slide.image .copy h2{font-size:50px}.slide.image .copy p,.slide.image .copy li{font-size:24px}
.slide.image .copy .head+*{margin-top:28px}.slide.image .copy>*+*{margin-top:22px}
.slide.image figure{margin:0;min-width:0;height:720px;display:flex;align-items:center;justify-content:center;background:var(--accent-soft);overflow:hidden}
.slide.image figure p{margin:0;width:100%;height:100%}
.slide.image figure.photo img{width:100%;height:100%;max-height:none;object-fit:cover;border-radius:0;display:block}
.slide.image figure.art{padding:56px}.slide.image figure.art :is(img,svg){max-width:100%;max-height:100%;height:auto;border-radius:0}
.slide.image .mark{display:none}.slide.image:not(.media-left) .num{right:auto;left:104px}
.slide.image.no-copy .frame{grid-template-columns:1fr}.slide.image.no-copy figure{height:720px}

/* Columns: two or three, side by side. */
.cols{display:grid;grid-template-columns:repeat(var(--n,2),minmax(0,1fr));gap:56px}
.col{border-top:2px solid var(--accent);padding-top:26px;min-width:0}
.col h3{font-size:26px}
.col p,.col li{font-size:23px}.col li+li{margin-top:12px}

nav{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);display:flex;gap:8px;z-index:2}
nav button{font:14px var(--text);padding:8px 16px;border-radius:999px;border:0;background:rgba(255,255,255,.12);color:#eef2ee;cursor:pointer}nav button:hover{background:rgba(255,255,255,.22)}
body.inloop-embedded nav,body.inloop-embedded .num{display:none}
`;

/** Under the phone query: every slide a card, designed for the card. */
const SLIDES_PHONE = `
html{scroll-snap-type:y mandatory}
body{overflow:visible;height:auto}
.slide{position:relative;inset:auto;display:flex;flex-direction:column;align-items:stretch;min-height:var(--card-h,100svh);padding:8px 10px;scroll-snap-align:start}
.frame,.slide.plain:not(.dense) .frame,.slide.image .frame{width:auto;height:auto;flex:1 0 auto;transform:none!important;display:flex;flex-direction:column;justify-content:center;padding:72px clamp(22px,6.5vw,30px) 56px;border-radius:calc(var(--r) + 12px);overflow:hidden;box-shadow:none}
.frame>.mark{left:clamp(22px,6.5vw,30px);top:28px;right:92px;font-size:12px}
.num{right:clamp(22px,6.5vw,30px);top:26px;font-size:14px;letter-spacing:.04em}
.frame h1{font-size:clamp(38px,11.5vw,54px)}.frame h2{font-size:clamp(30px,8.6vw,40px);line-height:1.08}
.frame h3{font-size:clamp(19px,5.4vw,22px)}
.frame p,.frame li{font-size:clamp(17px,4.9vw,21px);line-height:1.48}.frame li{padding-left:30px}.frame li+li{margin-top:12px}
.frame ul>li::before{width:14px;top:.72em}
.head+.body,.slide.plain:not(.dense) .head+.body{margin-top:24px}
.slide.plain:not(.dense) .body{padding-top:0}
.slide.dense .frame{justify-content:flex-start;padding-top:80px}.slide.dense .frame h2{font-size:clamp(28px,8vw,36px)}.slide.dense .frame :is(p,li){font-size:clamp(16px,4.6vw,19px)}
.frame p,.frame li,.frame h1,.frame h2,.frame h3{overflow-wrap:break-word}
.frame table{font-size:16px}.frame th{font-size:14px;letter-spacing:0;text-transform:none;padding:0 14px 10px 0}.frame td{padding:10px 14px 10px 0}.table-wrap{margin:10px 0}
.frame *{max-width:100%;min-width:0}
.frame img,.frame video,.frame canvas,.frame picture{display:block;width:100%;height:auto;max-height:55svh;object-fit:contain}
.frame [style*="grid-template-columns"],.frame :is(.cols,.columns,.two-col,.grid,.split){display:grid!important;grid-template-columns:minmax(0,1fr)!important;gap:16px}
.frame [style*="display:flex"],.frame [style*="display: flex"],.frame .row{flex-direction:column!important}
.frame pre{overflow-x:auto}
.slide.title .frame,.slide.closing .frame{justify-content:flex-end;padding-bottom:64px}
.slide.title .frame h1{font-size:clamp(40px,12.5vw,58px)}.slide.title .body{margin-top:22px}
.slide.title .body p:first-child{font-size:clamp(20px,5.8vw,25px)}
.slide.closing .frame h2{font-size:clamp(32px,9.4vw,44px)}
.slide.section .frame h2{font-size:clamp(36px,11vw,52px)}.slide.section .frame::before{font-size:24px;margin-bottom:18px}
.slide.section .body p{font-size:clamp(18px,5.2vw,22px)}
.slide.big .frame h2{font-size:clamp(20px,5.8vw,24px)}
.frame p.big{font-size:min(clamp(76px,25vw,124px),calc(150vw / var(--len,6)));margin-bottom:20px}
.frame ul.stats{grid-template-columns:minmax(0,1fr);gap:20px}.frame ul.stats>li{padding-top:16px;font-size:clamp(16px,4.6vw,19px)}
.frame ul.stats>li>strong:first-child{font-size:clamp(48px,15vw,64px);margin-bottom:8px}
.slide.quote .frame{padding-left:clamp(22px,6.5vw,30px);padding-right:clamp(22px,6.5vw,30px)}
.slide.quote blockquote{padding-top:64px}.slide.quote blockquote::before{left:-.04em;top:-.06em;font-size:120px}
.slide.quote blockquote p{font-size:clamp(26px,7.6vw,34px)}
.frame p.cite{font-size:14px;margin-top:24px;letter-spacing:.1em}
.slide.title .body p+p{font-size:14px;letter-spacing:.1em}
.slide.image .frame{padding:0;justify-content:flex-start}
.slide.image figure,.slide.image.no-copy figure{order:-1;height:auto;min-height:0;max-height:none}
.slide.image figure.photo{height:46svh}.slide.image figure.photo img{max-height:none;height:100%}
.slide.image figure.art{padding:28px 22px}.slide.image figure.art :is(img,svg){max-height:40svh}
.slide.image .copy,.slide.image.media-left .copy{order:0;padding:28px clamp(22px,6.5vw,30px) 56px;justify-content:flex-start}
.slide.image .copy h2{font-size:clamp(28px,8vw,36px)}.slide.image .copy p,.slide.image .copy li{font-size:clamp(17px,4.9vw,20px)}
.slide.image .num,.slide.image:not(.media-left) .num{left:auto;right:clamp(22px,6.5vw,30px);top:auto;bottom:22px}
.cols{gap:22px}.col{padding-top:18px}.col h3{font-size:clamp(19px,5.4vw,22px)}.col p,.col li{font-size:clamp(16px,4.6vw,19px)}
nav{display:none}
html.one-card{scroll-snap-type:none}.one-card .slide:not(.on){display:none}
`;

/** Each look's own drawing of the cover, section break, quote and close. */
const SLIDES_LOOK: Record<Look, { wide: string; phone: string }> = {
  // Warm editorial: paper, ink, Fraunces; the cover a colour field with a ring and its dot.
  paper: {
    wide: `
.slide:is(.title,.closing) svg.ring{display:block;position:absolute;left:770px;top:70px;width:460px;height:460px;overflow:visible}
svg.ring path{stroke:color-mix(in srgb,var(--on-field) 30%,transparent);stroke-width:2px}svg.ring circle{fill:var(--pop-on-field)}
.slide.section .frame{background:var(--accent-soft)}
.slide.quote .frame{background:var(--surface)}
`,
    phone: `
.slide:is(.title,.closing) svg.ring{left:auto;right:24px;top:58px;width:200px;height:200px}
svg.ring path{stroke-width:1.5px}
`,
  },
  // Bold colour field: heavy sans, a colour panel on every slide, blocks of the second colour.
  bold: {
    wide: `
.frame{box-shadow:none}
.slide.plain:not(.dense):not(.solo) .frame{padding:0;grid-template-columns:minmax(0,42%) minmax(0,1fr);grid-template-rows:minmax(0,1fr);column-gap:0;align-items:stretch;align-content:stretch}
.slide.plain:not(.dense):not(.solo) .head{background:var(--field);color:var(--on-field);padding:120px 64px 88px 104px;display:flex;flex-direction:column;justify-content:flex-start}
.slide.plain:not(.dense):not(.solo) .head h2{font-size:52px}
.slide.plain:not(.dense):not(.solo) .body{align-self:center;padding:0 104px 0 72px}
.slide.plain:not(.dense):not(.solo) .mark{color:var(--on-field);opacity:.8;right:auto;max-width:400px}
.frame ul>li::before{width:12px;height:12px;border-radius:2px;top:.5em;background:var(--pop)}
.slide.title .deco::after,.slide.closing .deco::after{content:"";position:absolute;right:-120px;bottom:-160px;width:560px;height:560px;border-radius:50%;background:var(--pop-on-field);z-index:-1}
.slide.title .frame h1{font-size:104px;max-width:12ch}
.slide.section .frame{background:var(--field);color:var(--on-field)}.slide.section .body p,.slide:is(.section,.quote) .frame strong,.slide.plain .head strong{color:var(--on-field)}
.slide.section .frame::before{font:850 150px/.8 var(--display);letter-spacing:-.05em;color:var(--pop-on-field);margin-bottom:34px}
.slide:is(.section,.quote) :is(.mark,.num){color:var(--on-field);opacity:.78}
.slide.quote .frame{background:var(--field);color:var(--on-field)}
.slide.quote blockquote p,.slide.quote .frame p.cite,.slide.quote .frame h2{color:var(--on-field)}
.slide.quote blockquote::before{content:"";left:0;top:-58px;width:96px;height:14px;background:var(--pop-on-field)}
.slide.quote .frame p.cite::before{background:var(--pop-on-field)}
.slide.big .frame{background:var(--accent-soft)}
.col{border-top:6px solid var(--accent)}
.frame th{border-bottom-color:var(--accent)}
`,
    phone: `
.slide.plain:not(.dense):not(.solo) .frame{padding:0;justify-content:flex-start}
.slide.plain:not(.dense):not(.solo) .head{padding:72px clamp(22px,6.5vw,30px) 26px;min-height:42%}
.slide.plain:not(.dense):not(.solo) .head h2{font-size:clamp(30px,8.6vw,40px)}
.slide.plain:not(.dense):not(.solo) .body{padding:26px clamp(22px,6.5vw,30px) 56px;align-self:stretch}
.slide.plain:not(.dense):not(.solo) .num{color:var(--on-field);opacity:.8}
.slide.title .deco::after,.slide.closing .deco::after{right:-110px;bottom:auto;top:-90px;width:300px;height:300px}
.slide.title .frame h1{font-size:clamp(42px,13vw,60px)}
.slide.section .frame::before{font-size:96px;margin-bottom:22px}
.slide.quote blockquote::before{top:18px;left:0;width:72px;height:12px}
`,
  },
  // Clean and modern: white, one sans, hairlines, the accent in small doses.
  clean: {
    wide: `
.frame{box-shadow:0 30px 70px -40px rgba(0,0,0,.55)}
.slide.plain:not(.dense) .frame{grid-template-columns:minmax(0,1fr);row-gap:48px;align-content:center}
.slide.plain:not(.dense) .head{padding-bottom:30px;border-bottom:1px solid var(--hair)}
.slide.plain:not(.dense) .body{padding-top:0;max-width:880px}
.slide.plain:not(.dense) .body ul{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:64px;row-gap:22px}
.slide.plain:not(.dense) .body ul>li+li{margin-top:0}
.frame ul>li::before{width:8px;height:8px;border-radius:50%;top:.56em}
.frame h2{font-size:58px}
.slide.title .frame{background:var(--bg);color:var(--ink)}
.slide.title .deco::before{content:"";position:absolute;right:0;top:0;bottom:0;width:34%;background:var(--accent);z-index:-1}
.slide.title .frame h1{font-size:80px;max-width:11ch}
.slide.title .body p:first-child{max-width:20ch}
.slide.title .frame p{color:var(--ink-2)}.slide.title .mark,.slide.title .num{color:var(--ink-3)}
.slide.title .num{color:var(--on-accent)}
.slide.section .frame h2{font-size:72px}
.slide.section .frame::before{font:700 14px/1 var(--text);letter-spacing:.16em;text-transform:uppercase;content:"Part " attr(data-part)}
.slide.quote blockquote::before{content:"";left:0;top:-46px;width:56px;height:4px;border-radius:2px;background:var(--accent)}
.slide.closing .frame{background:var(--ink);color:var(--bg)}
.slide.closing .frame p,.slide.closing .frame li,.slide.closing .frame strong{color:var(--bg)}
.slide.closing .mark,.slide.closing .num{color:var(--bg)}
.col{border-top:1px solid var(--hair);position:relative}.col::before{content:"";position:absolute;left:0;top:-1px;width:48px;height:3px;background:var(--accent)}
`,
    phone: `
.slide.plain:not(.dense) .frame{justify-content:flex-start;padding-top:96px}
.slide.plain:not(.dense) .head{padding-bottom:20px}
.slide.plain:not(.dense) .body ul{display:block}
.slide.plain:not(.dense) .body ul>li+li{margin-top:12px}
.slide.title .deco::before{left:0;right:0;bottom:auto;width:auto;height:38%}
.slide.title .num{color:var(--on-accent)}
.slide.title .frame h1{font-size:clamp(38px,11.5vw,52px)}
.slide.section .frame::before{font-size:13px;margin-bottom:16px}
.frame ul>li::before{width:8px}
.slide.quote blockquote::before{top:22px;left:0;width:48px}
`,
  },
  // Dark: night, a soft glow of the loop's colour, Fraunces light.
  night: {
    wide: `
.frame{box-shadow:0 0 0 1px var(--hair),0 40px 90px -40px #000}
.slide.title .frame,.slide.closing .frame{background:radial-gradient(900px 620px at 88% 8%,var(--accent-soft),transparent 70%),var(--bg);color:var(--ink)}
.slide.title .deco::after,.slide.closing .deco::after{content:"";position:absolute;left:104px;top:120px;width:14px;height:14px;border-radius:50%;background:var(--pop)}
.slide.title .frame p,.slide.closing .frame p,.slide.closing .frame li{color:var(--ink-2)}
.slide.title .body p:first-child{color:var(--accent-ink)}
.slide.title .frame h1{font-size:96px}
.slide.title .mark,.slide.title .num,.slide.closing .mark,.slide.closing .num{color:var(--ink-3);opacity:1}
.slide.section .frame{background:radial-gradient(700px 500px at 10% 100%,var(--accent-soft),transparent 70%),var(--bg)}
.slide.quote blockquote::before{color:var(--accent);opacity:.9}
.slide.big .frame{background:radial-gradient(800px 600px at 0% 50%,var(--accent-soft),transparent 70%),var(--bg)}
.frame th{border-bottom-color:var(--ink-3)}
`,
    phone: `
.slide.title .deco::after,.slide.closing .deco::after{left:clamp(22px,6.5vw,30px);top:76px;width:12px;height:12px}
.slide.title .frame,.slide.closing .frame{background:radial-gradient(420px 420px at 90% 0%,var(--accent-soft),transparent 70%),var(--bg)}
`,
  },
};

export function slidesCss(look: Look, phoneQuery: string, serif = false): string {
  return `:root{${vars(look, serif)}}${BASE}${SLIDES}${SLIDES_LOOK[look].wide}
@media ${phoneQuery}{${SLIDES_PHONE}${SLIDES_LOOK[look].phone}}`;
}

// ── documents ───────────────────────────────────────────────────────────────────────────────

const DOC = `
body{background:var(--bg)}
svg.ring{display:none}
.cover{background:var(--field);color:var(--on-field);padding:104px max(28px,calc(50% - 332px)) 72px;position:relative;overflow:hidden;isolation:isolate}
.cover h1{font:var(--h-wght) 72px/1.02 var(--display);font-variation-settings:var(--h-var);letter-spacing:var(--h-track);margin:0;max-width:16ch}
.cover p{font:var(--q-style) var(--q-wght) 23px/1.45 var(--quote);font-variation-settings:var(--q-var);margin:24px 0 0;max-width:34ch;color:var(--on-field)}
.cover p+p{font:16px/1.6 var(--text);font-style:normal;max-width:56ch}
.cover :is(a,strong,em,code){color:inherit}.cover code{background:transparent}
article{max-width:720px;margin:0 auto;padding:64px 28px 120px}
article>h1:first-child{font:var(--h-wght) 50px/1.06 var(--display);font-variation-settings:var(--h-var);letter-spacing:var(--h-track);margin:0 0 24px}
h2{font:var(--h-wght) 34px/1.14 var(--display);font-variation-settings:var(--h-var);letter-spacing:calc(var(--h-track) * .6);margin:64px 0 16px;color:var(--ink)}
h2::before{content:"";display:block;width:36px;height:3px;border-radius:2px;background:var(--accent);margin-bottom:22px}
article>h2:first-child{margin-top:0}
h3{font:650 21px/1.35 var(--text);margin:36px 0 8px;color:var(--ink)}
h4,h5,h6{font:700 13px/1.3 var(--text);letter-spacing:.12em;text-transform:uppercase;color:var(--ink-3);margin:28px 0 6px}
p,li{font-size:18.5px;line-height:1.7;color:var(--ink-2)}p{margin:0 0 18px}
strong{color:var(--ink);font-weight:650}
ul,ol{margin:0 0 22px;padding:0;list-style:none}li{position:relative;padding-left:30px;margin:8px 0}
ul>li::before{content:"";position:absolute;left:2px;top:.78em;width:12px;height:2px;border-radius:2px;background:var(--accent)}
ol{counter-reset:n}ol>li{counter-increment:n}ol>li::before{content:counter(n);position:absolute;left:0;top:.28em;width:21px;height:21px;border-radius:50%;background:var(--accent-soft);color:var(--ink);font:700 12px/21px var(--text);text-align:center}
li>ul,li>ol{margin:6px 0 0}
blockquote{margin:44px 0;padding:4px 0 4px 30px;border-left:3px solid var(--accent)}
blockquote p{font:var(--q-style) var(--q-wght) 27px/1.38 var(--quote);font-variation-settings:var(--q-var);color:var(--ink);letter-spacing:-.01em;margin:0}
blockquote p+p{margin-top:12px}
blockquote.callout{margin:32px 0;padding:20px 24px 22px;border:0;border-radius:14px;background:var(--accent-soft)}
blockquote.callout p{font:17.5px/1.6 var(--text);color:var(--ink);letter-spacing:0}
.callout-label{font:750 12.5px/1 var(--text);letter-spacing:.14em;text-transform:uppercase;color:var(--ink);margin-bottom:10px;display:flex;align-items:center;gap:8px}
.callout-label::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--accent)}
blockquote.callout.warn{background:var(--pop-soft)}blockquote.callout.warn .callout-label::before{background:var(--pop)}
.table-wrap{margin:30px 0 34px;--wrap:var(--bg)}
table{width:100%;font:15.5px/1.45 var(--text);font-variant-numeric:tabular-nums lining-nums}
th{font:700 12.5px/1.25 var(--text);letter-spacing:.1em;text-transform:uppercase;color:var(--ink-3);text-align:left;padding:0 18px 12px 0;border-bottom:2px solid var(--ink);white-space:nowrap}
td{padding:12px 18px 12px 0;border-bottom:1px solid var(--hair);color:var(--ink-2);vertical-align:top}
td:first-child{color:var(--ink);font-weight:600}th:last-child,td:last-child{padding-right:0}
.n{text-align:right}
tr.total td{border-top:2px solid var(--ink);border-bottom:0;color:var(--ink);font-weight:700}
hr{border:0;margin:56px 0;text-align:center;color:var(--ink-3)}hr::after{content:"· · ·";letter-spacing:.5em;font-size:20px}
img{border-radius:14px;display:block;margin:28px 0;height:auto}
p,li,h1,h2,h3{overflow-wrap:break-word}
@media (max-width:720px){
.cover{padding:64px 22px 40px}.cover h1{font-size:clamp(34px,10vw,46px)}.cover p{font-size:clamp(18px,5.2vw,21px);margin-top:18px}
article{padding:36px 22px 80px}article>h1:first-child{font-size:clamp(32px,9vw,40px)}
h2{font-size:clamp(25px,7vw,30px);margin-top:48px}h2::before{margin-bottom:16px}
p,li{font-size:17.5px}
blockquote{margin:32px 0;padding-left:20px}blockquote p{font-size:clamp(21px,6vw,25px)}
blockquote.callout p{font-size:16.5px}
table{font-size:15px}th{font-size:14px;letter-spacing:0;text-transform:none}
}`;

const DOC_LOOK: Record<Look, string> = {
  paper: `
.cover svg.ring{display:block;position:absolute;right:max(40px,calc(50% - 600px));top:56px;width:300px;height:300px;overflow:visible;z-index:-1}
.cover svg.ring path{stroke:color-mix(in srgb,var(--on-field) 30%,transparent);stroke-width:2px}.cover svg.ring circle{fill:var(--pop-on-field)}
@media (max-width:720px){.cover{padding-top:128px}.cover svg.ring{right:22px;top:26px;width:84px;height:84px}.cover svg.ring path{stroke-width:1.5px}}`,
  bold: `
.cover{padding-bottom:84px}.cover h1{font-size:68px}
.cover::after{content:"";position:absolute;right:-80px;bottom:-140px;width:340px;height:340px;border-radius:50%;background:var(--pop-on-field);z-index:-1}
h2::before{width:14px;height:14px;border-radius:3px;background:var(--pop)}
blockquote{border-left-width:6px}
@media (max-width:720px){.cover::after{width:200px;height:200px;right:-70px;bottom:-110px}.cover h1{font-size:clamp(36px,11vw,50px)}}`,
  clean: `
.cover{background:var(--bg);color:var(--ink);padding-top:88px;padding-bottom:48px}
.cover::after{content:"";position:absolute;left:max(28px,calc(50% - 332px));right:max(28px,calc(50% - 332px));bottom:0;border-bottom:1px solid var(--hair)}
.cover::before{content:"";display:block;width:44px;height:4px;border-radius:2px;background:var(--accent);margin-bottom:32px}
.cover p{color:var(--ink-2);font-size:21px}
h2::before{width:20px;height:3px}
blockquote p{font-size:25px}
@media (max-width:720px){.cover{padding-top:56px}.cover::after{left:22px;right:22px}}`,
  night: `
.cover{background:radial-gradient(700px 400px at 85% 0%,var(--accent-soft),transparent 70%),var(--bg);color:var(--ink);border-bottom:1px solid var(--hair)}
.cover p{color:var(--accent-ink)}.cover p+p{color:var(--ink-2)}
.cover::after{content:"";position:absolute;left:max(28px,calc(50% - 332px));top:64px;width:11px;height:11px;border-radius:50%;background:var(--pop)}
@media (max-width:720px){.cover::after{left:22px;top:36px}}`,
};

export function docCss(look: Look, serif = false): string {
  return `:root{${vars(look, serif)}}${BASE}${DOC}${DOC_LOOK[look]}`;
}

// ── sheets ──────────────────────────────────────────────────────────────────────────────────

const SHEET = `
body{background:var(--bg)}
main{padding:36px 40px 28px}
h1{font:var(--h-wght) 34px/1.1 var(--display);font-variation-settings:var(--h-var);letter-spacing:var(--h-track);margin:0 0 8px;text-transform:capitalize}
.meta{margin:0 0 22px;color:var(--ink-3);font:500 14px/1.3 var(--text)}
.wrap{overflow:auto;background:var(--surface);border-radius:16px;box-shadow:0 0 0 1px var(--hair),0 24px 48px -36px rgba(0,0,0,.4);max-height:calc(100vh - 140px)}
table{font:14.5px/1.4 var(--text);font-variant-numeric:tabular-nums lining-nums;min-width:100%}
th,td{padding:11px 18px;border-bottom:1px solid var(--hair);white-space:nowrap;text-align:left}
td+td{border-left:1px solid color-mix(in srgb,var(--hair) 55%,transparent)}
thead th{position:sticky;top:0;z-index:1}
.letters th{top:0;background:var(--surface);color:var(--ink-3);font:600 11px/1 var(--text);letter-spacing:.06em;text-align:center;padding:9px 18px;border-bottom:1px solid var(--hair)}.letters+tr th{top:30px}
thead tr:not(.letters) th{background:var(--accent-soft);color:var(--ink);font:700 12px/1.25 var(--text);letter-spacing:.1em;text-transform:uppercase;border-bottom:2px solid var(--ink)}
th.rn{position:sticky;left:0;background:var(--surface);color:var(--ink-3);font:500 11px/1 var(--text);text-align:right;width:1%;padding:0 12px;border-right:1px solid var(--hair)}
thead tr:not(.letters) th.rn{background:var(--accent-soft)}
tbody td:nth-of-type(1){color:var(--ink);font-weight:600}
td{color:var(--ink-2)}td.num{text-align:right;color:var(--ink)}th.num-col{text-align:right}
td.neg{color:var(--neg)}td.err{color:var(--neg);font-weight:650}
td.f{position:relative}
tbody tr:hover td{background:color-mix(in srgb,var(--accent-soft) 45%,var(--surface))}
tr.total td,tr.total th{font-weight:700;color:var(--ink);background:var(--pop-soft);border-top:2px solid var(--ink);border-bottom:0}
@media (max-width:700px){main{padding:24px 0 0}h1,.meta{padding:0 16px}h1{font-size:28px}.meta{font-size:14px}
.wrap{border-radius:0;max-height:calc(100vh - 100px);box-shadow:0 -1px 0 var(--hair)}th,td{padding:10px 14px}
.letters th,th.rn{font-size:14px}.letters+tr th{top:33px}
thead tr:not(.letters) th{font-size:14px;letter-spacing:0;text-transform:none}
th.rn{min-width:44px;width:44px;max-width:44px}
.freeze :is(.letters th:nth-child(2),thead tr:not(.letters) th:nth-child(2),tbody td:nth-of-type(1)){position:sticky;left:44px;z-index:1;box-shadow:1px 0 0 var(--hair)}
.freeze tbody td:nth-of-type(1){background:var(--surface)}.freeze tr.total td:nth-of-type(1){background:var(--pop-soft)}.freeze thead th:nth-child(2){z-index:2}
td.long{white-space:normal;min-width:240px}}`;

export function sheetCss(look: Look, serif = false): string {
  return `:root{${vars(look, serif)};--neg:${look === 'night' ? '#ff9d8f' : '#b42318'}}${BASE}${SHEET}`;
}
