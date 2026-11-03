import { LOOP_STEPS } from '../../core/meeting/explainer.js';

/**
 * The approved loop graphic (#35, owner 2026-10-30: "good enough to ship"), ported from the
 * explainer artifact's `loopSVG`: one round, clockwise from the top. Show, React and Decide sit on
 * the meeting arc (right half, a teal gradient); Build sits on the between arc (left half, light
 * teal); the amber dot, the app icon's mark, orbits in a break in the ring (ADR-060): a mask that
 * turns with the dot clears the ring round it, so it never sits on top of the stroke.
 *
 * It returns markup rather than a component so the same drawing can go wherever it's needed (the
 * stage, the welcome screen, the website). Colours that change with light and dark come from CSS
 * classes (`lp-*`, styled by whoever embeds it), so nothing here depends on the theme. The orbit
 * is a CSS animation the embedder turns off for reduced motion; its group carries an invisible
 * circle the size of the loop, so `transform-box: fill-box` turns it about the centre in every engine.
 */
export function loopSvg(id: string): string {
  const W = 820;
  const H = 680;
  const cx = 410;
  const cy = 340;
  const r = 200;
  const nr = 38;
  const f = (n: number) => n.toFixed(1);
  const pt = (deg: number): [number, number] => [
    cx + r * Math.cos((deg * Math.PI) / 180),
    cy + r * Math.sin((deg * Math.PI) / 180),
  ];
  const arc = (a: number, b: number) => {
    const [x1, y1] = pt(a);
    const [x2, y2] = pt(b);
    return `M${f(x1)} ${f(y1)} A${r} ${r} 0 0 1 ${f(x2)} ${f(y2)}`;
  };
  const icons: Record<string, string> = {
    show: '<rect x="-13" y="-11" width="26" height="17" rx="2.5"/><path d="M-5 11h10M0 6v5"/>',
    react:
      '<path d="M-12 -8a4 4 0 0 1 4-4h16a4 4 0 0 1 4 4v9a4 4 0 0 1-4 4h-8l-7 6v-6h-1a4 4 0 0 1-4-4z"/>',
    decide: '<path d="M-10 0l6.5 6.5L11 -7"/>',
    build: '<path d="M-11 11l11-11"/><path d="M3 -10l7 7-5 5-7-7z"/>',
  };
  const node = (deg: number, key: string, between: boolean) => {
    const [x, y] = pt(deg);
    return `<g transform="translate(${f(x)} ${f(y)})"><circle class="lp-node" r="${nr}"/><g class="lp-icon${between ? ' lp-build' : ''}">${icons[key]}</g></g>`;
  };
  const label = (x: number, y: number, anchor: string, title: string, desc: string) =>
    `<text x="${x}" y="${y}" text-anchor="${anchor}" class="lp-title" font-size="30">${title}</text><text x="${x}" y="${y + 28}" text-anchor="${anchor}" class="lp-desc" font-size="19">${desc}</text>`;
  // Where each step sits, and where its label goes.
  const at = {
    show: { deg: -90, x: cx, y: cy - r - nr - 44, anchor: 'middle' },
    react: { deg: 0, x: cx + r + nr + 18, y: cy - 4, anchor: 'start' },
    decide: { deg: 90, x: cx, y: cy + r + nr + 40, anchor: 'middle' },
    build: { deg: 180, x: cx - r - nr - 18, y: cy - 4, anchor: 'end' },
  } as const;
  const gid = `lp-grad-${id}`;
  const mid = `lp-gap-${id}`;
  // The dot and its clear space: the Open O's proportions, at this ring's 30 px stroke.
  const dotR = 14;
  const clearR = dotR + 13;
  const [dx, dy] = pt(-90 + 22);
  const steps = LOOP_STEPS.map((s) => {
    const p = at[s.id];
    return {
      node: node(p.deg, s.id, s.when === 'between'),
      label: label(p.x, p.y, p.anchor, s.title, s.detail),
    };
  });
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="${id}-t" class="loop-graphic">
  <title id="${id}-t">One round of In the Loop: Claude shows what changed, you react, you decide together, then Claude builds before the next meeting.</title>
  <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4f9e8b"/><stop offset="1" stop-color="#2f6f62"/></linearGradient>
  <mask id="${mid}" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#fff"/><g transform="translate(${cx} ${cy})"><g class="lp-orbit"><circle r="${r}" fill="none" stroke="none"/><circle cx="${f(dx - cx)}" cy="${f(dy - cy)}" r="${clearR}" fill="#000"/></g></g></mask></defs>
  <g mask="url(#${mid})">
  <circle class="lp-ring" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke-width="30"/>
  <path d="${arc(-90, 90)}" fill="none" stroke="url(#${gid})" stroke-width="30" stroke-linecap="round"/>
  <path class="lp-between" d="${arc(90, 270)}" fill="none" stroke="#8fd6c3" stroke-width="30" stroke-linecap="round"/>
  </g>
  <g transform="translate(${cx} ${cy})"><g class="lp-orbit"><circle r="${r}" fill="none" stroke="none"/><circle class="lp-dot" cx="${f(dx - cx)}" cy="${f(dy - cy)}" r="${dotR}" fill="#e0a422"/></g></g>
  ${steps.map((s) => s.node).join('')}
  ${steps.map((s) => s.label).join('')}
  <text x="${cx}" y="${cy - 58}" text-anchor="middle" class="lp-centre" font-size="18">One round</text>
  <g font-size="20">
    <circle cx="${cx - 100}" cy="${cy - 14}" r="8" fill="url(#${gid})"/><text x="${cx - 82}" y="${cy - 7}" class="lp-legend">In the meeting</text>
    <text x="${cx - 82}" y="${cy + 16}" class="lp-desc" font-size="16.5">You and Claude, ~20 min</text>
    <circle cx="${cx - 100}" cy="${cy + 48}" r="8" fill="#8fd6c3"/><text x="${cx - 82}" y="${cy + 55}" class="lp-legend">Between meetings</text>
    <text x="${cx - 82}" y="${cy + 78}" class="lp-desc" font-size="16.5">Claude, hours or days</text>
  </g>
</svg>`;
}
