import { useSyncExternalStore } from 'react';
import type { BetaSettings } from '../../shared/ipc';

/**
 * Settings › Beta (ADR-091): features off by default, read once for the whole window. Every
 * shared-loop entry point (Share, Join, GitHub sign-in) checks `useBeta().sharedLoops`, so turning
 * the beta off takes them all away at once. Off until the service says otherwise, and off in a
 * shell that has no beta at all.
 */

let beta: BetaSettings = { sharedLoops: false };
let pending: Promise<void> | undefined;
const listeners = new Set<() => void>();

function publish(next: BetaSettings): void {
  beta = next;
  for (const l of listeners) l();
}

function load(): Promise<void> {
  pending ??= (window.inloop.beta?.() ?? Promise.resolve(beta))
    .then((b) => publish({ sharedLoops: b?.sharedLoops === true }))
    .catch(() => undefined);
  return pending;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  void load();
  return () => listeners.delete(fn);
}

const snapshot = () => beta;

export function useBeta(): BetaSettings {
  return useSyncExternalStore(subscribe, snapshot);
}

/** Turns a beta on or off, here at once and then as the service saved it. */
export async function setBeta(patch: Partial<BetaSettings>): Promise<BetaSettings> {
  publish({ ...beta, ...patch });
  const saved = await window.inloop.setBeta?.(patch);
  if (saved) publish({ sharedLoops: saved.sharedLoops === true });
  return beta;
}
