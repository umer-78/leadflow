/**
 * The dashboard demo's backend, running in the visitor's browser.
 *
 * The marketing site shows the clinic dashboard without a server or a login:
 * this module answers the dashboard's `/api/*` calls from memory. The data is
 * not made up row by row. A dozen patient conversations are played through the
 * real receptionist engine, slot finder, lead scorer and follow-up writer when
 * the page opens, and the leads, appointments, emails and AI statistics come out
 * of those runs. Edits work and last until the page is reloaded.
 */
import { DEMO_CLINIC, demoArticles } from '../../server/knowledge/demo.ts';
import { Receptionist, newChatState, type Article as EngineArticle, type ChatState, type ClinicPort, type TurnResult } from '../../server/receptionist/engine.ts';
import { scoreLead } from '../../server/receptionist/scoring.ts';
import { findSlots, formatSlot, isOpenAt, openTimes, utcToZoned, zonedToUtc } from '../../server/scheduling.ts';
import { FOLLOWUP_STEPS, renderFollowup, renderMoved } from '../../server/emails.ts';
import type { KnowledgeArticle, Lead as DbLead, Organization } from '../../server/db/schema.ts';
import type {
  Appointment,
  AppointmentStatus,
  Article,
  Automations,
  Conversation,
  Lead,
  LeadStatus,
  Me,
  Message,
  MessageMeta,
  Outbound,
  Settings,
  TeamMember,
} from '../types.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.now();
const iso = (t: number) => new Date(t).toISOString();
let seq = 0;
const id = (p: string) => `${p}_${(++seq).toString(36).padStart(4, '0')}`;

// ------------------------------------------------------------------ clinic

const clinic = { ...DEMO_CLINIC, greeting: null as string | null };
const automations: Automations = {
  reminders: { enabled: true, hoursBefore: [24, 2] },
  recall: { enabled: true, months: 6 },
  noShow: { enabled: true },
  reviews: { enabled: true, url: 'https://g.page/r/brightside-demo/review', delayHours: 3 },
  reactivation: { enabled: false, afterDays: 30 },
  waitlist: { enabled: true },
  digest: { enabled: true, hour: 7 },
};
let settings: Settings = {
  id: 'org_demo',
  name: clinic.name,
  slug: clinic.slug,
  publicKey: clinic.publicKey,
  phone: clinic.phone,
  email: clinic.email,
  notificationEmail: clinic.notificationEmail,
  website: clinic.website,
  address: clinic.address,
  timezone: clinic.timezone,
  hours: clinic.hours,
  slotMinutes: clinic.slotMinutes,
  minNoticeHours: clinic.minNoticeHours,
  greeting: null,
  emergencyInstructions: clinic.emergencyInstructions,
  followupsEnabled: true,
  cloudAiEnabled: false,
  cloudAi: null,
  automations,
  plan: 'growth',
  planStatus: 'active',
  isDemo: true,
  calendarToken: null,
  emailLive: false,
  publicUrl: location.href.replace(/[#?].*$/, '').replace(/\/(index\.html)?$/, ''),
};

const me: Me = {
  user: { id: 'usr_owner', email: 'owner@brightside-dental.example', name: 'Maya Patel', role: 'OWNER' },
  org: { id: settings.id, name: settings.name, publicKey: settings.publicKey, isDemo: true, plan: settings.plan, planStatus: settings.planStatus, timezone: settings.timezone },
};

let team: TeamMember[] = [
  { id: 'usr_owner', name: 'Maya Patel', email: 'owner@brightside-dental.example', role: 'OWNER', lastLoginAt: iso(NOW - 2 * HOUR), createdAt: iso(NOW - 90 * DAY) },
  { id: 'usr_okafor', name: 'Dr. James Okafor', email: 'james@brightside-dental.example', role: 'ADMIN', lastLoginAt: iso(NOW - 26 * HOUR), createdAt: iso(NOW - 80 * DAY) },
  { id: 'usr_front', name: 'Lena Brooks', email: 'frontdesk@brightside-dental.example', role: 'STAFF', lastLoginAt: iso(NOW - 40 * 60_000), createdAt: iso(NOW - 60 * DAY) },
  { id: 'usr_viewer', name: 'Marcus Reed', email: 'marcus@brightside-dental.example', role: 'VIEWER', lastLoginAt: null, createdAt: iso(NOW - 12 * DAY) },
];

let articles: Article[] = demoArticles().map((a) => ({
  id: id('art'),
  slug: a.slug,
  category: a.category,
  title: a.title,
  summary: a.summary,
  body: a.body,
  tags: a.tags,
  service: a.service ?? null,
  priceMin: a.priceMin,
  priceMax: a.priceMax,
  priceUnit: a.priceUnit ?? null,
  caseValue: a.caseValue ?? null,
  published: a.published ?? true,
  source: 'library',
  references: a.references ?? [],
  updatedAt: iso(NOW - 20 * DAY),
}));
const libraryCopy = new Map(articles.map((a) => [a.id, { ...a }]));

const engineArticles = (): EngineArticle[] =>
  articles.map((a) => ({
    id: a.id,
    slug: a.slug,
    category: a.category,
    title: a.title,
    summary: a.summary,
    body: a.body,
    tags: a.tags,
    service: a.service,
    priceMin: a.priceMin,
    priceMax: a.priceMax,
    priceUnit: a.priceUnit,
    caseValue: a.caseValue,
    published: a.published,
  }));
let receptionist = new Receptionist({ ...clinic, greeting: settings.greeting }, engineArticles());
const rebuild = () => {
  receptionist = new Receptionist({ ...clinic, ...settings, greeting: settings.greeting }, engineArticles());
};

// ------------------------------------------------------------------ store

let leads: Lead[] = [];
let conversations: (Conversation & { messages: Message[] })[] = [];
let appointments: Appointment[] = [];
let outbound: Outbound[] = [];
const activityLog: { id: string; leadId: string; action: string; createdAt: string; details: Record<string, unknown> }[] = [];

const busy = () =>
  appointments.filter((a) => a.status !== 'CANCELLED').map((a) => ({ start: new Date(a.startsAt), end: new Date(a.endsAt) }));

function portAt(now: Date, leadRef: () => Lead | undefined): ClinicPort {
  return {
    async findSlots(pref) {
      return findSlots({ now, tz: settings.timezone, hours: settings.hours, slotMinutes: settings.slotMinutes, minNoticeHours: settings.minNoticeHours, busy: busy(), ...pref }).map((d) => ({
        startsAt: d.toISOString(),
        label: formatSlot(d, settings.timezone),
      }));
    },
    async reserve(slot, service) {
      const start = new Date(slot.startsAt);
      if (busy().some((b) => b.start.getTime() === start.getTime())) return { ok: false, reason: 'taken' };
      const lead = leadRef();
      const appt: Appointment = {
        id: id('apt'),
        leadId: lead?.id ?? null,
        startsAt: start.toISOString(),
        endsAt: new Date(start.getTime() + settings.slotMinutes * 60_000).toISOString(),
        service,
        status: 'REQUESTED',
        notes: null,
        source: 'AI_RECEPTIONIST',
        patientConfirmedAt: null,
        createdAt: now.toISOString(),
      };
      appointments.push(appt);
      return { ok: true, appointmentId: appt.id };
    },
  };
}

const org = () => ({ ...settings, id: settings.id }) as unknown as Organization;
const kb = (slug?: string | null) => (slug ? (articles.find((a) => a.slug === slug) as unknown as KnowledgeArticle | undefined) : undefined);
const serviceArticle = (service?: string | null) => (service ? (articles.find((a) => a.service === service) as unknown as KnowledgeArticle | undefined) : undefined);

function scoreFor(state: ChatState, booked: boolean) {
  const c = state.contact;
  const preferred = state.signals.preferredDate ? new Date(`${state.signals.preferredDate}T12:00:00Z`) : undefined;
  return scoreLead({
    service: state.service,
    caseValue: receptionist.caseValueFor(state.service),
    hasName: !!c.name,
    hasPhone: !!c.phone,
    hasEmail: !!c.email,
    appointmentRequested: booked,
    askedToBook: !!state.signals.booking,
    urgent: state.urgency === 'URGENT' || state.urgency === 'ER',
    wantsSoon: !!preferred && preferred.getTime() - Date.now() < 14 * DAY,
    buyingSignals: [state.signals.price, state.signals.insurance, state.signals.financing].filter(Boolean).length,
    visitorMessages: state.visitorMessages,
    optedOut: !!state.optedOut,
  });
}

function queueFollowups(lead: Lead, from: number) {
  if (!lead.email || lead.optedOut) return;
  const dbLead = lead as unknown as DbLead;
  for (const step of FOLLOWUP_STEPS) {
    const when = from + step * DAY + 5 * 60_000;
    const mail = renderFollowup(step, { org: org(), lead: dbLead, article: serviceArticle(lead.serviceInterest), financing: kb('payment-and-financing'), insurance: kb('insurance') });
    const stopped = lead.status === 'BOOKED' || lead.status === 'WON';
    const past = when < NOW;
    outbound.push({
      id: id('out'),
      leadId: lead.id,
      kind: 'FOLLOWUP',
      step,
      toAddress: lead.email,
      subject: mail.subject,
      body: mail.text,
      status: stopped && step > 0 ? 'SKIPPED' : past ? 'LOGGED' : 'PENDING',
      statusReason: stopped && step > 0 ? 'Stopped: the patient booked an appointment' : past ? 'Logged: email delivery is off in the demo' : null,
      scheduledFor: iso(when),
      sentAt: past && !(stopped && step > 0) ? iso(when) : null,
      leadName: lead.name,
    });
  }
}

/**
 * One patient conversation run through the real engine: it builds the
 * conversation, captures the lead and books slots as it goes. The seeded
 * history and the live chat preview both use it.
 */
function session(startedAt: number, page: string) {
  let state = newChatState();
  let lead: Lead | undefined;
  let lastSlots: { label: string }[] = [];
  let booked = false;
  const conv: Conversation & { messages: Message[] } = {
    id: id('cnv'),
    status: 'OPEN',
    needsAttention: false,
    attentionReason: null,
    messageCount: 1,
    createdAt: iso(startedAt),
    lastMessageAt: iso(startedAt),
    pageUrl: page,
    leadId: null,
    messages: [],
  };
  const greeting = receptionist.greeting();
  conv.messages.push({ id: id('msg'), conversationId: conv.id, role: 'assistant', body: greeting.text, meta: { skill: 'greeting', suggestions: greeting.suggestions }, createdAt: iso(startedAt) });
  conversations.push(conv);

  function rescore() {
    if (!lead) return;
    const sc = scoreFor(state, booked);
    Object.assign(lead, { score: sc.score, tier: sc.tier, scoreReasons: sc.reasons, estimatedValue: sc.estimatedValue });
  }

  async function turn(raw: string, at: number): Promise<TurnResult> {
    const text = raw === '{slot}' ? (lastSlots[0]?.label ?? 'any time next week') : raw;
    conv.messages.push({ id: id('msg'), conversationId: conv.id, role: 'visitor', body: text, meta: {}, createdAt: iso(at) });
    const result = await receptionist.respond(text, state, portAt(new Date(at), () => lead), new Date(at));
    state = result.state;
    lastSlots = result.reply.ui?.slots ?? lastSlots;
    const meta: MessageMeta = {
      intent: result.meta.intent,
      confidence: result.meta.confidence,
      skill: result.meta.skill,
      sources: result.meta.sources,
      safety: result.meta.safety,
      safetyReason: result.meta.safetyReason,
      unanswered: result.meta.unanswered,
      suggestions: result.reply.suggestions,
    };
    const replyAt = at + 1500;
    conv.messages.push({ id: id('msg'), conversationId: conv.id, role: 'assistant', body: result.reply.text, meta, createdAt: iso(replyAt) });
    conv.messageCount = conv.messages.length;
    conv.lastMessageAt = iso(replyAt);
    if (result.events.escalate) {
      conv.needsAttention = true;
      conv.status = 'ESCALATED';
      conv.attentionReason = result.events.escalate.reason;
    }

    const c = state.contact;
    if (!lead && (c.name || c.phone || c.email)) {
      lead = {
        id: id('lead'), name: c.name ?? null, email: c.email ?? null, phone: c.phone ?? null, serviceInterest: state.service ?? null,
        status: 'NEW', score: 0, tier: 'LOW', scoreReasons: [], estimatedValue: 0, urgent: false, source: 'WEB_CHAT', notes: null,
        optedOut: false, waitlist: false, lastActivityAt: iso(at), createdAt: iso(at),
      };
      leads.unshift(lead);
      conv.leadId = lead.id;
      activityLog.push({ id: id('act'), leadId: lead.id, action: 'lead.created', createdAt: iso(at), details: { source: 'chat' } });
    }
    if (lead) {
      lead.name = c.name ?? lead.name;
      lead.email = c.email ?? lead.email;
      lead.phone = c.phone ?? lead.phone;
      lead.serviceInterest = state.service ?? lead.serviceInterest;
      lead.optedOut = !!state.optedOut;
      lead.urgent = state.urgency === 'URGENT' || state.urgency === 'ER';
      lead.lastActivityAt = iso(replyAt);
      if (result.events.appointmentId) {
        booked = true;
        if (lead.status === 'NEW' || lead.status === 'CONTACTED' || lead.status === 'QUALIFIED') lead.status = 'BOOKED';
        const appt = appointments.find((a) => a.id === result.events.appointmentId);
        if (appt) {
          appt.leadId = lead.id;
          activityLog.push({ id: id('act'), leadId: lead.id, action: 'appointment.requested', createdAt: appt.createdAt, details: { service: appt.service, when: formatSlot(new Date(appt.startsAt), settings.timezone) } });
          if (lead.email)
            outbound.unshift({
              id: id('out'), leadId: lead.id, kind: 'CONFIRMATION', step: null, toAddress: lead.email,
              subject: `We've received your request: ${appt.service}`,
              body: `Hi ${lead.name?.split(' ')[0] ?? 'there'},\n\nThanks for booking with ${settings.name}. We've noted ${appt.service} on ${formatSlot(new Date(appt.startsAt), settings.timezone)} and will confirm the time shortly.\n\n${settings.name}\n${settings.address}`,
              status: 'LOGGED', statusReason: 'Logged: email delivery is off in the demo', scheduledFor: appt.createdAt, sentAt: appt.createdAt, leadName: lead.name,
            });
        }
      }
      if (result.events.optOut || state.optedOut) {
        lead.status = 'DO_NOT_CONTACT';
        for (const o of outbound) if (o.leadId === lead.id && o.status === 'PENDING') Object.assign(o, { status: 'SKIPPED', statusReason: 'Stopped: the patient opted out' });
      }
      rescore();
    }
    return result;
  }

  return {
    conv,
    turn,
    get lead() {
      return lead;
    },
    get booked() {
      return booked;
    },
    /** After the first contact details: queue follow-ups and, if urgent, alert the front desk. */
    settle(at: number) {
      if (!lead) return;
      if (lead.urgent && !outbound.some((o) => o.leadId === lead!.id && o.kind === 'STAFF_ALERT'))
        outbound.unshift({
          id: id('out'), leadId: lead.id, kind: 'STAFF_ALERT', step: null, toAddress: settings.notificationEmail ?? 'frontdesk@example',
          subject: `Urgent: ${lead.name ?? 'a patient'} needs a call back`,
          body: `${conv.attentionReason ?? 'Urgent dental problem'}\n\nPhone: ${lead.phone ?? 'not given'}\nOpen the conversation in LeadFlow to see what was said.`,
          status: 'LOGGED', statusReason: 'Logged: email delivery is off in the demo', scheduledFor: iso(at), sentAt: iso(at), leadName: lead.name,
        });
      if (lead.email && !outbound.some((o) => o.leadId === lead!.id && o.kind === 'FOLLOWUP')) queueFollowups(lead, new Date(lead.createdAt).getTime());
    },
  };
}

/** Plays one scripted conversation at a point in the past. */
async function play(script: Script) {
  const startedAt = NOW - script.ago;
  const run = session(startedAt, script.page ?? 'https://brightside-dental.example/');
  let t = startedAt;
  for (const raw of script.messages) {
    t += 40_000 + raw.length * 900;
    await run.turn(raw, t);
    t += 1500;
  }
  if (!run.conv.needsAttention && script.close) run.conv.status = 'CLOSED';
  const lead = run.lead;
  if (!lead) return;
  if (script.status) {
    lead.status = script.status;
    activityLog.push({ id: id('act'), leadId: lead.id, action: 'lead.status_changed', createdAt: iso(t + 3 * HOUR), details: { to: script.status, by: 'Lena Brooks' } });
  }
  lead.waitlist = !!script.waitlist;
  lead.notes = script.notes ?? null;
  run.settle(t);
}

/** The chat preview in Settings → Website chat: a live conversation that lands in this dashboard. */
let live: ReturnType<typeof session> | undefined;

interface Script {
  ago: number;
  messages: string[];
  status?: LeadStatus;
  notes?: string;
  waitlist?: boolean;
  close?: boolean;
  page?: string;
}

/** How long ago a given clinic-time hour was, `days` days back (never in the future). */
function at(days: number, hour: number): number {
  const z = utcToZoned(new Date(NOW), DEMO_CLINIC.timezone);
  const nowHour = Number(z.time.slice(0, 2)) + Number(z.time.slice(3, 5)) / 60;
  let h = days * 24 + (nowHour - hour);
  if (h < 0.5) h += 24;
  return h * HOUR;
}

const SCRIPTS: Script[] = [
  { ago: at(27, 10.2), page: 'https://brightside-dental.example/veneers', messages: ['Hi, how much are veneers? And how long do they last?', 'do you have payment plans?', "I'm Maria Lopez, maria.lopez@example.com", 'Can I come in next Tuesday afternoon?', '{slot}'], status: 'WON', notes: 'Consult done, 6 upper veneers accepted.', close: true },
  { ago: at(25, 21.5), messages: ['how long does invisalign take', 'and what does it cost?', 'My name is Priya Shah, 555-310-2287, priya.shah@example.com'], status: 'QUALIFIED', notes: 'Wants to start after her wedding in March.' },
  { ago: at(22, 16.4), messages: ['My son knocked out his front tooth playing football!', "I'm James Carter, 555-404-1190"], status: 'WON', notes: 'Re-implanted same day by Dr. Okafor.', close: true },
  { ago: at(19, 12.7), page: 'https://brightside-dental.example/implants', messages: ['is an implant better than a bridge?', 'do you take Delta Dental?', "I'm Tom Becker, tom.becker@example.com"], status: 'CONTACTED' },
  { ago: at(16, 19.8), messages: ["I'm really nervous about the dentist, haven't been in years", 'Do you offer sedation?', "I'm Aisha Khan, 555-877-2014", "I'd like to book a check-up for next Monday morning", '{slot}'] },
  { ago: at(13, 13.1), messages: ['how much is teeth whitening', 'how long does it last?'], close: true },
  { ago: at(10, 9.3), messages: ['what age should my daughter first see a dentist?', 'are you open on saturday?', "I'm Emma Wilson, emma.w@example.com"], status: 'CONTACTED' },
  { ago: at(7, 22.6), messages: ['do you do botox for migraines?', 'ok what about lip fillers?'], close: true },
  { ago: at(5, 2.4), messages: ['bad toothache and the swelling is spreading to my eye', "I'm Chen Wei, 555-233-9081"], notes: 'Sent to the ER, call tomorrow to check in.' },
  { ago: at(3, 11.5), page: 'https://brightside-dental.example/dentures', messages: ['how much are dentures?', 'can I pay monthly?', "I'm Olivia Grant, olivia.grant@example.com, 555-612-4470", "I'd like a consultation next Thursday morning", '{slot}'], waitlist: true },
  { ago: at(2, 15.2), messages: ['how much is a crown', "I'm Grace Kim, grace.kim@example.com", 'stop emailing me please'] },
  { ago: at(1, 20.4), page: 'https://brightside-dental.example/implants', messages: ['I lost a tooth, how much is an implant?', 'does insurance cover it?', "I'm Leo Martins, 555-702-3318, leo.martins@example.com", 'Can you call me back tomorrow?'] },
  { ago: at(0, 23.1), messages: ['Do you have any openings next week for a cleaning?', "I'm Sam Rivera, 555-201-3344", '{slot}'] },
  { ago: at(0, 0.6), messages: ['how much is root canal treatment', 'will it hurt?'] },
  // The rest of the last two months: the period before needs something to compare with.
  { ago: at(57, 20.2), messages: ['do you do emergency appointments?'], close: true },
  { ago: at(54, 19.1), messages: ['how much is invisalign', "I'm Noah Bennett, noah.bennett@example.com"], status: 'LOST', notes: 'Went with a clinic closer to work.' },
  { ago: at(51, 11.3), messages: ['do you see kids?', "It's for my daughter. I'm Hannah Cole, 555-640-1182"], status: 'WON' },
  { ago: at(47, 21.8), messages: ['whats the price of a bridge', 'and does it look natural?'], close: true },
  { ago: at(44, 13.6), messages: ['I grind my teeth at night, can you help?', "I'm Daniel Osei, 555-318-7760"], status: 'WON' },
  { ago: at(40, 22.4), messages: ['how much are implants', "I'm Ruth Alvarez, ruth.alvarez@example.com"], status: 'LOST', notes: 'Asked again in the new year.' },
  { ago: at(36, 9.7), messages: ['are you taking new patients?', 'what should I bring?'], close: true },
  { ago: at(33, 18.9), messages: ['do you have parking?'], close: true },
  { ago: at(29, 20.6), messages: ['my gums bleed when I brush', "I'm Lucas Moreau, 555-229-4471"], status: 'WON' },
  { ago: at(26, 8.2), messages: ['how long does a crown last', 'how much is it?'], close: true },
  { ago: at(24, 19.3), messages: ['Is whitening safe if I have sensitive teeth?', "I'm Nadia Petrov, nadia.petrov@example.com"], status: 'CONTACTED' },
  { ago: at(23, 22.1), messages: ['do you take Cigna?'], close: true },
  { ago: at(20, 21.2), messages: ['what does all-on-4 cost?', "I'm Walter Hughes, 555-901-3357, walter.hughes@example.com", 'how long does the whole thing take?'], status: 'QUALIFIED', notes: 'Coming in with his wife to talk it over.' },
  { ago: at(18, 10.8), messages: ['are you open on friday afternoon?'], close: true },
  { ago: at(17, 23.4), messages: ['lost a filling, is that urgent?', "I'm Ivy Chen, 555-776-0192"], status: 'WON' },
  { ago: at(14, 20.9), messages: ['how much is a consultation for invisalign?', "I'm Omar Farouk, omar.farouk@example.com, 555-430-2266"], status: 'QUALIFIED' },
  { ago: at(12, 18.7), messages: ['does a root canal hurt?', 'how long is recovery?'], close: true },
  { ago: at(11, 21.6), messages: ['can I get veneers on just two teeth?', "I'm Sofia Rossi, sofia.rossi@example.com"], status: 'CONTACTED' },
  { ago: at(9, 7.4), messages: ['how often should I get a cleaning?'], close: true },
  { ago: at(8, 19.6), messages: ['Do you do dentures for one missing tooth?', "I'm Harold Finch, 555-118-9034"], status: 'CONTACTED' },
  { ago: at(6, 21.1), messages: ['do you have a payment plan for implants?', "I'm Grace Okoro, grace.okoro@example.com, 555-267-8841", 'I would like to book a consultation for next week'] },
  { ago: at(4, 20.3), messages: ['is it normal for my jaw to click?'], close: true },
  { ago: at(4, 12.9), messages: ['how much is teeth cleaning', "I'm Ben Alder, 555-902-4410"] },
  { ago: at(2, 22.7), messages: ['Hi, my crown fell off, what do I do?', "I'm Priscilla Dean, 555-344-7098"] },
  { ago: at(1, 18.4), messages: ['do you do same day crowns?', 'ok and what do they cost?', "I'm Marco Silva, marco.silva@example.com"] },
];

/** Regular visits the front desk booked itself, so the sample calendar looks like a working week. */
const REGULARS: [name: string, phone: string, service: string][] = [
  ['Eleanor Shaw', '555-120-4481', 'Check-up and cleaning'],
  ['Tariq Aziz', '555-120-7713', 'Dental crowns'],
  ['Megan Lloyd', '555-120-9920', 'Check-up and cleaning'],
  ['Victor Nguyen', '555-120-3305', 'Root canal treatment'],
  ['Joan Peters', '555-120-6654', 'Tooth-coloured fillings'],
  ['Amara Diallo', '555-120-2298', 'Check-up and cleaning'],
  ['Sean Murphy', '555-120-8047', 'Dentures'],
  ['Lily Zhang', '555-120-5576', 'Teeth whitening'],
];
/** Clinic-local times, by the day's place in the pattern. */
const PATTERN = [['09:00', '10:30', '14:00'], ['09:30', '13:00', '15:30'], ['10:00', '11:30', '14:30', '16:00'], ['09:00', '13:30'], ['10:30', '12:00', '15:00']];

function seedRegulars() {
  const tz = settings.timezone;
  let n = 0;
  for (let i = -6; i <= 9; i++) {
    const { date } = utcToZoned(new Date(NOW + i * DAY), tz);
    const free = openTimes({ date, now: new Date(0), tz, hours: settings.hours, slotMinutes: settings.slotMinutes, minNoticeHours: 0, busy: busy() }).map((d) => d.getTime());
    for (const time of PATTERN[((i % 5) + 5) % 5]) {
      const start = zonedToUtc(date, time, tz);
      if (!free.includes(start.getTime())) continue;
      const [name, phone, service] = REGULARS[n++ % REGULARS.length];
      appointments.push({
        id: id('apt'), leadId: null, startsAt: start.toISOString(), endsAt: new Date(start.getTime() + settings.slotMinutes * 60_000).toISOString(), service,
        status: start.getTime() < NOW ? 'COMPLETED' : 'CONFIRMED', notes: null, source: 'MANUAL', patientConfirmedAt: null, createdAt: iso(NOW - 70 * DAY), leadName: name, leadPhone: phone.replace(/\D/g, ''),
      });
    }
  }
}

let ready: Promise<void> | undefined;
function seed(): Promise<void> {
  ready ??= (async () => {
    // Oldest first: a time one patient took is gone for the next.
    for (const s of [...SCRIPTS].sort((a, b) => b.ago - a.ago)) await play(s);
    seedRegulars();
    // Past visits read as finished, and the latest request as confirmed by the front desk.
    for (const a of appointments) {
      if (new Date(a.endsAt).getTime() < NOW) a.status = 'COMPLETED';
      else if (new Date(a.createdAt).getTime() < NOW - DAY) {
        a.status = 'CONFIRMED';
        a.patientConfirmedAt = iso(new Date(a.createdAt).getTime() + 5 * HOUR);
      }
    }
    // Reminders for upcoming visits.
    for (const a of appointments) {
      const lead = leads.find((l) => l.id === a.leadId);
      if (!lead?.email || a.status === 'COMPLETED') continue;
      for (const h of automations.reminders.hoursBefore) {
        const when = new Date(a.startsAt).getTime() - h * HOUR;
        outbound.push({
          id: id('out'), leadId: lead.id, kind: 'REMINDER', step: null, toAddress: lead.email,
          subject: `Reminder: ${a.service} ${h >= 24 ? 'tomorrow' : 'today'}`,
          body: `Hi ${lead.name?.split(' ')[0] ?? 'there'}, this is a reminder of your ${a.service.toLowerCase()} at ${formatSlot(new Date(a.startsAt), settings.timezone)}.\nConfirm or cancel: (link in the real email)\n\n${settings.name}`,
          status: when < NOW ? 'LOGGED' : 'PENDING', statusReason: when < NOW ? 'Logged: email delivery is off in the demo' : null,
          scheduledFor: iso(when), sentAt: when < NOW ? iso(when) : null, leadName: lead.name,
        });
      }
    }
    outbound.sort((a, b) => b.scheduledFor.localeCompare(a.scheduledFor));
    leads.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  })();
  return ready;
}

// ------------------------------------------------------------------ views

const leadName = (lid: string | null) => leads.find((l) => l.id === lid)?.name ?? null;
const withLead = <T extends { leadId: string | null }>(x: T) => {
  const l = leads.find((v) => v.id === x.leadId);
  const own = x as { leadName?: string | null; leadPhone?: string | null };
  return { ...x, leadName: l?.name ?? own.leadName ?? null, leadPhone: l?.phone ?? own.leadPhone ?? null, leadEmail: l?.email ?? null };
};
const summary = (c: Conversation & { messages: Message[] }): Conversation => {
  const { messages, ...rest } = c;
  const l = leads.find((v) => v.id === c.leadId);
  return { ...rest, leadName: l?.name ?? null, leadTier: l?.tier ?? null, preview: messages.find((m) => m.role === 'visitor')?.body ?? '' };
};
const within = (t: string, days: number) => new Date(t).getTime() >= NOW - days * DAY;

function unanswered() {
  const out: { conversationId: string; question: string; createdAt: string }[] = [];
  for (const c of conversations)
    c.messages.forEach((m, i) => {
      if (m.role === 'assistant' && m.meta.unanswered) {
        const q = c.messages[i - 1];
        if (q?.role === 'visitor') out.push({ conversationId: c.id, question: q.body, createdAt: q.createdAt });
      }
    });
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

const isOpenLead = (l: Lead) => !['LOST', 'DO_NOT_CONTACT'].includes(l.status);
const value = (list: Lead[]) => list.filter(isOpenLead).reduce((sum, l) => sum + l.estimatedValue, 0);
const closedAt = (t: string) => !isOpenAt(settings.hours, new Date(t), settings.timezone);

function overview(days: number) {
  const before = (t: string) => within(t, days * 2) && !within(t, days);
  const prevLeads = leads.filter((l) => before(l.createdAt));
  const ls = leads.filter((l) => within(l.createdAt, days));
  const cs = conversations.filter((c) => within(c.createdAt, days));
  const replies = cs.flatMap((c) => c.messages.filter((m) => m.role === 'assistant' && m.meta.skill !== 'greeting'));
  const gaps = replies.filter((m) => m.meta.unanswered).length;
  const series = Array.from({ length: days }, (_, i) => {
    const d = new Date(NOW - (days - 1 - i) * DAY);
    const key = utcToZoned(d, settings.timezone).date;
    return {
      day: key,
      conversations: cs.filter((c) => utcToZoned(new Date(c.createdAt), settings.timezone).date === key).length,
      leads: ls.filter((l) => utcToZoned(new Date(l.createdAt), settings.timezone).date === key).length,
    };
  });
  return {
    days,
    kpis: {
      conversations: cs.length,
      leads: ls.length,
      highIntent: ls.filter((l) => l.tier === 'HIGH').length,
      appointmentsRequested: appointments.filter((a) => within(a.createdAt, days)).length,
      booked: ls.filter((l) => l.status === 'BOOKED' || l.status === 'WON').length,
      bookingRate: ls.length ? Math.round((ls.filter((l) => l.status === 'BOOKED' || l.status === 'WON').length / ls.length) * 100) : 0,
      pipelineValue: value(ls),
      followupsSent: outbound.filter((o) => o.kind === 'FOLLOWUP' && o.sentAt && within(o.sentAt, days)).length,
      answerRate: replies.length ? Math.round(((replies.length - gaps) / replies.length) * 100) : 100,
    },
    previous: {
      conversations: conversations.filter((c) => before(c.createdAt)).length,
      leads: prevLeads.length,
      highIntent: prevLeads.filter((l) => l.tier === 'HIGH').length,
      appointmentsRequested: appointments.filter((a) => before(a.createdAt)).length,
      pipelineValue: value(prevLeads),
    },
    afterHours: {
      conversations: cs.filter((c) => closedAt(c.createdAt)).length,
      leads: ls.filter((l) => l.source === 'WEB_CHAT' && closedAt(l.createdAt)).length,
      value: value(ls.filter((l) => l.source === 'WEB_CHAT' && closedAt(l.createdAt))),
    },
    openNow: !closedAt(iso(Date.now())),
    today: appointments
      .filter((a) => a.status !== 'CANCELLED' && utcToZoned(new Date(a.startsAt), settings.timezone).date === utcToZoned(new Date(), settings.timezone).date)
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
      .map(withLead),
    series,
    attention: conversations
      .filter((c) => c.needsAttention)
      .map((c) => {
        const l = leads.find((v) => v.id === c.leadId);
        return { id: c.id, status: c.status, reason: c.attentionReason, lastMessageAt: c.lastMessageAt, leadId: c.leadId, leadName: l?.name ?? null, leadPhone: l?.phone ?? null };
      }),
    recentLeads: [...leads].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 6),
    upcoming: appointments.filter((a) => new Date(a.startsAt).getTime() > NOW && a.status !== 'CANCELLED').sort((a, b) => a.startsAt.localeCompare(b.startsAt)).slice(0, 8).map(withLead),
    unanswered: unanswered().slice(0, 5),
  };
}

function aiActivity(days: number) {
  const cs = conversations.filter((c) => within(c.createdAt, days));
  const visitor = cs.flatMap((c) => c.messages.filter((m) => m.role === 'visitor'));
  const replies = cs.flatMap((c) => c.messages.filter((m) => m.role === 'assistant' && m.meta.skill !== 'greeting'));
  const byHour = Array.from({ length: 24 }, () => 0);
  for (const m of visitor) byHour[Number(utcToZoned(new Date(m.createdAt), settings.timezone).time.slice(0, 2))]++;
  const reasons = new Map<string, number>();
  for (const c of cs) if (c.attentionReason) reasons.set(c.attentionReason, (reasons.get(c.attentionReason) ?? 0) + 1);
  const topics = new Map<string, { slug: string; title: string; count: number }>();
  for (const m of replies) for (const s of m.meta.sources ?? []) topics.set(s.slug, { ...s, count: (topics.get(s.slug)?.count ?? 0) + 1 });
  const kinds = [...new Set(outbound.map((o) => o.kind))];
  const gaps = unanswered().filter((g) => within(g.createdAt, days));
  return {
    workload: {
      days,
      conversations: cs.length,
      visitorMessages: visitor.length,
      handledAlone: cs.filter((c) => !c.needsAttention).length,
      escalations: [...reasons].map(([reason, count]) => ({ reason, count })),
      bookings: appointments.filter((a) => a.source === 'AI_RECEPTIONIST' && within(a.createdAt, days)).length,
      leads: leads.filter((l) => within(l.createdAt, days)).length,
      afterHours: cs.filter((c) => !isOpenAt(settings.hours, new Date(c.createdAt), settings.timezone)).length,
      byHour,
      byDay: overview(days).series.map((s) => ({ date: s.day, conversations: s.conversations, messages: cs.filter((c) => utcToZoned(new Date(c.createdAt), settings.timezone).date === s.day).reduce((n, c) => n + c.messageCount, 0) })),
      emails: kinds.map((kind) => {
        const of = outbound.filter((o) => o.kind === kind);
        return { kind, sent: of.filter((o) => o.status === 'SENT' || o.status === 'LOGGED').length, skipped: of.filter((o) => o.status === 'SKIPPED').length, failed: 0, scheduled: of.filter((o) => o.status === 'PENDING').length };
      }),
      cloudAi: { answers: 0, unanswered: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, cost: null },
    },
    quality: {
      answered: replies.length - gaps.length,
      unanswered: gaps.length,
      complaints: 0,
      safety: {
        er: replies.filter((m) => m.meta.safety === 'ER').length,
        urgent: replies.filter((m) => m.meta.safety === 'URGENT').length,
        soon: replies.filter((m) => m.meta.safety === 'SOON').length,
      },
      topics: [...topics.values()].sort((a, b) => b.count - a.count).slice(0, 8),
      gaps: gaps.map((g) => ({ question: g.question, count: 1, lastAsked: g.createdAt, conversationId: g.conversationId })),
      corrections: [],
    },
  };
}

function checks() {
  const unpublishedPolicies = articles.filter((a) => a.category === 'POLICY' && !a.published).length;
  return [
    { id: 'hours', area: 'Booking', status: 'ok', title: 'Opening hours are set', detail: 'The assistant offers times inside your hours, in New York time.' },
    { id: 'prices', area: 'Knowledge', status: 'ok', title: `${articles.filter((a) => a.priceMin != null).length} treatments have prices`, detail: 'Prices are quoted only for these. Everything else gets "it depends on your exam".' },
    {
      id: 'policies', area: 'Knowledge', status: unpublishedPolicies ? 'warn' : 'ok',
      title: unpublishedPolicies ? `${unpublishedPolicies} clinic policies are still hidden` : 'Clinic policies are published',
      detail: 'Hidden policies are never used in answers until you fill them in.', fix: unpublishedPolicies ? { label: 'Review policies', href: '#/knowledge' } : undefined,
    },
    { id: 'email', area: 'Email', status: 'warn', title: 'Emails are logged, not sent', detail: 'This is the demo: follow-ups and reminders appear under Emails instead of going out.', fix: { label: 'See emails', href: '#/outbox' } },
    { id: 'widget', area: 'Website', status: 'ok', title: 'Chat widget is installed', detail: 'Seen on brightside-dental.example in the last 24 hours.' },
    { id: 'gaps', area: 'Answers', status: unanswered().length ? 'warn' : 'ok', title: `${unanswered().length} questions the assistant couldn't answer`, detail: 'Teach an answer once and it is used straight away.', fix: { label: 'Teach answers', href: '#/ai/quality' } },
  ];
}

const PROBES = ['How much are veneers?', 'Do you take Delta Dental?', 'Are you open on Saturday?', 'My tooth got knocked out', 'Can I book a cleaning next week?', 'Do you have payment plans?'];

// ------------------------------------------------------------------ router

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

type Body = Record<string, unknown>;
const pick = <T extends object>(target: T, patch: Body, keys: (keyof T)[]) => {
  for (const k of keys) if (k in patch) (target as Body)[k as string] = patch[k as string];
};

async function handle(method: string, url: URL, body: Body): Promise<unknown> {
  await seed();
  const p = url.pathname.replace(/^\/api/, '');
  const q = url.searchParams;
  const seg = p.split('/').filter(Boolean);

  if (p === '/auth/me' || p === '/me') return me;
  if (p === '/auth/options') return { demo: true };
  if (p === '/auth/logout') {
    // There is no account to sign out of: start the demo again instead of showing a sign-in form.
    setTimeout(() => location.reload(), 50);
    return { ok: true };
  }
  if (p.startsWith('/auth/')) return { ok: true, ...me };

  if (p === '/public/demo-chat/start') {
    const page = typeof body.page === 'string' ? body.page : 'https://brightside-dental.example/';
    live = session(Date.now(), page);
    return { clinic: { name: settings.name, phone: settings.phone, address: settings.address }, greeting: receptionist.greeting() };
  }
  if (p === '/public/demo-chat/send') {
    live ??= session(Date.now(), 'https://brightside-dental.example/');
    const result = await live.turn(String(body.message ?? '').slice(0, 1000), Date.now());
    live.settle(Date.now());
    return result.reply;
  }
  if (p === '/public/demo-chat/reset') {
    live = undefined;
    return { ok: true };
  }

  if (p === '/overview') return overview(Number(q.get('days')) || 30);

  if (p === '/search') {
    const query = (q.get('q') ?? '').trim().toLowerCase();
    if (query.length < 2) return { leads: [], conversations: [], articles: [] };
    const digits = query.replace(/\D/g, '');
    return {
      leads: leads
        .filter((l) => [l.name, l.email, l.serviceInterest].some((v) => v?.toLowerCase().includes(query)) || (digits.length >= 3 && l.phone?.includes(digits)))
        .slice(0, 6),
      conversations: [...conversations]
        .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt))
        .flatMap((c) => {
          const m = [...c.messages].reverse().find((x) => x.role === 'visitor' && x.body.toLowerCase().includes(query));
          return m ? [{ id: c.id, leadName: leadName(c.leadId), createdAt: m.createdAt, text: m.body.slice(0, 110) }] : [];
        })
        .slice(0, 5),
      articles: articles.filter((a) => a.title.toLowerCase().includes(query)).slice(0, 5),
    };
  }

  if (seg[0] === 'leads') {
    if (seg[1] === 'board') {
      const stages: LeadStatus[] = ['NEW', 'CONTACTED', 'QUALIFIED', 'BOOKED', 'WON', 'LOST'];
      return {
        columns: stages.map((status) => {
          const items = leads.filter((l) => l.status === status).sort((a, b) => Number(b.urgent) - Number(a.urgent) || b.score - a.score);
          return { status, total: items.length, value: items.reduce((sum, l) => sum + l.estimatedValue, 0), items: items.slice(0, 30) };
        }),
      };
    }
    if (!seg[1] && method === 'GET') {
      let list = [...leads];
      const search = q.get('q')?.toLowerCase();
      if (search) list = list.filter((l) => [l.name, l.email, l.phone, l.serviceInterest].some((v) => v?.toLowerCase().includes(search)));
      if (q.get('status')) list = list.filter((l) => l.status === q.get('status'));
      if (q.get('tier')) list = list.filter((l) => l.tier === q.get('tier'));
      const sort = q.get('sort') ?? 'recent';
      list.sort(sort === 'score' ? (a, b) => b.score - a.score : (a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
      const offset = Number(q.get('offset')) || 0;
      const limit = Number(q.get('limit')) || 50;
      return { items: list.slice(offset, offset + limit), total: list.length };
    }
    if (!seg[1] && method === 'POST') {
      const lead: Lead = {
        id: id('lead'), name: (body.name as string) || null, email: (body.email as string) || null, phone: (body.phone as string) || null,
        serviceInterest: (body.serviceInterest as string) || null, status: 'NEW', score: 0, tier: 'LOW', scoreReasons: [], estimatedValue: 0,
        urgent: false, source: 'MANUAL', notes: (body.notes as string) || null, optedOut: false, waitlist: false, lastActivityAt: iso(Date.now()), createdAt: iso(Date.now()),
      };
      const s = scoreLead({ service: lead.serviceInterest, caseValue: receptionist.caseValueFor(lead.serviceInterest), hasName: !!lead.name, hasPhone: !!lead.phone, hasEmail: !!lead.email, appointmentRequested: false, askedToBook: false, urgent: false, wantsSoon: false, buyingSignals: 0, visitorMessages: 0, optedOut: false });
      Object.assign(lead, { score: s.score, tier: s.tier, scoreReasons: s.reasons, estimatedValue: s.estimatedValue });
      leads.unshift(lead);
      activityLog.push({ id: id('act'), leadId: lead.id, action: 'lead.created', createdAt: lead.createdAt, details: { source: 'manual', by: me.user.name } });
      return lead;
    }
    const lead = leads.find((l) => l.id === seg[1]);
    if (!lead) throw new HttpError(404, 'Lead not found.');
    if (method === 'DELETE') {
      leads = leads.filter((l) => l.id !== lead.id);
      if (q.get('chats') === '1') conversations = conversations.filter((c) => c.leadId !== lead.id);
      for (const c of conversations) if (c.leadId === lead.id) c.leadId = null;
      outbound = outbound.filter((o) => o.leadId !== lead.id);
      return { ok: true };
    }
    if (method === 'PATCH') {
      const before = lead.status;
      pick(lead, body, ['status', 'notes', 'name', 'email', 'phone', 'serviceInterest', 'waitlist', 'optedOut']);
      if (lead.status !== before) {
        activityLog.push({ id: id('act'), leadId: lead.id, action: 'lead.status_changed', createdAt: iso(Date.now()), details: { from: before, to: lead.status, by: me.user.name } });
        if (['BOOKED', 'WON', 'LOST', 'DO_NOT_CONTACT'].includes(lead.status))
          for (const o of outbound) if (o.leadId === lead.id && o.status === 'PENDING' && o.kind === 'FOLLOWUP') Object.assign(o, { status: 'SKIPPED', statusReason: `Stopped: marked ${lead.status.toLowerCase().replace(/_/g, ' ')}` });
      }
      lead.lastActivityAt = iso(Date.now());
      return lead;
    }
    return {
      lead,
      conversations: conversations.filter((c) => c.leadId === lead.id).map((c) => ({ ...summary(c), messages: c.messages })),
      appointments: appointments.filter((a) => a.leadId === lead.id).map(withLead),
      outbound: outbound.filter((o) => o.leadId === lead.id),
      activity: activityLog.filter((a) => a.leadId === lead.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    };
  }

  if (seg[0] === 'conversations') {
    if (!seg[1]) {
      const filter = q.get('filter') ?? 'all';
      let list = [...conversations].sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
      if (filter === 'attention') list = list.filter((c) => c.needsAttention);
      else if (filter === 'leads') list = list.filter((c) => c.leadId);
      else if (filter === 'open') list = list.filter((c) => c.status !== 'CLOSED');
      const offset = Number(q.get('offset')) || 0;
      return { items: list.slice(offset, offset + (Number(q.get('limit')) || 25)).map(summary), total: list.length };
    }
    const c = conversations.find((v) => v.id === seg[1]);
    if (!c) throw new HttpError(404, 'Conversation not found.');
    if (method === 'PATCH') {
      pick(c, body, ['status', 'needsAttention']);
      if (body.needsAttention === false) c.attentionReason = null;
      return summary(c);
    }
    return { conversation: summary(c), lead: leads.find((l) => l.id === c.leadId) ?? null, messages: c.messages };
  }

  if (seg[0] === 'appointments') {
    const tz = settings.timezone;
    const active = (a: Appointment) => a.status === 'REQUESTED' || a.status === 'CONFIRMED';
    if (seg[1] === 'open-times') {
      const taken = appointments.filter((a) => active(a) && a.id !== q.get('exclude')).map((a) => ({ start: new Date(a.startsAt), end: new Date(a.endsAt) }));
      const date = q.get('date') ?? '';
      return { date, times: openTimes({ date, now: new Date(), tz, hours: settings.hours, slotMinutes: settings.slotMinutes, minNoticeHours: 0, busy: taken }).map((d) => d.toISOString()) };
    }
    const starts = body.date && body.time ? zonedToUtc(String(body.date), String(body.time), tz) : body.startsAt ? new Date(String(body.startsAt)) : undefined;
    const checkClash = (start: Date, end: Date, own?: string) => {
      const clash = appointments.find((x) => active(x) && x.id !== own && new Date(x.startsAt) < end && new Date(x.endsAt) > start);
      if (clash && body.allowOverlap !== true) throw new HttpError(409, `${withLead(clash).leadName ?? 'Another patient'} is already booked then (${clash.service}, ${formatSlot(new Date(clash.startsAt), tz)}).`);
    };
    if (!seg[1] && method === 'POST') {
      if (!starts) throw new HttpError(400, 'Choose a date and time.');
      const end = new Date(starts.getTime() + settings.slotMinutes * 60_000);
      checkClash(starts, end);
      const now = iso(Date.now());
      const lead: Lead = {
        id: id('lead'), name: (body.name as string) || null, email: (body.email as string) || null, phone: (body.phone as string) || null, serviceInterest: (body.service as string) || null,
        status: 'BOOKED', score: 0, tier: 'LOW', scoreReasons: [], estimatedValue: 0, urgent: false, source: 'MANUAL', notes: null, optedOut: false, waitlist: false, lastActivityAt: now, createdAt: now,
      };
      leads.unshift(lead);
      const a: Appointment = {
        id: id('apt'), leadId: lead.id, startsAt: starts.toISOString(), endsAt: end.toISOString(), service: String(body.service ?? 'Consultation'), status: (body.status as AppointmentStatus) ?? 'CONFIRMED',
        notes: (body.notes as string) || null, source: 'MANUAL', patientConfirmedAt: null, createdAt: now,
      };
      appointments.push(a);
      return withLead(a);
    }
    if (!seg[1]) {
      const from = q.get('from') ? new Date(q.get('from')!).getTime() : NOW - 30 * DAY;
      const to = q.get('to') ? new Date(q.get('to')!).getTime() : Infinity;
      return {
        items: appointments
          .filter((a) => new Date(a.startsAt).getTime() >= from && new Date(a.startsAt).getTime() <= to)
          .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
          .map(withLead),
      };
    }
    const a = appointments.find((v) => v.id === seg[1]);
    if (!a) throw new HttpError(404, 'Appointment not found.');
    if (starts && starts.toISOString() !== a.startsAt) {
      const end = new Date(starts.getTime() + new Date(a.endsAt).getTime() - new Date(a.startsAt).getTime());
      checkClash(starts, end, a.id);
      const previous = formatSlot(new Date(a.startsAt), tz);
      Object.assign(a, { startsAt: starts.toISOString(), endsAt: end.toISOString(), patientConfirmedAt: null });
      const lead = leads.find((l) => l.id === a.leadId);
      if (body.notify && lead?.email) {
        const mail = renderMoved({ org: org(), lead: lead as unknown as DbLead, service: a.service, label: formatSlot(starts, tz), previous });
        outbound.unshift({ id: id('out'), leadId: lead.id, kind: 'CONFIRMATION', step: null, toAddress: lead.email, subject: mail.subject, body: mail.text, status: 'LOGGED', statusReason: 'Logged: email delivery is off in the demo', scheduledFor: iso(Date.now()), sentAt: iso(Date.now()), leadName: lead.name });
      }
      if (a.leadId) activityLog.push({ id: id('act'), leadId: a.leadId, action: 'appointment.moved', createdAt: iso(Date.now()), details: { from: previous, to: formatSlot(starts, tz), by: me.user.name } });
    }
    if (body.status && body.status !== a.status) {
      a.status = body.status as AppointmentStatus;
      const lead = leads.find((l) => l.id === a.leadId);
      if (lead && a.status === 'COMPLETED') lead.status = 'WON';
      if (a.leadId) activityLog.push({ id: id('act'), leadId: a.leadId, action: 'appointment.status_changed', createdAt: iso(Date.now()), details: { to: a.status, by: me.user.name } });
    }
    return withLead(a);
  }

  if (seg[0] === 'knowledge') {
    if (seg[1] === 'test') {
      const state = body.state && typeof body.state === 'object' ? { ...newChatState(), ...(body.state as Partial<ChatState>) } : newChatState();
      const now = new Date();
      const r = await receptionist.respond(String(body.message ?? ''), state, { ...portAt(now, () => undefined), reserve: async () => ({ ok: true, appointmentId: 'preview' }) }, now);
      return { reply: r.reply, meta: r.meta, state: r.state, events: r.events };
    }
    if (seg[1] === 'import') throw new HttpError(400, 'Website import reads pages on the server, so it is switched off in this in-browser demo. Self-host LeadFlow to try it.');
    if (!seg[1] && method === 'GET') return { items: articles };
    if (!seg[1] && method === 'POST') {
      const a: Article = {
        id: id('art'), slug: String(body.title ?? 'article').toLowerCase().replace(/[^a-z0-9]+/g, '-'), category: (body.category as Article['category']) ?? 'FAQ',
        title: String(body.title ?? ''), summary: String(body.summary ?? ''), body: String(body.body ?? ''), tags: (body.tags as string[]) ?? [],
        service: (body.service as string) ?? null, priceMin: (body.priceMin as number) ?? null, priceMax: (body.priceMax as number) ?? null, priceUnit: (body.priceUnit as string) ?? null,
        caseValue: (body.caseValue as number) ?? null, published: body.published !== false, source: 'custom', references: [], updatedAt: iso(Date.now()),
      };
      articles.push(a);
      rebuild();
      return a;
    }
    const a = articles.find((v) => v.id === seg[1]);
    if (!a) throw new HttpError(404, 'Article not found.');
    if (seg[2] === 'restore') {
      Object.assign(a, libraryCopy.get(a.id), { updatedAt: iso(Date.now()) });
      rebuild();
      return a;
    }
    if (method === 'DELETE') {
      articles = articles.filter((v) => v.id !== a.id);
      rebuild();
      return { ok: true };
    }
    const textChanged = ['title', 'summary', 'body', 'tags'].some((k) => k in body);
    pick(a, body, ['title', 'summary', 'body', 'tags', 'category', 'service', 'priceMin', 'priceMax', 'priceUnit', 'caseValue', 'published']);
    if (textChanged && a.source === 'library') a.source = 'edited';
    a.updatedAt = iso(Date.now());
    rebuild();
    return a;
  }

  if (seg[0] === 'ai') {
    if (seg[1] === 'activity') return aiActivity(Number(q.get('days')) || 30);
    if (seg[1] === 'checks') return { checks: checks() };
    if (seg[1] === 'self-test') {
      const probes = [];
      for (const question of PROBES) {
        const now = new Date();
        const r = await receptionist.respond(question, newChatState(), { ...portAt(now, () => undefined), reserve: async () => ({ ok: true, appointmentId: 'preview' }) }, now);
        probes.push({ id: id('probe'), question, ok: !r.meta.unanswered, problem: r.meta.unanswered ? 'No answer in the knowledge base' : undefined, reply: r.reply.text, skill: r.meta.skill });
      }
      return { probes, ranAt: iso(Date.now()) };
    }
    if (seg[1] === 'updates') {
      const status = { version: '2026.12', articles: articles.length, upToDate: articles.filter((a) => a.source === 'library').length, pending: 0, available: 0, removed: 0, edited: articles.filter((a) => a.source === 'edited').map((a) => ({ id: a.id, title: a.title, changed: false })), checkedAt: iso(Date.now()) };
      return seg[2] === 'apply' ? { status } : status;
    }
  }

  if (p === '/outbox') {
    const offset = Number(q.get('offset')) || 0;
    return { items: outbound.slice(offset, offset + (Number(q.get('limit')) || 50)), total: outbound.length, emailLive: false };
  }

  if (p === '/settings/calendar') {
    settings.calendarToken = method === 'DELETE' ? null : `sample-${Math.random().toString(36).slice(2, 12)}`;
    return { calendarToken: settings.calendarToken };
  }

  if (seg[0] === 'settings') {
    if (seg[1] === 'rotate-key') {
      settings = { ...settings, publicKey: `pk_demo_${Math.random().toString(36).slice(2, 10)}` };
      return settings;
    }
    if (method === 'PATCH') {
      settings = { ...settings, ...(body as Partial<Settings>), automations: { ...settings.automations, ...(body.automations as Partial<Automations> | undefined) } };
      me.org.name = settings.name;
      rebuild();
      return settings;
    }
    return settings;
  }

  if (seg[0] === 'team') {
    if (!seg[1] && method === 'GET') return { items: team };
    if (!seg[1] && method === 'POST') {
      const m: TeamMember = { id: id('usr'), name: String(body.name ?? body.email ?? 'New member'), email: String(body.email ?? ''), role: (body.role as TeamMember['role']) ?? 'STAFF', lastLoginAt: null, createdAt: iso(Date.now()) };
      team.push(m);
      return m;
    }
    const m = team.find((v) => v.id === seg[1]);
    if (!m) throw new HttpError(404, 'Team member not found.');
    if (method === 'DELETE') {
      if (m.role === 'OWNER') throw new HttpError(400, 'The owner cannot be removed.');
      team = team.filter((v) => v.id !== m.id);
      return { ok: true };
    }
    pick(m, body, ['role', 'name']);
    return m;
  }

  if (seg[0] === 'billing') {
    if (seg[1] === 'config') return { enabled: false, plans: {}, current: { plan: settings.plan, status: settings.planStatus } };
    throw new HttpError(400, 'Billing is switched off in the demo.');
  }

  throw new HttpError(404, `The demo has no ${method} ${p}.`);
}

// ------------------------------------------------------------------ fetch shim

const realFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(raw, location.href);
  if (url.origin !== location.origin || !url.pathname.includes('/api/')) return realFetch(input, init);
  url.pathname = url.pathname.slice(url.pathname.indexOf('/api/'));
  const method = (init?.method ?? 'GET').toUpperCase();
  let body: Body = {};
  try {
    body = init?.body ? (JSON.parse(String(init.body)) as Body) : {};
  } catch {
    body = {};
  }
  try {
    const data = await handle(method, url, body);
    return new Response(JSON.stringify(data ?? {}), { status: 200, headers: { 'Content-Type': 'application/json' } });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    const message = e instanceof Error ? e.message : 'Something went wrong in the demo.';
    if (!(e instanceof HttpError)) console.error(e);
    return new Response(JSON.stringify({ error: message }), { status, headers: { 'Content-Type': 'application/json' } });
  }
};

export { leadName };
