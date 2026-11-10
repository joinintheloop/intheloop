import type { BrainAppView } from './ipc.js';

/** What Brain's state says, in a few words beside its name. */
export function brainStateLine(b: BrainAppView): string {
  switch (b.state) {
    case 'connected': {
      const n = b.pinsMirrored ?? 0;
      return b.mirror === false
        ? 'Connected · copying is off in Brain'
        : `Connected · ${n} ${n === 1 ? 'pin' : 'pins'} in Brain`;
    }
    case 'helper-off':
      return 'Found · its helper isn’t running';
    case 'not-linked':
      return 'Found · update Brain to share moodboards';
    case 'elsewhere':
      return 'Found · Brain can’t see these moodboards yet';
    default:
      return 'Not on this Mac';
  }
}
