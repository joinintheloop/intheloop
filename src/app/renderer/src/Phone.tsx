/**
 * The companion phone in the Mac window (ADR-040, ADR-041): Settings › Your phone (pair with a
 * QR code, the paired phones, Connect away from home), the Approve card when a phone asks to
 * connect through Connect, and the banner while a meeting runs from the phone, with Take over.
 * Only the native app has a phone (`api.phone`); elsewhere none of this shows.
 */
import { useEffect, useRef, useState } from 'react';
import type { InLoopApi, PhoneApproval, PhoneEntry, PhoneStatus } from '../../shared/ipc';
import { NICKNAME_MAX, nicknameProblem } from '../../shared/nickname';
import { announce } from './Announcer';
import { ErrorNote } from './ErrorNote';
import { PaneGlyph } from './glyphs';
import { CheckIcon, PhoneIcon } from './icons';
import { LoadError, Pending, Skeleton } from './Loading';
import { GuideList } from './PhoneGuideList';
import { bannerLine, codeLeft, connectLine, phoneLine } from './phone-logic';
import { QrCode } from './Qr';

const api = (): InLoopApi => window.inloop;

// The iPhone guide's "Show the code" (ADR-066): Settings › Your phone opens and makes a code at
// once. A flag for a pane that isn't open yet, and an event for one that is.
let pairingAsked = false;
const PAIR_EVENT = 'inloop:pair-now';
export function requestPairing(): void {
  pairingAsked = true;
  window.dispatchEvent(new Event(PAIR_EVENT));
}

/**
 * The phone's state, kept fresh by the service's `phone-status` pushes (and `phone-meeting` for
 * the banner). Null until it has loaded, or always in a shell without a phone.
 */
export function usePhoneStatus(): [PhoneStatus | null, (s: PhoneStatus) => void] {
  const [status, setStatus] = useState<PhoneStatus | null>(null);
  useEffect(() => {
    const phone = api().phone;
    if (!phone) return;
    let alive = true;
    const off = api().onEvent((e) => {
      if (e.type === 'phone-status') setStatus(e.status);
      if (e.type === 'phone-meeting')
        setStatus((s) =>
          s
            ? {
                ...s,
                ...(e.project
                  ? { live: { project: e.project, ...(e.title && { title: e.title }) } }
                  : { live: undefined }),
              }
            : s,
        );
    });
    void phone
      .status()
      .then((s) => alive && setStatus(s))
      .catch(() => undefined);
    return () => {
      alive = false;
      off();
    };
  }, []);
  return [status, setStatus];
}

// ── Approve ──────────────────────────────────────────────────────────────────────────────────

/**
 * "Approve Jack's iPhone?": a phone scanned this Mac's code and asks to reach it away from home.
 * Inline in the Phone pane, or a calm card in the window's corner elsewhere. Never a dialog.
 */
export function ApproveCard({
  approval,
  floating = false,
  onDone,
}: {
  approval: PhoneApproval;
  floating?: boolean;
  onDone?: (s: PhoneStatus) => void;
}) {
  const [busy, setBusy] = useState<'yes' | 'no' | null>(null);
  const [error, setError] = useState<unknown>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: said once per request
  useEffect(() => {
    announce(`${approval.label} asks to connect to this Mac. Approve or deny.`);
  }, [approval.invite]);
  const answer = (yes: boolean) => {
    if (busy) return;
    setBusy(yes ? 'yes' : 'no');
    setError(null);
    api()
      .phone!.approve(approval.invite, approval.phone, yes)
      .then((s) => {
        announce(yes ? `${approval.label} is paired.` : 'Denied. That phone was not paired.');
        onDone?.(s);
      })
      .catch((err: unknown) => {
        setError(err);
        setBusy(null);
      });
  };
  return (
    <section
      className={`approve-card${floating ? ' floating' : ''}`}
      aria-label={`Approve ${approval.label}?`}
      data-no-drag
    >
      <span className="approve-icon" aria-hidden="true">
        <PaneGlyph id="phone" size={22} />
      </span>
      <div className="approve-text">
        <h3>Approve {approval.label}?</h3>
        <p>
          It scanned this Mac’s code and asks to reach it away from home too. Only approve a phone
          you just paired.
        </p>
        <ErrorNote error={error} className="approve-error" />
      </div>
      <div className="approve-actions">
        <button
          type="button"
          className="quiet small"
          disabled={!!busy}
          onClick={() => answer(false)}
        >
          {busy === 'no' ? 'Denying…' : 'Deny'}
        </button>
        <button type="button" className="join small" disabled={!!busy} onClick={() => answer(true)}>
          {busy === 'yes' ? 'Approving…' : 'Approve'}
        </button>
      </div>
    </section>
  );
}

// ── The meeting is on your phone ─────────────────────────────────────────────────────────────

/** A calm strip at the top of the window while a meeting runs from the phone. */
export function PhoneMeetingBanner({
  live,
  onTakeOver,
}: {
  live: { project: string; title?: string };
  onTakeOver: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const take = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    onTakeOver().catch((err: unknown) => {
      setError(err);
      setBusy(false);
    });
  };
  return (
    <section className="phone-banner" aria-label="This meeting is on your phone" data-no-drag>
      <span className="phone-banner-icon" aria-hidden="true">
        <PhoneIcon size={16} />
      </span>
      <div className="phone-banner-text">
        <b>This meeting is on your phone</b>
        <span>{bannerLine(live)}</span>
        <ErrorNote error={error} className="phone-banner-error" />
      </div>
      <button type="button" className="join small" disabled={busy} onClick={take}>
        {busy ? 'Taking over…' : 'Take over'}
      </button>
    </section>
  );
}

// ── Settings › Your phone ────────────────────────────────────────────────────────────────────

/** A switch, as System Settings draws one. */
export function Switch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <i aria-hidden="true" />
    </button>
  );
}

/** Copies the pairing link; the button says so for a moment. */
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // A web view without the async clipboard: the old way, through a hidden field.
      const field = document.createElement('textarea');
      field.value = text;
      field.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(field);
      field.select();
      document.execCommand('copy');
      field.remove();
    }
    setCopied(true);
    announce('Link copied');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1800);
  };
  return (
    <button type="button" className="quiet small" onClick={() => void copy()}>
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

function PairingCard({
  status,
  onChange,
}: {
  status: PhoneStatus;
  onChange: (s: PhoneStatus) => void;
}) {
  const p = status.pairing!;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  const close = () =>
    void api()
      .phone!.cancelPair()
      .then(onChange, () => undefined);
  if (p.done) {
    return (
      <div className="pair-card pair-done" role="status">
        <span className="pair-check" aria-hidden="true">
          <CheckIcon size={22} />
        </span>
        <div className="pair-steps">
          <h3>Paired with {p.name ?? 'your phone'}</h3>
          <p className="set-note">
            {p.connect
              ? 'It works on your Wi-Fi now. When it asks to connect away from home, approve it here.'
              : 'It works whenever your phone and this Mac are on the same Wi-Fi.'}
          </p>
          <div className="pane-actions pair-actions">
            <button type="button" className="quiet small" onClick={close}>
              Done
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="pair-card">
      <div className="pair-qr">
        <QrCode text={p.link} label="Pairing code. Scan it with In the Loop on your iPhone." />
      </div>
      <div className="pair-steps">
        <h3>Scan this with your iPhone</h3>
        <ol>
          <li>Open In the Loop on your iPhone.</li>
          <li>Tap Pair with your Mac, and point the camera at this code.</li>
        </ol>
        <p className="set-note">
          Or open this link on the phone:
          <span className="pair-link">
            <code title={p.link}>{p.link}</code>
            <CopyButton text={p.link} />
          </span>
        </p>
        <p className="set-note">
          It works once, {codeLeft(p.expiresAt, now)}.
          {p.connect && ' It includes Connect, so the phone can reach this Mac away from home too.'}
        </p>
        {p.problem && <p className="set-note warn">{p.problem}</p>}
        <div className="pane-actions pair-actions">
          <Pending label="Waiting for your phone" />
          <button type="button" className="quiet small" onClick={close}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * A paired phone's name, renamed in place: the name becomes a field, Enter or Save keeps it, Esc
 * or Cancel puts it back. Empty goes back to what the phone calls itself.
 */
function RenameField({
  phone,
  onDone,
  onChange,
}: {
  phone: PhoneEntry;
  onDone: () => void;
  onChange: (s: PhoneStatus) => void;
}) {
  const own = (phone.renamed && phone.nickname) || phone.name;
  const [text, setText] = useState(phone.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const trimmed = text.trim();
  // Empty is allowed here: it means "use the phone's own name".
  const problem = trimmed ? nicknameProblem(text) : '';
  const save = () => {
    if (busy || problem) return;
    // Nothing changed, or the phone's own name typed back in with no nickname to clear.
    if (trimmed === phone.name || (!phone.renamed && (!trimmed || trimmed === own))) {
      onDone();
      return;
    }
    setBusy(true);
    setError(null);
    // Its own name typed back in, or nothing: the Mac's name goes, and the phone's shows again.
    const next = trimmed && trimmed !== own ? trimmed : '';
    api().phone!.rename!(phone.id, next)
      .then((s) => {
        announce(`Renamed to ${next || own}.`);
        onChange(s);
        onDone();
      })
      .catch((err: unknown) => {
        setError(err);
        setBusy(false);
      });
  };
  const hintId = `${phone.id}-rename-hint`;
  return (
    <form
      className="phone-rename"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <input
        ref={field}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          // Esc leaves the field, not Settings.
          e.stopPropagation();
          onDone();
        }}
        aria-label={`Name for ${phone.name}`}
        aria-describedby={hintId}
        aria-invalid={problem ? true : undefined}
        maxLength={NICKNAME_MAX * 2}
        placeholder={own}
        disabled={busy}
        spellCheck={false}
        autoComplete="off"
      />
      <span id={hintId} className={`phone-rename-hint${problem ? ' warn' : ''}`}>
        {problem ||
          (own !== trimmed
            ? `Only on this Mac. Leave it empty to use “${own}”.`
            : 'A short name, only on this Mac.')}
      </span>
      <ErrorNote error={error} />
      <span className="phone-rename-actions">
        <button type="button" className="quiet small" disabled={busy} onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="quiet small" disabled={busy || Boolean(problem)}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </span>
    </form>
  );
}

function PhoneRow({
  phone,
  connectOn,
  onChange,
}: {
  phone: PhoneEntry;
  connectOn: boolean;
  onChange: (s: PhoneStatus) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const renameButton = useRef<HTMLButtonElement>(null);
  // Older shells can't rename, and a phone known only through Connect has nowhere to keep it.
  const canRename = Boolean(api().phone?.rename) && !phone.id.startsWith('c:');
  const unpair = () => {
    setBusy(true);
    setError(null);
    api()
      .phone!.unpair(phone.id)
      .then((s) => {
        announce(`${phone.name} unpaired.`);
        onChange(s);
      })
      .catch((err: unknown) => {
        setError(err);
        setBusy(false);
      });
  };
  const doneRenaming = () => {
    setRenaming(false);
    // Focus goes back where it came from.
    requestAnimationFrame(() => renameButton.current?.focus());
  };
  return (
    <li className={`phone-row${renaming ? ' renaming' : ''}`}>
      <span className="phone-row-icon" aria-hidden="true">
        <PaneGlyph id="phone" size={20} />
      </span>
      {renaming ? (
        <RenameField phone={phone} onDone={doneRenaming} onChange={onChange} />
      ) : (
        <>
          <div className="phone-row-text">
            <span className="phone-row-name">
              {phone.name}
              {phone.renamed && phone.nickname && phone.nickname !== phone.name && (
                <span className="phone-row-own">{phone.nickname}</span>
              )}
            </span>
            <span className="phone-row-line">
              {phone.connected && <i className="dot busy" aria-hidden="true" />}
              {phoneLine(phone, connectOn)}
            </span>
            {confirm && (
              <span className="set-note">
                It stops reaching this Mac at once
                {phone.away ? ', here and away from home' : ''}. Pair it again any time.
              </span>
            )}
            <ErrorNote error={error} />
          </div>
          <div className="phone-row-actions">
            {confirm ? (
              <>
                <button
                  type="button"
                  className="quiet small"
                  disabled={busy}
                  onClick={() => setConfirm(false)}
                >
                  Cancel
                </button>
                <button type="button" className="danger small" disabled={busy} onClick={unpair}>
                  {busy ? 'Unpairing…' : 'Unpair'}
                </button>
              </>
            ) : (
              <>
                {canRename && (
                  <button
                    ref={renameButton}
                    type="button"
                    className="link phone-rename-open"
                    aria-label={`Rename ${phone.name}`}
                    onClick={() => setRenaming(true)}
                  >
                    Rename
                  </button>
                )}
                <button
                  type="button"
                  className="quiet small"
                  aria-label={`Unpair ${phone.name}`}
                  onClick={() => setConfirm(true)}
                >
                  Unpair
                </button>
              </>
            )}
          </div>
        </>
      )}
    </li>
  );
}

export function PhonePane() {
  const [status, setStatus] = usePhoneStatus();
  const [error, setError] = useState<unknown>(null);
  const [pairing, setPairing] = useState(false);
  const [connectError, setConnectError] = useState<unknown>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const hadCode = useRef(false);
  // "last sync 2 min ago" stays true while the pane is open.
  useEffect(() => {
    const t = setInterval(() => {
      setNow(Date.now());
      void api()
        .phone?.status()
        .then(setStatus)
        .catch(() => undefined);
    }, 30_000);
    return () => clearInterval(t);
  }, [setStatus]);
  // A code that went away without being used or cancelled here expired.
  useEffect(() => {
    const showing = Boolean(status?.pairing && !status.pairing.done);
    if (hadCode.current && !showing && !status?.pairing) setExpired(true);
    if (showing) setExpired(false);
    hadCode.current = showing;
  }, [status?.pairing]);
  // The code stops working when the pane closes without a phone using it.
  useEffect(
    () => () => {
      void api()
        .phone?.cancelPair()
        .catch(() => undefined);
    },
    [],
  );
  const load = () => {
    setLoadError(null);
    api()
      .phone!.status()
      .then(setStatus)
      .catch((err: unknown) => setLoadError((err as Error)?.message ?? String(err)));
  };
  const pair = () => {
    if (pairing) return;
    setPairing(true);
    setError(null);
    setExpired(false);
    api()
      .phone!.pair()
      .then((s) => {
        hadCode.current = false;
        setStatus(s);
      })
      .catch(setError)
      .finally(() => setPairing(false));
  };
  // The guide asked for a code: make one, once the pane can.
  const pairRef = useRef(pair);
  pairRef.current = pair;
  const ready = Boolean(status);
  useEffect(() => {
    if (!ready) return;
    const take = () => {
      if (!pairingAsked) return;
      pairingAsked = false;
      pairRef.current();
    };
    take();
    window.addEventListener(PAIR_EVENT, take);
    return () => window.removeEventListener(PAIR_EVENT, take);
  }, [ready]);
  const setConnect = (on: boolean) => {
    setConnectError(null);
    if (status) setStatus({ ...status, connect: { ...status.connect, busy: on ? 'on' : 'off' } });
    api()
      .phone!.setConnect(on)
      .then(setStatus)
      .catch((err: unknown) => {
        setConnectError(err);
        load();
      });
  };

  if (!status) {
    return loadError ? (
      <LoadError message={loadError} onRetry={load} />
    ) : (
      <Skeleton rows={3} label="Looking for your phone" />
    );
  }
  const c = status.connect;
  const busy = Boolean(c.busy);
  return (
    <div className="phone-pane">
      <p className="sheet-lede">
        Your phone becomes a remote for this Mac. Claude still runs here, on your plan.
      </p>
      {status.problem && <p className="set-note warn">{status.problem}</p>}
      {status.approval && (
        <ApproveCard approval={status.approval} onDone={setStatus} key={status.approval.invite} />
      )}

      <section className="set-section" aria-label="Pair a phone">
        {status.pairing ? (
          <PairingCard status={status} onChange={setStatus} />
        ) : (
          <div className="set-row">
            <button type="button" className="join small" disabled={pairing} onClick={pair}>
              {pairing
                ? 'Making a code…'
                : status.phones.length
                  ? 'Pair another phone'
                  : 'Pair a phone'}
            </button>
            {expired && (
              <span className="set-note">That code expired. Make a new one when you’re ready.</span>
            )}
          </div>
        )}
        <ErrorNote error={error} />
      </section>

      <GuideList />

      {status.phones.length > 0 && (
        <section className="set-section" aria-labelledby="phone-list-title">
          <h3 id="phone-list-title">Paired phones</h3>
          <ul className="phone-list">
            {status.phones.map((p) => (
              <PhoneRow key={p.id} phone={p} connectOn={c.on} onChange={setStatus} />
            ))}
          </ul>
        </section>
      )}

      <section className="set-section" aria-labelledby="connect-title">
        <div className="connect-row">
          <div>
            <h3 id="connect-title">Connect away from home</h3>
            <p className="set-note">
              Reach this Mac when you’re out, through an encrypted relay that can’t read your loops.
              Free during the beta.
            </p>
          </div>
          <Switch
            checked={c.busy ? c.busy === 'on' : c.on}
            disabled={busy}
            label="Connect away from home"
            onChange={setConnect}
          />
        </div>
        {(c.on || c.busy) && (
          <p className={`connect-status${c.problem ? ' warn' : ''}`} role="status">
            {c.on && c.running && !c.problem && !busy && (
              <i className="dot busy" aria-hidden="true" />
            )}
            {connectLine(c, now)}
          </p>
        )}
        {c.on && !busy && (
          <p className="set-note">
            Turning it off deletes everything this Mac kept in the relay. Your phones keep working
            on Wi-Fi.
          </p>
        )}
        <ErrorNote error={connectError} />
      </section>
    </div>
  );
}
