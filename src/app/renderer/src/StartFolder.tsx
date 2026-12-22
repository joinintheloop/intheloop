/**
 * Start from a folder (ADR-146): work the person already has, turned into a loop. One sheet that
 * follows what's happening, not a wizard:
 *
 * - **Look:** what's in the folder by name, and what Claude will read, before anything is read;
 * - **Reading:** how far it has got, with Cancel;
 * - **Draft:** what Claude took it to be and what to talk about first, all of it theirs to change
 *   or drop, then the first meeting.
 *
 * Whatever goes wrong on the way (nothing to read, macOS said no, Claude isn't connected, the plan
 * is used up), it says so and they can still start with the folder shared.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type {
  FolderDraft,
  FolderLook,
  FolderPick,
  FolderProgress,
  FolderReadResult,
  InLoopApi,
  ProjectSummary,
} from '../../shared/ipc';
import { OpenO } from './brand';
import { ErrorNote, errorLine, messageOf } from './ErrorNote';
import { FolderIcon } from './icons';
import { ReadLogList, Usage } from './PastWork';
import { SheetActions } from './Sheet';
import { filesLine, makeOnce, noDraftLine } from './start-folder';

const api = (): InLoopApi => window.inloop;

export type PickedFolder = Extract<FolderPick, { ok: true }>;

type Phase =
  | { kind: 'look'; look?: FolderLook; error?: string }
  | { kind: 'reading'; look?: FolderLook; at?: FolderProgress }
  | { kind: 'draft'; draft: FolderDraft; result: FolderReadResult }
  | { kind: 'none'; result: FolderReadResult };

const TITLE: Record<Phase['kind'], string> = {
  look: 'Before Claude reads it',
  reading: 'Reading your folder',
  draft: 'Is this right?',
  none: 'You can still start',
};
export const FOLDER_TITLE = TITLE.look;

export function StartFolder({
  picked,
  onCreated,
  onCancel,
  onTitle,
  onBusy,
  needsTools,
}: {
  picked: PickedFolder;
  onCreated: (p: ProjectSummary) => void;
  onCancel: () => void;
  /** The sheet's title follows the moment. */
  onTitle?: (title: string) => void;
  /** The loop is being made: the sheet stays up until it is, or it says why not. */
  onBusy?: (busy: boolean) => void;
  /** Apple's command line tools are missing, so a loop can't be made yet. */
  needsTools?: boolean;
}) {
  const [folder, setFolder] = useState(picked);
  const [phase, setPhase] = useState<Phase>({ kind: 'look' });
  const [refused, setRefused] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Answers for a folder, or a step, that's no longer the one on screen are dropped.
  const turn = useRef(0);
  const id = useRef(folder.id);
  id.current = folder.id;

  const [dropped, setDropped] = useState(false);
  const title =
    phase.kind === 'look' && phase.look?.denied
      ? 'In the Loop can’t open it yet'
      : phase.kind === 'look' && phase.look && !phase.look.willRead
        ? 'Nothing to read yet'
        : phase.kind === 'draft' && dropped
          ? 'Your folder, a blank page'
          : TITLE[phase.kind];
  useEffect(() => onTitle?.(title), [title, onTitle]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: on each new moment
  useLayoutEffect(() => {
    document.querySelector('.sf-sheet .sheet-body')?.scrollTo({ top: 0 });
  }, [phase.kind]);
  useEffect(
    () =>
      api().onEvent((e) => {
        if (e.type !== 'folder-start' || e.id !== id.current) return;
        setPhase((p) => (p.kind === 'reading' ? { ...p, at: e } : p));
      }),
    [],
  );
  const [making] = useState(makeOnce);
  // Closing the sheet stops whatever it was doing.
  useEffect(() => {
    making.enter();
    return () => {
      making.leave();
      turn.current++;
      void api()
        .folderStart?.cancel(id.current)
        .catch(() => {});
    };
  }, [making]);
  useEffect(() => {
    onBusy?.(busy);
    return () => onBusy?.(false);
  }, [busy, onBusy]);

  const look = useCallback(async (which: string) => {
    const mine = ++turn.current;
    setPhase({ kind: 'look' });
    try {
      const l = await api().folderStart!.look(which);
      if (turn.current === mine) setPhase({ kind: 'look', look: l });
    } catch (e) {
      if (turn.current === mine) setPhase({ kind: 'look', error: messageOf(e) });
    }
  }, []);
  useEffect(() => void look(folder.id), [folder.id, look]);

  const read = async () => {
    const mine = ++turn.current;
    const seen = phase.kind === 'look' ? phase.look : undefined;
    setError('');
    setPhase({ kind: 'reading', ...(seen && { look: seen }) });
    try {
      const result = await api().folderStart!.read(folder.id);
      if (turn.current !== mine) return;
      setPhase(
        result.draft ? { kind: 'draft', draft: result.draft, result } : { kind: 'none', result },
      );
    } catch (e) {
      if (turn.current !== mine) return;
      setPhase({
        kind: 'none',
        result: { none: 'failed', failed: messageOf(e), read: [], hidden: 0 },
      });
    }
  };

  const cancelRead = () => {
    turn.current++;
    void api()
      .folderStart?.cancel(folder.id)
      .catch(() => {});
    if (phase.kind === 'reading' && phase.look) setPhase({ kind: 'look', look: phase.look });
    else void look(folder.id);
  };

  const another = async () => {
    setRefused('');
    setDropped(false);
    try {
      const p = await api().folderStart!.choose();
      if (!p) return;
      if (p.ok) setFolder(p);
      else setRefused(p.reason);
    } catch (e) {
      setRefused(errorLine(e, 'Couldn’t open the folder window. Try again.'));
    }
  };

  const start = async (draft?: FolderDraft) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await making.run(
        () =>
          api().folderStart!.start(folder.id, {
            title: draft?.title.trim() || folder.name,
            ...(draft && {
              parts: Object.fromEntries(draft.parts.map((p) => [p.field, p.text])),
              agenda: draft.agenda,
            }),
          }),
        onCreated,
      );
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  };

  const tools = needsTools && (
    <p className="start-hint" role="status">
      One thing first: this Mac needs a free tool from Apple. Use Install at the top of this window,
      then come back here.
    </p>
  );
  const problem = <ErrorNote error={error} fallback="Couldn’t start the loop. Try again." />;
  const startAnyway = (label: string, primary: boolean) => (
    <button
      type="button"
      className={primary ? 'join' : 'quiet'}
      disabled={needsTools}
      aria-busy={busy || undefined}
      onClick={() => void start()}
    >
      {label}
    </button>
  );

  if (phase.kind === 'draft')
    return (
      <Draft
        folder={folder}
        draft={phase.draft}
        result={phase.result}
        busy={busy}
        blocked={Boolean(needsTools)}
        dropped={dropped}
        onDrop={setDropped}
        notes={
          <>
            {tools}
            {problem}
          </>
        }
        onStart={(d) => void start(d)}
        onCancel={onCancel}
      />
    );

  if (phase.kind === 'reading') {
    const at = phase.at;
    const drafting = at?.step === 'drafting';
    const of = at?.step === 'reading' ? at.of : undefined;
    return (
      <div className="sp" aria-busy="true">
        <Head folder={folder} />
        <div className="start-paper sp-paper">
          <ol className="sp-steps sf-steps">
            <li className={drafting ? 'done' : 'now'}>
              <span className="sp-step-mark" aria-hidden="true">
                <OpenO size={18} state={drafting ? 'closed' : 'working'} />
              </span>
              Reading the start of {of ? `${of} ${of === 1 ? 'file' : 'files'}` : 'some files'}
              {of ? <span className="sf-count"> · {at!.n} done</span> : null}
            </li>
            <li className={drafting ? 'now' : ''}>
              <span className="sp-step-mark" aria-hidden="true">
                {drafting && <OpenO size={18} state="working" />}
              </span>
              Claude works out what it is, which can take a minute
            </li>
          </ol>
          <p className="sr-only" aria-live="polite">
            {drafting ? 'Claude is working out what it is.' : 'Reading some files.'}
          </p>
          <div className="start-actions">
            <SheetActions>
              <button type="button" className="quiet" onClick={cancelRead}>
                Cancel
              </button>
            </SheetActions>
          </div>
        </div>
      </div>
    );
  }

  if (phase.kind === 'none')
    return (
      <div className="sp">
        <Head folder={folder} />
        <div className="start-paper sp-paper">
          <div className="sf-say" role="status">
            <p>
              <strong>{noDraftLine(phase.result).title}</strong> {noDraftLine(phase.result).line}
            </p>
            <p>
              Start anyway and this loop has your folder to read from. Claude asks what it is in
              your first meeting.
            </p>
          </div>
          <Receipt result={phase.result} />
          {tools}
          {problem}
          <div className="start-actions">
            <SheetActions>
              <button type="button" className="quiet" disabled={busy} onClick={onCancel}>
                Cancel
              </button>
              {phase.result.none === 'failed' && (
                <button type="button" className="quiet" disabled={busy} onClick={() => void read()}>
                  Try again
                </button>
              )}
              {startAnyway('Start first meeting', true)}
            </SheetActions>
          </div>
        </div>
      </div>
    );

  const l = phase.look;
  const empty = l && !l.denied && l.files === 0 && !l.more;
  const canRead = Boolean(l && l.willRead > 0);
  return (
    <div className="sp">
      <Head folder={folder} />
      <div className="start-paper sp-paper">
        <p className="sf-files" aria-live="polite">
          {phase.error ? (
            errorLine(phase.error, 'Couldn’t look in that folder.')
          ) : l ? (
            filesLine(l)
          ) : (
            <>
              <OpenO size={16} state="working" /> Looking at what’s in it. macOS may ask if In the
              Loop can open this folder.
            </>
          )}
        </p>
        {l?.denied && (
          <p className="sp-warn warn">
            <strong>macOS didn’t let In the Loop open this folder.</strong> Allow it in System
            Settings › Privacy &amp; Security › Files and Folders, then try again. Until then Claude
            can’t read it in your meetings either.
          </p>
        )}
        {folder.wide && !l?.denied && (
          <p className="sp-warn warn">
            <strong>This is your whole {folder.name} folder.</strong> A folder inside it, with one
            piece of work, gives Claude a much better start and shares less.
          </p>
        )}
        {(canRead || !l) && !phase.error && (
          <ul className="sf-promises">
            <li>
              <strong>
                Claude reads the start of{' '}
                {l ? (l.willRead === 1 ? 'one file' : `${l.willRead} files`) : 'up to 24 files'}
              </strong>
              , and the names of others, to see what this is. Those words go to Claude on your
              account.
              {l && l.reads.length > 0 && (
                <details className="sf-which">
                  <summary>See which files</summary>
                  <ul>
                    {l.reads.map((f) => (
                      <li key={f}>{f}</li>
                    ))}
                  </ul>
                </details>
              )}
            </li>
            <li>
              <strong>Passwords and keys are left out.</strong> Files named like them are never
              opened, and text that looks like one is hidden first. That can miss some, so take out
              anything very private.
            </li>
            <li>
              <strong>Nothing in the folder changes.</strong> Once you start, this loop’s Claude can
              read all of it when it needs to, never write to it. You can stop sharing it at any
              time.
            </li>
          </ul>
        )}
        {l && !canRead && !l.denied && (
          <p className="sf-say">
            {empty
              ? 'There’s nothing for Claude to read yet. You can choose another folder, or start and add to this one as you go.'
              : 'There’s nothing in it Claude can read for a first draft. You can still start, and tell Claude what it is in your first meeting.'}
          </p>
        )}
        {refused && (
          <p className="sp-warn warn" role="alert">
            {refused}
          </p>
        )}
        {tools}
        {problem}
        <div className="start-actions">
          <SheetActions>
            {folder.wide && canRead && !phase.error ? (
              <button type="button" className="quiet sf-another" disabled={busy} onClick={onCancel}>
                Cancel
              </button>
            ) : (
              <button
                type="button"
                className="quiet sf-another"
                disabled={busy}
                onClick={() => void another()}
              >
                Choose another…
              </button>
            )}
            {l?.denied || phase.error ? (
              <>
                {!phase.error && startAnyway('Start without reading', false)}
                <button
                  type="button"
                  className="join"
                  disabled={busy}
                  onClick={() => void look(folder.id)}
                >
                  Try again
                </button>
              </>
            ) : l && !canRead ? (
              startAnyway('Start first meeting', true)
            ) : (
              <>
                {!folder.wide && startAnyway('Start without reading', false)}
                <button
                  type="button"
                  className={folder.wide ? 'quiet' : 'join'}
                  disabled={!l || busy}
                  onClick={() => void read()}
                >
                  {folder.wide ? 'Read it anyway' : 'Read it'}
                </button>
                {folder.wide && (
                  <button
                    type="button"
                    className="join"
                    disabled={busy}
                    onClick={() => void another()}
                  >
                    Choose a folder inside it…
                  </button>
                )}
              </>
            )}
          </SheetActions>
        </div>
      </div>
    </div>
  );
}

function Head({ folder }: { folder: PickedFolder }) {
  return (
    <header className="sp-hero sf-head">
      <span className="sf-tile" aria-hidden="true">
        <FolderIcon size={24} />
      </span>
      <span className="sf-head-text">
        <span className="sf-name">{folder.name}</span>
        <span className="sf-path" title={folder.path}>
          {folder.path}
        </span>
      </span>
    </header>
  );
}

/** A field as tall as its words: the hidden copy in the CSS sets the height (no field-sizing yet). */
function Grow({
  value,
  max,
  label,
  placeholder,
  onChange,
}: {
  value: string;
  max: number;
  label?: string;
  placeholder?: string;
  onChange: (text: string) => void;
}) {
  return (
    <span className="sf-grow" data-text={`${value} `}>
      <textarea
        rows={1}
        value={value}
        maxLength={max}
        aria-label={label}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value.replace(/\n/g, ' '))}
      />
    </span>
  );
}

/** What was read, kept behind a disclosure, and what it cost. */
function Receipt({ result }: { result: FolderReadResult }) {
  const opened = result.read.filter((e) => !e.skipped).length;
  if (!result.read.length) return null;
  return (
    <details className="pw-log sf-log">
      <summary>
        {result.none === 'failed' ? 'In the Loop opened' : 'Claude read the start of'} {opened}{' '}
        {opened === 1 ? 'file' : 'files'}
        {result.hidden > 0 &&
          ` · ${result.hidden} ${result.hidden === 1 ? 'secret' : 'secrets'} hidden`}
        {result.kept ? ` · ${result.kept} left alone` : ''}
      </summary>
      <ReadLogList entries={result.read} />
      <p className="pw-charter-note">
        {result.usage && (
          <>
            <Usage usage={result.usage} />{' '}
          </>
        )}
        This list is kept on this Mac, in Settings › Past work.
      </p>
    </details>
  );
}

function Draft({
  folder,
  draft: first,
  result,
  busy,
  blocked,
  dropped,
  onDrop,
  notes,
  onStart,
  onCancel,
}: {
  folder: PickedFolder;
  draft: FolderDraft;
  result: FolderReadResult;
  busy: boolean;
  blocked: boolean;
  dropped: boolean;
  onDrop: (dropped: boolean) => void;
  notes: React.ReactNode;
  onStart: (d?: FolderDraft) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(first.title);
  const [parts, setParts] = useState(first.parts);
  // Keyed by where each began, so removing one doesn't move the typing to another.
  const [agenda, setAgenda] = useState(() => first.agenda.map((text, key) => ({ key, text })));
  const formId = useId();
  return (
    <form
      id={formId}
      className="sp sf-draft"
      onSubmit={(e) => {
        e.preventDefault();
        onStart(
          dropped
            ? undefined
            : {
                title,
                parts: parts.filter((p) => p.text.trim()),
                agenda: agenda.map((a) => a.text.trim()).filter(Boolean),
              },
        );
      }}
    >
      <Head folder={folder} />
      <div className="start-paper sp-paper">
        {dropped ? (
          <div className="sf-say" role="status">
            <p>
              <strong>Draft dropped.</strong> This loop starts with your folder and a blank page:
              Claude asks what it is in your first meeting.
            </p>
            <button
              type="button"
              className="start-more-link"
              disabled={busy}
              onClick={() => onDrop(false)}
            >
              Bring the draft back
            </button>
          </div>
        ) : (
          <div className="sf-columns">
            <section className="sf-col" aria-labelledby={`${formId}-what`}>
              <h4 id={`${formId}-what`} className="start-gallery-label">
                What Claude took it to be
              </h4>
              <label className="sf-part">
                <span>Called</span>
                <input value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} />
              </label>
              {parts.map((p) => (
                <div key={p.field} className="sf-part">
                  <span aria-hidden="true">{p.heading}</span>
                  <Grow
                    label={p.heading}
                    value={p.text}
                    max={500}
                    placeholder="Left empty"
                    onChange={(text) =>
                      setParts((all) => all.map((x) => (x.field === p.field ? { ...x, text } : x)))
                    }
                  />
                </div>
              ))}
            </section>
            <section className="sf-col" aria-labelledby={`${formId}-agenda`}>
              <h4 id={`${formId}-agenda`} className="start-gallery-label">
                For your first meeting
              </h4>
              <p className="sf-first">Claude says what it found, then asks what you want next.</p>
              <ul className="sf-agenda">
                {agenda.map((a, i) => (
                  <li key={a.key}>
                    <Grow
                      value={a.text}
                      max={120}
                      label={`Agenda, ${i + 1}`}
                      onChange={(text) =>
                        setAgenda((all) => all.map((x) => (x.key === a.key ? { ...x, text } : x)))
                      }
                    />
                    <button
                      type="button"
                      className="link"
                      aria-label={`Remove “${a.text}”`}
                      onClick={() => setAgenda((all) => all.filter((x) => x.key !== a.key))}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        )}
        <Receipt result={result} />
        {notes}
        <div className="start-actions">
          <SheetActions>
            {!dropped && (
              <button
                type="button"
                className="quiet sf-another"
                disabled={busy}
                onClick={() => onDrop(true)}
              >
                Drop the draft
              </button>
            )}
            <button type="button" className="quiet" disabled={busy} onClick={onCancel}>
              Cancel
            </button>
            <button
              type="submit"
              form={formId}
              className="join"
              disabled={blocked}
              aria-busy={busy || undefined}
            >
              Start first meeting
            </button>
          </SheetActions>
        </div>
      </div>
    </form>
  );
}

/** The New loop sheet's row for it: one more way to start, where the box and the picks are. */
export function FolderRow({ onPicked }: { onPicked: (p: PickedFolder) => void }) {
  const [refused, setRefused] = useState('');
  const [open, setOpen] = useState(false);
  const choose = async () => {
    if (open) return;
    setOpen(true);
    setRefused('');
    try {
      const p = await api().folderStart!.choose();
      if (p?.ok) onPicked(p);
      else if (p) setRefused(p.reason);
    } catch (e) {
      setRefused(errorLine(e, 'Couldn’t open the folder window. Try again.'));
    } finally {
      setOpen(false);
    }
  };
  return (
    <div className="sf-row-wrap">
      <button type="button" className="sf-row" onClick={() => void choose()}>
        <span className="pw-folder-tile" aria-hidden="true">
          <FolderIcon size={20} />
        </span>
        <span className="sf-row-text">
          <span className="sf-row-title">Start from a folder…</span>
          <span className="sf-row-sub">
            Work you already have: documents, slides, spreadsheets, a website, notes
          </span>
        </span>
      </button>
      {refused && (
        <p className="sp-warn warn" role="alert">
          {refused}
        </p>
      )}
    </div>
  );
}
