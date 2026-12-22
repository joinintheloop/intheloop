import { useId, useState } from 'react';
import type { InLoopApi, ProjectSummary } from '../../shared/ipc';
import { formatWhen } from '../../shared/when';
import { fromFields, suggestTimes, timeProblem, toFields } from './booking-logic';
import { OpenO } from './brand';
import { ErrorNote } from './ErrorNote';
import type { Said } from './PutAway';
import { Sheet, SheetActions } from './Sheet';

/**
 * Moving or cancelling a booked meeting outside a meeting (ADR-145): "Change time" on the loop's
 * page, "Pick a new time" on one that was missed. The calendar follows with one more click, since
 * the app never writes to a calendar itself (ADR-010).
 */

const api = (): InLoopApi => window.inloop;

/** Google's event was made from a link, so nothing we write can reach it. */
const GOOGLE = 'If it’s in Google Calendar, change it there.';

const openInvite = (p: ProjectSummary, id: string, where: 'ics' | 'cancelled') => () =>
  api().addToCalendar(p.name, id, where);

export function moved(p: ProjectSummary, id: string, when: string, again = false): Said {
  return {
    text: `${p.title}: ${again ? 'booked again for' : 'your meeting is now'} ${formatWhen(when, { midSentence: true })}. ${GOOGLE}`,
    actions: [{ label: 'Update your calendar', run: openInvite(p, id, 'ics') }],
  };
}

/** Cancels the next meeting, and says how to undo it. */
export async function cancelMeeting(p: ProjectSummary, say: (s: Said) => void): Promise<void> {
  const id = p.nextMeetingId!;
  const { when } = await api().cancelBooking!(p.name, id);
  const ahead = Date.parse(when) > Date.now();
  say({
    text: ahead
      ? `${p.title}: your meeting ${formatWhen(when, { midSentence: true })} is cancelled. ${GOOGLE}`
      : `${p.title}: nothing is booked now.`,
    ...(ahead && {
      actions: [
        {
          label: 'Undo',
          run: async () => {
            await api().moveBooking!(p.name, id, when);
            say(moved(p, id, when, true));
          },
        },
        { label: 'Take it off your calendar', run: openInvite(p, id, 'cancelled') },
      ],
    }),
  });
}

export function TimeSheet({
  project: p,
  missed,
  say,
  onClose,
}: {
  project: ProjectSummary;
  /** Its time passed without the meeting. */
  missed: boolean;
  say: (s: Said) => void;
  onClose: () => void;
}) {
  const [booked] = useState(() => new Date(p.nextMeeting!));
  const [offers] = useState(() => suggestTimes(booked));
  const start = toFields(missed ? offers[0]! : booked);
  const [day, setDay] = useState(start.day);
  const [time, setTime] = useState(start.time);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const formId = useId();
  const at = fromFields(day, time);
  const same = !missed && at?.getTime() === new Date(booked).setSeconds(0, 0);
  const problem = timeProblem(at);
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      onClose();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };
  const move = () =>
    act(async () => {
      const r = await api().moveBooking!(p.name, p.nextMeetingId!, at!.toISOString());
      say(moved(p, r.id, r.when));
    });
  return (
    <Sheet
      title={missed ? 'Pick a new time' : 'Change the time'}
      className="time-sheet"
      eyebrow={
        <>
          <OpenO size={16} tone="mono" /> {p.title}
        </>
      }
      onClose={onClose}
    >
      <form
        id={formId}
        className="time-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && !problem && !same) void move();
        }}
      >
        <p className="time-now">
          {missed ? 'You missed it' : 'Booked for'} {formatWhen(booked, { midSentence: true })}.
          What Claude prepared is kept for whenever you meet.
        </p>
        <fieldset className="time-offers">
          <legend className="sr-only">Suggested times</legend>
          {offers.map((d) => {
            const f = toFields(d);
            const on = f.day === day && f.time === time;
            return (
              <button
                key={d.getTime()}
                type="button"
                className={`chip-pick${on ? ' on' : ''}`}
                aria-pressed={on}
                onClick={() => {
                  setDay(f.day);
                  setTime(f.time);
                }}
              >
                {formatWhen(d)}
              </button>
            );
          })}
        </fieldset>
        <div className="time-fields">
          <label>
            <span>Day</span>
            <input
              type="date"
              value={day}
              min={toFields(new Date()).day}
              onChange={(e) => setDay(e.target.value)}
            />
          </label>
          <label>
            <span>Time</span>
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
        </div>
        <p className={`time-says${problem ? ' bad' : ''}`} aria-live="polite">
          {problem || (same ? 'That’s when it’s booked now.' : formatWhen(at!))}
        </p>
        <ErrorNote error={error} fallback="Couldn’t change the time. Try again." />
      </form>
      <SheetActions>
        {missed && (
          <button
            type="button"
            className="quiet time-off"
            disabled={busy}
            onClick={() => void act(() => cancelMeeting(p, say))}
          >
            Don’t book another
          </button>
        )}
        <button type="button" className="quiet" onClick={onClose}>
          {missed ? 'Not now' : 'Keep it'}
        </button>
        <button
          type="submit"
          form={formId}
          className="join"
          disabled={Boolean(problem) || same || busy}
          aria-busy={busy || undefined}
        >
          {missed ? 'Book it' : 'Move the meeting'}
        </button>
      </SheetActions>
    </Sheet>
  );
}
