import { CalendarDays, CalendarSync, ChevronLeft, ChevronRight, List, Mail, Phone, Plus } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { PageProps } from '../App.tsx';
import { ApiError, api, useApi } from '../api.ts';
import { TimePicker } from '../components/TimePicker.tsx';
import { WeekCalendar, opening } from '../components/WeekCalendar.tsx';
import { addDays, clinicToday, clock, dayKey, dayLabel, formatDay, hhmm, localMinutes, phone, time, toMinutes, weekStart } from '../format.ts';
import { navigate } from '../router.ts';
import type { Appointment, AppointmentStatus, Settings } from '../types.ts';
import { ApptStatusBadge, Button, Card, EmptyState, ErrorNote, Field, Input, Loading, Modal, PageHeader, Segmented, Select, Textarea, Toggle, cx, useAction, useToast } from '../ui.tsx';

const ACTIONS: { to: AppointmentStatus; label: string; from: AppointmentStatus[] }[] = [
  { to: 'CONFIRMED', label: 'Confirm', from: ['REQUESTED'] },
  { to: 'COMPLETED', label: 'Completed', from: ['CONFIRMED', 'REQUESTED'] },
  { to: 'NO_SHOW', label: 'No-show', from: ['CONFIRMED', 'REQUESTED'] },
  { to: 'CANCELLED', label: 'Cancel', from: ['REQUESTED', 'CONFIRMED'] },
];

type View = 'week' | 'list';
const VIEW_KEY = 'leadflow-appointments-view';
const savedView = (): View => {
  try {
    return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'week';
  } catch {
    return 'week';
  }
};

export function AppointmentsPage({ can, startNew }: PageProps & { startNew?: boolean }) {
  const [view, setView] = useState<View>(savedView);
  const [week, setWeek] = useState(() => weekStart(clinicToday()));
  const [day, setDay] = useState(clinicToday);
  const [showPast, setShowPast] = useState(false);
  const [creating, setCreating] = useState<{ date: string; time: string }>();
  const [open, setOpen] = useState<Appointment>();
  const [moving, setMoving] = useState<{ a: Appointment; date: string; time: string }>();
  const settings = useApi<Settings>('/settings');
  const { run } = useAction();
  const editable = can('STAFF');

  // Fixed per view: a new timestamp on every render changed the request path and refetched in a loop.
  const range = useMemo(() => {
    if (view === 'list') return `from=${encodeURIComponent(new Date(Date.now() - (showPast ? 60 : 1) * 86_400_000).toISOString())}`;
    // A day either side, so no time zone can cut off the first or last visit.
    return `from=${addDays(week, -1)}T00:00:00Z&to=${addDays(week, 8)}T23:59:59Z`;
  }, [view, week, showPast]);
  const list = useApi<{ items: Appointment[] }>(`/appointments?${range}`);

  useEffect(() => {
    if (!startNew) return;
    setCreating({ date: clinicToday(), time: '' });
    navigate('/appointments');
  }, [startNew]);

  const patch = (a: Appointment) => {
    list.setData((d) => (d ? { items: d.items.map((x) => (x.id === a.id ? { ...x, ...a } : x)).sort((x, y) => x.startsAt.localeCompare(y.startsAt)) } : d));
    setOpen((o) => (o?.id === a.id ? { ...o, ...a } : o));
  };
  async function setStatus(a: Appointment, status: AppointmentStatus) {
    const updated = await run(() => api<Appointment>(`/appointments/${a.id}`, { method: 'PATCH', body: { status } }), 'Appointment updated');
    if (updated) patch(updated);
  }
  const chooseView = (v: View) => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* private window */
    }
  };
  const goTo = (monday: string) => {
    setWeek(monday);
    const today = clinicToday();
    setDay(weekStart(today) === monday ? today : monday);
  };

  const items = list.data?.items ?? [];
  const inWeek = items.filter((a) => a.status !== 'CANCELLED' && dayKey(a.startsAt) >= week && dayKey(a.startsAt) < addDays(week, 7));
  const requested = inWeek.filter((a) => a.status === 'REQUESTED').length;
  const hours = settings.data?.hours;
  const thisWeek = weekStart(clinicToday());
  const lastDay = addDays(week, 6);

  const actions = (a: Appointment) => (
    <div className="flex flex-wrap gap-1">
      {ACTIONS.filter((x) => x.from.includes(a.status)).map((x) => (
        <Button key={x.to} size="sm" variant={x.to === 'CONFIRMED' ? 'primary' : 'ghost'} onClick={() => void setStatus(a, x.to)}>
          {x.label}
        </Button>
      ))}
      {['REQUESTED', 'CONFIRMED'].includes(a.status) && (
        <Button size="sm" variant="ghost" onClick={() => setMoving({ a, date: dayKey(a.startsAt), time: hhmm(localMinutes(a.startsAt)) })}>
          Move
        </Button>
      )}
    </div>
  );
  const row = (a: Appointment) => (
    <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
      <div className="w-20 flex-none text-sm font-semibold tabular-nums text-slate-900">{time(a.startsAt)}</div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-slate-900">
          {a.leadId ? (
            <a href={`#/leads/${a.leadId}`} className="tap hover:underline">
              {a.leadName ?? 'Patient'}
            </a>
          ) : (
            (a.leadName ?? 'Patient')
          )}{' '}
          · {a.service}
        </p>
        <p className="truncate text-xs text-slate-500">
          {[phone(a.leadPhone), a.leadEmail].filter(Boolean).join(' · ') || 'No contact details'}
          {a.source === 'AI_RECEPTIONIST' ? ' · booked by the assistant' : ''}
          {a.patientConfirmedAt && ['REQUESTED', 'CONFIRMED'].includes(a.status) ? ' · patient confirmed ✓' : ''}
        </p>
      </div>
      <ApptStatusBadge status={a.status} />
      {editable && actions(a)}
    </li>
  );

  const visible = items.filter((a) => showPast || (a.status !== 'CANCELLED' && new Date(a.endsAt).getTime() > Date.now() - 86_400_000));
  const groups = new Map<string, Appointment[]>();
  for (const a of visible) groups.set(dayKey(a.startsAt), [...(groups.get(dayKey(a.startsAt)) ?? []), a]);
  const onDay = inWeek.filter((a) => dayKey(a.startsAt) === day);

  return (
    <>
      <PageHeader
        title="Appointments"
        subtitle="Requests from the assistant arrive as Requested. Confirm them with the patient, then mark the outcome."
        actions={
          <>
            <Segmented
              label="View"
              value={view}
              onChange={chooseView}
              options={[
                { value: 'week', label: <><CalendarDays size={15} /> Week</> },
                { value: 'list', label: <><List size={15} /> List</> },
              ]}
            />
            {editable && (
              <Button variant="primary" onClick={() => setCreating({ date: view === 'week' && day >= clinicToday() ? day : clinicToday(), time: '' })}>
                <Plus size={16} /> New appointment
              </Button>
            )}
          </>
        }
      />
      {list.error && <ErrorNote error={list.error} onRetry={list.reload} />}

      {view === 'week' ? (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Button size="sm" aria-label="Previous week" onClick={() => goTo(addDays(week, -7))}>
              <ChevronLeft size={16} />
            </Button>
            <Button size="sm" aria-label="Next week" onClick={() => goTo(addDays(week, 7))}>
              <ChevronRight size={16} />
            </Button>
            {week !== thisWeek && (
              <Button size="sm" onClick={() => goTo(thisWeek)}>
                This week
              </Button>
            )}
            <h2 className="ml-1 font-serif text-lg font-semibold text-slate-900">
              {formatDay(week, { month: 'long', day: 'numeric' })} to {formatDay(lastDay, week.slice(0, 7) === lastDay.slice(0, 7) ? { day: 'numeric' } : { month: 'long', day: 'numeric' })}
            </h2>
            <p className="text-sm text-slate-500">
              {inWeek.length} {inWeek.length === 1 ? 'visit' : 'visits'}
              {requested > 0 && <span className="text-amber-800">, {requested} to confirm</span>}
            </p>
          </div>
          {!hours || (list.loading && !list.data) ? (
            <Card>
              <Loading />
            </Card>
          ) : (
            <>
              <Card padded={false} className="hidden overflow-hidden md:block">
                <WeekCalendar
                  start={week}
                  items={inWeek}
                  hours={hours}
                  editable={editable}
                  onOpen={setOpen}
                  onCreate={(d, t) => setCreating({ date: d, time: t })}
                  onMove={(a, d, t) => setMoving({ a, date: d, time: t })}
                />
              </Card>
              <p className="mt-2 hidden text-xs text-slate-500 md:block">
                {editable ? 'Click a free time to book it. Drag a visit to move it. ' : ''}Dashed visits still need confirming.
              </p>
              {/* A phone shows one day at a time. */}
              <div className="md:hidden">
                <div className="mb-3 grid grid-cols-7 gap-1" role="group" aria-label="Day">
                  {Array.from({ length: 7 }, (_, i) => addDays(week, i)).map((d) => {
                    const n = inWeek.filter((a) => dayKey(a.startsAt) === d).length;
                    return (
                      <button
                        key={d}
                        type="button"
                        aria-pressed={d === day}
                        onClick={() => setDay(d)}
                        className={cx('flex flex-col items-center rounded-xl py-2 text-xs', d === day ? 'bg-teal-700 text-white' : opening(hours, d).length ? 'bg-white text-slate-600' : 'text-slate-500')}
                      >
                        <span aria-hidden="true">{formatDay(d, { weekday: 'narrow' })}</span>
                        <span className="sr-only">{formatDay(d, { weekday: 'long', month: 'long' })} </span>
                        <span className="font-serif text-lg font-semibold leading-tight">{formatDay(d, { day: 'numeric' })}</span>
                        <span className="sr-only">
                          , {n} {n === 1 ? 'visit' : 'visits'}
                        </span>
                        <span className={cx('mt-1 h-1.5 w-1.5 rounded-full', n ? (d === day ? 'bg-white' : 'bg-teal-700') : 'bg-transparent')} />
                      </button>
                    );
                  })}
                </div>
                <Card title={formatDay(day, { weekday: 'long', month: 'long', day: 'numeric' })} padded={false}>
                  {onDay.length ? (
                    <ul className="divide-y divide-slate-100">{onDay.map(row)}</ul>
                  ) : (
                    <EmptyState
                      icon={<CalendarDays size={26} />}
                      title={opening(hours, day).length ? 'Nothing booked' : 'Closed'}
                      text={opening(hours, day).map(([a, b]) => `Open ${clock(a)} to ${clock(b)}`).join(', ')}
                      action={
                        editable && opening(hours, day).length > 0 && day >= clinicToday() ? (
                          <Button size="sm" onClick={() => setCreating({ date: day, time: '' })}>
                            Book a visit
                          </Button>
                        ) : undefined
                      }
                    />
                  )}
                </Card>
              </div>
            </>
          )}
          {can('ADMIN') && (
            <a href="#/settings/hours" className="mt-4 inline-flex items-center gap-2 text-sm font-medium text-teal-700 tap hover:underline">
              <CalendarSync size={16} className="flex-none" /> See these in Google Calendar, Outlook or Apple Calendar
            </a>
          )}
        </>
      ) : (
        <>
          <label className="mb-4 flex items-center gap-2 text-sm text-slate-600">
            <Toggle checked={showPast} onChange={setShowPast} label="Show past and cancelled" /> Past and cancelled
          </label>
          {list.loading && !list.data ? (
            <Loading />
          ) : groups.size === 0 ? (
            <Card>
              <EmptyState icon={<CalendarDays size={28} />} title="No appointments" text="When a visitor picks a time in the chat, the request shows up here." />
            </Card>
          ) : (
            <div className="space-y-6">
              {[...groups].map(([key, appts]) => (
                <section key={key}>
                  <h2 className="mb-2 text-sm font-semibold text-slate-700">{dayLabel(appts[0].startsAt)}</h2>
                  <Card padded={false}>
                    <ul className="divide-y divide-slate-100">{appts.map(row)}</ul>
                  </Card>
                </section>
              ))}
            </div>
          )}
        </>
      )}

      <Modal open={!!open && !moving} onClose={() => setOpen(undefined)} title={open?.leadName ?? 'Patient'}>
        {open && (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <ApptStatusBadge status={open.status} />
              {open.patientConfirmedAt && <span className="text-slate-500">The patient said they'll be there</span>}
            </div>
            <div>
              <p className="font-medium text-slate-900">{open.service}</p>
              <p className="text-slate-600">
                {dayLabel(open.startsAt)}, {time(open.startsAt)} to {time(open.endsAt)}
              </p>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-2 text-slate-700">
              {open.leadPhone && (
                <a href={`tel:${open.leadPhone}`} className="inline-flex items-center gap-1.5 tap hover:underline">
                  <Phone size={15} /> {phone(open.leadPhone)}
                </a>
              )}
              {open.leadEmail && (
                <a href={`mailto:${open.leadEmail}`} className="inline-flex items-center gap-1.5 tap hover:underline">
                  <Mail size={15} /> {open.leadEmail}
                </a>
              )}
            </div>
            {open.notes && <p className="rounded-lg bg-slate-50 p-3 text-slate-700">{open.notes}</p>}
            {editable && actions(open)}
            {open.leadId && (
              <a href={`#/leads/${open.leadId}`} className="inline-block font-medium text-teal-700 tap hover:underline">
                Open the patient's record
              </a>
            )}
          </div>
        )}
      </Modal>

      {moving && (
        <MoveModal
          {...moving}
          onClose={() => setMoving(undefined)}
          onMoved={(a) => {
            patch(a);
            setMoving(undefined);
            setOpen(undefined);
          }}
        />
      )}
      {creating && (
        <NewAppointmentModal
          {...creating}
          onClose={() => setCreating(undefined)}
          onCreated={() => {
            setCreating(undefined);
            list.reload();
          }}
        />
      )}
    </>
  );
}

/** Tries to save; when someone is already booked then, says who and offers to book both. */
function useBooking() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [clash, setClash] = useState<string>();
  async function save<T>(send: (extra: { allowOverlap?: true }) => Promise<T>, message: string): Promise<T | undefined> {
    setBusy(true);
    try {
      const done = await send(clash ? { allowOverlap: true } : {});
      toast(message);
      return done;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setClash(e.message);
      else toast(e instanceof Error ? e.message : 'Something went wrong.', 'error');
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { busy, clash, clear: () => setClash(undefined), save };
}

const ClashNote = ({ text }: { text: string }) => (
  <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
    {text} Pick another time, or book both.
  </p>
);

function MoveModal({ a, date: d0, time: t0, onClose, onMoved }: { a: Appointment; date: string; time: string; onClose: () => void; onMoved: (a: Appointment) => void }) {
  const [at, setAt] = useState({ date: d0, time: t0 });
  const [notify, setNotify] = useState(!!a.leadEmail);
  const { busy, clash, clear, save } = useBooking();
  const same = at.date === dayKey(a.startsAt) && at.time === hhmm(localMinutes(a.startsAt));
  return (
    <Modal
      open
      onClose={onClose}
      title={`Move ${a.leadName ?? 'this visit'}`}
      footer={
        <>
          <Button onClick={onClose}>Keep {time(a.startsAt)}</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!at.date || !at.time || same}
            onClick={async () => {
              const updated = await save((extra) => api<Appointment>(`/appointments/${a.id}`, { method: 'PATCH', body: { ...at, notify, ...extra } }), notify ? 'Moved. The patient gets an email with the new time' : 'Appointment moved');
              if (updated) onMoved(updated);
            }}
          >
            {clash ? 'Book both' : at.time && !same ? `Move to ${formatDay(at.date, { weekday: 'short' })} ${clock(toMinutes(at.time))}` : 'Move'}
          </Button>
        </>
      }
    >
      <p className="mb-4 text-sm text-slate-600">
        {a.service}, now on {dayLabel(a.startsAt)} at {time(a.startsAt)}.
      </p>
      <TimePicker
        date={at.date}
        time={at.time}
        exclude={a.id}
        onChange={(date, t) => {
          setAt({ date, time: t });
          clear();
        }}
      />
      <div className="mt-4 space-y-3">
        {clash && <ClashNote text={clash} />}
        {a.leadEmail ? (
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <Toggle checked={notify} onChange={setNotify} label="Email the patient" /> Email the new time to {a.leadEmail}
          </label>
        ) : (
          <p className="text-sm text-slate-500">There's no email address for this patient{a.leadPhone ? `, so call ${phone(a.leadPhone)} with the new time` : ''}.</p>
        )}
      </div>
    </Modal>
  );
}

function NewAppointmentModal({ date, time: t0, onClose, onCreated }: { date: string; time: string; onClose: () => void; onCreated: () => void }) {
  const [form, setForm] = useState({ name: '', phone: '', email: '', service: 'Consultation', date, time: t0, notes: '', status: 'CONFIRMED' });
  const { busy, clash, clear, save } = useBooking();
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <Modal
      open
      onClose={onClose}
      title="New appointment"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!form.date || !form.time || !form.name.trim()}
            onClick={async () => {
              // Date and time are in the clinic's time zone; the server converts them.
              const ok = await save((extra) => api('/appointments', { body: { ...form, ...extra } }), 'Appointment added');
              if (ok) onCreated();
            }}
          >
            {clash ? 'Book both' : 'Add appointment'}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Patient name">{(id) => <Input id={id} required value={form.name} onChange={set('name')} />}</Field>
        <Field label="Treatment">{(id) => <Input id={id} value={form.service} onChange={set('service')} />}</Field>
        <Field label="Phone">{(id) => <Input id={id} type="tel" value={form.phone} onChange={set('phone')} />}</Field>
        <Field label="Email">{(id) => <Input id={id} type="email" value={form.email} onChange={set('email')} />}</Field>
        <div className="sm:col-span-2">
          <TimePicker
            date={form.date}
            time={form.time}
            onChange={(d, t) => {
              setForm((f) => ({ ...f, date: d, time: t }));
              clear();
            }}
          />
        </div>
        {clash && (
          <div className="sm:col-span-2">
            <ClashNote text={clash} />
          </div>
        )}
        <Field label="Status">
          {(id) => (
            <Select id={id} value={form.status} onChange={set('status')}>
              <option value="CONFIRMED">Confirmed</option>
              <option value="REQUESTED">Requested</option>
            </Select>
          )}
        </Field>
        <Field label="Notes" className="sm:col-span-2">{(id) => <Textarea id={id} value={form.notes} onChange={set('notes')} />}</Field>
      </div>
    </Modal>
  );
}
