import { useMemo, useState } from 'react';
import { cx } from '../ui.tsx';

/**
 * Conversations per day (per week over a long period), with the part that
 * became leads filled in the strong step of the same colour: the question it
 * answers is "how many, and how many of those left their details".
 */
type Point = { day: string; conversations: number; leads: number };
type Bar = Point & { label: string };

const fmt = (iso: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...opts }).format(new Date(`${iso}T00:00:00Z`));

function niceMax(n: number): number {
  if (n <= 4) return 4;
  const pow = 10 ** Math.floor(Math.log10(n));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * pow >= n / 4)! * pow;
  return Math.ceil(n / step) * step;
}

/** One bar a day up to a month, one a week after that. */
export function bars(data: Point[]): Bar[] {
  if (data.length <= 31) return data.map((d) => ({ ...d, label: fmt(d.day, { weekday: 'short', month: 'short', day: 'numeric' }) }));
  const out: Bar[] = [];
  // Counted back from today, so the last bar is always a full week.
  for (let end = data.length; end > 0; end -= 7) {
    const week = data.slice(Math.max(0, end - 7), end);
    out.unshift({
      day: week[0].day,
      conversations: week.reduce((s, d) => s + d.conversations, 0),
      leads: week.reduce((s, d) => s + d.leads, 0),
      label: `${fmt(week[0].day, { month: 'short', day: 'numeric' })} to ${fmt(week[week.length - 1].day, { month: 'short', day: 'numeric' })}`,
    });
  }
  return out;
}

export function ActivityChart({ data }: { data: Point[] }) {
  const [active, setActive] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const points = useMemo(() => bars(data), [data]);
  const max = niceMax(Math.max(1, ...points.flatMap((d) => [d.conversations, d.leads])));
  const weekly = points.length < data.length;
  // Enough labels to read the axis by, never so many that they touch.
  const every = Math.ceil(points.length / 6);
  const shown = active === null ? undefined : points[active];

  return (
    <figure className="m-0">
      <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-600">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-[3px] bg-chart-all" /> Conversations
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-[3px] bg-chart-key" /> Left their details
        </span>
        <button type="button" onClick={() => setTable((t) => !t)} aria-expanded={table} className="ml-auto font-medium text-teal-700 tap hover:underline">
          {table ? 'Show the chart' : 'Show as a table'}
        </button>
      </div>

      {table ? (
        <div className="scroll-thin max-h-56 overflow-y-auto" tabIndex={0} role="region" aria-label="Activity table">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-white text-xs text-slate-500">
              <tr>
                <th className="py-1.5 font-medium">{weekly ? 'Week' : 'Day'}</th>
                <th className="py-1.5 text-right font-medium">Conversations</th>
                <th className="py-1.5 text-right font-medium">Left their details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 tabular-nums text-slate-700">
              {points.map((d) => (
                <tr key={d.day}>
                  <td className="py-1.5">{d.label}</td>
                  <td className="py-1.5 text-right">{d.conversations}</td>
                  <td className="py-1.5 text-right">{d.leads}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          className="outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-teal-700"
          role="img"
          tabIndex={0}
          aria-label={`${weekly ? 'Weekly' : 'Daily'} conversations and leads. ${shown ? `${shown.label}: ${shown.conversations} conversations, ${shown.leads} left their details.` : 'Use the arrow keys to read each bar.'}`}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            setActive((i) => Math.max(0, Math.min(points.length - 1, (i ?? (e.key === 'ArrowLeft' ? points.length : -1)) + (e.key === 'ArrowLeft' ? -1 : 1))));
          }}
          onBlur={() => setActive(null)}
        >
          <div className="flex gap-2">
            <div className="relative h-44 w-6 flex-none text-right text-xs tabular-nums text-slate-400">
              {[max, max / 2, 0].map((t) => (
                <span key={t} className="absolute right-0 -translate-y-1/2 leading-none" style={{ top: `${(1 - t / max) * 100}%` }}>
                  {t}
                </span>
              ))}
            </div>
            <div className="relative h-44 flex-1" onMouseLeave={() => setActive(null)}>
              <div className="absolute inset-x-0 top-0 border-t border-slate-100" />
              <div className="absolute inset-x-0 top-1/2 border-t border-slate-100" />
              <div className="absolute inset-x-0 bottom-0 border-t border-slate-300" />
              <div className="relative flex h-full items-end">
                {points.map((d, i) => (
                  <div key={d.day} className="relative flex h-full flex-1 items-end justify-center" onMouseEnter={() => setActive(i)} onTouchStart={() => setActive(i)}>
                    <div className={cx('absolute inset-y-0 inset-x-px rounded-md', active === i && 'bg-slate-100')} />
                    <div className="relative h-full w-[min(18px,62%)]">
                      {d.conversations > 0 && <div className="absolute inset-x-0 bottom-0 rounded-t-[4px] bg-chart-all transition-[height] duration-500" style={{ height: `max(3px, ${(d.conversations / max) * 100}%)` }} />}
                      {d.leads > 0 && <div className="absolute inset-x-0 bottom-0 rounded-t-[4px] bg-chart-key transition-[height] duration-500" style={{ height: `max(3px, ${(d.leads / max) * 100}%)` }} />}
                    </div>
                  </div>
                ))}
              </div>
              {shown && active !== null && (
                <div
                  className="pointer-events-none absolute top-0 z-10 w-max -translate-y-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg"
                  style={active > points.length / 2 ? { right: `${(1 - active / points.length) * 100}%` } : { left: `${((active + 1) / points.length) * 100}%` }}
                >
                  <p className="font-medium text-slate-900">{shown.label}</p>
                  <p className="mt-1 text-slate-600">
                    <b className="font-semibold tabular-nums text-slate-900">{shown.conversations}</b> {shown.conversations === 1 ? 'conversation' : 'conversations'}
                  </p>
                  <p className="text-slate-600">
                    <b className="font-semibold tabular-nums text-slate-900">{shown.leads}</b> left their details
                  </p>
                </div>
              )}
            </div>
          </div>
          <div className="ml-8 mt-2 flex text-xs text-slate-400">
            {points.map((d, i) => (
              <span key={d.day} className="relative h-4 flex-1">
                {(points.length - 1 - i) % every === 0 && <span className={cx('absolute whitespace-nowrap', i === points.length - 1 ? 'right-0' : 'left-1/2 -translate-x-1/2')}>{fmt(d.day, { month: 'short', day: 'numeric' })}</span>}
              </span>
            ))}
          </div>
        </div>
      )}
    </figure>
  );
}
