/**
 * One polite announcement channel for VoiceOver (X2, Codex 29): a new question from Claude, a
 * decision made, the meeting ending, the build finishing. Anything that changes out of sight
 * calls `announce`; the region is mounted once, at the top of the window.
 */
import { useEffect, useState } from 'react';

let push: ((text: string) => void) | null = null;

/** Say this to VoiceOver, once, without moving focus. */
export function announce(text: string): void {
  push?.(text);
}

export function Announcer() {
  const [text, setText] = useState('');
  useEffect(() => {
    let frame = 0;
    push = (t) => {
      // Cleared first, so saying the same thing twice is still heard twice.
      setText('');
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setText(t));
    };
    return () => {
      push = null;
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <p className="sr-only" aria-live="polite" aria-atomic="true">
      {text}
    </p>
  );
}
