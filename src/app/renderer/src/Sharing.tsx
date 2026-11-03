/**
 * Shared loops in the window (ADR-091), a beta that's off until it's turned on in Settings › Beta.
 * Two people, each on their own Mac, work on one loop through a private GitHub repo: whichever
 * Mac took the meeting does the work, and the other one pulls it in and says so, with a short
 * catch-up meeting to see it.
 *
 * Nothing here is a screen of its own (ui-principles 1): the share sheet opens from a loop's page,
 * joining from the new-loop sheet, and the rest is a line on Home's hero and a card on the loop's
 * page. With the beta off, none of it shows; a loop that was shared says one quiet line.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { colorOf } from '../../../core/appearance';
import { CATCH_UP_MINUTES, initialOf } from '../../../core/sharing/shared';
import type {
  DeviceCode,
  ElsewhereCard,
  InLoopApi,
  Joinable,
  ProjectSummary,
  SharedLoopView,
  SharedPerson,
  SharingAccount,
  WorkItem,
} from '../../shared/ipc';
import { formatDay } from '../../shared/when';
import { OpenO } from './brand';
import { ErrorNote, messageOf } from './ErrorNote';
import { CheckIcon } from './icons';
import { Sheet, SheetActions } from './Sheet';
import {
  cleanLogin,
  joinFrom,
  possessive,
  SHARED_RULE,
  type SharedShow,
  withLine,
  workPaths,
} from './sharing-logic';
import './sharing.css';

const api = (): InLoopApi => window.inloop;

// ── People ───────────────────────────────────────────────────────────────────────────────────

/** One person's disc: their look's colour and their initial, as their tile shows them. */
export function PersonDisc({ person, size = 22 }: { person: SharedPerson; size?: number }) {
  const c = colorOf(person.appearance.color);
  return (
    <span
      className="share-disc"
      title={person.name}
      style={
        {
          '--d': `${size}px`,
          '--c': c.hex,
          '--c-deep': c.deep,
        } as React.CSSProperties
      }
      aria-hidden="true"
    >
      {initialOf(person)}
    </span>
  );
}

/** A few discs, overlapping, like a call's participant stack; "+2" past three. */
export function PersonDiscs({ people, size = 22 }: { people: SharedPerson[]; size?: number }) {
  if (!people.length) return null;
  const shown = people.slice(0, 3);
  return (
    <span className="share-discs" aria-hidden="true">
      {shown.map((p) => (
        <PersonDisc key={p.id} person={p} size={size} />
      ))}
      {people.length > shown.length && (
        <span className="share-disc more" style={{ '--d': `${size}px` } as React.CSSProperties}>
          +{people.length - shown.length}
        </span>
      )}
    </span>
  );
}

// ── On Home's hero ───────────────────────────────────────────────────────────────────────────

/**
 * Under the hero's story, for a shared loop: who it's shared with and what the other Mac is doing,
 * the takeover question when that Mac went quiet, and (on Home's overview) a line when its work
 * came in. Paused (the beta off): the one quiet line.
 */
export function SharedStrip({
  project: p,
  show,
  landing,
  onCatchUp,
}: {
  project: ProjectSummary;
  show: SharedShow;
  /** On the loop's own page the full card says what came in, so the hero doesn't. */
  landing: boolean;
  onCatchUp?: (() => void) | undefined;
}) {
  if (show.kind === 'none') return null;
  if (show.kind === 'paused') return <p className="shared-strip paused">{show.line}</p>;
  return (
    <div className="shared-strip">
      <p className="shared-who">
        <PersonDiscs people={show.others} size={22} />
        <span>{show.line}</span>
        {show.state && !show.takeover && (
          <span className={`shared-state tone-${show.state.tone}`}>
            {show.state.tone === 'busy' ? (
              <OpenO size={12} state="working" tone="mono" />
            ) : (
              <i aria-hidden="true" />
            )}
            {show.state.text}
          </span>
        )}
      </p>
      {show.takeover && <Takeover project={p.name} takeover={show.takeover} />}
      {!landing && show.elsewhere && (
        <p className="shared-came">
          <OpenO size={14} state="close" />
          <span>
            <b>{show.elsewhere.headline}</b>
            {show.elsewhere.summary && <> · {show.elsewhere.summary}</>}
          </span>
          {onCatchUp && (
            <button type="button" className="quiet small" onClick={onCatchUp}>
              Catch up · {CATCH_UP_MINUTES} min
            </button>
          )}
        </p>
      )}
    </div>
  );
}

/** "Sam’s Mac hasn’t finished; take over the work here?" Take over, or Keep waiting. */
function Takeover({
  project,
  takeover,
}: {
  project: string;
  takeover: { person: SharedPerson; mac: string };
}) {
  const [busy, setBusy] = useState<'yes' | 'no' | ''>('');
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState('');
  if (waiting) return null;
  const answer = async (yes: boolean) => {
    setBusy(yes ? 'yes' : 'no');
    setError('');
    try {
      await api().sharing?.takeOver(project, yes);
      if (!yes) setWaiting(true);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy('');
    }
  };
  return (
    <section className="shared-takeover" aria-label="Take over the work">
      <p>
        <b>{possessive(takeover.person.name)} Mac hasn’t finished; take over the work here?</b>{' '}
        <span>
          No word from {takeover.mac} for a while. Claude picks up where it got to, on this Mac.
        </span>
      </p>
      <div className="shared-takeover-actions">
        <button
          type="button"
          className="join small-join"
          aria-busy={busy === 'yes' || undefined}
          disabled={Boolean(busy)}
          onClick={() => void answer(true)}
        >
          Take over
        </button>
        <button
          type="button"
          className="quiet"
          aria-busy={busy === 'no' || undefined}
          disabled={Boolean(busy)}
          onClick={() => void answer(false)}
        >
          Keep waiting
        </button>
      </div>
      <ErrorNote error={error} fallback="Couldn’t answer that. Try again." />
    </section>
  );
}

// ── On the loop's page ───────────────────────────────────────────────────────────────────────

/**
 * Done on another Mac: the headline, what changed in a line, what was built and decided, the new
 * work (with its New mark), and a catch-up meeting to see it, or Dismiss.
 */
export function ElsewhereCardView({
  project,
  card,
  work,
  onCatchUp,
  onWork,
}: {
  project: string;
  card: ElsewhereCard;
  /** The loop's work, to name the new pieces. */
  work: WorkItem[] | null | undefined;
  onCatchUp?: (() => void) | undefined;
  onWork?: ((path?: string) => void) | undefined;
}) {
  const [gone, setGone] = useState(false);
  if (gone) return null;
  const titleOf = (path: string) =>
    work?.find((w) => w.path === path)?.title ??
    path.replace(/\/index\.html$|\.(slides\.md|html|md|csv)$/, '').replace(/[-_]/g, ' ');
  const dismiss = () => {
    setGone(true);
    void api()
      .sharing?.seen(project)
      .catch(() => setGone(false));
  };
  return (
    <section className="elsewhere" aria-labelledby="elsewhere-title">
      <OpenO size={220} className="oo-field elsewhere-field" />
      <div className="elsewhere-head">
        <PersonDisc person={card.person} size={34} />
        <div>
          <p className="elsewhere-eyebrow">
            Done on {possessive(card.person.name)} Mac · {formatDay(card.at)}
          </p>
          <h2 id="elsewhere-title">{card.headline}</h2>
        </div>
      </div>
      {card.summary && <p className="elsewhere-summary">{card.summary}</p>}
      {!card.finished && (
        <p className="elsewhere-note">
          <OpenO size={13} state="working" tone="mono" /> {card.mac} is still working on it; more
          comes in when it’s done.
        </p>
      )}
      {(card.built.length > 0 || card.decisions.length > 0) && (
        <div className="elsewhere-cols">
          {card.built.length > 0 && (
            <div>
              <h3>Built</h3>
              <ul>
                {card.built.slice(-4).map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </div>
          )}
          {card.decisions.length > 0 && (
            <div>
              <h3>Decided</h3>
              <ul>
                {card.decisions.slice(0, 4).map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      {card.work.length > 0 && (
        <ul className="elsewhere-work" aria-label="New work">
          {workPaths(card.work)
            .slice(0, 5)
            .map((path) => (
              <li key={path}>
                <button
                  type="button"
                  className="elsewhere-piece"
                  disabled={!onWork}
                  onClick={() => onWork?.(path)}
                >
                  {titleOf(path)}
                  <span className="new-pill">New</span>
                </button>
              </li>
            ))}
        </ul>
      )}
      <div className="elsewhere-actions">
        {onCatchUp && (
          <button type="button" className="join" onClick={onCatchUp}>
            Catch up · {CATCH_UP_MINUTES} min
          </button>
        )}
        <button type="button" className="quiet" onClick={dismiss}>
          Dismiss
        </button>
        <span className="elsewhere-hint">
          A short meeting: Claude shows you what changed and why.
        </span>
      </div>
    </section>
  );
}

/** The loop page's bar: Share… for a loop on this Mac only, or who it's shared with. */
export function ShareButton({
  project: p,
  show,
  onOpen,
}: {
  project: ProjectSummary;
  show: SharedShow;
  onOpen: () => void;
}) {
  if (show.kind === 'paused') return null;
  if (show.kind === 'live')
    return (
      <button type="button" className="quiet small share-open" onClick={onOpen}>
        <PersonDiscs people={show.others} size={18} />
        {show.others.length ? 'Shared' : 'Invited'}
      </button>
    );
  return (
    <button
      type="button"
      className="quiet small share-open"
      onClick={onOpen}
      title={`Work on ${p.title} with someone else, each on your own Mac`}
    >
      <ShareGlyph />
      Share…
    </button>
  );
}

const ShareGlyph = () => (
  <svg className="share-glyph" viewBox="0 0 16 16" width={14} height={14} aria-hidden="true">
    <circle cx={5.4} cy={6} r={2.4} />
    <circle cx={11} cy={6} r={2.4} />
    <path d="M1.6 13.6C1.9 11.4 3.4 10.2 5.4 10.2S8.9 11.4 9.2 13.6M8.2 10.6C8.9 10.3 9.9 10.2 11 10.2 13 10.2 14.1 11.4 14.4 13.6" />
  </svg>
);

// ── Signing in to GitHub ─────────────────────────────────────────────────────────────────────

type SignInState =
  | { step: 'choose' }
  | { step: 'code'; code: DeviceCode }
  | { step: 'busy' }
  | { step: 'failed'; message: string };

/**
 * GitHub sign-in, in place inside a sheet: a code to type at github.com/login/device, or the
 * GitHub CLI's login reused. A build with neither says so plainly.
 */
export function GitHubSignIn({
  account,
  onSignedIn,
  why,
}: {
  account: SharingAccount;
  onSignedIn: (a: SharingAccount) => void;
  /** What signing in is for, in a sentence. */
  why: string;
}) {
  const [state, setState] = useState<SignInState>({ step: 'choose' });
  const [copied, setCopied] = useState(false);
  const done = useRef(onSignedIn);
  done.current = onSignedIn;
  useEffect(() => {
    return api().onEvent((e) => {
      if (e.type !== 'sharing-signin') return;
      if (e.status === 'done') {
        void api()
          .sharing?.account()
          .then((a) => done.current(a));
      } else
        setState({
          step: 'failed',
          message:
            e.message ??
            (e.status === 'expired'
              ? 'The code ran out before GitHub heard from you. Get a new one.'
              : 'GitHub didn’t sign you in. Try again.'),
        });
    });
  }, []);
  // Leaving while a code is up stops the wait for it.
  const waiting = state.step === 'code';
  useEffect(() => {
    if (!waiting) return;
    return () => {
      void api().sharing?.cancelSignIn();
    };
  }, [waiting]);

  const start = async (how: 'device' | 'gh') => {
    setState({ step: 'busy' });
    try {
      const r = await api().sharing!.signIn(how);
      if ('userCode' in r) setState({ step: 'code', code: r });
      else if (r.signedIn) onSignedIn(r);
      else setState({ step: 'failed', message: 'GitHub didn’t sign you in. Try again.' });
    } catch (e) {
      setState({ step: 'failed', message: messageOf(e) });
    }
  };
  const copy = async (code: string) => {
    await navigator.clipboard.writeText(code).catch(() => undefined);
    setCopied(true);
  };

  if (state.step === 'code') {
    const { code } = state;
    return (
      <div className="gh-code" aria-live="polite">
        <p className="gh-code-step">Type this code at GitHub</p>
        <p className="gh-code-value">{code.userCode}</p>
        <div className="gh-code-actions">
          <button type="button" className="quiet small" onClick={() => void copy(code.userCode)}>
            {copied ? (
              <>
                <CheckIcon size={12} /> Copied
              </>
            ) : (
              'Copy'
            )}
          </button>
          <a
            className="gh-open"
            href={code.verificationUri}
            target="_blank"
            rel="noreferrer"
            onClick={() => void copy(code.userCode)}
          >
            Open {code.verificationUri.replace(/^https?:\/\//, '')}{' '}
            <span aria-hidden="true">↗</span>
          </a>
        </div>
        <p className="gh-code-wait">
          <OpenO size={14} state="working" tone="mono" />
          Waiting for GitHub… this finishes by itself once you approve it there.
        </p>
        <button
          type="button"
          className="link gh-code-cancel"
          onClick={() => {
            void api().sharing?.cancelSignIn();
            setState({ step: 'choose' });
          }}
        >
          Cancel
        </button>
      </div>
    );
  }

  const none = !account.deviceFlow && !account.gh;
  return (
    <div className="gh-signin">
      <span className="gh-mark" aria-hidden="true">
        <GitHubMark />
      </span>
      <div className="gh-signin-body">
        <h3 className="gh-signin-title">Sign in to GitHub</h3>
        <p>{why}</p>
        {none ? (
          <p className="gh-none">
            GitHub sign-in isn’t set up in this build. If you use the GitHub CLI, run{' '}
            <code>gh auth login</code> in Terminal, then come back here.
          </p>
        ) : (
          <div className="gh-signin-actions">
            {account.deviceFlow && (
              <button
                type="button"
                className="primary"
                aria-busy={state.step === 'busy' || undefined}
                disabled={state.step === 'busy'}
                onClick={() => void start('device')}
              >
                Sign in with GitHub
              </button>
            )}
            {account.gh && (
              <button
                type="button"
                className={account.deviceFlow ? 'quiet' : 'primary'}
                aria-busy={(!account.deviceFlow && state.step === 'busy') || undefined}
                disabled={state.step === 'busy'}
                onClick={() => void start('gh')}
              >
                Use your GitHub CLI login
              </button>
            )}
          </div>
        )}
        {state.step === 'failed' && <ErrorNote error={state.message} />}
      </div>
    </div>
  );
}

const GitHubMark = () => (
  <svg viewBox="0 0 16 16" width={22} height={22} aria-hidden="true">
    <path
      fill="currentColor"
      d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"
    />
  </svg>
);

/** The account, loaded when a sheet opens; `null` when it couldn't be read. */
function useAccount(): [SharingAccount | null | undefined, (a: SharingAccount) => void] {
  const [account, setAccount] = useState<SharingAccount | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void api()
      .sharing?.account()
      .then(
        (a) => alive && setAccount(a),
        () => alive && setAccount(null),
      );
    return () => {
      alive = false;
    };
  }, []);
  return [account, setAccount];
}

function SheetWait({ label }: { label: string }) {
  return (
    <p className="share-wait" role="status">
      <OpenO size={18} state="working" tone="mono" />
      {label}
    </p>
  );
}

// ── The share sheet ──────────────────────────────────────────────────────────────────────────

/**
 * Share with…: sign in to GitHub if needed, a GitHub username, what's shared and what stays here,
 * and Share. Shared already: who's in it, who's invited, and inviting one more.
 */
export function ShareSheet({
  project: p,
  onClose,
}: {
  project: ProjectSummary;
  onClose: () => void;
}) {
  const [account, setAccount] = useAccount();
  const [view, setView] = useState<SharedLoopView | undefined>(
    p.shared?.sync.state === 'paused' ? undefined : p.shared,
  );
  const [who, setWho] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const login = cleanLogin(who);
  const send = async () => {
    if (!login || busy) return;
    setBusy(true);
    setError('');
    try {
      const s = api().sharing!;
      setView(await (view ? s.invite(p.name, login) : s.share(p.name, login)));
      setWho('');
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const shared = Boolean(view);
  return (
    <Sheet
      title={shared ? withLine(view!) : 'Share with…'}
      className="loop-sheet share-sheet"
      eyebrow={
        <>
          <OpenO size={16} tone="mono" /> {p.title} <span className="beta-pill">Beta</span>
        </>
      }
      onClose={onClose}
    >
      <p className="share-lede">
        {shared
          ? 'Each of you works on your own Mac, and the loop stays in step through GitHub.'
          : `Work on this loop with someone else, each on your own Mac. ${SHARED_RULE}`}
      </p>
      <div className="share-paper">
        {account === undefined ? (
          <SheetWait label="Checking GitHub…" />
        ) : account === null ? (
          <ErrorNote error="Couldn’t check your GitHub sign-in. Close this and try again." />
        ) : !account.signedIn ? (
          <GitHubSignIn
            account={account}
            onSignedIn={setAccount}
            why="The loop is kept in a private repo on your GitHub, and the person you share it with is invited to it. Nobody else can see it."
          />
        ) : (
          <>
            {view && <Members view={view} />}
            {(!view || view.owner) && (
              <form
                className="share-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void send();
                }}
              >
                <label htmlFor="share-who" className="share-ask">
                  {view ? 'Invite someone else' : 'Who do you want to work with?'}
                </label>
                <div className="share-field">
                  <span aria-hidden="true">@</span>
                  <input
                    id="share-who"
                    value={who}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Their GitHub username"
                    onChange={(e) => setWho(e.target.value)}
                  />
                </div>
                <p className="share-hint">
                  {who.trim() && !login
                    ? 'That isn’t a GitHub username: letters, numbers and single dashes.'
                    : 'They get an invite from GitHub, then join from In the Loop on their Mac.'}
                </p>
              </form>
            )}
            {!view && <WhatsShared />}
            <p className="share-account">
              Signed in to GitHub as <b>@{account.login}</b>
            </p>
            <ErrorNote error={error} fallback="Couldn’t share it. Try again." />
          </>
        )}
      </div>
      <SheetActions>
        <button type="button" className="quiet" onClick={onClose}>
          {shared ? 'Done' : 'Cancel'}
        </button>
        {account?.signedIn && (!view || view.owner) && (
          <button
            type="button"
            className="join"
            disabled={!login || busy}
            aria-busy={busy || undefined}
            onClick={() => void send()}
          >
            {busy ? (view ? 'Inviting…' : 'Sharing…') : view ? 'Invite' : 'Share'}
          </button>
        )}
      </SheetActions>
    </Sheet>
  );
}

/** What goes to GitHub, and what never leaves this Mac. */
function WhatsShared() {
  return (
    <div className="share-what">
      <div>
        <h3>Shared</h3>
        <ul>
          <li>The plan and the charter</li>
          <li>Decisions and feedback</li>
          <li>The work Claude makes</li>
          <li>Meeting notes</li>
        </ul>
      </div>
      <div>
        <h3>Stays on this Mac</h3>
        <ul>
          <li>What was said: transcripts</li>
          <li>What Claude remembers about you</li>
          <li>Your settings</li>
        </ul>
      </div>
    </div>
  );
}

function Members({ view }: { view: SharedLoopView }) {
  return (
    <section className="share-members" aria-label="Who’s in it">
      <ul>
        {view.members.map((m) => (
          <li key={m.id}>
            <PersonDisc person={m} size={30} />
            <span className="share-member">
              <b>
                {m.name}
                {m.you && <span className="share-you"> (you)</span>}
              </b>
              {m.github && <small>@{m.github}</small>}
            </span>
            {view.owner && m.you && <span className="share-role">Shared it</span>}
          </li>
        ))}
        {(view.invited ?? []).map((g) => (
          <li key={g} className="invited">
            <span className="share-disc pending" aria-hidden="true">
              @
            </span>
            <span className="share-member">
              <b>@{g}</b>
              <small>Invited; hasn’t joined yet</small>
            </span>
          </li>
        ))}
      </ul>
      <p className="share-rule">
        <OpenO size={14} state="close" /> {SHARED_RULE}
      </p>
      {view.url && (
        <p className="share-repo">
          On GitHub:{' '}
          <a href={view.url} target="_blank" rel="noreferrer">
            {view.repo}
          </a>
        </p>
      )}
    </section>
  );
}

// ── Joining ──────────────────────────────────────────────────────────────────────────────────

/**
 * Join a shared loop: invitations waiting for you and shared loops you can reach, or an invite
 * link pasted. Joining brings the loop to this Mac and opens it.
 */
export function JoinSheet({
  onClose,
  onJoined,
}: {
  onClose: () => void;
  onJoined: (p: ProjectSummary) => void;
}) {
  const [account, setAccount] = useAccount();
  const [list, setList] = useState<Joinable[] | null | undefined>(undefined);
  const [pasted, setPasted] = useState('');
  const [joining, setJoining] = useState<string>('');
  const [error, setError] = useState('');
  const signedIn = Boolean(account?.signedIn);
  useEffect(() => {
    if (!signedIn) return;
    let alive = true;
    void api()
      .sharing?.joinable()
      .then(
        (j) => alive && setList(j),
        () => alive && setList(null),
      );
    return () => {
      alive = false;
    };
  }, [signedIn]);
  const from = joinFrom(pasted);
  const join = useCallback(
    async (key: string, what: { invitation?: string; repo?: string; link?: string }) => {
      setJoining(key);
      setError('');
      try {
        onJoined(await api().sharing!.join(what));
      } catch (e) {
        setError(messageOf(e));
        setJoining('');
      }
    },
    [onJoined],
  );
  return (
    <Sheet
      title="Join a shared loop"
      className="loop-sheet share-sheet join-sheet"
      eyebrow={
        <>
          <OpenO size={16} tone="mono" /> Shared loops <span className="beta-pill">Beta</span>
        </>
      }
      onClose={onClose}
    >
      <p className="share-lede">
        Someone shared a loop with you. Join it and it opens here, with everything done so far.{' '}
        {SHARED_RULE}
      </p>
      <div className="share-paper">
        {joining ? (
          <div className="join-progress" role="status">
            <OpenO size={44} state="working" />
            <p>
              <b>Bringing the loop to this Mac…</b>
              <span>The plan, the work and the notes so far. It opens when it’s here.</span>
            </p>
          </div>
        ) : account === undefined ? (
          <SheetWait label="Checking GitHub…" />
        ) : account === null ? (
          <ErrorNote error="Couldn’t check your GitHub sign-in. Close this and try again." />
        ) : !account.signedIn ? (
          <GitHubSignIn
            account={account}
            onSignedIn={setAccount}
            why="Shared loops live in a private GitHub repo. Sign in to see the ones shared with you."
          />
        ) : (
          <>
            {list === undefined ? (
              <SheetWait label="Looking for loops shared with you…" />
            ) : list && list.length > 0 ? (
              <ul className="join-list">
                {list.map((j) => (
                  <li key={j.invitation ?? j.repo} className="join-item">
                    <span className="join-from" aria-hidden="true">
                      {(j.from.name ?? j.from.login)[0]?.toUpperCase()}
                    </span>
                    <span className="join-what">
                      <b>{j.title ?? j.repo.split('/')[1]}</b>
                      <small>
                        {j.invitation
                          ? `${j.from.name ?? `@${j.from.login}`} invited you`
                          : `Shared by ${j.from.name ?? `@${j.from.login}`}`}
                        {j.at && ` · ${formatDay(j.at)}`}
                      </small>
                    </span>
                    <button
                      type="button"
                      className="primary small-join"
                      onClick={() =>
                        void join(
                          j.invitation ?? j.repo,
                          j.invitation ? { invitation: j.invitation } : { repo: j.repo },
                        )
                      }
                    >
                      Join
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="join-none">
                {list === null
                  ? 'Couldn’t look on GitHub just now. You can still paste the link below.'
                  : `Nothing shared with @${account.login} yet. Ask them to share the loop with that username, or paste their link.`}
              </p>
            )}
            <form
              className="share-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (from) void join('pasted', from);
              }}
            >
              <label htmlFor="join-link" className="share-ask small">
                Or paste the invite link
              </label>
              <div className="share-field wide">
                <input
                  id="join-link"
                  value={pasted}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="github.com/sam/our-loop, or the link they sent"
                  onChange={(e) => setPasted(e.target.value)}
                />
                <button type="submit" className="quiet small" disabled={!from}>
                  Join
                </button>
              </div>
            </form>
            <p className="share-account">
              Signed in to GitHub as <b>@{account.login}</b>
            </p>
          </>
        )}
        <ErrorNote error={error} fallback="Couldn’t join it. Try again." />
      </div>
      <SheetActions>
        <button type="button" className="quiet" onClick={onClose}>
          {joining ? 'Close' : 'Cancel'}
        </button>
      </SheetActions>
    </Sheet>
  );
}

/** The new-loop sheet's way in: "A shared loop", beside the starting points. */
export function JoinCard({ onJoin, index }: { onJoin: () => void; index: number }) {
  return (
    <button
      type="button"
      className="start-card join-entry"
      style={{ '--i': index } as React.CSSProperties}
      onClick={onJoin}
    >
      <span className="start-tile tone-amber join-tile" aria-hidden="true">
        <i className="join-dot a" />
        <i className="join-dot b" />
      </span>
      <span className="start-card-text">
        <span className="start-card-title">
          A shared loop <span className="beta-pill">Beta</span>
        </span>
        <span className="start-card-promise">Join a loop someone shared with you.</span>
        <span className="start-card-after">Each of you on your own Mac</span>
      </span>
    </button>
  );
}
