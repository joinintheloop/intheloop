/**
 * Draws real loop pictures (ADR-080) for a set of sample loops, with the app's own mechanism:
 * a throwaway home, real projects, the VisualKeeper, Claude (your plan, the `visual` model) and
 * the rasteriser. Then, with --fixtures, puts them where the screenshots read them: the iPhone's
 * demo Mac (`ios/Fixtures/demo/`: each loop's `visual`, `visuals.json` for the picture sheet,
 * and the `visual` capability) and the window's ui-shots (`scripts/loop-visuals.json`).
 *
 *   npx tsx scripts/loop-visuals.ts [--out <dir>] [--fixtures] [--only crumb,cook] [--model <id>]
 *
 * A little plan usage: one short turn per loop. The throwaway home is removed at the end.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { closeBrowser } from '../src/core/builder/screenshot.js';
import { loadConfig } from '../src/core/config.js';
import { claudeModel } from '../src/core/moodboard/model.js';
import { createProject, openProject } from '../src/core/project/scaffold.js';
import { VisualKeeper } from '../src/core/visual/keeper.js';
import { rasterize } from '../src/core/visual/raster.js';
import { phoneVisual, phoneVisualView } from '../src/phone/snapshots.js';

interface Sample {
  name: string;
  title: string;
  goal: string;
  description?: string;
  parent?: string;
  look?: string;
}

/** The iPhone demo's loops, the window's ui-shots loops, and a few from the brief. */
const SAMPLES: Sample[] = [
  {
    name: 'crumb',
    title: 'Crumb and Co',
    goal: 'A one-page site for a sourdough bakery on Alberta Street, with preorders.',
    description: 'A website for my bakery',
    look: 'Warm and handmade: kraft paper, flour, a dark crust brown and a little orange.',
  },
  {
    name: 'party',
    title: "Mia's 40th garden party",
    goal: 'Invitations, a menu and a run sheet for Saturday the 7th.',
    description: 'A birthday party in the garden for my wife Mia',
  },
  {
    name: 'party-invites',
    title: 'Invitations',
    goal: 'Printed and texted invitations for the garden party, with an RSVP page.',
    parent: 'party',
  },
  {
    name: 'running',
    title: 'Morning run plan',
    goal: 'A 10k plan that fits around school drop-offs.',
  },
  {
    name: 'investors',
    title: 'Investor update',
    goal: "The Q4 update for the bakery's two investors.",
  },
  {
    name: 'cook',
    title: 'Learn to cook',
    goal: 'Ten weeknight dinners I can make without a recipe by spring.',
    description: 'I want to learn to cook properly',
  },
  {
    name: 'wedding',
    title: 'Wedding planner',
    goal: 'Everything guests need in one place.',
  },
  {
    name: 'crumb-launch',
    title: 'Opening weekend',
    goal: 'A launch party for the new shop.',
    parent: 'crumb',
  },
];

const arg = (k: string) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const out = resolve(arg('--out') ?? 'scratch/loop-visuals');
const only = arg('--only')?.split(',');
const writeFixtures = process.argv.includes('--fixtures');
const modelId = arg('--model');

const home = mkdtempSync(join(tmpdir(), 'inloop-visuals-'));
process.env.INLOOP_HOME = home;
mkdirSync(out, { recursive: true });

try {
  const config = loadConfig();
  const model = modelId ?? config.models.visual;
  console.log(`Drawing with ${model} (${config.auth.mode})`);
  const keeper = new VisualKeeper({
    model: () => claudeModel(config, home, { role: 'visual', model }),
    raster: rasterize,
    open: (n) => openProject(n, home),
    onChange: () => undefined,
    log: (l) => console.log(l),
  });
  const samples = SAMPLES.filter((s) => !only || only.includes(s.name));
  // Parents first, so a part can be made under its loop.
  for (const s of [...samples].sort((a, b) => Number(!!a.parent) - Number(!!b.parent))) {
    if (s.parent && !existsSync(join(home, s.parent)))
      await createProject(s.parent, home, { title: s.parent });
    const store = await createProject(s.name, home, {
      title: s.title,
      ...(s.description && { description: s.description }),
      ...(s.parent && { parent: s.parent }),
    });
    store.updatePlan([{ op: 'set_goal', text: s.goal }], 'sample');
    if (s.look) store.saveCharter({ look: s.look }, { by: 'person' });
  }
  const started = Date.now();
  for (const s of samples) keeper.kick(s.name);
  await keeper.idle();
  console.log(`Drew ${samples.length} in ${Math.round((Date.now() - started) / 1000)} s`);

  const views: Record<string, ReturnType<VisualKeeper['view']>> = {};
  for (const s of samples) {
    const v = keeper.view(s.name);
    views[s.name] = v;
    const dir = join(home, s.name, '.inloop', 'visual');
    for (const f of [
      'current.svg',
      'current.jpg',
      'variant-a.svg',
      'variant-b.svg',
      'variant-c.svg',
      'visual.json',
    ])
      if (existsSync(join(dir, f))) copyFileSync(join(dir, f), join(out, `${s.name}-${f}`));
    console.log(
      `${s.name}: ${v.current.kind}${v.problem ? ` (problem: ${v.problem})` : ''}; ideas: ${v.variants.map((x) => x.idea).join(' | ')}`,
    );
  }
  // A contact sheet: each loop's ideas side by side.
  const sheet = `<!doctype html><meta charset="utf-8"><style>body{font:14px system-ui;background:#f6f5f0;padding:24px}h2{font:600 16px system-ui;margin:18px 0 8px}div.row{display:flex;gap:16px}figure{margin:0;width:140px}img{width:128px;height:128px;border-radius:30px}figcaption{color:#4a5752;font-size:12px}</style>${samples
    .map(
      (s) =>
        `<h2>${s.title}</h2><div class="row">${views[s.name]!.variants.map((x) => `<figure><img src="${x.src}"><figcaption>${x.chosen ? '● ' : ''}${x.idea}</figcaption></figure>`).join('')}</div>`,
    )
    .join('')}`;
  writeFileSync(join(out, 'contact-sheet.html'), sheet);

  if (writeFixtures) {
    const demo = resolve('ios/Fixtures/demo');
    const phone: Record<string, unknown> = {};
    for (const [n, v] of Object.entries(views)) phone[n] = phoneVisualView(v);
    writeFileSync(join(demo, 'visuals.json'), `${JSON.stringify(phone, null, 2)}\n`);
    const homeFile = join(demo, 'home.json');
    const env = JSON.parse(readFileSync(homeFile, 'utf8'));
    const caps: string[] = env.body.data.mac.capabilities;
    if (!caps.includes('visual')) caps.push('visual');
    for (const l of env.body.data.loops)
      if (views[l.name]) l.visual = phoneVisual(views[l.name]!.current);
    writeFileSync(homeFile, `${JSON.stringify(env, null, 2)}\n`);
    for (const n of Object.keys(views)) {
      const f = join(demo, `loop-${n}.json`);
      if (!existsSync(f)) continue;
      const e = JSON.parse(readFileSync(f, 'utf8'));
      e.body.data.loop.visual = phoneVisual(views[n]!.current);
      writeFileSync(f, `${JSON.stringify(e, null, 2)}\n`);
    }
    // The window's ui-shots: each loop's picture and sheet, with the SVGs.
    writeFileSync(resolve('scripts/loop-visuals.json'), `${JSON.stringify(views, null, 2)}\n`);
    console.log('Wrote the iPhone demo fixtures and scripts/loop-visuals.json');
  }
  console.log(`Pictures and contact-sheet.html in ${out}`);
} finally {
  await closeBrowser();
  rmSync(home, { recursive: true, force: true });
}
