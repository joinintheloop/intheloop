import { useEffect, useRef, useState } from 'react';
import {
  isRole,
  isStep,
  ROLE_INFO,
  type Role,
  STEP_INFO,
  type Step,
} from '../../../core/project/role-info';
import type { Ask } from '../../shared/ipc';
import { OpenO } from './brand';
import { Rhythm, StepLoop } from './glyphs';

/**
 * The kickoff's two big choices, drawn as what they are (ADR-055, Oct 31 addendum): who Claude
 * is to you, as five role cards like hiring for a project, and how far it goes before checking
 * in, as stops along the loop. Both are the meeting's ordinary choice card underneath: click a
 * card, press its number, or say it, and the same answer goes back. Picking closes the loop on
 * the card (the brand's gesture); reduced motion makes that a fade.
 */

type Choice = Extract<Ask, { kind: 'choice' }>;
type Option = Choice['options'][number] & { recommended?: boolean };

/** Which picker a choice is, by its options: all roles, all step sizes, or neither. */
export function pickerFor(ask: Ask | null): 'role' | 'step' | null {
  if (ask?.kind !== 'choice' || ask.options.length < 2) return null;
  if (ask.options.every((o) => isRole(o.id))) return 'role';
  if (ask.options.every((o) => isStep(o.id))) return 'step';
  return null;
}

interface PickerProps {
  ask: Choice;
  /** The option being sent (clicked, or picked by its number key). */
  chosen: string;
  answering: boolean;
  onPick: (id: string) => void;
  /** For the step card: the step the role they picked brings, when no option says. */
  suggest?: string | undefined;
  foot: React.ReactNode;
}

/** "What is your role?" with "your" set in italics (the owner: not all caps, but the emphasis). */
function withYour(q: string): React.ReactNode {
  const m = /\byour\b/i.exec(q);
  if (!m) return q;
  return (
    <>
      {q.slice(0, m.index)}
      <em className="pick-your">{m[0]}</em>
      {q.slice(m.index + m[0].length)}
    </>
  );
}

/**
 * Your role, as one row from the least work for you to the most, that scrolls sideways: the next
 * card shows in part so it's plain there's more (the owner, Nov 7). The suggestion is ringed. Each
 * card is the role's name, one line and how often Claude checks in; nothing else, so it fits.
 */
export function RolePicker({ ask, chosen, answering, onPick, foot }: PickerProps) {
  const options = ask.options as Option[];
  // When every card fits, they share the row and nothing fades; when they don't, the row scrolls
  // and fades at the edge with more to come (ADR-106).
  const row = useRef<HTMLElement>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const look = () => setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
    look();
    const ro = new ResizeObserver(look);
    ro.observe(el);
    el.addEventListener('scroll', look, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener('scroll', look);
    };
  }, []);
  return (
    <div className="pick pick-role">
      <header className="pick-head">
        <p className="pick-eyebrow">
          <OpenO size={18} state="rest" /> Your first meeting
        </p>
        <h2 className="pick-q">{withYour(ask.question)}</h2>
      </header>
      <div className="role-row">
        {/* Tabbing through the cards scrolls the row to each one. */}
        <section
          ref={row}
          className={`role-cards${more ? ' more' : ''}`}
          aria-label="Roles, from least work for you to most"
        >
          {options.map((o, i) => {
            if (!isRole(o.id)) return null;
            const r = ROLE_INFO[o.id as Role];
            const on = chosen === o.id;
            return (
              <button
                key={o.id}
                type="button"
                className={`role-card${o.recommended ? ' recommended' : ''}${on ? ' picked' : ''}${chosen && !on ? ' other' : ''}`}
                aria-keyshortcuts={i < 9 ? String(i + 1) : undefined}
                aria-pressed={on || undefined}
                aria-busy={(answering && on) || undefined}
                aria-label={`${i + 1}: ${o.label}${o.recommended ? ', suggested' : ''}. ${o.detail ?? r.you.line} Checks in: ${r.card.checks}.`}
                disabled={answering}
                style={{ '--i': i } as React.CSSProperties}
                onClick={() => onPick(o.id)}
              >
                <span className="role-top">
                  <span className="role-key" aria-hidden="true">
                    {i + 1}
                  </span>
                  {o.recommended && <span className="role-badge">Suggested</span>}
                  {on && <OpenO className="role-done" size={28} state="close" play={o.id} />}
                </span>
                <span className="role-name">{o.label}</span>
                <span className="role-line">{o.detail ?? r.you.line}</span>
                <span className="role-checks">
                  <Rhythm n={r.rhythm} /> {r.card.checks}
                </span>
              </button>
            );
          })}
        </section>
      </div>
      {foot}
    </div>
  );
}

export function StepPicker({ ask, chosen, answering, onPick, suggest, foot }: PickerProps) {
  const options = ask.options as Option[];
  const [hover, setHover] = useState<string>();
  const recommended = options.find((o) => o.recommended)?.id ?? suggest;
  // Claude starts at the suggestion, and the dot travels to what you pick.
  const at = chosen || hover || recommended;
  // Shown in the arc's order (small, a day, the whole way), with the keys as the card numbers.
  const order = [...options].sort(
    (a, b) => ['small', 'day', 'v1'].indexOf(a.id) - ['small', 'day', 'v1'].indexOf(b.id),
  );
  return (
    <div className="pick pick-step">
      <div className="step-art">
        <StepLoop at={at} closing={chosen === 'v1'} />
        {at && isStep(at) && (
          <span className="step-centre" aria-hidden="true">
            <span className="step-centre-kicker">Checks in after</span>
            {STEP_INFO[at].short}
          </span>
        )}
      </div>
      <div className="step-side">
        <header className="pick-head">
          <p className="pick-eyebrow">
            <OpenO size={18} state="rest" /> Your first meeting
          </p>
          <h2 className="pick-q">{ask.question}</h2>
          <p className="pick-sub">
            The bigger the step, the more Claude gets done between meetings.
          </p>
        </header>
        <div className="step-rows">
          {order.map((o) => {
            if (!isStep(o.id)) return null;
            const i = options.indexOf(o);
            const on = chosen === o.id;
            return (
              <button
                key={o.id}
                type="button"
                className={`step-row${o.id === recommended ? ' recommended' : ''}${on ? ' picked' : ''}${chosen && !on ? ' other' : ''}`}
                aria-keyshortcuts={String(i + 1)}
                aria-pressed={on || undefined}
                aria-busy={(answering && on) || undefined}
                disabled={answering}
                onMouseEnter={() => setHover(o.id)}
                onMouseLeave={() => setHover(undefined)}
                onFocus={() => setHover(o.id)}
                onBlur={() => setHover(undefined)}
                onClick={() => onPick(o.id)}
              >
                <span className="step-key" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="step-text">
                  <span className="step-label">
                    {STEP_INFO[o.id as Step].label}
                    {o.id === recommended && <span className="role-badge inline">Suggested</span>}
                  </span>
                  <span className="step-line">{STEP_INFO[o.id as Step].line}</span>
                </span>
              </button>
            );
          })}
        </div>
        {foot}
      </div>
    </div>
  );
}
