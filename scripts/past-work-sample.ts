/**
 * One real run of finding past work (ADR-064) on a made-up Mac: four synthetic folders with
 * Claude Code notes and sessions, read with the real caps and redaction, summarised by the cheap
 * model on your Claude account, then ideas from a synthetic About me. Prints the suggestions and
 * what each call cost. Nothing is read from your real home; the temp folder is removed after.
 *
 *   npx tsx scripts/past-work-sample.ts
 */
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'inloop-pastwork-sample-'));
const home = join(root, 'home');
const claudeDir = join(home, '.claude');
const inloopHome = join(home, 'InTheLoop');
// The run's own trace and config live in the made-up home, not yours.
process.env.INLOOP_HOME = inloopHome;

const { claudeModel } = await import('../src/core/moodboard/model.js');
const { loadConfig } = await import('../src/core/config.js');
const { PastWork } = await import('../src/core/pastwork/past-work.js');
const { slugOf } = await import('../src/core/pastwork/scan.js');

const DAY = 86_400_000;
const now = Date.now();
const line = (o: object) => JSON.stringify(o);

function folder(
  rel: string,
  files: Record<string, string>,
  sessions: { title?: string; first: string; last?: string; age: number }[],
  memory: Record<string, string> = {},
) {
  const dir = join(home, rel);
  mkdirSync(dir, { recursive: true });
  for (const [n, t] of Object.entries(files)) writeFileSync(join(dir, n), t);
  const proj = join(claudeDir, 'projects', slugOf(dir));
  mkdirSync(join(proj, 'memory'), { recursive: true });
  for (const [n, t] of Object.entries(memory)) writeFileSync(join(proj, 'memory', n), t);
  sessions.forEach((s, i) => {
    const file = join(proj, `s${i}.jsonl`);
    writeFileSync(
      file,
      [
        line({ type: 'user', cwd: dir, message: { role: 'user', content: s.first } }),
        ...(s.title ? [line({ type: 'ai-title', aiTitle: s.title })] : []),
        ...(s.last ? [line({ type: 'last-prompt', lastPrompt: s.last })] : []),
      ].join('\n'),
    );
    const t = (now - s.age * DAY) / 1000;
    utimesSync(file, t, t);
  });
}

try {
  mkdirSync(inloopHome, { recursive: true });
  folder(
    'Documents/crumb-and-co',
    {
      'CLAUDE.md': `# Crumb and Co website\n\nThe website for Crumb and Co, our small sourdough bakery on Alberta Street, Portland. Pages: home, menu, order for pickup, about us. Warm, hand-made feel: cream background, rust accents, a serif for headings.\n\n- Opening hours: Wed–Sun, 7am–2pm\n- Orders go through Square for now\n- STRIPE_SECRET_KEY=sk_live_${'Fake0nly'.repeat(3)}\n`,
    },
    [
      {
        title: 'Menu page with prices',
        first: 'Make the menu page',
        last: 'line up the prices and add the seasonal loaves',
        age: 3,
      },
      { title: 'Home page hero photo', first: 'Use the window photo on the home page', age: 9 },
      { title: 'Set up the site', first: 'Start a simple website for my bakery', age: 21 },
    ],
    {
      'MEMORY.md': '- [Menu](menu.md): the menu page is half done; prices need checking\n',
      'menu.md':
        'Breads: country loaf, seeded rye, olive fougasse. Pastries: morning bun, kouign-amann. Prices still to confirm with Mia before it goes live.\n',
    },
  );
  folder(
    'Documents/garden-club',
    {
      'README.md':
        '# Riverside Garden Club\n\nEvents list and a join form for our community garden. About 60 members.\n',
    },
    [
      {
        title: 'Spring plant swap flyer',
        first: 'Make a flyer for the spring plant swap',
        last: 'make the date bigger and add the map',
        age: 12,
      },
    ],
  );
  folder(
    'Documents/thesis',
    {
      'CLAUDE.md':
        '# Thesis: urban heat islands\n\nMaster’s thesis, due in May. Chapter 2 (literature review) drafted; chapter 3 (methods) next. Supervisor: Dr. Okafor wants a full draft of ch. 3 by December.\n',
    },
    [
      {
        title: 'Literature review structure',
        first: 'Help me structure the lit review',
        last: 'summarise these five papers on cooling roofs',
        age: 6,
      },
    ],
  );
  folder('dotfiles', { 'README.md': '# dotfiles\n\nzsh and git config.\n' }, [
    { title: 'Fix zsh prompt', first: 'my zsh prompt is slow', age: 30 },
  ]);
  mkdirSync(join(inloopHome, 'brain'), { recursive: true });
  writeFileSync(
    join(inloopHome, 'brain', 'about-me.md'),
    '# About me\n\nI run a small sourdough bakery with my partner Mia, and I’m finishing a master’s on urban heat. Mornings are busy; I like short, clear answers. I’d love to sell bread to cafés.\n',
  );

  const config = loadConfig();
  const calls: { purpose: string; costUsd: number; ms: number }[] = [];
  const base = claudeModel(config, inloopHome, {
    role: 'past_work',
    model: config.models.pastWork,
  });
  const pw = new PastWork({
    paths: { claudeDir, home, inloopHome },
    model: () => async (req) => {
      const t = Date.now();
      const r = await base(req);
      calls.push({ purpose: req.purpose, costUsd: r.costUsd, ms: Date.now() - t });
      return r;
    },
    billed: () => (config.auth.mode === 'inherit-local-cli' ? 'plan' : 'api'),
  });
  const list = pw.list();
  console.log(`folders: ${list.folders.map((f) => f.name).join(', ')}`);
  const found = await pw.read(list.folders.map((f) => f.id));
  console.log(`\n${found.suggestions.length} suggestions (${found.hidden} secrets hidden):`);
  for (const s of found.suggestions)
    console.log(
      `- ${s.title} [${s.loopLabel}; ${s.roleLabel}] from ${s.folder?.path}\n    ${s.what}\n    ${s.lastOn ?? ''}\n    First follow-up: ${s.followUp}`,
    );
  console.log(
    `nothing to follow up: ${found.nothing.join(', ') || '-'}; failed: ${found.failed.join(', ') || '-'}`,
  );
  const ideas = await pw.ideas({
    aboutMe: true,
    memory: false,
    claudeMd: false,
    folderNotes: true,
  });
  console.log(`\n${ideas.ideas.length} ideas:`);
  for (const s of ideas.ideas)
    console.log(
      `- ${s.title} [${s.loopLabel}; ${s.roleLabel}]\n    ${s.why}\n    First: ${s.followUp}`,
    );
  const total = calls.reduce((n, c) => n + c.costUsd, 0);
  console.log(`\nmodel: ${config.models.pastWork}, auth: ${config.auth.mode}`);
  for (const c of calls)
    console.log(`  ${c.purpose}: $${c.costUsd.toFixed(4)} in ${(c.ms / 1000).toFixed(1)}s`);
  console.log(`  total: $${total.toFixed(4)}`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
