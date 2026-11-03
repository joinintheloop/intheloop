import { useEffect, useLayoutEffect, useReducer, useRef } from 'react';
import {
  FRAME_FADE_MS,
  FRAME_WAIT_MS,
  FRAMES_EMPTY,
  frameInstance,
  framePage,
  frameStack,
  PAINT_FALLBACK_MS,
  topFrame,
} from '../../shared/frame-stack';

/**
 * The work's iframes (#38 polish): the page on screen stays on top until the next one, loading
 * underneath it, has painted; then it fades out. A page change, a reload or a put-back never
 * flashes blank. The new page loads in plain view under the old one rather than hidden, because
 * a browser may not paint a hidden frame until it's shown (seen in Chromium: most of a second of
 * blank). Only the newest frame is the app's (`frame`, its load, its messages); older ones are
 * inert.
 */
export function WorkFrames(props: {
  frameKey: string;
  url: string;
  frame: React.RefObject<HTMLIFrameElement | null>;
  className: string;
  reduced: boolean;
  onLoad: () => void;
  /** The newest frame has painted: what covers it starts fading out. */
  onShown?: (key: string) => void;
  /** That fade is over: what it covered can go. */
  onSettled?: (key: string) => void;
}) {
  const [stack, dispatch] = useReducer(frameStack, FRAMES_EMPTY);
  const timers = useRef<number[]>([]);
  const cb = useRef(props);
  cb.current = props;
  const later = (ms: number, fn: () => void) => {
    timers.current.push(window.setTimeout(fn, ms));
  };
  const shown = useRef(new Set<string>());
  /**
   * Each opening is its own frame, even of a page shown before (A, then B, then A again), so
   * its paint isn't mistaken for the earlier one's (Codex review). Callbacks get the page's key.
   */
  const opened = useRef(0);
  const topRef = useRef<string | undefined>(undefined);
  /** Painted (or waited long enough): what covers it fades out, then goes. */
  const show = (key: string) => {
    if (shown.current.has(key)) return;
    shown.current.add(key);
    dispatch({ type: 'painted', key });
    cb.current.onShown?.(framePage(key));
    later(cb.current.reduced ? 0 : FRAME_FADE_MS + 20, () => {
      dispatch({ type: 'settled', key });
      cb.current.onSettled?.(framePage(key));
    });
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new key is a new frame
  useLayoutEffect(() => {
    const key = frameInstance(props.frameKey, ++opened.current);
    dispatch({ type: 'open', key, url: props.url });
    // A page that never says it loaded still shows, rather than leaving the old one up.
    later(FRAME_WAIT_MS, () => show(key));
  }, [props.frameKey]);
  // The page says when it has painted (the stage client posts `inloop:painted`).
  // biome-ignore lint/correctness/useExhaustiveDependencies: show reads refs only
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const key = topRef.current;
      if (!key || e.source !== props.frame.current?.contentWindow) return;
      if ((e.data as { type?: string } | null)?.type === 'inloop:painted') show(key);
    };
    window.addEventListener('message', onMsg);
    return () => {
      window.removeEventListener('message', onMsg);
      for (const t of timers.current) clearTimeout(t);
    };
  }, []);
  const top = topFrame(stack);
  topRef.current = top?.key;
  return (
    <>
      {stack.frames.map((f) => {
        const isTop = f.key === top?.key;
        return (
          <iframe
            key={f.key}
            ref={isTop ? props.frame : undefined}
            title={isTop ? "Claude's work" : 'The page before'}
            src={f.url}
            // Scripts run (for live reload and pointing), but the page can't navigate the app,
            // open popups, or reach anything beyond its own loopback origin.
            sandbox="allow-scripts allow-same-origin allow-forms"
            className={isTop ? props.className : `site-held${top?.shown ? ' fading' : ''}`}
            tabIndex={isTop ? undefined : -1}
            aria-hidden={isTop ? undefined : true}
            onLoad={
              isTop
                ? () => {
                    cb.current.onLoad();
                    // A page without the stage client (an image, a PDF) never says it painted.
                    later(PAINT_FALLBACK_MS, () => show(f.key));
                  }
                : undefined
            }
          />
        );
      })}
    </>
  );
}
