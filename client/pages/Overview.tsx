import { AlertTriangle, ArrowDownRight, ArrowUpRight, CalendarDays, CheckCircle2, Circle, HelpCircle, Moon, Sun, Users } from 'lucide-react';
import { motion } from 'motion/react';
import { useState, type ReactNode } from 'react';
import type { PageProps } from '../App.tsx';
import { useApi } from '../api.ts';
import { ActivityChart } from '../components/ActivityChart.tsx';
import { Funnel } from '../components/Funnel.tsx';
import { dateTime, money, phone, time, timeAgo } from '../format.ts';
import type { Article, Overview, Settings } from '../types.ts';
import { ApptStatusBadge, Card, EmptyState, ErrorNote, LeadStatusBadge, Loading, PageHeader, Segmented, TierBadge, cx } from '../ui.tsx';

/** Up or down on the period before, in the same units as the number itself. */
function Change({ now, before, days, show = String }: { now: number; before: number; days: number; show?: (n: number) => string }) {
  const diff = now - before;
  if (!before && !now) return null;
  if (!diff) return <p className="mt-1 text-xs text-slate-500">Same as the {days} days before</p>;
  const Icon = diff > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <p className="mt-1 flex items-center gap-1 text-xs text-slate-500">
      <Icon size={14} className={cx('flex-none', diff > 0 ? 'text-emerald-600' : 'text-red-600')} aria-hidden="true" />
      <span>
        <b className="font-semibold text-slate-700">
          {show(Math.abs(diff))} {diff > 0 ? 'more' : 'fewer'}
        </b>{' '}
        than the {days} days before
      </span>
    </p>
  );
}

function Stat({ label, value, children }: { label: string; value: string | number; children?: ReactNode }) {
  return (
    <div className="bg-white px-5 py-4">
      <p className="text-sm text-slate-600">{label}</p>
      <p className="mt-1 font-serif text-[34px] font-semibold leading-none tabular-nums text-slate-900">{value}</p>
      {children}
    </div>
  );
}

/** What the assistant brought in while nobody was at the desk: the reason a clinic has it. */
function NightPanel({ data }: { data: Overview }) {
  const { conversations, leads, value } = data.afterHours;
  const share = data.kpis.conversations ? Math.round((conversations / data.kpis.conversations) * 100) : 0;
  return (
    <section aria-label="While you were closed" className="relative mb-6 overflow-hidden rounded-2xl bg-ink px-5 py-6 text-paper sm:px-7">
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-6">
        <div className="max-w-md">
          <p className="flex items-center gap-2 text-sm text-paper-dim">
            {data.openNow ? <Sun size={16} className="text-lamp" /> : <Moon size={16} className="text-lamp" />}
            {data.openNow ? 'The clinic is open. The assistant is answering too.' : 'The clinic is closed. The assistant is answering.'}
          </p>
          <h2 className="mt-2 font-serif text-2xl font-semibold leading-snug">
            {conversations ? `${share}% of conversations started while you were closed.` : 'Nothing came in while you were closed.'}
          </h2>
        </div>
        <dl className="flex flex-wrap gap-x-9 gap-y-4">
          {[
            { k: 'After-hours chats', v: conversations },
            { k: 'Left their details', v: leads },
            { k: 'Estimated treatment value', v: money(value) },
          ].map((x, i) => (
            <motion.div key={x.k} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.08 * i, duration: 0.35 }} className="flex flex-col-reverse">
              <dt className="mt-1 text-xs text-paper-dim">{x.k}</dt>
              <dd className="font-serif text-3xl font-semibold leading-none tabular-nums text-lamp">{x.v}</dd>
            </motion.div>
          ))}
        </dl>
      </div>
    </section>
  );
}

const linkClass = 'text-xs font-medium text-teal-700 tap hover:underline';

function SetupChecklist({ conversations }: { conversations: number }) {
  const settings = useApi<Settings>('/settings');
  const knowledge = useApi<{ items: Article[] }>('/knowledge');
  if (!settings.data || !knowledge.data) return null;
  const s = settings.data;
  const articles = knowledge.data.items;
  const policies = articles.filter((a) => a.category === 'POLICY');
  const policiesDone = policies.filter((a) => a.published && !/\[[^\]]{3,}\]/.test(a.summary)).length;
  const priced = articles.some((a) => a.priceMin != null || a.priceMax != null);
  const items = [
    { done: !!(s.phone && s.address), label: 'Add your phone number and address', href: '#/settings/clinic' },
    { done: !!s.notificationEmail, label: 'Choose where new-lead alerts are emailed', href: '#/settings/clinic' },
    { done: policiesDone === policies.length && policies.length > 0, label: `Fill in your clinic policies (${policiesDone}/${policies.length} done)`, href: '#/knowledge' },
    { done: priced, label: 'Add price ranges the assistant may quote', href: '#/knowledge' },
    { done: conversations > 0, label: 'Add the chat to your website', href: '#/settings/widget' },
  ];
  const done = items.filter((i) => i.done).length;
  if (done === items.length) return null;
  return (
    <Card title={`Finish setting up (${done}/${items.length})`} className="mb-6">
      <ul className="space-y-2">
        {items.map((i) => (
          <li key={i.label} className="flex items-center gap-2 text-sm">
            {i.done ? <CheckCircle2 size={18} className="text-emerald-600" /> : <Circle size={18} className="text-slate-300" />}
            {i.done ? (
              <span className="text-slate-500 line-through">{i.label}</span>
            ) : (
              <a href={i.href} className="font-medium text-teal-800 tap hover:underline">
                {i.label}
              </a>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function OverviewPage({ me }: PageProps) {
  const [days, setDays] = useState(30);
  const { data, error, loading, reload } = useApi<Overview>(`/overview?days=${days}`);
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const urgent = data?.attention.length ?? 0;
  const visits = data?.today.length ?? 0;

  return (
    <>
      <PageHeader
        title={`${greeting}, ${me.user.name.split(' ')[0]}`}
        subtitle={
          data
            ? `${urgent ? `${urgent} ${urgent === 1 ? 'conversation needs' : 'conversations need'} a person` : 'No conversation is waiting for you'}, and ${visits ? `${visits} ${visits === 1 ? 'visit is' : 'visits are'} booked today` : 'nothing is booked today'}.`
            : ' '
        }
        actions={
          <Segmented
            label="Time range"
            value={days}
            onChange={setDays}
            options={[
              { value: 7, label: '7 days' },
              { value: 30, label: '30 days' },
              { value: 90, label: '90 days' },
            ]}
          />
        }
      />
      {error && <ErrorNote error={error} onRetry={reload} />}
      {loading && !data && <Loading />}
      {data && (
        <div className={cx('transition-opacity', loading && 'opacity-60')}>
          {!me.org.isDemo && <SetupChecklist conversations={data.kpis.conversations} />}

          <NightPanel data={data} />

          <div className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-slate-200 bg-slate-200 lg:grid-cols-4">
            <Stat label="Conversations" value={data.kpis.conversations}>
              <Change now={data.kpis.conversations} before={data.previous.conversations} days={data.days} />
            </Stat>
            <Stat label="Leads captured" value={data.kpis.leads}>
              <Change now={data.kpis.leads} before={data.previous.leads} days={data.days} />
            </Stat>
            <Stat label="Visits requested" value={data.kpis.appointmentsRequested}>
              <Change now={data.kpis.appointmentsRequested} before={data.previous.appointmentsRequested} days={data.days} />
            </Stat>
            <Stat label="Open pipeline" value={money(data.kpis.pipelineValue)}>
              <Change now={data.kpis.pipelineValue} before={data.previous.pipelineValue} days={data.days} show={money} />
            </Stat>
          </div>
          <p className="mt-2 px-1 text-xs text-slate-500">
            {data.kpis.highIntent} high-intent {data.kpis.highIntent === 1 ? 'lead' : 'leads'}, {data.kpis.answerRate}% of questions answered, {data.kpis.followupsSent} follow-up {data.kpis.followupsSent === 1 ? 'email' : 'emails'} written. Pipeline is the estimated value of the treatments people asked about.
          </p>

          <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[1.7fr_1fr]">
            <Card title={`Last ${days} days`}>
              <ActivityChart data={data.series} />
            </Card>
            <Card title="From first question to booked">
              <Funnel
                steps={[
                  { label: 'Started a chat', value: data.kpis.conversations },
                  { label: 'Left their details', value: data.kpis.leads },
                  { label: 'Booked or came in', value: data.kpis.booked },
                ]}
              />
              <p className="mt-5 text-xs text-slate-500">
                <a href="#/leads?view=board" className="font-medium text-teal-700 tap hover:underline">
                  See where each lead is
                </a>
              </p>
            </Card>
          </div>

          <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card title={urgent ? `Needs a person (${urgent})` : 'Needs a person'} padded={false}>
              {data.attention.length === 0 ? (
                <EmptyState icon={<CheckCircle2 size={28} />} title="Nothing urgent" text="Emergencies, urgent problems and callback requests show up here." />
              ) : (
                <ul className="divide-y divide-slate-100">
                  {data.attention.map((a) => (
                    <li key={a.id} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50">
                      <AlertTriangle size={18} className="flex-none text-red-600" aria-hidden="true" />
                      <a href={`#/conversations/${a.id}`} className="min-w-0 flex-1">
                        <span className="block text-sm font-medium text-slate-900">{a.reason ?? 'Needs a follow-up'}</span>
                        <span className="block text-xs text-slate-500">
                          {a.leadName ?? 'Anonymous visitor'}, {timeAgo(a.lastMessageAt)}
                        </span>
                      </a>
                      {a.leadPhone && (
                        <a href={`tel:${a.leadPhone}`} className="flex-none text-sm font-medium tabular-nums text-teal-700 tap hover:underline">
                          {phone(a.leadPhone)}
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card
              title={visits ? "Today's visits" : 'Next visits'}
              padded={false}
              actions={
                <a href="#/appointments" className={linkClass}>
                  Open the calendar
                </a>
              }
            >
              {!visits && data.upcoming.length === 0 ? (
                <EmptyState icon={<CalendarDays size={28} />} title="No upcoming appointments" text="Appointments the assistant books appear here for you to confirm." />
              ) : (
                <ul className="divide-y divide-slate-100">
                  {(visits ? data.today : data.upcoming).slice(0, 6).map((a) => (
                    <li key={a.id}>
                      <a href={a.leadId ? `#/leads/${a.leadId}` : '#/appointments'} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50">
                        <span className={cx('flex-none text-sm font-semibold tabular-nums text-slate-900', visits ? 'w-[4.5rem]' : 'w-32')}>{visits ? time(a.startsAt) : dateTime(a.startsAt)}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-slate-900">{a.leadName ?? 'Patient'}</span>
                          <span className="block truncate text-xs text-slate-500">{a.service}</span>
                        </span>
                        <ApptStatusBadge status={a.status} />
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card
              title="Newest leads"
              padded={false}
              actions={
                <a href="#/leads" className={linkClass}>
                  View all
                </a>
              }
            >
              {data.recentLeads.length === 0 ? (
                <EmptyState icon={<Users size={28} />} title="No leads yet" text="When a visitor shares their phone or email, they become a lead here." />
              ) : (
                <ul className="divide-y divide-slate-100">
                  {data.recentLeads.slice(0, 6).map((l) => (
                    <li key={l.id}>
                      <a href={`#/leads/${l.id}`} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-slate-900">{l.name ?? l.email ?? phone(l.phone)}</p>
                          <p className="truncate text-xs text-slate-500">
                            {l.serviceInterest ?? 'General enquiry'}, {timeAgo(l.createdAt)}
                          </p>
                        </div>
                        <div className="flex flex-none items-center gap-2">
                          <TierBadge tier={l.tier} score={l.score} />
                          <span className="hidden sm:inline">
                            <LeadStatusBadge status={l.status} />
                          </span>
                        </div>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card title="Questions the assistant couldn't answer" padded={false}>
              {data.unanswered.length === 0 ? (
                <EmptyState icon={<HelpCircle size={28} />} title="All questions answered" text="Unanswered questions show up here so you can teach the assistant." />
              ) : (
                <ul className="divide-y divide-slate-100">
                  {data.unanswered.slice(0, 6).map((q) => (
                    <li key={`${q.conversationId}-${q.createdAt}`} className="flex items-center justify-between gap-3 px-4 py-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm text-slate-900">“{q.question}”</p>
                        <p className="text-xs text-slate-500">{timeAgo(q.createdAt)}</p>
                      </div>
                      <a href={`#/knowledge?new=${encodeURIComponent(q.question)}`} className={cx('flex-none', linkClass)}>
                        Teach an answer
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
      )}
    </>
  );
}
