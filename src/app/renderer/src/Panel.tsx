/**
 * The meeting's one side panel (ui-principles rule 4): Chat and Agenda, one tab at a time. And
 * the stage's way to go next (#36). Chat is Meet's in-call chat: Claude's messages, yours, and
 * the box to type in, which is how a meeting without a mic is held (#25).
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { type Line, nearBottom } from '../../shared/chat';
import type { MeetingPlanView } from '../../shared/ipc';
import { finishArmed } from '../../shared/meeting-ui';
import { backLabel, nextLabel, type Step } from '../../shared/nav';
import { ChevronIcon, CloseIcon, PlayIcon } from './icons';
import { scrollBehavior } from './motion';

export type { Line };
export type PanelTab = 'chat' | 'agenda';

export function SidePanel(props: {
  open: boolean;
  tab: PanelTab;
  onTab: (t: PanelTab) => void;
  onClose: () => void;
  /** No plan yet: the Agenda tab isn't there (nothing sits there empty). */
  hasAgenda: boolean;
  chat: React.ReactNode;
  agenda: React.ReactNode;
  foot?: React.ReactNode;
}) {
  const tab = props.hasAgenda ? props.tab : 'chat';
  const id = useId();
  const tabs: PanelTab[] = props.hasAgenda ? ['chat', 'agenda'] : ['chat'];
  // Tabs as the WAI pattern has them: one tab stop, ←/→ (and Home/End) move between them.
  const onTabKey = (e: React.KeyboardEvent) => {
    const at = tabs.indexOf(tab);
    const to =
      e.key === 'ArrowRight'
        ? (at + 1) % tabs.length
        : e.key === 'ArrowLeft'
          ? (at - 1 + tabs.length) % tabs.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? tabs.length - 1
              : -1;
    if (to < 0) return;
    // The meeting's own ←/→ (next and back) don't run as well.
    e.preventDefault();
    e.stopPropagation();
    props.onTab(tabs[to]!);
    requestAnimationFrame(() => document.getElementById(`${id}-${tabs[to]}`)?.focus());
  };
  const tabButton = (t: PanelTab, label: string) => (
    <button
      type="button"
      role="tab"
      id={`${id}-${t}`}
      aria-selected={tab === t}
      aria-controls={`${id}-panel`}
      tabIndex={tab === t ? 0 : -1}
      className={tab === t ? 'on' : ''}
      onClick={() => props.onTab(t)}
    >
      {label}
    </button>
  );
  return (
    <aside className={`panel${props.open ? '' : ' closed'}`} aria-label="Side panel">
      <div className="panel-head">
        <div className="panel-tabs" role="tablist" aria-label="Side panel" onKeyDown={onTabKey}>
          {tabButton('chat', 'Chat')}
          {props.hasAgenda && tabButton('agenda', 'Agenda')}
        </div>
        <button
          type="button"
          className="panel-close icon-only"
          aria-label="Close the side panel (⌥⌘C)"
          data-tip="Close"
          data-tip-key="⌥⌘C"
          onClick={props.onClose}
        >
          <CloseIcon />
        </button>
      </div>
      <div
        className="panel-body"
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-${tab}`}
      >
        {tab === 'chat' ? props.chat : props.agenda}
      </div>
      {props.foot}
    </aside>
  );
}

/** The conversation as chat: Claude on the left, you on the right, notes in between. */
export function Chat(props: {
  lines: Line[];
  onPlay: (text: string) => void;
  draft: string;
  onDraft: (s: string) => void;
  onSend: (text: string) => void;
  placeholder: string;
  box: React.RefObject<HTMLTextAreaElement | null>;
  canType: boolean;
  /** What you pointed at, riding in the composer like an attachment (#20). */
  attachment?: React.ReactNode;
  /** The decision on stage, if any: a new one scrolls the chat to its question (Codex 27). */
  askId?: string;
  /** Sends a message that failed again. */
  onRetry?: (id: string) => void;
}) {
  const log = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  // The chat follows new messages only while you're at the bottom; scrolled up to read, it stays
  // put and says there's something new (Codex 27).
  const following = useRef(true);
  const [unseen, setUnseen] = useState(false);
  const toEnd = (smooth: boolean) => {
    following.current = true;
    setUnseen(false);
    // Braces matter: newer Chromium returns a Promise from scrollIntoView, and React treats an
    // effect's return value as its cleanup function.
    void end.current?.scrollIntoView({
      behavior: smooth ? scrollBehavior() : 'auto',
      block: 'end',
    });
  };
  // Opening the chat starts at the newest message.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on mount
  useLayoutEffect(() => {
    toEnd(false);
  }, []);
  const last = props.lines.at(-1);
  const count = props.lines.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: on a new line or a new decision
  useEffect(() => {
    // Your own message always shows: you just sent it.
    if (following.current || (last?.who === 'you' && last.status === 'sending')) {
      toEnd(true);
    } else if (count) {
      setUnseen(true);
    }
  }, [count, props.askId]);
  const onScroll = () => {
    const el = log.current;
    if (!el) return;
    following.current = nearBottom(el);
    if (following.current) setUnseen(false);
  };
  const send = () => {
    if (!props.draft.trim()) return;
    props.onSend(props.draft);
    props.onDraft('');
  };
  return (
    <>
      <div
        ref={log}
        className="chat"
        role="log"
        aria-live="polite"
        aria-label="Chat"
        onScroll={onScroll}
      >
        {props.lines.length === 0 && (
          <p className="chat-empty">Claude's messages will show up here.</p>
        )}
        {props.lines.map((l, i) =>
          l.who === 'note' ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: append-only chat
            <p key={i} className="msg note">
              {l.text}
            </p>
          ) : (
            <div
              // Append-only: a typed message keeps its id; the rest their place.
              key={l.id ?? i}
              className={`msg ${l.who}${l.status ? ` ${l.status}` : ''}`}
            >
              {l.who === 'host' && <span className="msg-who">Claude</span>}
              <p className="msg-text">
                {l.cut ? (
                  <>
                    {l.cut.said}
                    <span className="msg-cut">{l.cut.said ? ' — ' : ''}you cut in</span>
                    {l.cut.unsaid && (
                      <span className="msg-unsaid" title="Not said: you cut in first">
                        {' '}
                        {l.cut.unsaid}
                      </span>
                    )}
                  </>
                ) : (
                  l.text
                )}
                {l.target && !l.target.startsWith('change-') && (
                  <span className="line-target"> pointing at {l.target}</span>
                )}
                {l.who === 'host' && (
                  <button
                    type="button"
                    className="msg-hear"
                    aria-label="Hear this in Claude's voice"
                    onClick={() => props.onPlay(l.text)}
                  >
                    <PlayIcon />
                    Hear
                  </button>
                )}
              </p>
              {l.status === 'sending' && <span className="msg-status">Sending…</span>}
              {l.status === 'failed' && (
                <span className="msg-status failed" role="alert">
                  Couldn't send.{' '}
                  <button
                    type="button"
                    className="link"
                    onClick={() => l.id && props.onRetry?.(l.id)}
                  >
                    Retry
                  </button>
                </span>
              )}
            </div>
          ),
        )}
        <div ref={end} />
        {unseen && (
          <button type="button" className="chat-new" onClick={() => toEnd(true)}>
            New message
            <ChevronIcon dir="down" size={14} />
          </button>
        )}
      </div>
      {props.canType && (
        <form
          className={`type${props.attachment ? ' with-attachment' : ''}`}
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          {props.attachment && <div className="type-attachment">{props.attachment}</div>}
          <textarea
            ref={props.box}
            rows={1}
            value={props.draft}
            onChange={(e) => props.onDraft(e.target.value)}
            onKeyDown={(e) => {
              // Enter sends; Shift+Enter is a new line (and a composing IME keeps its Enter).
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            placeholder={props.placeholder}
            aria-label="Message Claude"
          />
          <button
            type="submit"
            className="send"
            disabled={!props.draft.trim()}
            aria-label="Send (Enter)"
            data-tip="Send"
            data-tip-key="↩"
          >
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <path fill="currentColor" d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2Z" />
            </svg>
          </button>
        </form>
      )}
    </>
  );
}

/** The meeting plan: its goal, its sections, where you are, and a way to jump. */
export function Agenda({
  plan,
  current,
  seen,
  open,
  onPick,
}: {
  plan: MeetingPlanView;
  current: string;
  seen: Set<string>;
  /** Decisions moved past without an answer. */
  open: string[];
  onPick: (id: string) => void;
}) {
  const groups: { section: string; items: MeetingPlanView['segments'] }[] = [];
  for (const s of plan.segments) {
    const section = s.section ?? 'Agenda';
    const g = groups.at(-1);
    if (g && g.section === section) g.items.push(s);
    else groups.push({ section, items: [s] });
  }
  return (
    <nav className="plan" aria-label="Meeting plan">
      <p className="plan-h">This meeting</p>
      {plan.story && <p className="plan-story">{plan.story}</p>}
      {groups.map((g) => (
        <div key={g.section} className="plan-group">
          {groups.length > 1 && <p className="plan-section">{g.section}</p>}
          <ol>
            {g.items.map((s) => {
              const stillOpen = open.includes(s.id);
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    className={`plan-item${s.id === current ? ' now' : seen.has(s.id) ? ' seen' : ''}`}
                    aria-current={s.id === current ? 'step' : undefined}
                    onClick={() => onPick(s.id)}
                  >
                    <span className="plan-dot" aria-hidden="true" />
                    <span className="plan-title">{s.title}</span>
                    {s.kind === 'decision' && (
                      <span className={`plan-tag${stillOpen ? ' open' : ''}`}>
                        {stillOpen ? 'Your call · still open' : 'Your call'}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      ))}
    </nav>
  );
}

/**
 * Next and back in the lane under the stage, like a presenter's pill. The next button says what it
 * does ("Next slide", "Next: Pricing"), so it's never a guess; at the end it finishes the meeting.
 * While Claude talks, a stop button leads the pill (the orb in Claude's tile stops it too).
 */
export function StageNav(props: {
  next: Step;
  back: Step;
  /** The deck on stage, so "Next slide" can say where you are. */
  slide: { n: number; total: number } | null;
  onNext: () => void;
  onBack: () => void;
  /** Past the last section: the pill finishes the meeting instead of a dead "End of agenda". */
  onFinish: () => void;
  /** What the finishing pill says (it wraps up first, then leaves). */
  finishLabel?: string;
  /** Claude is talking or writing: the pill leads with a way to stop it. */
  onStop?: () => void;
  hint: boolean;
  onHintDone: () => void;
  /** A choice is up: next leaves it for later (it waits as "Still your call"). */
  deciding?: boolean;
}) {
  const next = nextLabel(props.next, props.deciding);
  const back = backLabel(props.back);
  // When Next became Finish meeting: the same button, so a press meant for Next can't end it.
  const atEnd = !props.next;
  const endSince = useRef(0);
  useEffect(() => {
    endSince.current = atEnd ? Date.now() : 0;
  }, [atEnd]);
  return (
    <div className="stage-nav">
      {props.hint && (
        <div className="nav-hint" role="status">
          <p>Next stops Claude and moves on.</p>
          <button type="button" className="nav-hint-ok" onClick={props.onHintDone}>
            Got it
          </button>
        </div>
      )}
      <div className="stage-nav-row">
        <div className="nav-pill">
          {props.onStop && (
            <button
              type="button"
              className="nav-stop"
              aria-label="Stop Claude (Esc)"
              data-tip="Stop Claude"
              data-tip-key="Esc"
              onClick={props.onStop}
            >
              <i aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="nav-back"
            disabled={!props.back}
            aria-label={back}
            data-tip={back}
            data-tip-key={props.back ? 'PgUp' : undefined}
            onClick={props.onBack}
          >
            <ChevronIcon dir="left" />
          </button>
          {props.next ? (
            <button
              type="button"
              className="nav-next"
              data-tip="Go next"
              data-tip-key="PgDn"
              onClick={props.onNext}
            >
              <span className="nav-next-label">{next}</span>
              {props.next.kind === 'slide' && props.slide && (
                <span className="nav-of">
                  <span className="sr-only">, slide </span>
                  {props.slide.n}/{props.slide.total}
                </span>
              )}
              <span className="nav-chevron" aria-hidden="true">
                <ChevronIcon dir="right" />
              </span>
            </button>
          ) : (
            <button
              type="button"
              className="nav-next nav-finish"
              onClick={() => {
                if (finishArmed(endSince.current, Date.now())) props.onFinish();
              }}
            >
              <span className="nav-next-label">{props.finishLabel ?? 'Finish meeting'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
