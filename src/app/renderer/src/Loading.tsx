import { useCallback, useEffect, useRef, useState } from 'react';
import { friendlyError, stripWrapper } from '../../shared/errors';
import { OpenO } from './brand';

/**
 * How the app waits, everywhere: one calm treatment instead of a different "…" line per screen.
 *
 * - Lists and panels show a skeleton shaped like what's coming (`Skeleton`), and actions show a
 *   small spinner with plain words (`Pending`, `Spinner`).
 * - Nothing appears for the first quarter second, so a fast load doesn't flash. The space is held
 *   (invisible, not absent) so nothing jumps when the content lands.
 * - A wait that runs too long becomes a plain error with Try again (`withTimeout`, `LoadError`).
 */

/** How long a wait goes unshown, so fast loads don't flash. */
export const SHOW_AFTER_MS = 250;
/** How long most waits get before they turn into an error with Try again. */
export const GIVE_UP_MS = 20_000;

/**
 * The message from a failed IPC call, without Electron's "Error invoking remote method" prefix.
 * Kept as it was said; `LoadError` turns it into a plain line (with the original under Details).
 */
export const cleanError = (e: unknown): string =>
  stripWrapper(e instanceof Error ? e.message : String(e));

/** Rejects with `message` if `p` hasn't settled within `ms`. */
export function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** True once `on` has stayed true for `ms`; false again as soon as it turns false. */
export function useDelayed(on: boolean, ms = SHOW_AFTER_MS): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!on) {
      setShown(false);
      return;
    }
    const t = setTimeout(() => setShown(true), ms);
    return () => clearTimeout(t);
  }, [on, ms]);
  return on && shown;
}

export type Loaded<T> =
  | { status: 'loading'; retry: () => void }
  | { status: 'ready'; data: T; retry: () => void }
  | { status: 'error'; error: string; retry: () => void };

/**
 * Runs `load` when `key` changes and on `retry()`, with a timeout. Answers that arrive after a
 * newer load started are dropped. `load` gets the attempt number, so a retry can ask for fresh data.
 */
export function useLoad<T>(
  load: (attempt: number) => Promise<T>,
  key: string,
  opts: { timeoutMs?: number; timeoutMessage?: string } = {},
): Loaded<T> {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<
    { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; error: string }
  >({ status: 'loading' });
  const latest = useRef(load);
  latest.current = load;
  const timeoutMs = opts.timeoutMs ?? GIVE_UP_MS;
  const timeoutMessage =
    opts.timeoutMessage ?? 'This is taking longer than it should. Try again in a moment.';
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` and `attempt` are the triggers
  useEffect(() => {
    let alive = true;
    setState({ status: 'loading' });
    withTimeout(latest.current(attempt), timeoutMs, timeoutMessage).then(
      (data) => alive && setState({ status: 'ready', data }),
      (e) => alive && setState({ status: 'error', error: cleanError(e) }),
    );
    return () => {
      alive = false;
    };
  }, [key, attempt, timeoutMs, timeoutMessage]);
  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  return { ...state, retry };
}

/**
 * The small spinner, for buttons and inline waits: the Open O turning, in the text's colour (amber
 * here would be noise). Decorative: pair it with words.
 */
export function Spinner() {
  return <OpenO size="0.9em" state="working" tone="mono" className="spinner" />;
}

/** A spinner with plain words, for an action under way. Invisible for the first moment. */
export function Pending({ label, className = '' }: { label: string; className?: string }) {
  const shown = useDelayed(true);
  return (
    <p
      className={`pending ${className}${shown ? '' : ' wait-hidden'}`}
      role="status"
      aria-live="polite"
    >
      <Spinner />
      {label}
    </p>
  );
}

/**
 * Bars shaped like what's loading. `rows` draws list rows (a name and a state, like the tools
 * list or the trace's runs); `lines` draws a paragraph. Invisible for the first moment, but
 * always taking its space.
 */
export function Skeleton({
  rows,
  lines,
  label,
  className = '',
}: {
  rows?: number;
  lines?: number;
  /** What's loading, for screen readers. */
  label: string;
  className?: string;
}) {
  const shown = useDelayed(true);
  return (
    <div
      className={`skeleton ${className}${shown ? '' : ' wait-hidden'}`}
      role="status"
      aria-live="polite"
    >
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows ?? 0 }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders with no identity
        <span key={`r${i}`} className="skel-row" aria-hidden="true">
          <i style={{ width: `${[38, 30, 44, 34][i % 4]}%` }} />
          <i />
        </span>
      ))}
      {Array.from({ length: lines ?? 0 }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders with no identity
        <i key={`l${i}`} className="skel-line" aria-hidden="true" />
      ))}
    </div>
  );
}

/**
 * A wait with no promise of its own to time out (data that arrives through someone else's state):
 * shows `children`, usually a skeleton, until `timeoutMs`, then `message` with Try again. Try
 * again calls `onRetry` and starts the clock over.
 */
export function Waiting({
  message,
  onRetry,
  timeoutMs = GIVE_UP_MS,
  children,
}: {
  message: string;
  onRetry: () => void;
  timeoutMs?: number;
  children: React.ReactNode;
}) {
  const [attempt, setAttempt] = useState(0);
  const [late, setLate] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each attempt restarts the clock
  useEffect(() => {
    setLate(false);
    const t = setTimeout(() => setLate(true), timeoutMs);
    return () => clearTimeout(t);
  }, [attempt, timeoutMs]);
  if (!late) return <>{children}</>;
  return (
    <LoadError
      message={message}
      onRetry={() => {
        onRetry();
        setAttempt((a) => a + 1);
      }}
    />
  );
}

/**
 * A wait that failed or ran out of time: what happened, in plain words (`friendlyError`, with the
 * original under Details), and Try again. `raw` shows the message as it is, for the trace viewer,
 * which is the back of the room and keeps the technical text.
 */
export function LoadError({
  message,
  onRetry,
  className = '',
  raw = false,
}: {
  message: string;
  onRetry?: () => void;
  className?: string;
  raw?: boolean;
}) {
  const f = raw ? { line: message, details: '' } : friendlyError(message);
  return (
    <div className={`load-error ${className}`} role="alert">
      <p>{f.line}</p>
      {f.details && (
        <details className="error-details">
          <summary>Details</summary>
          <code>{f.details}</code>
        </details>
      )}
      {onRetry && (
        <button type="button" className="quiet" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}
