import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CalendarEvent, ProjectSummary } from '../../shared/ipc';
import { formatRange, formatSpan, formatTime } from '../../shared/when';
import { OpenO } from './brand';
import {
  addDays,
  fitToWidth,
  isCombined,
  layoutOverlaps,
  openingMinute,
  placeCard,
  startOfDay,
  startOfWeek,
  visibleHours,
} from './calendar-layout';
import { ChevronIcon } from './icons';

/**
 * The week on Home: meetings by time of day, and the stretches Claude spent building between
 * them. Compact (the owner's "calendar" call): only the hours around the week's meetings, builds
 * and now, so a quiet week isn't a wall of empty rows; when that's still taller than the space,
 * it scrolls and opens on the useful part (now, or the week's first meeting). Meetings that overlap sit side by side; building is a faint band behind the day.
 * Events use Home's one status vocabulary (H4), so there's no legend to read: amber is ready for
 * you, pine is Claude working towards it, grey is booked or held. Each event's name says its full
 * date and time to VoiceOver (Codex 37), which the columns only say to the eye.
 */

const HOUR_PX = 48;
/** The shortest a meeting card is drawn, so its name and time fit. */
const CARD_MIN_PX = 38;

const time = (iso: string) => formatTime(iso);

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
  // The hours shown, from `first` to `last` (exclusive), and how tall that is.
  const { from: first, to: last } = visibleHours(week, events, now);
  const HOURS = Array.from({ length: last - first }, (_, i) => first + i);
  const DAY_PX = (last - first) * HOUR_PX;
  // Pixels from the top of the hours shown, by the clock (so a daylight saving day still lines
  // up); the end of the day is the bottom. Anything outside the hours shown sits at an edge.
  const y = (t: number, dayEnd: number) => {
    if (t >= dayEnd) return DAY_PX;
    const d = new Date(t);
    const h = (d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60) / 60;
    return Math.max(0, Math.min(DAY_PX, (h - first) * HOUR_PX));
  };
  const today = startOfDay(new Date(now)).getTime();
  // Each project's latest build, by its start.
  const latestBuild = new Map<string, string>();
  for (const e of events) {
    if (e.kind !== 'build') continue;
    const was = latestBuild.get(e.project);
    if (!was || Date.parse(e.start) > Date.parse(was)) latestBuild.set(e.project, e.start);
  }
  const label = formatRange(days[0]!, days[6]!);
  // Now, if it's in the week shown: a line across today, a thread across the other days, and the
  // time in the hours column.
  const nowShown = now >= week.getTime() && now < addDays(week, 7).getTime();
  const nowY = y(now, addDays(new Date(today), 1).getTime());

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
    const top = openingMinute(week, events, Date.now(), visible) / 60 - first;
    el.scrollTop = Math.max(0, top) * HOUR_PX;
  }, [weekKey, inWeek > 0, first]);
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
            className="quiet icon-only"
            aria-label="Previous week"
            data-tip="Previous week"
            onClick={() => onWeek(addDays(week, -7))}
          >
            <ChevronIcon dir="left" />
          </button>
          <button type="button" className="quiet" onClick={() => onWeek(startOfWeek(new Date()))}>
            Today
          </button>
          <button
            type="button"
            className="quiet icon-only"
            aria-label="Next week"
            data-tip="Next week"
            onClick={() => onWeek(addDays(week, 7))}
          >
            <ChevronIcon dir="right" />
          </button>
        </div>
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
          {/* The top hour goes unlabelled, as in other calendars: it would sit under the days. */}
          {HOURS.map((h) => (
            <span key={h} style={{ height: HOUR_PX }}>
              {/* An hour the now time would cover gives way to it, as in Notion Calendar. */}
              {h > first &&
                !(nowShown && Math.abs((h - first) * HOUR_PX - nowY) < 14) &&
                new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' })}
            </span>
          ))}
          {nowShown && (
            <time className="now-time" style={{ top: nowY }} aria-hidden="true">
              {formatTime(now)}
            </time>
          )}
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
            const tone = ready ? 'ready' : building ? 'busy' : 'quiet';
            const said =
              e.kind === 'held'
                ? 'held'
                : ready
                  ? 'Claude is ready'
                  : building
                    ? 'Claude is building'
                    : 'booked';
            return {
              ready,
              tone,
              note: ready ? ' · Claude is ready' : building ? ' · building' : '',
              label: `${e.title}, ${formatSpan(e.start, e.end)}, ${said}`,
            };
          };
          const weekday = d.getDay();
          return (
            <div
              key={dayStart}
              className={`week-col${dayStart === today ? ' today' : ''}${weekday === 0 || weekday === 6 ? ' weekend' : ''}`}
              style={{ height: DAY_PX }}
            >
              {HOURS.map((h) => (
                <span key={h} className="week-line" style={{ top: (h - first) * HOUR_PX }} />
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
                // Still going: the project is building and this is its latest build. A running
                // build's `end` is only when the calendar was read, not when it will finish.
                const st = byName.get(e.project)?.status;
                const going =
                  (st === 'building' || st === 'planning') &&
                  latestBuild.get(e.project) === e.start;
                return (
                  <span
                    key={`${e.project}-${e.start}`}
                    className="cal-ev build"
                    style={{ top, height }}
                    aria-hidden="true"
                    data-tip={`Claude built ${e.title}, ${time(e.start)}–${time(e.end)}`}
                  >
                    {height >= 30 && (
                      <span className="cal-build-label">
                        <OpenO size={11} tone="mono" state={going ? 'working' : 'rest'} />
                        {going ? 'Claude building' : 'Claude built'}
                      </span>
                    )}
                  </span>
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
                  const tone = ready
                    ? 'ready'
                    : list.some((x) => x.tone === 'busy')
                      ? 'busy'
                      : 'quiet';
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
                        className={`cal-ev ${kind} tone-${tone}`}
                        aria-label={`${list.length} meetings: ${list.map((x) => x.label).join('; ')}`}
                      >
                        <b>{list.length} meetings</b>
                        <span>
                          <i className={`dot ${tone}`} aria-hidden="true" />
                          <time dateTime={first.start}>{time(first.start)}</time>
                        </span>
                      </button>
                      <ul
                        className={`cal-group-list${up ? ' up' : ''}${left ? ' left' : ''}`}
                        aria-label="Meetings at this time"
                      >
                        {list.map(({ e, tone: t, note, label: l }) => (
                          <li key={`${e.project}-${e.start}`}>
                            <button
                              type="button"
                              className={`cal-group-item ${e.kind} tone-${t}`}
                              aria-label={l}
                              onClick={() => onPick(e.project)}
                              disabled={e.kind === 'held'}
                            >
                              <b>{e.title}</b>
                              <span>
                                <i className={`dot ${t}`} aria-hidden="true" />
                                <time dateTime={e.start}>{time(e.start)}</time>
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
                const { tone, note, label: name } = status(e);
                return (
                  <button
                    key={`${e.project}-${e.start}`}
                    type="button"
                    className={`cal-ev ${e.kind} tone-${tone}`}
                    style={{
                      top,
                      height,
                      left: `calc(${col * w}% + 3px)`,
                      width: `calc(${span * w}% - ${col + span === cols ? 6 : 4}px)`,
                    }}
                    aria-label={name}
                    // The whole title, which the card may cut short, on hover and on focus.
                    data-tip={`${e.title}, ${time(e.start)}${note}`}
                    onClick={() => onPick(e.project)}
                    disabled={e.kind === 'held'}
                  >
                    <b>{e.title}</b>
                    <span>
                      <i className={`dot ${tone}`} aria-hidden="true" />
                      <time dateTime={e.start}>{time(e.start)}</time>
                      {note}
                    </span>
                  </button>
                );
              })}
              {nowShown && (
                <span
                  className={`now-line${dayStart === today ? '' : ' ghost'}`}
                  style={{ top: nowY }}
                  aria-hidden="true"
                />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
