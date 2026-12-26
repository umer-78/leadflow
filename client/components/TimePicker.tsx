import { useState } from 'react';
import { useApi } from '../api.ts';
import { clinicToday, clock, hhmm, localMinutes, toMinutes } from '../format.ts';
import { Field, Input, Spinner, cx } from '../ui.tsx';

/**
 * A day and a time. The day's free times are one tap away; any other time can
 * still be typed, because the front desk sometimes makes an exception.
 */
export function TimePicker({ date, time, exclude, onChange }: { date: string; time: string; exclude?: string; onChange: (date: string, time: string) => void }) {
  const open = useApi<{ date: string; times: string[] }>(date ? `/appointments/open-times?date=${date}${exclude ? `&exclude=${exclude}` : ''}` : null);
  const times = open.data?.date === date ? open.data.times.map((t) => hhmm(localMinutes(t))) : undefined;
  const [typing, setTyping] = useState(false);
  const other = typing || (!!time && !!times && !times.includes(time));

  return (
    <div className="space-y-3">
      <Field label="Day">{(id) => <Input id={id} type="date" required min={clinicToday()} value={date} onChange={(e) => onChange(e.target.value, time)} className="w-48" />}</Field>
      <div>
        <p className="mb-1.5 flex items-center gap-2 text-sm font-medium text-slate-700">
          Free times {open.loading && <Spinner className="h-3.5 w-3.5 text-slate-400" />}
        </p>
        {!date ? (
          <p className="text-sm text-slate-500">Pick a day to see what's free.</p>
        ) : times && !times.length ? (
          <p className="text-sm text-slate-500">Nothing is free in opening hours that day.</p>
        ) : (
          <div role="group" aria-label="Free times" className="flex min-h-9 flex-wrap gap-1.5">
            {times?.map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={t === time && !typing}
                onClick={() => {
                  setTyping(false);
                  onChange(date, t);
                }}
                className={cx(
                  'rounded-lg border px-2.5 py-1.5 text-sm font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700',
                  t === time && !typing ? 'border-teal-700 bg-teal-700 text-white' : 'border-slate-300 bg-white text-slate-700 hover:border-teal-700 hover:text-teal-800'
                )}
              >
                {clock(toMinutes(t))}
              </button>
            ))}
          </div>
        )}
        {date &&
          (other ? (
            <label className="mt-2.5 flex items-center gap-2 text-sm text-slate-600">
              Another time
              <Input type="time" value={time} onChange={(e) => onChange(date, e.target.value)} className="w-32" />
            </label>
          ) : (
            <button type="button" className="mt-2 text-sm font-medium text-teal-700 tap hover:underline" onClick={() => setTyping(true)}>
              Use another time
            </button>
          ))}
      </div>
    </div>
  );
}
