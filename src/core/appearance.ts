/**
 * How the person appears in a meeting (#23 part 1, "Your look"): a few built-in looks for their
 * own tile when the camera is off, and a colour that also tints their tile's frame when they talk
 * and their pointing ring on the stage (#20). Chosen on the pre-join screen and kept per person in
 * `~/InTheLoop/config.json`, so it's the default for every meeting in every loop.
 *
 * Plain data with no Node imports: the window imports it too. (In the window, `Look` already means
 * what you're pointing at, so the code says "appearance" and the copy says "look".)
 */

export const LOOK_STYLES = [
  { id: 'initial', name: 'Initial' },
  { id: 'outline', name: 'Outline' },
  { id: 'bloom', name: 'Bloom' },
] as const;
export type LookStyle = (typeof LOOK_STYLES)[number]['id'];

/**
 * `hex` is the colour the person sees (the disc, the frame, the ring); `deep` is the shade the
 * disc fades to. All read on the dark tile, and as a thin ring on a light or dark page. No amber:
 * that's Claude's dot on its own ring.
 */
export const LOOK_COLORS = [
  { id: 'pine', name: 'Pine', hex: '#4a9a86', deep: '#24584d' },
  { id: 'sky', name: 'Sky', hex: '#4f86c6', deep: '#284f80' },
  { id: 'iris', name: 'Iris', hex: '#7d6bc4', deep: '#45387f' },
  { id: 'rose', name: 'Rose', hex: '#c56582', deep: '#7c3149' },
  { id: 'clay', name: 'Clay', hex: '#c4774f', deep: '#7a3f22' },
  { id: 'slate', name: 'Slate', hex: '#6c7a86', deep: '#39444d' },
] as const;
export type LookColor = (typeof LOOK_COLORS)[number]['id'];

export interface Appearance {
  style: LookStyle;
  color: LookColor;
}

/**
 * A new person's tile: the initial on a sky disc. Not pine, the app's own accent, so your tile
 * reads as you rather than as part of the app (Fable P5).
 */
export const DEFAULT_APPEARANCE: Appearance = { style: 'initial', color: 'sky' };

export const colorOf = (id: LookColor) => LOOK_COLORS.find((c) => c.id === id) ?? LOOK_COLORS[0];

/**
 * A stored or sent appearance, made safe: unknown styles and colours fall back to the default
 * (one at a time, so a colour survives a style that a later version dropped).
 */
export function toAppearance(v: unknown, base: Appearance = DEFAULT_APPEARANCE): Appearance {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  const style = LOOK_STYLES.find((s) => s.id === o.style)?.id ?? base.style;
  const color = LOOK_COLORS.find((c) => c.id === o.color)?.id ?? base.color;
  return { style, color };
}
