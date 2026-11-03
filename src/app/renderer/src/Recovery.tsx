import { useEffect, useRef, useState } from 'react';
import type { InLoopApi, ServiceState } from '../../shared/ipc';
import { recoveryNotice, restoreDrafts, snapshotDrafts } from './drafts';
import { CloseIcon } from './icons';
import { Spinner } from './Loading';
import './recovery.css';

/**
 * What the window shows when the Mac app's background service stops. It lives in its
 * own React root beside the app, so it shows over any screen and can make the rest inert.
 *
 * - The shell restarts the service by itself once; meanwhile a small "Reconnecting…" pill.
 * - If that fails too: one calm full-window state with Restart and the details.
 * - After the shell reloads the window to recover (the service came back, or WebKit's page
 *   process crashed), one quiet line says what happened, and typed drafts go back in place.
 */

const LOG_PATH = '~/Library/Logs/In the Loop/shell.log';
const NOTICE_MS = 12_000;
const STASH_EVERY_MS = 2_000;

export function Recovery() {
  const app = (window.inloop as InLoopApi | undefined)?.app;
  const [state, setState] = useState<ServiceState>('running');
  const [detail, setDetail] = useState('');
  const [restarting, setRestarting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const restore = useRef<ReturnType<typeof restoreDrafts> | null>(null);
  const stashed = useRef('');

  // Hand the shell the window's unsent text, so a reload it does to recover can give it back.
  useEffect(() => {
    if (!app?.stashDrafts) return;
    const stash = () => {
      const drafts = [...snapshotDrafts(), ...(restore.current?.left() ?? [])];
      const json = JSON.stringify(drafts);
      if (json === stashed.current) return;
      stashed.current = json;
      app.stashDrafts?.(drafts);
    };
    const timer = setInterval(stash, STASH_EVERY_MS);
    const off = window.inloop.onEvent((e) => {
      if (e.type === 'service' && e.state !== 'running') stash();
    });
    return () => {
      clearInterval(timer);
      off();
    };
  }, [app]);

  // The service's state: asked once (it may have changed before this page loaded), then followed.
  useEffect(() => {
    if (!app?.serviceState) return;
    let alive = true;
    void app.serviceState().then(
      (s) => {
        if (!alive) return;
        setState(s.state);
        setDetail(s.detail ?? '');
      },
      () => undefined,
    );
    const off = window.inloop.onEvent((e) => {
      if (e.type !== 'service') return;
      setState(e.state);
      if (e.detail) setDetail(e.detail);
      if (e.state !== 'reconnecting') setRestarting(false);
    });
    return () => {
      alive = false;
      off();
    };
  }, [app]);

  // Back from a recovery reload: say what happened, and put drafts back.
  useEffect(() => {
    if (!app?.recovery) return;
    let alive = true;
    void app.recovery().then(
      (r) => {
        if (!alive || !r) return;
        setNotice(recoveryNotice(r));
        restore.current = restoreDrafts(r.drafts);
      },
      () => undefined,
    );
    return () => {
      alive = false;
      restore.current?.stop();
    };
  }, [app]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice]);

  // While lost, nothing behind the state can be clicked or tabbed to.
  const lost = state === 'lost';
  useEffect(() => {
    document.getElementById('root')?.toggleAttribute('inert', lost);
  }, [lost]);

  if (!app?.serviceState) return null;

  if (lost) {
    return (
      <div
        className="rec-lost"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="rec-lost-title"
        aria-describedby="rec-lost-body"
        data-drag-region
      >
        <div className="rec-card">
          {/* A plug pulled out of its socket. */}
          <svg className="rec-mark" viewBox="0 0 48 48" aria-hidden="true">
            <path d="M3 24h8" />
            <rect x="11" y="17" width="9" height="14" rx="2.5" />
            <path d="M20 20.5h4M20 27.5h4" />
            <rect x="30" y="16" width="9" height="16" rx="2.5" />
            <path d="M39 24h6" />
          </svg>
          {/* Non-breaking spaces keep the app's name on one line. */}
          <h1 id="rec-lost-title">
            Lost the connection to In&nbsp;the&nbsp;Loop’s background service.
          </h1>
          <p id="rec-lost-body">
            It runs your meetings and Claude’s work between them. Restarting it usually fixes this.
          </p>
          <button
            type="button"
            className="primary"
            // biome-ignore lint/a11y/noAutofocus: the only action on a state that replaces the window
            autoFocus
            disabled={restarting}
            aria-busy={restarting || undefined}
            onClick={() => {
              setRestarting(true);
              void app.restartService?.().catch(() => setRestarting(false));
            }}
          >
            {restarting ? (
              <>
                <Spinner /> Restarting
              </>
            ) : (
              'Restart'
            )}
          </button>
          <details className="rec-details">
            <summary>Details</summary>
            <p>{detail || 'The background service stopped.'}</p>
            <p>
              The log is at <code>{LOG_PATH}</code>
            </p>
          </details>
        </div>
      </div>
    );
  }

  return (
    <>
      {state === 'reconnecting' && (
        <div className="rec-pill" role="status">
          <Spinner />
          Reconnecting
        </div>
      )}
      {state === 'running' && notice && (
        <div className="rec-notice" role="status">
          <span>{notice}</span>
          <button
            type="button"
            className="rec-close icon-only"
            aria-label="Dismiss"
            data-tip="Dismiss"
            onClick={() => setNotice(null)}
          >
            <CloseIcon size={14} />
          </button>
        </div>
      )}
    </>
  );
}
