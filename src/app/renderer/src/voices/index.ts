import type { ClaudeVoiceId } from '../../../shared/ipc';
import emma from './emma.svg';
import heart from './heart.svg';
import mac from './mac.svg';
import michael from './michael.svg';

/** Claude's portrait for each voice, in the soft clay style (the app's one illustrated character). */
export const VOICE_FACES: Record<ClaudeVoiceId, string> = {
  af_heart: heart,
  am_michael: michael,
  bf_emma: emma,
  mac,
};
