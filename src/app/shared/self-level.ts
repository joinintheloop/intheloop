/** Below this the mic is room noise, not you: the look stays still. */
export const NOISE = 0.06;
/** How fast the look follows your voice: quick to open, slow to settle (ms to close ~63% of the gap). */
const ATTACK_MS = 60;
const RELEASE_MS = 280;

/**
 * Your mic level as a smooth `--lvl` on the element, eased every frame outside React. The raw
 * level arrives in uneven bursts and drops to 0 whenever Claude takes the floor, so feeding it to
 * CSS straight made Bloom's petals (and the rings) jitter.
 */
export function smoothLevel(cur: number, target: number, dtMs: number): number {
  const t = target < NOISE ? 0 : Math.min((target - NOISE) / (1 - NOISE), 1);
  const tau = t > cur ? ATTACK_MS : RELEASE_MS;
  const next = cur + (t - cur) * (1 - Math.exp(-dtMs / tau));
  return Math.abs(next - t) < 0.002 ? t : next;
}
