import { formatItem, type Item, parseItem } from './items.js';

/**
 * plan.md, as documented in the `plan-format` skill:
 *
 *   # Plan: Bakery site
 *
 *   ## Goal
 *   A one-page site for …
 *
 *   ## Phase 1: First draft
 *   - [x] task_k3m9xq: Hero with headline and order button {fb=fb_abc123}
 *   - [ ] task_p8d2ve: Menu section
 *
 * Phases are ordered and the builder works them top to bottom. Free text under a phase heading
 * is kept as the phase's notes.
 */

export interface Phase {
  title: string;
  notes: string[];
  tasks: Item[];
}

export interface Plan {
  title: string;
  goal: string;
  phases: Phase[];
}

export function parsePlan(md: string): Plan {
  const plan: Plan = { title: '', goal: '', phases: [] };
  let section: 'none' | 'goal' | 'phase' = 'none';
  const goal: string[] = [];
  for (const raw of md.split('\n')) {
    const line = raw.trimEnd();
    const h1 = line.match(/^# (?:Plan:\s*)?(.*)$/);
    const h2 = line.match(/^## (.*)$/);
    if (h1 && !line.startsWith('##')) {
      plan.title = h1[1]!.trim();
    } else if (h2) {
      const heading = h2[1]!.trim();
      if (/^goal$/i.test(heading)) section = 'goal';
      else {
        section = 'phase';
        plan.phases.push({ title: heading.replace(/^Phase \d+:\s*/i, ''), notes: [], tasks: [] });
      }
    } else if (section === 'goal') {
      goal.push(line);
    } else if (section === 'phase') {
      const phase = plan.phases.at(-1)!;
      const item = parseItem(line);
      if (item) phase.tasks.push(item);
      else if (line.trim()) phase.notes.push(line);
    }
  }
  plan.goal = goal.join('\n').trim();
  return plan;
}

export function formatPlan(plan: Plan): string {
  const out = [`# Plan: ${plan.title}`, '', '## Goal', plan.goal || '_Not set yet._', ''];
  plan.phases.forEach((phase, i) => {
    out.push(`## Phase ${i + 1}: ${phase.title}`);
    out.push(...phase.notes);
    out.push(...phase.tasks.map(formatItem));
    out.push('');
  });
  return out.join('\n');
}

export function allTasks(plan: Plan): Item[] {
  return plan.phases.flatMap((p) => p.tasks);
}

export function findTask(plan: Plan, taskId: string): Item | undefined {
  return allTasks(plan).find((t) => t.id === taskId);
}

/** The next task to work on: the first one in progress, else the first todo, in phase order. */
export function nextTask(plan: Plan): Item | undefined {
  const tasks = allTasks(plan);
  return tasks.find((t) => t.status === 'doing') ?? tasks.find((t) => t.status === 'todo');
}
