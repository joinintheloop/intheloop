import { useEffect, useRef, useState } from 'react';
import {
  LISTEN_START,
  type ListenBy,
  type ListenEvent,
  listen,
  nextCheck,
} from '../../../shared/orb-listen';

/**
 * Turn and listen (#38): whether Claude is listening to you now, and how (your voice or your
 * typing). The rules are in `orb-listen.ts`; this feeds them the mic and the draft, and wakes
 * them when a settle or a pause in typing runs out.
 */
export function useListening(hearing: boolean, draft: string): ListenBy | null {
  const [state, setState] = useState(LISTEN_START);
  const ref = useRef(state);
  const dispatch = (e: ListenEvent) => {
    const next = listen(ref.current, e, performance.now());
    if (next === ref.current) return;
    ref.current = next;
    setState(next);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: dispatch reads refs only
  useEffect(() => {
    dispatch({ type: 'hearing', on: hearing });
  }, [hearing]);
  const empty = !draft.trim();
  // biome-ignore lint/correctness/useExhaustiveDependencies: every change of the draft is a keystroke
  useEffect(() => {
    dispatch({ type: 'draft', empty });
  }, [draft, empty]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: dispatch reads refs only
  useEffect(() => {
    const ms = nextCheck(state, performance.now());
    if (ms === null) return;
    const t = setTimeout(() => dispatch({ type: 'tick' }), ms + 5);
    return () => {
      clearTimeout(t);
    };
  }, [state]);
  // Your voice turns it in this very render, not after the effect above: every frame counts
  // towards the half second.
  return hearing ? 'voice' : state.by;
}
