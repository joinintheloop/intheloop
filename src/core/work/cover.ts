import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { allTasks, parsePlan } from '../project/plan.js';
import { patternSvg } from '../visual/shared.js';

/**
 * What a loop's site shows before Claude has made anything: its cover, in place of the
 * template's placeholder page (`isPlaceholder`). The site server serves it wherever the
 * placeholder would have been, so the meeting stage, the phone's stage picture and a browser all
 * show the loop (its picture, name and goal, and what's coming) on the brand's field, the same
 * words as the Work view's empty state, and never a blank "Nothing here yet" page. Generated
 * when asked for, from the project's own files; nothing is written.
 */
export function coverPage(projectDir: string): string {
  const name = basename(projectDir);
  const plan = readText(join(projectDir, 'plan.md'));
  const parsed = plan ? parsePlan(plan) : undefined;
  const title = parsed?.title || name;
  // A new loop's plan says "_Not set yet._": what they wrote when they started says it better.
  const goal =
    parsed?.goal && !/^_.*_$/.test(parsed.goal.trim()) ? parsed.goal : describe(projectDir);
  const next = parsed
    ? allTasks(parsed)
        .filter((t) => t.status === 'todo' || t.status === 'doing')
        .slice(0, 3)
        .map((t) => t.text)
    : [];
  const picture = pictureOf(projectDir, name);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="inloop-placeholder" content="1" />
    <title>${esc(title)}</title>
    <style>${COVER_CSS}</style>
  </head>
  <body>
    <svg class="ring" viewBox="0 0 100 100" aria-hidden="true">
      <path d="M 82 30 A 38 38 0 1 1 64 15" fill="none" stroke="#f3f7f4" stroke-width="3" stroke-linecap="round" />
    </svg>
    <main>
      <div class="pic" aria-hidden="true">${picture}</div>
      <p class="eyebrow"><i></i>Nothing made yet</p>
      <h1>${esc(title)}</h1>
      ${goal ? `<p class="goal">${esc(clip(goal, 280))}</p>` : ''}
      <p class="lead">Claude makes things between meetings. What you settle on here is what it builds first, and it shows up right here.</p>
      ${
        next.length
          ? `<section class="next" aria-label="Coming up"><p class="label">Coming up</p><ul>${next
              .map((t) => `<li>${esc(clip(t, 120))}</li>`)
              .join('')}</ul></section>`
          : ''
      }
    </main>
  </body>
</html>
`;
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/** What they wrote when they started the loop (project.json), if anything. */
function describe(projectDir: string): string {
  try {
    const info = JSON.parse(readFileSync(join(projectDir, 'project.json'), 'utf8')) as {
      description?: unknown;
    };
    return typeof info.description === 'string' ? info.description.trim() : '';
  } catch {
    return '';
  }
}

/**
 * The loop's picture (ADR-080): the composed one the app keeps (already sanitised, on its field),
 * else the pattern every loop has from its name.
 */
function pictureOf(projectDir: string, name: string): string {
  const current = join(projectDir, '.inloop', 'visual', 'current.svg');
  if (existsSync(current)) {
    const svg = readText(current);
    if (svg?.trimStart().startsWith('<svg') && svg.length < 40_000) return svg;
  }
  return patternSvg(name);
}

const clip = (s: string, n: number) => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > n ? `${flat.slice(0, n - 1).trimEnd()}…` : flat;
};

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The template placeholder's field and type (templates/project/site/index.html). */
const COVER_CSS = `
:root { color-scheme: dark; --deep: #13302a; --field: #1d4a41; --lit: #2f6f62; --ink: #f3f7f4;
  --ink-2: rgb(243 247 244 / 0.82); --ink-3: rgb(243 247 244 / 0.62); --amber: #e8b03a; --sage: #a9d3c5; }
* { box-sizing: border-box; }
html, body { height: 100%; }
body { margin: 0; display: grid; place-items: center; min-height: 100vh; padding: 40px 28px;
  overflow: hidden; color: var(--ink);
  font-family: "Figtree", ui-rounded, system-ui, -apple-system, "SF Pro Display", sans-serif;
  background: radial-gradient(120% 90% at 85% 0%, var(--lit) 0%, transparent 60%),
    radial-gradient(90% 80% at 0% 100%, #0e231f 0%, transparent 65%),
    linear-gradient(160deg, var(--field) 0%, var(--deep) 100%); }
.ring { position: fixed; right: -18vmin; top: -22vmin; width: 80vmin; height: 80vmin;
  opacity: 0.16; pointer-events: none; }
main { position: relative; width: 100%; max-width: 32rem; text-align: left; }
.pic { width: 76px; height: 76px; border-radius: 20px; overflow: hidden; margin-bottom: 26px;
  box-shadow: 0 10px 30px rgb(0 0 0 / 0.28), 0 0 0 1px rgb(255 255 255 / 0.08); }
.pic svg { display: block; width: 100%; height: 100%; }
.eyebrow { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; font-size: 12px;
  font-weight: 600; letter-spacing: 0.14em; text-transform: uppercase; color: var(--sage); }
.eyebrow i { width: 7px; height: 7px; border-radius: 50%; background: var(--amber); }
h1 { margin: 0 0 12px; font-size: clamp(28px, 6vw, 42px); font-weight: 600; line-height: 1.1;
  letter-spacing: -0.02em; text-wrap: balance; }
.goal { margin: 0 0 18px; font-size: 18px; line-height: 1.5; color: var(--ink); text-wrap: pretty; }
.lead { margin: 0; font-size: 16px; line-height: 1.55; color: var(--ink-2); text-wrap: pretty; }
.next { margin-top: 26px; padding-top: 18px; border-top: 1px solid rgb(255 255 255 / 0.14); }
.label { margin: 0 0 8px; font-size: 12px; font-weight: 600; letter-spacing: 0.12em;
  text-transform: uppercase; color: var(--ink-3); }
.next ul { margin: 0; padding: 0; list-style: none; }
.next li { position: relative; padding: 5px 0 5px 20px; font-size: 16px; line-height: 1.45;
  color: var(--ink-2); }
.next li::before { content: ""; position: absolute; left: 2px; top: 13px; width: 8px; height: 8px;
  border-radius: 50%; border: 2px solid var(--sage); }
`;
