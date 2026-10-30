/**
 * Checks loops before they ship or get contributed (ADR-024):
 *   npx tsx scripts/loop-check.ts                      # every shipped loop
 *   npx tsx scripts/loop-check.ts templates/loops/event ~/InTheLoop/loops/thesis
 *
 * For each loop: the manifest and its caps (a `skills/` folder is refused: loops bring no skills,
 * ADR-024), and, when there's an example project, every piece of work in example/site renders
 * without an error. Exits 1 if any
 * loop fails. Free: no model runs.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readLoop, SHIPPED_LOOPS_DIR } from '../src/core/project/loops.js';
import { listWork } from '../src/core/work/list.js';
import { rendered, renderWork } from '../src/core/work/render.js';

const args = process.argv.slice(2);
const targets = args.length
  ? args.map((a) => resolve(a))
  : readdirSync(SHIPPED_LOOPS_DIR)
      .map((f) => join(SHIPPED_LOOPS_DIR, f))
      .filter((p) => statSync(p).isDirectory());

let failed = 0;
for (const target of targets) {
  const problems: string[] = [];
  const notes: string[] = [];
  try {
    const loop = readLoop(target);
    notes.push(`${loop.label}: ${loop.firstMeeting.questions.length} first-meeting questions`);
    notes.push(
      `builder.md ${loop.builder.length} chars${loop.host ? `, host.md ${loop.host.length} chars` : ', no host.md'}`,
    );
    const example = join(target, 'example');
    if (existsSync(example)) {
      if (!existsSync(join(example, 'plan.md'))) problems.push('example/ has no plan.md');
      const site = join(example, 'site');
      const work = existsSync(site) ? listWork(site) : [];
      if (!work.length) problems.push('example/site has nothing to show');
      for (const item of work) {
        if (!rendered(item.path)) continue;
        try {
          renderWork(item.path, readFileSync(join(site, item.path), 'utf8'));
        } catch (e) {
          problems.push(`example/site/${item.path} does not render: ${(e as Error).message}`);
        }
      }
      notes.push(`example: ${work.length} pieces of work`);
    }
  } catch (e) {
    problems.push((e as Error).message);
  }
  const ok = problems.length === 0;
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${target}`);
  for (const n of notes) console.log(`    ${n}`);
  for (const p of problems) console.log(`    ! ${p}`);
}
if (failed) {
  console.log(`\n${failed} of ${targets.length} loops failed. See templates/loops/README.md.`);
  process.exit(1);
}
console.log(`\n${targets.length} loops ok.`);
