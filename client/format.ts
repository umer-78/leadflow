/** Display formatting. Dates are shown in the clinic's time zone. */
import type { Outbound } from './types.ts';

let clinicTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
export function setClinicTimeZone(tz: string) {
  clinicTimeZone = tz;
}

const fmt = (iso: string, opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-US', { timeZone: clinicTimeZone, ...opts }).format(new Date(iso));

export const dateTime = (iso: string) => fmt(iso, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const dayLabel = (iso: string) => fmt(iso, { weekday: 'long', month: 'long', day: 'numeric' });
export const shortDay = (iso: string) => fmt(iso, { weekday: 'short', month: 'short', day: 'numeric' });
export const time = (iso: string) => fmt(iso, { hour: 'numeric', minute: '2-digit' });
/** YYYY-MM-DD in the clinic's zone (for grouping). */
export const dayKey = (iso: string) => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: clinicTimeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  return parts;
};

/** Minutes after midnight at the clinic. */
export function localMinutes(iso: string): number {
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: clinicTimeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso)).split(':').map(Number);
  return h * 60 + m;
}

/** Today at the clinic (YYYY-MM-DD), wherever the person reading is. */
export const clinicToday = () => dayKey(new Date().toISOString());

/** Clinic-local dates are plain strings: the sums happen at noon UTC, away from any clock change. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
/** 0 is Sunday. */
export const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
/** The Monday of the week a date is in. */
export const weekStart = (date: string) => addDays(date, -((weekdayOf(date) + 6) % 7));
export const formatDay = (date: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...opts }).format(new Date(`${date}T12:00:00Z`));

/** 870 -> "2:30 PM" */
export function clock(minutes: number): string {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h >= 12 ? 'PM' : 'AM'}`;
}
/** 870 -> "14:30", what time inputs and the API use. */
export const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
export const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

export function timeAgo(iso: string): string {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 0) {
    const f = -s;
    if (f < 3600) return `in ${Math.max(1, Math.round(f / 60))} min`;
    if (f < 86_400) return `in ${Math.round(f / 3600)} h`;
    return `in ${Math.round(f / 86_400)} d`;
  }
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  if (s < 30 * 86_400) return `${Math.round(s / 86_400)} d ago`;
  return fmt(iso, { month: 'short', day: 'numeric', year: 'numeric' });
}

export const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/** $12,400 becomes "$12.4k", for tight places. */
export const compactMoney = (n: number) => (n >= 1000 ? `$${(n / 1000).toFixed(n >= 100_000 || n % 1000 === 0 ? 0 : 1)}k` : money(n));

export function phone(p: string | null | undefined): string {
  if (!p) return '';
  const d = p.replace(/\D/g, '');
  if (d.length === 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  if (d.length === 11 && d[0] === '1') return `+1 (${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`;
  return p;
}

export const titleCase = (s: string) => s.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

export function priceRange(min: number | null, max: number | null, unit?: string | null): string {
  const r = min != null && max != null ? (min === max ? money(min) : `${money(min)}–${money(max)}`) : min != null ? `from ${money(min)}` : max != null ? `up to ${money(max)}` : '';
  return r ? `${r}${unit ? ` ${unit}` : ''}` : '';
}

/** What an outbound email is, for lists ("Reminder · 24 h before"). */
export function outboundLabel(o: Pick<Outbound, 'kind' | 'step'>): string {
  switch (o.kind) {
    case 'FOLLOWUP':
      return `Follow-up · day ${o.step}`;
    case 'CONFIRMATION':
      return 'Appointment confirmation';
    case 'REMINDER':
      return `Reminder · ${o.step} h before`;
    case 'RECALL':
      return 'Check-up recall';
    case 'NO_SHOW':
      return 'Missed appointment';
    case 'REVIEW':
      return 'Review request';
    case 'REACTIVATION':
      return 'Re-engagement';
    case 'WAITLIST':
      return 'Waitlist opening';
    case 'DIGEST':
      return 'Morning digest';
    default:
      return 'Staff alert';
  }
}
