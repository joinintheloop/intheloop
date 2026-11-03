/**
 * Reduced motion, live (Mo1, Codex 28). CSS follows the setting through the motion tokens in
 * styles.css (`--dur` and friends become 0); script-driven motion (smooth scrolling, Claude's
 * speech envelope) reads it here, and re-renders when the setting changes mid-meeting.
 */
import { useSyncExternalStore } from 'react';

const QUERY = '(prefers-reduced-motion: reduce)';
const media = () => (typeof matchMedia === 'function' ? matchMedia(QUERY) : null);

/** Right now, for one-off decisions such as a scroll's behaviour. */
export const reducedMotion = (): boolean => media()?.matches ?? false;

const subscribe = (onChange: () => void) => {
  const m = media();
  m?.addEventListener('change', onChange);
  return () => m?.removeEventListener('change', onChange);
};

/** As state: true while the Mac asks for less motion. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, reducedMotion, () => false);
}

/** "smooth", unless the Mac asks for less motion. */
export const scrollBehavior = (): ScrollBehavior => (reducedMotion() ? 'auto' : 'smooth');
