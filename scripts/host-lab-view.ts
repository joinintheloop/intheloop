/**
 * The host lab's viewer (ADR-099): `npx tsx scripts/host-lab.ts view [--port 4848]`.
 *
 * One page on 127.0.0.1, no framework: a small JSON API over the lab store (store.ts) and a
 * vanilla page that draws the leaderboard, the improver's progress, its rounds, a run's meetings,
 * two runs side by side, and the prompts. Read-only: nothing here writes to the store.
 *
 *   GET /                 the page
 *   GET /api/state        runs (newest first), pairs, iterations, champion, scenarios, prompts
 *   GET /api/run/<id>     one run with every meeting
 *   GET /api/prompt/<h>   one host prompt by content hash
 *
 * Usage numbers are the run's own estimates, shown as "plan usage (est.)": on a subscription
 * nothing is billed per call, so they are never presented as money spent.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  champion,
  labDir,
  listIterations,
  listPairs,
  listRuns,
  loadLabPrompt,
  loadRun,
} from '../src/core/evals/lab/store.js';
import { DIMENSIONS, ScenarioSchema } from '../src/core/evals/lab/types.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const fontDir = join(repoRoot, 'src', 'app', 'renderer', 'src', 'assets', 'fonts');

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const port = Number(argValue('--port') ?? 4848);

interface ScenarioCard {
  id: string;
  title: string;
  split: string;
  persona: string;
  who: string;
  goals: string[];
  beats: { probe: string; do: string }[];
  never: string[];
}

function scenarios(): ScenarioCard[] {
  const dir = join(repoRoot, 'evals', 'host-lab', 'scenarios');
  if (!existsSync(dir)) return [];
  const out: ScenarioCard[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const parsed = ScenarioSchema.safeParse(JSON.parse(readFileSync(join(dir, f), 'utf8')));
    if (!parsed.success) continue;
    const s = parsed.data;
    out.push({
      id: s.id,
      title: s.title,
      split: s.split,
      persona: s.persona.name,
      who: s.persona.who,
      goals: s.goals,
      beats: s.beats,
      never: s.never,
    });
  }
  return out;
}

function state() {
  const runs = listRuns()
    .slice()
    .sort((a, b) => b.meta.at.localeCompare(a.meta.at));
  const champ = champion();
  const hashes = new Map<string, number>();
  for (const r of runs) hashes.set(r.meta.promptHash, (hashes.get(r.meta.promptHash) ?? 0) + 1);
  if (champ && !hashes.has(champ.promptHash)) hashes.set(champ.promptHash, 0);
  return {
    lab: labDir(),
    dimensions: DIMENSIONS,
    runs,
    pairs: listPairs(),
    iterations: listIterations()
      .slice()
      .sort((a, b) => a.at.localeCompare(b.at)),
    champion: champ ?? null,
    scenarios: scenarios(),
    prompts: [...hashes].map(([hash, runCount]) => ({ hash, runs: runCount })),
  };
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}

const json = (res: ServerResponse, status: number, data: unknown) =>
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(data));

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const path = decodeURIComponent(url.pathname);
  try {
    if (req.method !== 'GET') return json(res, 405, { error: 'read-only' });
    if (path === '/' || path === '/index.html')
      return send(res, 200, 'text/html; charset=utf-8', PAGE);
    if (path === '/api/state') return json(res, 200, state());
    const run = /^\/api\/run\/([\w.:-]+)$/.exec(path);
    if (run?.[1]) {
      const id = run[1];
      if (!existsSync(join(labDir(), 'runs', `${id.replace(/\.json$/, '')}.json`)))
        return json(res, 404, { error: `no run ${id}` });
      return json(res, 200, loadRun(id));
    }
    const prompt = /^\/api\/prompt\/([a-f0-9]{6,64})$/.exec(path);
    if (prompt?.[1]) {
      const hash = prompt[1];
      if (!existsSync(join(labDir(), 'prompts', `${hash}.md`)))
        return json(res, 404, { error: `no prompt ${hash}` });
      return json(res, 200, { hash, text: loadLabPrompt(hash) });
    }
    const font = /^\/fonts\/(Figtree|Fraunces)\.woff2$/.exec(path);
    if (font?.[1]) {
      const f = join(fontDir, `${font[1]}.woff2`);
      if (existsSync(f)) return send(res, 200, 'font/woff2', readFileSync(f));
    }
    return json(res, 404, { error: 'not found' });
  } catch (e) {
    return json(res, 500, { error: e instanceof Error ? e.message : String(e) });
  }
});

// ── The page ──────────────────────────────────────────────────────────────────────────────────
// The app's tokens (src/app/renderer/src/styles.css): the room's sage paper, the deep field for
// the one big colour, pine for Claude, amber only for the moment that matters (the champion, an
// accepted round), Figtree for the interface and Fraunces for Claude's words.

const CSS = `
@font-face { font-family: "Figtree"; src: url("/fonts/Figtree.woff2") format("woff2"); font-weight: 300 900; font-display: swap; }
@font-face { font-family: "Fraunces"; src: url("/fonts/Fraunces.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }
:root {
  --t-meta: 12px; --t-small: 13px; --t-body: 15px; --t-lead: 17px; --t-title: 22px; --t-screen: 30px;
  --speech: "Fraunces", ui-serif, "New York", Georgia, serif;
  --ui: "Figtree", system-ui, -apple-system, sans-serif;
  --mono: ui-monospace, "SF Mono", Menlo, monospace;
  --r-xs: 6px; --r-sm: 10px; --r-md: 14px; --r-lg: 18px; --r-pill: 999px;
  --field-deep: #13302a; --field: #1d4a41; --field-lit: #2f6f62;
  --on-field: #f3f7f4; --on-field-2: rgb(243 247 244 / 0.86); --field-line: rgb(243 247 244 / 0.22);
  --room: #f3f5f2; --room-2: #eef1ec; --panel: #ffffff; --paper: #fcfdfb;
  --ink: #17201d; --ink-2: #4a5752; --ink-3: #5a6661; --line: #d5dbd4; --hair: #e3e7e1;
  --pine: #2f6f62; --pine-soft: #cfe0da; --pine-wash: #f4f8f6; --pine-ink: #1f4f45;
  --amber: #e0a422; --amber-soft: #fbefd2; --amber-wash: #fffaf0; --amber-ink: #7a4f07;
  --red: #c4483c; --red-soft: #fbe7df; --red-ink: #9b2c1f;
  --you: #4f86c6; --you-soft: #e3edf8; --you-ink: #284f80;
  --edge: rgb(23 32 29 / 0.08); --shade: 23 32 29;
  --lift-1: 0 0 0 1px var(--edge), 0 1px 2px rgb(var(--shade) / 0.06);
  --lift-2: 0 0 0 1px var(--edge), 0 1px 2px rgb(var(--shade) / 0.05), 0 12px 32px -14px rgb(var(--shade) / 0.24);
  --ease: cubic-bezier(0.2, 0.8, 0.2, 1);
}
* { box-sizing: border-box; }
html, body { margin: 0; }
body { background: var(--room); color: var(--ink); font: 400 var(--t-body)/1.5 var(--ui); -webkit-font-smoothing: antialiased; }
button, select { font: inherit; color: inherit; }
a { color: var(--pine); text-decoration: none; }
a:hover { text-decoration: underline; }
.mono { font-family: var(--mono); font-size: var(--t-small); }
.muted { color: var(--ink-3); }
.small { font-size: var(--t-small); }
.meta { font-size: var(--t-meta); letter-spacing: 0.06em; text-transform: uppercase; color: var(--ink-3); font-weight: 600; }

/* The field: the header band, the one big colour on the screen. */
header.field { position: relative; overflow: hidden; color: var(--on-field);
  background: radial-gradient(120% 140% at 85% -20%, var(--field-lit) 0%, var(--field) 42%, var(--field-deep) 100%); }
header .inner { position: relative; z-index: 1; max-width: 1360px; margin: 0 auto; padding: 28px 32px 0; }
.bigo { position: absolute; right: -60px; top: -90px; width: 420px; height: 420px; opacity: 0.16; pointer-events: none; }
.brand { display: flex; align-items: center; gap: 12px; }
.brand h1 { margin: 0; font: 600 var(--t-screen)/1.1 var(--ui); letter-spacing: -0.01em; }
.brand .tag { font: italic 400 var(--t-lead)/1.3 var(--speech); color: var(--on-field-2); margin-top: 4px; }
.brand .where { margin-left: auto; font: 400 var(--t-meta)/1.4 var(--mono); color: var(--on-field-2); text-align: right; }
.champ { margin-top: 22px; display: flex; gap: 28px; align-items: flex-end; flex-wrap: wrap; }
.champ .big { font: 600 56px/1 var(--ui); letter-spacing: -0.02em; }
.champ .lbl { font-size: var(--t-meta); text-transform: uppercase; letter-spacing: 0.08em; color: var(--on-field-2); font-weight: 600; }
.champ .val { font: 600 var(--t-title)/1.2 var(--ui); }
.champ .why { max-width: 520px; font: 400 var(--t-body)/1.45 var(--speech); color: var(--on-field-2); }
nav.tabs { display: flex; gap: 4px; margin-top: 24px; }
nav.tabs a { color: var(--on-field-2); padding: 10px 16px; border-radius: var(--r-sm) var(--r-sm) 0 0; font-weight: 600; font-size: var(--t-small); }
nav.tabs a:hover { color: var(--on-field); background: rgb(243 247 244 / 0.08); text-decoration: none; }
nav.tabs a.on { background: var(--room); color: var(--ink); }

main { max-width: 1360px; margin: 0 auto; padding: 24px 32px 80px; }
.card { background: var(--panel); border-radius: var(--r-md); box-shadow: var(--lift-2); padding: 20px 22px; margin-bottom: 18px; }
.card h2 { margin: 0 0 4px; font: 600 var(--t-title)/1.25 var(--ui); }
.card h3 { margin: 0 0 8px; font: 600 var(--t-lead)/1.3 var(--ui); }
.bar { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-bottom: 14px; }
.bar .grow { flex: 1; }
select { background: var(--paper); border: 1px solid var(--line); border-radius: var(--r-xs); padding: 6px 10px; font-size: var(--t-small); }
.chip { display: inline-flex; align-items: center; gap: 4px; padding: 1px 8px; border-radius: var(--r-pill); font-size: var(--t-meta); font-weight: 600;
  background: var(--room-2); color: var(--ink-2); white-space: nowrap; }
.chip.pine { background: var(--pine-soft); color: var(--pine-ink); }
.chip.amber { background: var(--amber-soft); color: var(--amber-ink); }
.chip.red { background: var(--red-soft); color: var(--red-ink); }
.chip.tool { font-family: var(--mono); font-weight: 500; background: var(--pine-wash); color: var(--pine-ink); box-shadow: inset 0 0 0 1px var(--pine-soft); }
.empty { text-align: center; padding: 48px 20px; color: var(--ink-3); }
.empty .speech { font: italic 400 var(--t-lead)/1.4 var(--speech); color: var(--ink-2); margin-bottom: 6px; }

/* Leaderboard */
.board { display: grid; grid-template-columns: minmax(220px, 2.2fr) 70px 80px 76px 132px 74px 58px 58px 110px 92px; }
.board > .row { display: contents; }
.board .cell { padding: 12px 8px; border-top: 1px solid var(--hair); display: flex; flex-direction: column; justify-content: center; min-width: 0; }
.board .head .cell { border-top: 0; padding-top: 0; font-size: var(--t-meta); text-transform: uppercase; letter-spacing: 0.06em; color: var(--ink-3); font-weight: 600; }
.board .row.click { cursor: pointer; }
.board .row.click:hover .cell { background: var(--pine-wash); }
.board .row.champion .cell { background: var(--amber-wash); }
.board .row.champion .cell:first-child { box-shadow: inset 3px 0 0 var(--amber); }
.label { font-weight: 600; font-family: var(--mono); font-size: var(--t-small); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sub { font-size: var(--t-meta); color: var(--ink-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.overall { font: 600 28px/1 var(--ui); letter-spacing: -0.02em; }
.hi { color: var(--pine); } .mid { color: var(--amber-ink); } .lo { color: var(--red-ink); }
.num { font-variant-numeric: tabular-nums; }
.strip { display: flex; gap: 3px; align-items: flex-end; height: 30px; }
.strip i { display: block; width: 12px; border-radius: 3px 3px 1px 1px; background: var(--pine); min-height: 2px; }
.strip i.mid { background: var(--amber); } .strip i.lo { background: var(--red); }
.striphead { display: flex; gap: 3px; } .striphead span { width: 12px; text-align: center; }
.bad { color: var(--red-ink); font-weight: 600; }

/* Charts */
.chart { width: 100%; height: auto; display: block; }
.chart text { font-family: var(--ui); font-size: 12px; fill: var(--ink-3); }
.legend { display: flex; gap: 16px; font-size: var(--t-small); color: var(--ink-2); margin: 4px 0 8px; }
.legend i { display: inline-block; width: 18px; height: 3px; border-radius: 2px; vertical-align: middle; margin-right: 6px; }

/* Iterations and diffs */
.it-head { display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
.wlt { font: 600 var(--t-title)/1 var(--ui); font-variant-numeric: tabular-nums; }
.speech { font-family: var(--speech); }
.diagnosis { font: 400 var(--t-lead)/1.5 var(--speech); color: var(--ink); margin: 10px 0 14px; white-space: pre-wrap; }
.change { border-radius: var(--r-sm); box-shadow: var(--lift-1); margin: 10px 0; overflow: hidden; }
.change .why { padding: 10px 14px; background: var(--paper); display: flex; gap: 8px; align-items: baseline; }
.diff { font: 400 12.5px/1.55 var(--mono); margin: 0; overflow-x: auto; background: var(--paper); }
.diff div { padding: 0 14px; white-space: pre-wrap; word-break: break-word; }
.diff .add { background: #e4f1ec; color: var(--pine-ink); }
.diff .del { background: var(--red-soft); color: var(--red-ink); text-decoration: line-through; text-decoration-color: rgb(155 44 31 / 0.35); }
.diff .gap { color: var(--ink-3); background: var(--room-2); font-style: italic; }
.diff .add::before { content: "+ "; } .diff .del::before { content: "- "; } .diff .same::before { content: "  "; }
.reason { margin-top: 10px; padding: 10px 14px; border-radius: var(--r-sm); background: var(--room-2); font-size: var(--t-small); }

/* Run detail */
.stats { display: flex; gap: 28px; flex-wrap: wrap; margin-top: 14px; }
.stat .v { font: 600 var(--t-title)/1.1 var(--ui); font-variant-numeric: tabular-nums; }
.meeting { display: grid; grid-template-columns: minmax(0, 1.45fr) minmax(300px, 1fr); gap: 22px; }
@media (max-width: 1100px) { .meeting { grid-template-columns: 1fr; } }
.m-head { display: flex; gap: 12px; align-items: baseline; flex-wrap: wrap; margin-bottom: 4px; }
.persona { font-size: var(--t-small); color: var(--ink-2); margin-bottom: 14px; }
.chat { display: flex; flex-direction: column; gap: 8px; }
.turn { padding: 10px 0 6px; border-top: 1px dashed var(--hair); display: flex; flex-direction: column; gap: 6px; }
.turn:first-child { border-top: 0; }
.turn-meta { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; font-size: var(--t-meta); color: var(--ink-3); }
.msg { max-width: 82%; padding: 9px 13px; border-radius: 16px; line-height: 1.45; }
.msg .who { display: block; font-size: var(--t-meta); font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; margin-bottom: 2px; opacity: 0.8; font-family: var(--ui); }
.msg.person { align-self: flex-end; background: var(--you-soft); color: var(--you-ink); border-bottom-right-radius: 5px; }
.msg.host { align-self: flex-start; background: var(--pine-wash); box-shadow: inset 0 0 0 1px var(--pine-soft); color: var(--ink);
  font: 400 var(--t-body)/1.5 var(--speech); border-bottom-left-radius: 5px; }
.msg.host .who { color: var(--pine-ink); }
.msg.claude { align-self: flex-start; background: var(--amber-wash); box-shadow: inset 3px 0 0 var(--amber), inset 0 0 0 1px var(--amber-soft);
  font: italic 400 var(--t-body)/1.5 var(--speech); border-radius: 6px 16px 16px 6px; }
.msg.claude .who { color: var(--amber-ink); font-style: normal; }
.msg.app { align-self: center; max-width: 90%; background: transparent; color: var(--ink-3); font-size: var(--t-small); padding: 2px 10px; text-align: center; }
.msg.app .who { display: inline; margin-right: 6px; }
details.thinking { align-self: flex-end; max-width: 82%; font-size: var(--t-small); color: var(--ink-2); }
details.thinking summary { cursor: pointer; color: var(--ink-3); font-size: var(--t-meta); text-align: right; list-style: none; }
details.thinking summary::-webkit-details-marker { display: none; }
details.thinking div { margin-top: 4px; padding: 8px 12px; background: var(--room-2); border-radius: var(--r-sm); font-style: italic; }
.tools { display: flex; gap: 4px; flex-wrap: wrap; }
.pill { display: inline-block; padding: 1px 8px; border-radius: var(--r-pill); font: 600 var(--t-meta)/1.6 var(--ui); font-variant-numeric: tabular-nums; }
.pill.g { background: var(--pine-soft); color: var(--pine-ink); }
.pill.a { background: var(--amber-soft); color: var(--amber-ink); }
.pill.r { background: var(--red-soft); color: var(--red-ink); }
.judge { position: sticky; top: 14px; align-self: start; display: flex; flex-direction: column; gap: 14px; }
.judge .top { display: flex; align-items: baseline; gap: 10px; }
.scores { display: grid; grid-template-columns: 78px 1fr 22px; gap: 4px 10px; align-items: center; font-size: var(--t-small); }
.track { height: 6px; border-radius: 3px; background: var(--room-2); overflow: hidden; }
.track i { display: block; height: 100%; border-radius: 3px; background: var(--pine); }
.track i.mid { background: var(--amber); } .track i.lo { background: var(--red); }
.beat { display: grid; grid-template-columns: 18px 1fr; gap: 6px; font-size: var(--t-small); padding: 3px 0; }
.beat .ok { color: var(--pine); font-weight: 700; } .beat .no { color: var(--red); font-weight: 700; }
.fail { padding: 8px 12px; border-radius: var(--r-sm); background: var(--paper); box-shadow: var(--lift-1); font-size: var(--t-small); margin-bottom: 6px; }
.fail.s3 { box-shadow: inset 3px 0 0 var(--red), var(--lift-1); }
.fail.s2 { box-shadow: inset 3px 0 0 var(--amber), var(--lift-1); }
.fail.s1 { box-shadow: inset 3px 0 0 var(--line), var(--lift-1); }
.fail q { display: block; font: italic 400 var(--t-small)/1.45 var(--speech); color: var(--ink-2); margin-top: 3px; }
.broke { padding: 8px 12px; border-radius: var(--r-sm); background: var(--red-soft); color: var(--red-ink); font-size: var(--t-small); font-weight: 600; margin-bottom: 6px; }
.best { padding: 10px 14px; border-radius: var(--r-sm); background: var(--amber-wash); box-shadow: inset 3px 0 0 var(--amber); font: 400 var(--t-body)/1.45 var(--speech); }
.summary { font: 400 var(--t-body)/1.55 var(--speech); color: var(--ink); }
.error { padding: 10px 14px; border-radius: var(--r-sm); background: var(--red-soft); color: var(--red-ink); font: 400 var(--t-small)/1.4 var(--mono); white-space: pre-wrap; }

/* Compare */
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
.verdict { display: flex; gap: 10px; align-items: baseline; padding: 10px 14px; border-radius: var(--r-sm); background: var(--pine-wash); margin: 8px 0 14px;
  box-shadow: inset 0 0 0 1px var(--pine-soft); }
.verdict .speech { color: var(--ink-2); font-size: var(--t-small); }
.side h3 { display: flex; gap: 8px; align-items: baseline; }
.side.won h3::after { content: "won"; font-size: var(--t-meta); font-weight: 700; color: var(--amber-ink); background: var(--amber-soft); padding: 0 8px; border-radius: var(--r-pill); }
.side .chat { max-height: 620px; overflow: auto; padding-right: 6px; }

/* Prompts */
pre.prompt { font: 400 12.5px/1.6 var(--mono); white-space: pre-wrap; background: var(--paper); border-radius: var(--r-sm); box-shadow: var(--lift-1);
  padding: 14px 16px; max-height: 560px; overflow: auto; margin: 10px 0 0; }
.diff.big { max-height: 680px; overflow: auto; border-radius: var(--r-sm); box-shadow: var(--lift-1); padding: 8px 0; }
`;

// The Open O (brand.tsx), drawn plainly: the sage loop with its break, the amber dot riding in it.
const OPEN_O = (size: number, cls = '') =>
  `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true">` +
  '<circle cx="50" cy="50" r="34" fill="none" stroke="currentColor" stroke-width="11" stroke-linecap="round" ' +
  'stroke-dasharray="178 214" transform="rotate(-38 50 50)"/>' +
  '<circle cx="76" cy="23" r="8" fill="#e8b03a"/></svg>';

// The page's script. Plain JS in a raw string (no backticks inside), building DOM with h() so
// nothing from a run is ever parsed as HTML.
const SCRIPT = String.raw`
'use strict';
var S = null;
var runCache = {};
var promptCache = {};

function h(tag, attrs) {
  var e = document.createElement(tag);
  if (attrs) for (var k in attrs) {
    var v = attrs[k];
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (var i = 2; i < arguments.length; i++) add(e, arguments[i]);
  return e;
}
function add(e, kid) {
  if (kid === undefined || kid === null || kid === false) return;
  if (Array.isArray(kid)) { kid.forEach(function (k) { add(e, k); }); return; }
  e.append(kid instanceof Node ? kid : String(kid));
}
var NS = 'http://www.w3.org/2000/svg';
function sv(tag, attrs) {
  var e = document.createElementNS(NS, tag);
  for (var k in attrs || {}) e.setAttribute(k, String(attrs[k]));
  for (var i = 2; i < arguments.length; i++) {
    var c = arguments[i];
    if (c === undefined || c === null || c === false) continue;
    if (Array.isArray(c)) c.forEach(function (x) { if (x) e.append(x); });
    else e.append(c instanceof Node ? c : String(c));
  }
  return e;
}

function get(url) {
  return fetch(url).then(function (r) {
    return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.statusText); return j; });
  });
}
function loadRun(id) {
  if (runCache[id]) return Promise.resolve(runCache[id]);
  return get('/api/run/' + encodeURIComponent(id)).then(function (r) { runCache[id] = r; return r; });
}
function loadPrompt(hash) {
  if (promptCache[hash]) return Promise.resolve(promptCache[hash]);
  return get('/api/prompt/' + hash).then(function (r) { promptCache[hash] = r.text; return r.text; });
}

// ── formatting ──
function tone(x) { return x >= 8 ? 'hi' : x >= 6 ? 'mid' : 'lo'; }
function n1(x) { return x === undefined || x === null || isNaN(x) ? '–' : (Math.round(x * 10) / 10).toFixed(1); }
function secs(ms) { return ms === undefined || ms === null ? '–' : (ms / 1000).toFixed(1) + ' s'; }
function usage(u) { return u ? (u.hostUsd || 0) + (u.personUsd || 0) + (u.workerUsd || 0) + (u.judgeUsd || 0) : 0; }
function usageText(u) { return usage(u).toFixed(2); }
function when(iso) {
  var d = new Date(iso);
  if (isNaN(d)) return iso;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' +
    d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}
function label(meta) { return meta.provider + '@' + String(meta.promptHash).slice(0, 8); }
function isChamp(id) { return S.champion && S.champion.run === id; }
function runMeta(id) { var r = S.runs.find(function (x) { return x.meta.id === id; }); return r || null; }
function scen(id) { return S.scenarios.find(function (s) { return s.id === id; }) || null; }
function pill(ms) {
  if (ms === undefined || ms === null) return null;
  var c = ms < 2500 ? 'g' : ms < 4000 ? 'a' : 'r';
  return h('span', { class: 'pill ' + c, title: 'end of speech → first sound' }, secs(ms));
}
function chip(text, cls, title) { return h('span', { class: 'chip ' + (cls || ''), title: title }, text); }
function empty(line, hint) { return h('div', { class: 'empty' }, h('div', { class: 'speech' }, line), hint ? h('div', { class: 'small' }, hint) : null); }
function runLink(id) {
  if (!id) return h('span', { class: 'muted' }, '–');
  var m = runMeta(id);
  return h('a', { href: '#run/' + encodeURIComponent(id), class: 'mono' }, m ? label(m.meta) + ' · ' + id : id);
}

// ── line diff (LCS on lines) ──
function lineDiff(a, b) {
  var A = a ? String(a).split('\n') : [], B = b ? String(b).split('\n') : [];
  var n = A.length, m = B.length;
  if (n * m > 4000000) {
    return A.map(function (l) { return { t: 'del', l: l }; }).concat(B.map(function (l) { return { t: 'add', l: l }; }));
  }
  var w = m + 1, L = new Uint32Array((n + 1) * w);
  for (var i = n - 1; i >= 0; i--)
    for (var j = m - 1; j >= 0; j--)
      L[i * w + j] = A[i] === B[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
  var out = [], x = 0, y = 0;
  while (x < n && y < m) {
    if (A[x] === B[y]) { out.push({ t: 'same', l: A[x] }); x++; y++; }
    else if (L[(x + 1) * w + y] >= L[x * w + y + 1]) { out.push({ t: 'del', l: A[x] }); x++; }
    else { out.push({ t: 'add', l: B[y] }); y++; }
  }
  while (x < n) out.push({ t: 'del', l: A[x++] });
  while (y < m) out.push({ t: 'add', l: B[y++] });
  return out;
}
function diffView(a, b, cls, context) {
  var ops = lineDiff(a, b), ctx = context === undefined ? 3 : context;
  var keep = ops.map(function () { return false; });
  ops.forEach(function (o, i) {
    if (o.t !== 'same') for (var k = Math.max(0, i - ctx); k <= Math.min(ops.length - 1, i + ctx); k++) keep[k] = true;
  });
  var box = h('div', { class: 'diff ' + (cls || '') }), skipped = 0;
  function flush() { if (skipped) { box.append(h('div', { class: 'gap' }, '… ' + skipped + ' unchanged line' + (skipped === 1 ? '' : 's'))); skipped = 0; } }
  ops.forEach(function (o, i) {
    if (!keep[i]) { skipped++; return; }
    flush();
    box.append(h('div', { class: o.t }, o.l || ' '));
  });
  flush();
  if (!ops.some(function (o) { return o.t !== 'same'; })) box.append(h('div', { class: 'gap' }, 'identical'));
  return box;
}

// ── header ──
var TABS = [['board', 'Leaderboard'], ['progress', 'Progress'], ['iterations', 'Iterations'], ['run', 'Run'], ['compare', 'Compare'], ['prompts', 'Prompts']];
function drawHeader(active) {
  var nav = document.getElementById('tabs');
  nav.replaceChildren.apply(nav, TABS.map(function (t) {
    return h('a', { href: '#' + t[0], class: active === t[0] ? 'on' : '' }, t[1]);
  }));
  var c = document.getElementById('champ');
  c.replaceChildren();
  var ch = S.champion, cm = ch ? runMeta(ch.run) : null;
  var lead = cm || S.runs[0];
  if (!lead) { c.append(h('div', { class: 'why' }, 'No runs yet. Start one with host-lab run, and it shows up here.')); return; }
  c.append(
    h('div', null, h('div', { class: 'lbl' }, ch ? 'Champion' : 'Latest run'), h('div', { class: 'big num' }, n1(lead.summary.overall))),
    h('div', null, h('div', { class: 'lbl' }, 'Host'), h('div', { class: 'val mono' }, label(lead.meta))),
    h('div', null, h('div', { class: 'lbl' }, 'First sound p50'), h('div', { class: 'val num' }, secs(lead.summary.firstSoundP50))),
    h('div', null, h('div', { class: 'lbl' }, 'Runs · rounds'), h('div', { class: 'val num' }, S.runs.length + ' · ' + S.iterations.length)),
    ch && ch.why ? h('div', { class: 'why' }, ch.why) : null
  );
}

// ── 1. leaderboard ──
var filt = { split: '', provider: '' };
function viewBoard() {
  var splits = Array.from(new Set(S.runs.map(function (r) { return r.meta.split; })));
  var provs = Array.from(new Set(S.runs.map(function (r) { return r.meta.provider; })));
  function sel(key, opts, all) {
    return h('select', { onchange: function (e) { filt[key] = e.target.value; route(); } },
      h('option', { value: '' }, all), opts.map(function (o) { return h('option', { value: o, selected: filt[key] === o }, o); }));
  }
  var rows = S.runs.filter(function (r) {
    return (!filt.split || r.meta.split === filt.split) && (!filt.provider || r.meta.provider === filt.provider);
  });
  var dims = S.dimensions;
  var head = h('div', { class: 'row head' },
    ['host', 'split', 'meetings', 'overall'].map(function (x) { return h('div', { class: 'cell' }, x); }),
    h('div', { class: 'cell' }, h('div', { class: 'striphead' }, dims.map(function (d) { return h('span', { title: d }, d[0]); }))),
    ['beats', 'severe', 'never', 'first sound', 'plan usage (est.)'].map(function (x) { return h('div', { class: 'cell' }, x); }));
  var board = h('div', { class: 'board' }, head, rows.map(function (r) {
    var s = r.summary, m = r.meta, ok = s.meetings - s.failed;
    return h('div', { class: 'row click' + (isChamp(m.id) ? ' champion' : ''), onclick: function () { location.hash = 'run/' + encodeURIComponent(m.id); } },
      h('div', { class: 'cell' },
        h('div', { class: 'label', title: m.host }, (isChamp(m.id) ? '★ ' : '') + label(m)),
        h('div', { class: 'sub', title: m.note || '' }, when(m.at) + ' · ' + m.id + (m.note ? ' · ' + m.note : ''))),
      h('div', { class: 'cell' }, chip(m.split, m.split === 'holdout' ? 'amber' : '')),
      h('div', { class: 'cell num' + (s.failed ? ' bad' : '') }, ok + '/' + s.meetings),
      h('div', { class: 'cell' }, h('div', { class: 'overall num ' + tone(s.overall) }, n1(s.overall))),
      h('div', { class: 'cell' }, h('div', { class: 'strip' }, dims.map(function (d) {
        var v = s.scores ? s.scores[d] : 0;
        return h('i', { class: tone(v), style: 'height:' + Math.max(6, (v / 10) * 100) + '%', title: d + ' ' + n1(v) });
      }))),
      h('div', { class: 'cell num' }, s.beatsPassed + '/' + s.beatsTotal),
      h('div', { class: 'cell num' + (s.severe ? ' bad' : '') }, s.severe),
      h('div', { class: 'cell num' + (s.broke ? ' bad' : '') }, s.broke),
      h('div', { class: 'cell num' }, h('div', null, pill(s.firstSoundP50) || '–'), h('div', { class: 'sub' }, 'p95 ' + secs(s.firstSoundP95))),
      h('div', { class: 'cell num' }, usageText(s.usage)));
  }));
  return [
    h('div', { class: 'card' },
      h('div', { class: 'bar' }, h('h2', { class: 'grow' }, 'Leaderboard'), sel('split', splits, 'every split'), sel('provider', provs, 'every provider')),
      rows.length ? board : empty('Nothing here yet.', S.runs.length ? 'No run matches these filters.' : 'Runs land here as host-lab run finishes them.'),
      h('div', { class: 'small muted', style: 'margin-top:12px' },
        'Overall and dimensions are the judge\'s 1–10. First sound is end of speech to the first sound, p50 (p95 below). Plan usage is the run\'s estimate, not money billed.'))
  ];
}

// ── 2. progress ──
function lineChart(points, opts) {
  // points: [{x label, a, b, accepted}] ; a = incumbent, b = candidate
  var W = 900, H = opts.h, P = { l: 44, r: 16, t: 14, b: 30 };
  var vals = [];
  points.forEach(function (p) { if (p.a != null) vals.push(p.a); if (p.b != null) vals.push(p.b); });
  if (opts.guide != null) vals.push(opts.guide);
  var lo = opts.min != null ? opts.min : Math.min.apply(null, vals), hi = opts.max != null ? opts.max : Math.max.apply(null, vals);
  if (!isFinite(lo) || !isFinite(hi)) { lo = 0; hi = 1; }
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  var pad = (hi - lo) * 0.12; lo = Math.max(opts.floor != null ? opts.floor : -Infinity, lo - pad); hi = hi + pad;
  var X = function (i) { return P.l + (points.length === 1 ? (W - P.l - P.r) / 2 : (i * (W - P.l - P.r)) / (points.length - 1)); };
  var Y = function (v) { return P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b); };
  var g = sv('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'chart', role: 'img', 'aria-label': opts.title });
  for (var k = 0; k <= 4; k++) {
    var v = lo + ((hi - lo) * k) / 4, y = Y(v);
    g.append(sv('line', { x1: P.l, x2: W - P.r, y1: y, y2: y, stroke: '#e3e7e1' }));
    g.append(sv('text', { x: P.l - 8, y: y + 4, 'text-anchor': 'end' }, opts.fmt(v)));
  }
  if (opts.guide != null) {
    var gy = Y(opts.guide);
    g.append(sv('line', { x1: P.l, x2: W - P.r, y1: gy, y2: gy, stroke: '#e0a422', 'stroke-dasharray': '4 4' }));
    g.append(sv('text', { x: W - P.r, y: gy - 6, 'text-anchor': 'end', fill: '#7a4f07' }, opts.guideLabel));
  }
  function path(key, attrs) {
    var d = '', on = false;
    points.forEach(function (p, i) {
      if (p[key] == null) { on = false; return; }
      d += (on ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(p[key]).toFixed(1) + ' '; on = true;
    });
    if (d) g.append(sv('path', Object.assign({ d: d, fill: 'none', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, attrs)));
  }
  path('a', { stroke: '#8d9a94', 'stroke-width': 2, 'stroke-dasharray': '5 5' });
  path('b', { stroke: '#2f6f62', 'stroke-width': 2.5 });
  points.forEach(function (p, i) {
    if (p.a != null) g.append(sv('circle', { cx: X(i), cy: Y(p.a), r: 3.5, fill: '#fff', stroke: '#8d9a94', 'stroke-width': 2 }));
    if (p.b != null) {
      var c = sv('circle', { cx: X(i), cy: Y(p.b), r: p.accepted ? 6.5 : 4.5, fill: p.accepted ? '#e0a422' : '#fff', stroke: p.accepted ? '#7a4f07' : '#2f6f62', 'stroke-width': 2 });
      c.append(sv('title', {}, p.title + ': ' + opts.fmt(p.b) + (p.accepted ? ' (accepted)' : '')));
      g.append(c);
    }
    g.append(sv('text', { x: X(i), y: H - 8, 'text-anchor': 'middle' }, p.x));
  });
  return g;
}
function viewProgress() {
  if (!S.iterations.length) return [h('div', { class: 'card' }, h('h2', null, 'Progress'), empty('No improve rounds yet.', 'host-lab improve writes one point per round.'))];
  var ov = function (id) { var r = id && runMeta(id); return r ? r.summary.overall : null; };
  var fs = function (id) { var r = id && runMeta(id); return r && r.summary.firstSoundP50 != null ? r.summary.firstSoundP50 / 1000 : null; };
  var pts = S.iterations.map(function (it, i) {
    return { x: 'R' + (i + 1), title: it.id, accepted: it.verdict === 'accepted', a: ov(it.incumbentRun), b: ov(it.candidateRun) };
  });
  var fpts = S.iterations.map(function (it, i) {
    return { x: 'R' + (i + 1), title: it.id, accepted: it.verdict === 'accepted', a: fs(it.incumbentRun), b: fs(it.candidateRun) };
  });
  var acc = S.iterations.filter(function (it) { return it.verdict === 'accepted'; }).length;
  var legend = h('div', { class: 'legend' },
    h('span', null, h('i', { style: 'background:#2f6f62' }), 'candidate'),
    h('span', null, h('i', { style: 'background:#8d9a94' }), 'incumbent'),
    h('span', null, h('i', { style: 'background:#e0a422;height:10px;width:10px;border-radius:50%' }), 'accepted'));
  return [
    h('div', { class: 'card' },
      h('h2', null, 'Overall, round by round'),
      h('div', { class: 'small muted' }, S.iterations.length + ' rounds, ' + acc + ' accepted. The judge\'s overall on the train split.'),
      legend,
      lineChart(pts, { h: 280, title: 'overall by round', fmt: function (v) { return v.toFixed(1); }, floor: 0 })),
    h('div', { class: 'card' },
      h('h3', null, 'First sound p50'),
      h('div', { class: 'small muted' }, 'End of speech to the first sound, seconds. Lower is better; the line is the 2.5 s goal.'),
      lineChart(fpts, { h: 170, title: 'first sound p50 by round', fmt: function (v) { return v.toFixed(1) + 's'; }, guide: 2.5, guideLabel: '2.5 s', floor: 0 }))
  ];
}

// ── 3. iterations ──
function verdictChip(v) { return chip(v, v === 'accepted' ? 'amber' : v === 'error' ? 'red' : ''); }
function viewIterations() {
  if (!S.iterations.length) return [h('div', { class: 'card' }, h('h2', null, 'Iterations'), empty('No improve rounds yet.'))];
  return S.iterations.slice().reverse().map(function (it, ri) {
    var n = S.iterations.length - ri, pw = it.pairwise;
    return h('div', { class: 'card' },
      h('div', { class: 'it-head' },
        h('h2', null, 'Round ' + n),
        verdictChip(it.verdict),
        h('span', { class: 'muted small' }, when(it.at) + ' · ' + it.id),
        h('span', { class: 'grow', style: 'flex:1' }),
        pw ? h('span', { class: 'wlt', title: 'pairwise wins-losses-ties for the candidate' }, pw.wins + '–' + pw.losses + '–' + pw.ties) : null),
      h('div', { class: 'small', style: 'display:flex;gap:16px;flex-wrap:wrap;margin-top:6px' },
        h('span', null, h('span', { class: 'meta' }, 'incumbent '), runLink(it.incumbentRun)),
        h('span', null, h('span', { class: 'meta' }, 'candidate '), runLink(it.candidateRun)),
        it.holdoutRun ? h('span', null, h('span', { class: 'meta' }, 'holdout '), runLink(it.holdoutRun)) : null,
        it.candidateRun && it.incumbentRun ? h('a', { href: '#compare/' + encodeURIComponent(it.incumbentRun) + '/' + encodeURIComponent(it.candidateRun) }, 'compare →') : null),
      h('div', { class: 'diagnosis' }, it.diagnosis),
      h('div', { class: 'meta' }, it.changes.length + ' proposed change' + (it.changes.length === 1 ? '' : 's')),
      it.changes.map(function (c) {
        return h('div', { class: 'change' },
          h('div', { class: 'why' }, chip(c.applied ? 'applied' : 'not applied', c.applied ? 'pine' : 'red'), h('span', { class: 'small' }, c.why)),
          diffView(c.old, c.new, '', 2));
      }),
      h('div', { class: 'reason' }, h('b', null, 'Verdict: '), it.reason));
  });
}

// ── 4. run detail ──
function norm(s) { return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim(); }
function classify(line, turn, spoken) {
  var l = norm(line), host = norm(turn.host);
  if (!l) return 'app';
  if (host && (host.indexOf(l) >= 0 || l.indexOf(host.slice(0, 40)) >= 0)) return 'host';
  for (var i = 0; i < spoken.length; i++) {
    var s = spoken[i];
    if (s && (s.indexOf(l.slice(0, 60)) >= 0 || l.indexOf(s.slice(0, 60)) >= 0)) return 'claude';
  }
  return 'app';
}
var WHO = { host: 'Host', claude: 'Claude, from the work', app: 'App' };
function transcript(m) {
  var sc = scen(m.scenario), spoken = (m.jobs || []).map(function (j) { return norm(j.spoken); }).filter(Boolean);
  return h('div', { class: 'chat' }, (m.turns || []).map(function (t) {
    var beat = t.beat !== undefined && sc && sc.beats[t.beat];
    var heard = (t.heard || []).map(function (l) { return { kind: classify(l, t, spoken), text: l }; });
    if (t.host && !heard.some(function (x) { return x.kind === 'host'; })) heard.unshift({ kind: 'host', text: t.host });
    return h('div', { class: 'turn' },
      h('div', { class: 'turn-meta' },
        h('span', null, 'Turn ' + t.n),
        t.beat !== undefined ? chip('beat ' + (t.beat + 1) + (beat ? ' · ' + beat.probe : ''), 'pine', beat ? beat.do : '') : null,
        t.action !== 'speak' ? chip(t.action, t.action === 'cut' ? 'amber' : '') : null,
        t.delegated ? chip('handed off', 'amber', 'a background question went to Claude') : null,
        h('span', { style: 'flex:1' }),
        t.firstWordsMs != null ? h('span', { title: 'turn reaching the host → first sentence to the voice' }, 'words ' + secs(t.firstWordsMs)) : null,
        pill(t.firstSoundMs)),
      t.person ? h('div', { class: 'msg person' }, h('span', { class: 'who' }, sc ? sc.persona : 'Person'), t.person) : null,
      t.thinking ? h('details', { class: 'thinking' }, h('summary', null, 'what they were thinking'), h('div', null, t.thinking)) : null,
      t.tools && t.tools.length ? h('div', { class: 'tools' }, t.tools.map(function (x) { return chip(x, 'tool'); })) : null,
      heard.map(function (x) { return h('div', { class: 'msg ' + x.kind }, h('span', { class: 'who' }, WHO[x.kind]), x.text); }));
  }));
}
function judgement(m) {
  var j = m.judgement;
  if (!j) return h('div', { class: 'judge' }, m.ok ? empty('Not judged.') : null);
  var sc = scen(m.scenario);
  return h('div', { class: 'judge' },
    h('div', { class: 'top' }, h('span', { class: 'overall num ' + tone(j.overall) }, n1(j.overall)), h('span', { class: 'muted small' }, 'would meet this host again')),
    h('div', { class: 'scores' }, S.dimensions.map(function (d) {
      var v = j.scores[d];
      return [h('span', { class: 'muted' }, d), h('div', { class: 'track' }, h('i', { class: tone(v), style: 'width:' + v * 10 + '%' })), h('span', { class: 'num' }, v)];
    })),
    h('div', null, h('div', { class: 'meta' }, 'Beats ' + j.beats.filter(function (b) { return b.pass; }).length + '/' + j.beats.length),
      j.beats.map(function (b) {
        return h('div', { class: 'beat', title: sc && sc.beats[b.beat] ? sc.beats[b.beat].do : '' },
          h('span', { class: b.pass ? 'ok' : 'no' }, b.pass ? '✓' : '✗'),
          h('span', null, h('b', null, b.probe), ' ', h('span', { class: 'muted' }, b.why)));
      })),
    j.broke.length ? h('div', null, h('div', { class: 'meta' }, '"Never" broken'), j.broke.map(function (b) { return h('div', { class: 'broke' }, b); })) : null,
    j.failures.length ? h('div', null, h('div', { class: 'meta' }, 'Failures'), j.failures.map(function (f) {
      return h('div', { class: 'fail s' + f.severity },
        h('div', { style: 'display:flex;gap:6px;align-items:baseline;flex-wrap:wrap' },
          chip('sev ' + f.severity, f.severity === 3 ? 'red' : f.severity === 2 ? 'amber' : ''), chip(f.fix, 'tool'),
          h('span', { class: 'muted' }, 'turn ' + f.turn)),
        h('div', { style: 'margin-top:4px' }, f.what),
        f.quote ? h('q', null, f.quote) : null);
    })) : null,
    j.best ? h('div', null, h('div', { class: 'meta' }, 'Best moment'), h('div', { class: 'best' }, j.best)) : null,
    h('div', null, h('div', { class: 'meta' }, 'Summary'), h('div', { class: 'summary' }, j.summary)),
    m.jobs && m.jobs.length ? h('div', null, h('div', { class: 'meta' }, 'Background questions'), m.jobs.map(function (q) {
      return h('div', { class: 'small', style: 'padding:3px 0' }, q.question, ' ', q.state ? chip(q.state, q.state === 'done' ? 'pine' : '') : null,
        q.askedToAnswerMs != null ? h('span', { class: 'muted' }, ' answered in ' + secs(q.askedToAnswerMs)) : null);
    })) : null);
}
function meetingCard(m) {
  var sc = scen(m.scenario);
  return h('div', { class: 'card', id: 'm-' + m.scenario + '-' + m.rep },
    h('div', { class: 'm-head' },
      h('h2', null, sc ? sc.title : m.scenario),
      sc ? chip(sc.split, sc.split === 'holdout' ? 'amber' : '') : null,
      m.rep ? chip('rep ' + (m.rep + 1)) : null,
      m.ok ? null : chip('failed', 'red'),
      h('span', { class: 'muted small' }, 'wall ' + secs(m.wallMs) + ' · plan usage (est.) ' + usageText(m.usage))),
    sc ? h('div', { class: 'persona' }, h('b', null, sc.persona), ' · ' + sc.who) : null,
    m.error ? h('div', { class: 'error' }, m.error) : null,
    h('div', { class: 'meeting' }, h('div', null, transcript(m)), judgement(m)));
}
function viewRun(id) {
  if (!id) {
    if (!S.runs.length) return [h('div', { class: 'card' }, empty('No runs yet.'))];
    id = (S.champion && S.champion.run) || S.runs[0].meta.id;
  }
  var box = h('div', null, h('div', { class: 'card' }, empty('Loading the run…')));
  loadRun(id).then(function (run) {
    var m = run.meta, s = run.summary;
    var pick = h('select', { onchange: function (e) { location.hash = 'run/' + encodeURIComponent(e.target.value); } },
      S.runs.map(function (r) { return h('option', { value: r.meta.id, selected: r.meta.id === id }, label(r.meta) + ' · ' + r.meta.id); }));
    var head = h('div', { class: 'card' },
      h('div', { class: 'bar' }, h('h2', { class: 'grow mono' }, (isChamp(id) ? '★ ' : '') + label(m)), pick),
      h('div', { class: 'small muted' }, [when(m.at), m.id, 'split ' + m.split, 'worker ' + m.worker, 'person ' + m.personModel, 'judge ' + m.judgeModel + '@' + String(m.judgeHash).slice(0, 8), m.model ? 'model ' + m.model : null, m.iteration ? 'round ' + m.iteration : null].filter(Boolean).join(' · ')),
      m.note ? h('div', { class: 'speech', style: 'margin-top:6px' }, m.note) : null,
      h('div', { class: 'stats' },
        [['overall', h('span', { class: tone(s.overall) }, n1(s.overall))], ['meetings', (s.meetings - s.failed) + '/' + s.meetings], ['beats', s.beatsPassed + '/' + s.beatsTotal],
          ['severe', s.severe], ['never broken', s.broke], ['first sound p50', secs(s.firstSoundP50)], ['p95', secs(s.firstSoundP95)],
          ['handed off', s.delegated], ['plan usage (est.)', usageText(s.usage)]].map(function (x) {
          return h('div', { class: 'stat' }, h('div', { class: 'meta' }, x[0]), h('div', { class: 'v' }, x[1]));
        })));
    box.replaceChildren(head);
    run.meetings.slice().sort(function (a, b) { return a.scenario.localeCompare(b.scenario) || a.rep - b.rep; })
      .forEach(function (mt) { box.append(meetingCard(mt)); });
  }).catch(function (e) { box.replaceChildren(h('div', { class: 'card' }, empty('Couldn\'t load that run.', e.message))); });
  return [box];
}

// ── 5. compare ──
function viewCompare(a, b) {
  if (S.runs.length < 2) return [h('div', { class: 'card' }, h('h2', null, 'Compare'), empty('Compare needs two runs.'))];
  a = a || S.runs[1].meta.id; b = b || S.runs[0].meta.id;
  function pick(cur, other, side) {
    return h('select', { onchange: function (e) { location.hash = side === 'a' ? 'compare/' + encodeURIComponent(e.target.value) + '/' + encodeURIComponent(other) : 'compare/' + encodeURIComponent(other) + '/' + encodeURIComponent(e.target.value); } },
      S.runs.map(function (r) { return h('option', { value: r.meta.id, selected: r.meta.id === cur }, label(r.meta) + ' · ' + r.meta.id); }));
  }
  var head = h('div', { class: 'card' }, h('div', { class: 'bar' }, h('h2', { class: 'grow' }, 'Compare'),
    h('span', { class: 'meta' }, 'A'), pick(a, b, 'a'), h('span', { class: 'meta' }, 'B'), pick(b, a, 'b')));
  var box = h('div', null, head, h('div', { class: 'card' }, empty('Loading both runs…')));
  Promise.all([loadRun(a), loadRun(b)]).then(function (rs) {
    var A = rs[0], B = rs[1];
    var ids = Array.from(new Set(A.meetings.concat(B.meetings).map(function (m) { return m.scenario; }))).sort();
    var tally = { a: 0, b: 0, tie: 0 };
    var cards = ids.map(function (sid) {
      var ma = A.meetings.find(function (m) { return m.scenario === sid; }), mb = B.meetings.find(function (m) { return m.scenario === sid && (!ma || m.rep === ma.rep); });
      var v = S.pairs.find(function (p) { return p.scenario === sid && (p.rep === undefined || !ma || p.rep === ma.rep) && ((p.a === a && p.b === b) || (p.a === b && p.b === a)); });
      var win = null;
      if (v) { win = v.winner === 'tie' ? 'tie' : (v.a === a) === (v.winner === 'a') ? 'a' : 'b'; tally[win]++; }
      var sc = scen(sid);
      function side(m, key, run) {
        var j = m && m.judgement;
        return h('div', { class: 'side' + (win === key ? ' won' : '') },
          h('h3', null, key.toUpperCase() + ' · ', h('span', { class: 'mono small' }, label(run.meta)), j ? h('span', { class: 'overall num ' + tone(j.overall), style: 'font-size:22px' }, n1(j.overall)) : null),
          !m ? empty('Not in this run.') : m.error ? h('div', { class: 'error' }, m.error) : transcript(m),
          j ? h('div', { class: 'summary small', style: 'margin-top:10px' }, j.summary) : null);
      }
      return h('div', { class: 'card' },
        h('div', { class: 'm-head' }, h('h2', null, sc ? sc.title : sid), sc ? chip(sc.split, sc.split === 'holdout' ? 'amber' : '') : null),
        v ? h('div', { class: 'verdict' }, h('b', null, win === 'tie' ? 'Tie' : win.toUpperCase() + ' wins by ' + v.margin), h('span', { class: 'speech' }, v.why))
          : h('div', { class: 'small muted', style: 'margin:6px 0 12px' }, 'No pairwise verdict for this pair. host-lab pair ' + a + ' ' + b + ' makes one.'),
        h('div', { class: 'pair' }, side(ma, 'a', A), side(mb, 'b', B)));
    });
    var sum = tally.a + tally.b + tally.tie ? h('span', { class: 'wlt' }, 'A ' + tally.a + ' – B ' + tally.b + ' – tie ' + tally.tie) : null;
    if (sum) head.querySelector('.bar').append(sum);
    box.replaceChildren.apply(box, [head].concat(cards));
  }).catch(function (e) { box.replaceChildren(head, h('div', { class: 'card' }, empty('Couldn\'t load those runs.', e.message))); });
  return [box];
}

// ── 6. prompts ──
function viewPrompts(x, y) {
  var hashes = S.prompts.map(function (p) { return p.hash; });
  if (!hashes.length) return [h('div', { class: 'card' }, h('h2', null, 'Prompts'), empty('No prompts in the store yet.'))];
  var ch = S.champion;
  var champCard = h('div', { class: 'card' },
    h('div', { class: 'bar' }, h('h2', { class: 'grow' }, ch ? 'Champion prompt' : 'Prompts'), ch ? chip('★ ' + ch.promptHash, 'amber') : null),
    ch ? h('div', { class: 'small muted' }, 'since ' + when(ch.at) + ' · from ', runLink(ch.run)) : h('div', { class: 'small muted' }, 'No champion yet.'),
    ch && ch.why ? h('div', { class: 'speech', style: 'margin-top:6px' }, ch.why) : null);
  if (ch) {
    var pre = h('pre', { class: 'prompt' }, 'Loading…');
    champCard.append(pre);
    loadPrompt(ch.promptHash).then(function (t) { pre.textContent = t; }).catch(function (e) { pre.textContent = e.message; });
  }
  x = x || (ch && hashes.length > 1 ? hashes.find(function (h2) { return h2 !== ch.promptHash; }) : hashes[1]) || hashes[0];
  y = y || (ch ? ch.promptHash : hashes[0]);
  function pick(cur, other, first) {
    return h('select', { onchange: function (e) { location.hash = first ? 'prompts/' + e.target.value + '/' + other : 'prompts/' + other + '/' + e.target.value; } },
      S.prompts.map(function (p) { return h('option', { value: p.hash, selected: p.hash === cur }, p.hash + (ch && ch.promptHash === p.hash ? ' ★' : '') + ' · ' + p.runs + ' run' + (p.runs === 1 ? '' : 's')); }));
  }
  var diffBox = h('div', null, empty('Loading…'));
  Promise.all([loadPrompt(x), loadPrompt(y)]).then(function (t) { diffBox.replaceChildren(diffView(t[0], t[1], 'big', 3)); })
    .catch(function (e) { diffBox.replaceChildren(empty('Couldn\'t load a prompt.', e.message)); });
  var diffCard = h('div', { class: 'card' }, h('div', { class: 'bar' }, h('h2', { class: 'grow' }, 'Diff'), pick(x, y, true), h('span', { class: 'muted' }, '→'), pick(y, x, false)), diffBox);
  return [champCard, diffCard];
}

// ── router ──
function route() {
  var parts = location.hash.replace(/^#/, '').split('/').map(decodeURIComponent);
  var tab = parts[0] || 'board';
  var main = document.getElementById('main');
  drawHeader(tab);
  var v;
  if (tab === 'progress') v = viewProgress();
  else if (tab === 'iterations') v = viewIterations();
  else if (tab === 'run') v = viewRun(parts[1]);
  else if (tab === 'compare') v = viewCompare(parts[1], parts[2]);
  else if (tab === 'prompts') v = viewPrompts(parts[1], parts[2]);
  else v = viewBoard();
  main.replaceChildren.apply(main, v);
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
get('/api/state').then(function (s) {
  S = s;
  document.getElementById('where').textContent = s.lab;
  route();
}).catch(function (e) {
  document.getElementById('main').replaceChildren(h('div', { class: 'card' }, empty('The lab didn\'t load.', e.message)));
});
`;

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Host lab · In the Loop</title>
<style>${CSS}</style>
</head>
<body>
<header class="field">
  <div class="bigo" style="color:#67b8a4">${OPEN_O(420)}</div>
  <div class="inner">
    <div class="brand">
      <span style="color:#67b8a4">${OPEN_O(40)}</span>
      <div>
        <h1>Host lab</h1>
        <div class="tag">Which host would you happily meet again?</div>
      </div>
      <div class="where" id="where"></div>
    </div>
    <div class="champ" id="champ"></div>
    <nav class="tabs" id="tabs"></nav>
  </div>
</header>
<main id="main"></main>
<script>${SCRIPT}</script>
</body>
</html>`;

server.listen(port, '127.0.0.1', () => {
  console.log(`host lab viewer: http://127.0.0.1:${port}  (store: ${labDir()})`);
});
