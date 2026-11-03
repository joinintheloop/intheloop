import type { ProjectStore } from '../project/store.js';

/**
 * The board pack the builder keeps for a board loop (ADR-042): the board's prepared questions and
 * the numbers they point at. The host and the planner have no file tools, so the parts they ask
 * from reach them as text, capped and with angle brackets swapped like brain text (Codex review).
 */
export const BOARD_FILES = [
  { path: 'site/board/questions.md', label: 'The panel’s prepared questions', cap: 2000 },
  { path: 'site/board/numbers.csv', label: 'The numbers (numbers.csv)', cap: 1500 },
] as const;

export function boardPack(store: ProjectStore): string {
  if (store.info().loop !== 'board') return '';
  return BOARD_FILES.map(({ path, label, cap }) => {
    const text = store.read(path).trim();
    if (!text) return '';
    const cut = text.length > cap ? `${text.slice(0, cap)}\n…(more in ${path})` : text;
    return `### ${label}\n${cut.replace(/</g, '‹').replace(/>/g, '›')}`;
  })
    .filter(Boolean)
    .join('\n\n');
}
