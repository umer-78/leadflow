import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { addDays, clinicToday, clock, dayKey, formatDay, hhmm, localMinutes, toMinutes, weekdayOf } from '../format.ts';
import type { Appointment, AppointmentStatus, DayKey, WeeklyHours } from '../types.ts';
import { cx } from '../ui.tsx';

const DAY_KEYS: DayKey[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const HOUR = 60;
/** Pixels for one hour. */
const SCALE = 80;

const LOOK: Record<AppointmentStatus, string> = {
  REQUESTED: 'border-amber-600 border-dashed bg-amber-50 text-amber-900',
  CONFIRMED: 'border-teal-700 bg-teal-50 text-teal-900',
  COMPLETED: 'border-slate-300 bg-slate-100 text-slate-600',
  NO_SHOW: 'border-red-600 bg-red-50 text-red-800',
  CANCELLED: 'border-slate-300 bg-slate-50 text-slate-500 line-through',
};

export const opening = (hours: WeeklyHours, date: string): [number, number][] =>
  hours.closed?.includes(date) ? [] : (hours[DAY_KEYS[weekdayOf(date)]] ?? []).map(([a, b]) => [toMinutes(a), toMinutes(b)]);

interface Placed {
  a: Appointment;
  top: number;
  height: number;
  lane: number;
  lanes: number;
}

/** Visits that overlap share the width of the day, side by side. */
export function layOut(items: Appointment[]): Placed[] {
  const sorted = [...items].sort((x, y) => x.startsAt.localeCompare(y.startsAt) || x.endsAt.localeCompare(y.endsAt));
  const out: Placed[] = [];
  let group: Placed[] = [];
  let ends: number[] = [];
  let groupEnd = -1;
  const close = () => {
    for (const p of group) p.lanes = ends.length;
    out.push(...group);
    group = [];
    ends = [];
  };
  for (const a of sorted) {
    const start = localMinutes(a.startsAt);
    const minutes = Math.max(15, (new Date(a.endsAt).getTime() - new Date(a.startsAt).getTime()) / 60_000);
    if (start >= groupEnd) close();
    let lane = ends.findIndex((e) => e <= start);
    if (lane < 0) lane = ends.length;
    ends[lane] = start + minutes;
    groupEnd = Math.max(group.length ? groupEnd : -1, start + minutes);
    group.push({ a, top: start, height: minutes, lane, lanes: 1 });
  }
  close();
  return out;
}

/**
 * A week of visits against the clinic's opening hours. Clicking a free time
 * starts a booking there and dragging a visit asks to move it. Both can be
 * done without a mouse too: "New appointment", and "Move" inside a visit.
 */
export function WeekCalendar({
  start,
  items,
  hours,
  editable,
  onOpen,
  onCreate,
  onMove,
}: {
  start: string;
  items: Appointment[];
  hours: WeeklyHours;
  editable: boolean;
  onOpen: (a: Appointment) => void;
  onCreate: (date: string, time: string) => void;
  onMove: (a: Appointment, date: string, time: string) => void;
}) {
  const [drag, setDrag] = useState<{ a: Appointment; grab: number }>();
  const [target, setTarget] = useState<{ date: string; minutes: number }>();
  const [now, setNow] = useState(() => new Date().toISOString());
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = setInterval(() => setNow(new Date().toISOString()), 60_000);
    return () => clearInterval(t);
  }, []);

  const days = useMemo(() => {
    const all = Array.from({ length: 7 }, (_, i) => addDays(start, i));
    // Weekends the clinic never opens on, with nothing booked, only take up room.
    return all.filter((d) => ![0, 6].includes(weekdayOf(d)) || opening(hours, d).length || items.some((a) => dayKey(a.startsAt) === d));
  }, [start, hours, items]);

  const [from, to] = useMemo(() => {
    const open = days.flatMap((d) => opening(hours, d));
    const visits = items.map((a) => [localMinutes(a.startsAt), localMinutes(a.startsAt) + 30]);
    const all = [...open, ...visits];
    const lo = Math.min(9 * HOUR, ...all.map(([a]) => a));
    const hi = Math.max(17 * HOUR, ...all.map(([, b]) => b));
    return [Math.floor(lo / HOUR) * HOUR, Math.ceil(hi / HOUR) * HOUR];
  }, [days, hours, items]);

  const px = (minutes: number) => ((minutes - from) / HOUR) * SCALE;
  const today = clinicToday();
  const nowMinutes = localMinutes(now);
  const marks = Array.from({ length: (to - from) / HOUR + 1 }, (_, i) => from + i * HOUR);

  const minutesAt = (e: { clientY: number; currentTarget: Element }, offset = 0) => {
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top - offset;
    const m = from + (y / SCALE) * HOUR;
    return Math.max(from, Math.min(to - 15, Math.round(m / 15) * 15));
  };
  const over = (e: DragEvent<HTMLDivElement>, date: string) => {
    if (!drag) return;
    e.preventDefault();
    const minutes = minutesAt(e, drag.grab);
    if (target?.date !== date || target.minutes !== minutes) setTarget({ date, minutes });
  };

  return (
    <div ref={scroller} className="scroll-thin overflow-x-auto">
      <div className="min-w-[760px]">
        <div className="grid border-b border-slate-200" style={{ gridTemplateColumns: `56px repeat(${days.length}, minmax(0, 1fr))` }}>
          <span />
          {days.map((d) => (
            <div key={d} className="border-l border-slate-100 px-2 py-2.5 text-center">
              <p className="text-xs text-slate-500">{formatDay(d, { weekday: 'short' })}</p>
              <p className={cx('mx-auto mt-0.5 grid h-8 w-8 place-items-center rounded-full font-serif text-lg font-semibold', d === today ? 'bg-teal-700 text-white' : 'text-slate-900')}>{formatDay(d, { day: 'numeric' })}</p>
            </div>
          ))}
        </div>
        <div className="grid" style={{ gridTemplateColumns: `56px repeat(${days.length}, minmax(0, 1fr))` }}>
          <div className="relative" style={{ height: px(to) + 12 }} aria-hidden="true">
            {marks.map((m) => (
              <span key={m} className="absolute right-2 -translate-y-1/2 text-xs tabular-nums text-slate-400" style={{ top: px(m) + 6 }}>
                {clock(m)}
              </span>
            ))}
          </div>
          {days.map((d) => {
            const open = opening(hours, d);
            const visits = layOut(items.filter((a) => dayKey(a.startsAt) === d));
            return (
              <div
                key={d}
                role="group"
                aria-label={`${formatDay(d, { weekday: 'long', month: 'long', day: 'numeric' })}, ${visits.length ? `${visits.length} ${visits.length === 1 ? 'visit' : 'visits'}` : open.length ? 'nothing booked' : 'closed'}`}
                className="relative border-l border-slate-100 bg-slate-100/70"
                style={{ height: px(to) + 12 }}
                onDragOver={(e) => over(e, d)}
                onDrop={(e) => {
                  e.preventDefault();
                  if (drag) onMove(drag.a, d, hhmm(minutesAt(e, drag.grab)));
                  setDrag(undefined);
                  setTarget(undefined);
                }}
              >
                {open.map(([a, b]) => (
                  <div
                    key={a}
                    className={cx('absolute inset-x-0 bg-white', editable && 'cursor-pointer')}
                    style={{ top: px(a) + 6, height: px(b) - px(a) }}
                    onClick={(e) => {
                      if (!editable) return;
                      const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
                      onCreate(d, hhmm(a + Math.floor(((y / SCALE) * HOUR) / 30) * 30));
                    }}
                  />
                ))}
                {marks.map((m) => (
                  <span key={m} className="pointer-events-none absolute inset-x-0 border-t border-slate-100" style={{ top: px(m) + 6 }} />
                ))}
                {!open.length && !visits.length && <p className="pointer-events-none absolute inset-x-0 top-24 text-center text-xs text-slate-500">Closed</p>}
                {d === today && nowMinutes >= from && nowMinutes <= to && (
                  <span className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-bronze-600" style={{ top: px(nowMinutes) + 6 }}>
                    <span className="absolute -left-1 -top-[5px] h-2 w-2 rounded-full bg-bronze-600" />
                  </span>
                )}
                {drag && target?.date === d && (
                  <div className="pointer-events-none absolute inset-x-1 z-20 rounded-lg border-2 border-teal-700 bg-teal-50/80 px-2 py-0.5 text-xs font-semibold text-teal-900" style={{ top: px(target.minutes) + 6, height: 32 }}>
                    {clock(target.minutes)}
                  </div>
                )}
                {visits.map(({ a, top, height, lane, lanes }) => {
                  const movable = editable && (a.status === 'REQUESTED' || a.status === 'CONFIRMED');
                  return (
                    <button
                      key={a.id}
                      type="button"
                      draggable={movable}
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', a.id);
                        setDrag({ a, grab: e.clientY - e.currentTarget.getBoundingClientRect().top });
                      }}
                      onDragEnd={() => {
                        setDrag(undefined);
                        setTarget(undefined);
                      }}
                      onClick={() => onOpen(a)}
                      className={cx(
                        'absolute overflow-hidden rounded-md border-l-[3px] px-2 py-[3px] text-left text-xs leading-[1.3] shadow-sm transition-shadow hover:z-20 hover:shadow-md focus-visible:z-20 focus-visible:outline-2 focus-visible:outline-teal-700',
                        LOOK[a.status],
                        movable && 'cursor-grab active:cursor-grabbing',
                        drag?.a.id === a.id && 'opacity-40'
                      )}
                      style={{ top: px(top) + 7, height: Math.max(26, (height / HOUR) * SCALE - 2), left: `calc(${(lane / lanes) * 100}% + 3px)`, width: `calc(${100 / lanes}% - 6px)` }}
                    >
                      <span className="block truncate font-semibold">{a.leadName ?? 'Patient'}</span>
                      <span className="block truncate">
                        {clock(top)} · {a.service}
                      </span>
                      <span className="sr-only">, {a.status.toLowerCase().replace('_', '-')}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
