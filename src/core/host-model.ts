/**
 * Which Claude hosts meetings (ADR-076): Haiku, fast and the default, or Sonnet, slower and
 * sharper. The person picks in Settings on the Mac or in You on the iPhone; the choice is
 * `models.host` in config.json, so a hand-edited model there still works (it shows as neither).
 * The blurbs carry the measured numbers from docs/brain/research/2026-11-01-host-model.md.
 *
 * No Node imports: the renderer reads this list too.
 */
export const HOST_MODELS = [
  {
    id: 'claude-haiku-5-5',
    name: 'Haiku',
    blurb: 'Answers in about 3 s. The default.',
  },
  {
    id: 'claude-sonnet-5-5',
    name: 'Sonnet',
    blurb: 'About 5 s, clearer on decisions. Uses more of your plan.',
  },
] as const;

export type HostModelId = (typeof HOST_MODELS)[number]['id'];

export const DEFAULT_HOST_MODEL: HostModelId = 'claude-haiku-5-5';

export function isHostModel(id: unknown): id is HostModelId {
  return HOST_MODELS.some((m) => m.id === id);
}
