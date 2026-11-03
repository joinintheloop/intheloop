import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROMPTS_DIR } from '../trace/prompt-version.js';
import type { Mode } from './modes.js';
import {
  INVOLVE_INFO,
  ROLE_INFO,
  type Mode as RoleMode,
  type RoleSetting,
  STEP_INFO,
} from './role-info.js';

// role-info.ts spells the modes out for the window; this fails to compile if they drift.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const modesMatch: Same<Mode, RoleMode> = true;
void modesMatch;

/**
 * The role Claude plays in a loop, like a role in a company (ADR-055). A friendlier layer over
 * the four modes (ADR-042): each role maps to a mode, plus how far Claude goes before checking in
 * (the step size) and what the person wants to decide (involvement).
 *
 * Like modes, roles are guidance, never permission: they reach the host, the planner and the
 * builder as labelled text (from `prompts/roles.md`, so they're versioned like every prompt), and
 * nothing in `src/core/guards/` reads them. The tables are in `role-info.ts`, which has no file
 * access, so the window draws its cards from them too.
 */

export type { Mode } from './modes.js';
export * from './role-info.js';

/**
 * The labelled guidance every agent gets: the role, the step size and the involvement, each from
 * its section of `prompts/roles.md` (`## Role: intern`, `## Step: small`, `## Involve: approve`).
 */
export function roleGuidance(
  r: Pick<RoleSetting, 'role' | 'step' | 'involve'>,
  dir = PROMPTS_DIR,
): string {
  const file = join(dir, 'roles.md');
  const sections = existsSync(file) ? readFileSync(file, 'utf8').split(/^## /m) : [];
  const part = (heading: string) =>
    sections
      .find((s) => s.startsWith(`${heading}\n`))
      ?.slice(heading.length + 1)
      .trim() ?? '';
  return [
    `Role: ${ROLE_INFO[r.role].label} (${ROLE_INFO[r.role].line})`,
    part(`Role: ${r.role}`),
    `Step size: ${STEP_INFO[r.step].label} (${STEP_INFO[r.step].line})`,
    part(`Step: ${r.step}`),
    `What they decide: ${INVOLVE_INFO[r.involve].label} (${INVOLVE_INFO[r.involve].line})`,
    part(`Involve: ${r.involve}`),
  ]
    .filter(Boolean)
    .join('\n');
}
