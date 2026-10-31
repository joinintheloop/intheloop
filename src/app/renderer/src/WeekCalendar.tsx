import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CalendarEvent, ProjectSummary } from '../../shared/ipc';
import {
  addDays,
  fitToWidth,
  isCombined,
  layoutOverlaps,
  openingMinute,
  placeCard,
  startOfDay,
  startOfWeek,
} from './calendar-layout';

/**
 * The week on Home: meetings by time of day, and the stretches Claude spent building between
 * them. The whole day is there and scrolls, opening on the useful part (now, or the week's first
 * meeting). Meetings that overlap sit side by side; building is a faint band behind the day.
 */

const HOUR_PX = 48;
const DAY_PX = 24 * HOUR_PX;
/** The shortest a meeting card is drawn, so its name and time fit. */
const CARD_MIN_PX = 38;
const HOURS = Array.from({ length: 24 }, (_, h) => h);

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

export function WeekCalendar({
  week,
  events,
  projects,
  onWeek,
  onPick,
}: {
  week: Date;
  events: CalendarEvent[];
  projects: ProjectSummary[];
  onWeek: (d: Date) => void;
  onPick: (project: string) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const byName = new Map(projects.map((p) => [p.name, p]));
  // Pixels from the top of the day, by the clock (so a daylight saving day still lines up);
  // the end of the day is the bottom.
  const y = (t: number, dayEnd: number) => {
    if (t >= dayEnd) return DAY_PX;
    const d = new Date(t);
    return ((d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60) / 60) * HOUR_PX;
  };
  const today = startOfDay(new Date(now)).getTime();
  const label = `${days[0]!.toLocaleDateString(undefined, { month: 'long', day: 'numeric' })} – ${days[6]!.toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}`;

  // Open on the useful part of the day: once per week shown, and again when its meetings first
  // arrive, unless they've already scrolled it themselves.
  const body = useRef<HTMLDivElement>(null);
  const touched = useRef(false);
  const weekKey = week.getTime();
  // Counted within the week shown: just after a week change, `events` still holds the last
  // week's until the new ones arrive, and those mustn't count as this week's first data.
  const weekEnd = addDays(week, 7).getTime();
  const inWeek = events.filter((e) => {
    const t = Date.parse(e.start);
    return t >= weekKey && t < weekEnd;
  }).length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new week resets the scroll
  useLayoutEffect(() => {
    touched.current = false;
  }, [weekKey]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: aimed per week and on first data, not on every refresh
  useLayoutEffect(() => {
    if (!body.current || touched.current) return;
    const el = body.current;
    const header = el.querySelector('.week-day')?.getBoundingClientRect().height ?? 0;
    const visible = ((el.clientHeight - header) / HOUR_PX) * 60;
    el.scrollTop = (openingMinute(week, events, Date.now(), visible) / 60) * HOUR_PX;
  }, [weekKey, inWeek > 0]);
  // How wide one day is, so overlapping meetings that would be slivers become one card.
  const [dayWidth, setDayWidth] = useState(0);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const measure = () => {
      const col = el.querySelector('.week-col');
      if (col) setDayWidth(col.getBoundingClientRect().width);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const touch = () => {
      touched.current = true;
    };
    const kinds = ['wheel', 'pointerdown', 'keydown'] as const;
    for (const k of kinds) el.addEventListener(k, touch, { passive: true });
    return () => {
      for (const k of kinds) el.removeEventListener(k, touch);
    };
  }, []);

  return (
    <section className="week" aria-label="This week">
      <header className="week-head">
        <h2>{label}</h2>
        <div className="week-nav">
          <button
            type="button"
            className="quiet"
            aria-label="Previous week"
            onClick={() => onWeek(addDays(week, -7))}
          >
            ‹
          </button>
          <button type="button" className="quiet" onClick={() => onWeek(startOfWeek(new Date()))}>
            Today
          </button>
          <button
            type="button"
            className="quiet"
            aria-label="Next week"
            onClick={() => onWeek(addDays(week, 7))}
          >
            ›
          </button>
        </div>
        <ul className="week-legend">
          <li>
            <i className="lg-ready" />
            Claude is ready
          </li>
          <li>
            <i className="lg-booked" />
            Booked
          </li>
          <li>
            <i className="lg-build" />
            Claude building
          </li>
        </ul>
      </header>
      <div className="week-grid" ref={body}>
        <div className="week-corner" />
        {days.map((d) => (
          <div key={d.getTime()} className={`week-day${d.getTime() === today ? ' today' : ''}`}>
            <span>{d.toLocaleDateString(undefined, { weekday: 'short' })}</span>
            <b>{d.getDate()}</b>
          </div>
        ))}
        <div className="week-hours" style={{ height: DAY_PX }}>
          {/* Midnight at the top goes unlabelled, as in other calendars: it would sit under the days. */}
          {HOURS.map((h) => (
            <span key={h} style={{ height: HOUR_PX }}>
              {h > 0 && new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' })}
            </span>
          ))}
        </div>
        {days.map((d) => {
          const dayStart = d.getTime();
          const dayEnd = addDays(d, 1).getTime();
          // A build can run past midnight, so it shows on every day it touches; a meeting shows
          // on the day it starts.
          const builds = events.filter(
            (e) =>
              e.kind === 'build' && Date.parse(e.start) < dayEnd && Date.parse(e.end) > dayStart,
          );
          const meetings = fitToWidth(
            layoutOverlaps(
              events
                .filter((e) => e.kind !== 'build')
                .map((e) => ({ e, start: Date.parse(e.start), end: Date.parse(e.end) }))
                .filter((m) => m.start >= dayStart && m.start < dayEnd),
              (CARD_MIN_PX / HOUR_PX) * 3_600_000,
            ),
            dayWidth,
          );
          const status = (e: CalendarEvent) => {
            const p = byName.get(e.project);
            const isNext = e.kind === 'meeting' && p?.nextMeetingId === e.meetingId;
            const ready = isNext && p?.status === 'ready';
            const building = isNext && (p?.status === 'building' || p?.status === 'planning');
            return { ready, note: ready ? ' · Claude is ready' : building ? ' · building' : '' };
          };
          return (
            <div key={dayStart} className="week-col" style={{ height: DAY_PX }}>
              {HOURS.map((h) => (
                <span key={h} className="week-line" style={{ top: h * HOUR_PX }} />
              ))}
              {builds.map((e) => {
                const s = Math.max(Date.parse(e.start), dayStart);
                const end = Math.min(Date.parse(e.end), dayEnd);
                const { top, height } = placeCard(
                  y(s, dayEnd),
                  y(end, dayEnd) - y(s, dayEnd),
                  6,
                  DAY_PX,
                );
                return (
                  <span
                    key={`${e.project}-${e.start}`}
                    className="cal-ev build"
                    style={{ top, height }}
                    title={`Claude built ${e.title}, ${time(e.start)}–${time(e.end)}`}
                  />
                );
              })}
              {meetings.map((m) => {
                const { top, height } = placeCard(
                  y(m.start, dayEnd),
                  y(m.end, dayEnd) - y(m.start, dayEnd),
                  CARD_MIN_PX,
                  DAY_PX,
                );
                if (isCombined(m)) {
                  const list = m.members.map(({ e }) => ({ e, ...status(e) }));
                  const ready = list.some((x) => x.ready);
                  const kind = list.some((x) => x.e.kind === 'meeting') ? 'meeting' : 'held';
                  const first = list[0]!.e;
                  // Late in the day the list opens upwards, and on the last days to the left,
                  // so it stays inside the calendar.
                  const up = top > DAY_PX / 2;
                  const left = days.indexOf(d) >= 4;
                  return (
                    <div
                      key={`group-${first.project}-${first.start}`}
                      className="cal-group"
                      style={{ top, height }}
                    >
                      <button
                        type="button"
                        className={`cal-ev ${kind}${ready ? ' ready' : ''}`}
                        aria-label={`${list.length} meetings: ${list.map((x) => `${x.e.title}, ${time(x.e.start)}`).join('; ')}`}
                      >
                        <b>{list.length} meetings</b>
                        <span>{time(first.start)}</span>
                      </button>
                      <ul
                        className={`cal-group-list${up ? ' up' : ''}${left ? ' left' : ''}`}
                        aria-label="Meetings at this time"
                      >
                        {list.map(({ e, ready: r, note }) => (
                          <li key={`${e.project}-${e.start}`}>
                            <button
                              type="button"
                              className={`cal-group-item ${e.kind}${r ? ' ready' : ''}`}
                              onClick={() => onPick(e.project)}
                              disabled={e.kind === 'held'}
                            >
                              <b>{e.title}</b>
                              <span>
                                {time(e.start)}
                                {note}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                }
                const { e, col, cols, span } = m;
                const w = 100 / cols;
                const { ready, note } = status(e);
                return (
                  <button
                    key={`${e.project}-${e.start}`}
                    type="button"
                    className={`cal-ev ${e.kind}${ready ? ' ready' : ''}`}
                    style={{
                      top,
                      height,
                      left: `calc(${col * w}% + 3px)`,
                      width: `calc(${span * w}% - ${col + span === cols ? 6 : 4}px)`,
                    }}
                    title={`${e.title}, ${time(e.start)}${note}`}
                    onClick={() => onPick(e.project)}
                    disabled={e.kind === 'held'}
                  >
                    <b>{e.title}</b>
                    <span>
                      {time(e.start)}
                      {note}
                    </span>
                  </button>
                );
              })}
              {dayStart === today && (
                <span className="now-line" style={{ top: y(now, dayEnd) }} aria-hidden="true" />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
