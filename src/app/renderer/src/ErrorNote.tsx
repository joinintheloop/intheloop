/**
 * A failure, said plainly (C1): one line a person can act on, and the original message behind a
 * Details disclosure for whoever needs it. Announced as it appears.
 */
import { friendlyError } from '../../shared/errors';

export function ErrorNote({
  error,
  fallback,
  className,
}: {
  /** A thrown value or its message; nothing renders when it's empty. */
  error: unknown;
  /** The line when the message isn't fit to show ("Couldn't save About me. Try again."). */
  fallback?: string;
  className?: string;
}) {
  if (!error) return null;
  const f = friendlyError(error, fallback);
  return (
    <div className={`error-note${className ? ` ${className}` : ''}`} role="alert">
      <p className="error-line">{f.line}</p>
      {f.details && (
        <details className="error-details">
          <summary>Details</summary>
          <code>{f.details}</code>
        </details>
      )}
    </div>
  );
}

/** The plain line alone, for places that hold only text (a chat note, a status line). */
export const errorLine = (error: unknown, fallback?: string) => friendlyError(error, fallback).line;

/** The message of anything thrown, for keeping in state until it's shown. */
export const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : typeof e === 'string' ? e : String(e ?? '');
