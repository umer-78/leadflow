/**
 * Clinic dashboard API: overview, leads, conversations, appointments, outbox.
 * Every query is scoped to the signed-in user's organization.
 */
import { Router } from 'express';
import { and, asc, count, desc, eq, gt, gte, ilike, inArray, lt, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import { requireAuth, requireRole } from '../auth.ts';
import type { AppDeps } from '../app.ts';
import {
  activity,
  appointments,
  conversations,
  knowledgeArticles,
  leads,
  messages,
  outboundMessages,
  type AppointmentStatus,
  type LeadStatus,
  type LeadTier,
} from '../db/schema.ts';
import { HttpError, body, bool, email, nullableStr, oneOf, route, str, uuidParam } from '../http.ts';
import { logActivity, newUnsubscribeToken, setLeadStatus } from '../leads.ts';
import { newManageToken, onAppointmentChange, scheduleReminders } from '../automations.ts';
import { formatSlot, isOpenAt, openTimes, utcToZoned, zonedToUtc } from '../scheduling.ts';
import { renderMoved } from '../emails.ts';

const LEAD_STATUSES: LeadStatus[] = ['NEW', 'CONTACTED', 'QUALIFIED', 'BOOKED', 'WON', 'LOST', 'DO_NOT_CONTACT'];
const TIERS: LeadTier[] = ['HIGH', 'MEDIUM', 'LOW'];
const APPT_STATUSES: AppointmentStatus[] = ['REQUESTED', 'CONFIRMED', 'CANCELLED', 'COMPLETED', 'NO_SHOW'];

const page = (q: Record<string, unknown>) => ({
  limit: Math.min(100, Math.max(1, Number(q.limit) || 25)),
  offset: Math.max(0, Number(q.offset) || 0),
});

/** The stages a lead moves through on the board, left to right. */
const BOARD: LeadStatus[] = ['NEW', 'CONTACTED', 'QUALIFIED', 'BOOKED', 'WON', 'LOST'];
const BOARD_COLUMN = 30;
const LOCAL_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const LOCAL_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A visit as the dashboard sees it. The patient's own link stays on the server. */
const visit = <T extends { manageToken: string | null }>({ manageToken: _secret, ...rest }: T) => rest;

/** The part of a message around the words that were searched for. */
function excerpt(text: string, q: string, size = 110): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const at = Math.max(0, flat.toLowerCase().indexOf(q.toLowerCase()) - 30);
  return `${at ? '…' : ''}${flat.slice(at, at + size)}${flat.length > at + size ? '…' : ''}`;
}

const parseDate = (v: unknown, name: string): Date | undefined => {
  if (v === undefined || v === '') return undefined;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw new HttpError(400, `${name} must be a valid date.`);
  return d;
};

export function dashboardRoutes(deps: AppDeps): Router {
  const { db } = deps;
  const r = Router();
  r.use(requireAuth(db));

  /** An exact instant, or a clinic-local date and time (what the dashboard sends). */
  function startFrom(b: Record<string, unknown>, tz: string): Date | undefined {
    const date = str(b, 'date', { max: 10 });
    const time = str(b, 'time', { max: 5 });
    return parseDate(b.startsAt, 'startsAt') ?? (date && LOCAL_DATE.test(date) && time && LOCAL_TIME.test(time) ? zonedToUtc(date, time, tz) : undefined);
  }

  /** Other visits that overlap this time (cancelled ones and no-shows free it up). */
  async function clashes(orgId: string, start: Date, end: Date, exclude?: string) {
    return db
      .select({ startsAt: appointments.startsAt, endsAt: appointments.endsAt, service: appointments.service, leadName: leads.name })
      .from(appointments)
      .leftJoin(leads, eq(leads.id, appointments.leadId))
      .where(
        and(
          eq(appointments.orgId, orgId),
          inArray(appointments.status, ['REQUESTED', 'CONFIRMED']),
          lt(appointments.startsAt, end),
          gt(appointments.endsAt, start),
          exclude ? ne(appointments.id, exclude) : undefined
        )
      )
      .limit(1);
  }
  const clashMessage = (c: { startsAt: Date; service: string; leadName: string | null }, tz: string) =>
    `${c.leadName ?? 'Another patient'} is already booked then (${c.service}, ${formatSlot(c.startsAt, tz)}).`;

  // ---------------------------------------------------------------- overview
  r.get(
    '/overview',
    route(async (req, res) => {
      const org = req.auth!.org;
      const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
      const since = new Date(Date.now() - days * 86_400_000);
      const before = new Date(Date.now() - 2 * days * 86_400_000);
      const orgLeads = and(eq(leads.orgId, org.id), gte(leads.createdAt, since));

      const [[convos], [leadStats], [appts], [followups], [answered], [unanswered]] = await Promise.all([
        db.select({ n: count() }).from(conversations).where(and(eq(conversations.orgId, org.id), gte(conversations.createdAt, since))),
        db
          .select({
            n: count(),
            high: sql<number>`count(*) filter (where ${leads.tier} = 'HIGH')::int`,
            pipeline: sql<number>`coalesce(sum(${leads.estimatedValue}) filter (where ${leads.status} not in ('LOST','DO_NOT_CONTACT')), 0)::int`,
            booked: sql<number>`count(*) filter (where ${leads.status} in ('BOOKED','WON'))::int`,
          })
          .from(leads)
          .where(orgLeads),
        db.select({ n: count() }).from(appointments).where(and(eq(appointments.orgId, org.id), gte(appointments.createdAt, since))),
        db
          .select({ n: count() })
          .from(outboundMessages)
          .where(and(eq(outboundMessages.orgId, org.id), eq(outboundMessages.kind, 'FOLLOWUP'), inArray(outboundMessages.status, ['SENT', 'LOGGED']), gte(outboundMessages.createdAt, since))),
        db.select({ n: count() }).from(messages).where(and(eq(messages.orgId, org.id), eq(messages.role, 'assistant'), gte(messages.createdAt, since))),
        db
          .select({ n: count() })
          .from(messages)
          .where(and(eq(messages.orgId, org.id), eq(messages.role, 'assistant'), sql`${messages.meta}->>'unanswered' = 'true'`, gte(messages.createdAt, since))),
      ]);

      // The same numbers for the period before, so each one can say whether it is up or down.
      const [[prevConvos], [prevLeads], [prevAppts], started, leadStarts] = await Promise.all([
        db.select({ n: count() }).from(conversations).where(and(eq(conversations.orgId, org.id), gte(conversations.createdAt, before), lt(conversations.createdAt, since))),
        db
          .select({
            n: count(),
            high: sql<number>`count(*) filter (where ${leads.tier} = 'HIGH')::int`,
            pipeline: sql<number>`coalesce(sum(${leads.estimatedValue}) filter (where ${leads.status} not in ('LOST','DO_NOT_CONTACT')), 0)::int`,
          })
          .from(leads)
          .where(and(eq(leads.orgId, org.id), gte(leads.createdAt, before), lt(leads.createdAt, since))),
        db.select({ n: count() }).from(appointments).where(and(eq(appointments.orgId, org.id), gte(appointments.createdAt, before), lt(appointments.createdAt, since))),
        db.select({ at: conversations.createdAt }).from(conversations).where(and(eq(conversations.orgId, org.id), gte(conversations.createdAt, since))),
        db.select({ at: leads.createdAt, value: leads.estimatedValue, status: leads.status, source: leads.source }).from(leads).where(orgLeads),
      ]);
      const closed = (d: Date) => !isOpenAt(org.hours, d, org.timezone);
      const lateLeads = leadStarts.filter((l) => l.source === 'WEB_CHAT' && closed(l.at));
      const today = utcToZoned(new Date(), org.timezone).date;
      const dayStart = zonedToUtc(today, '00:00', org.timezone);

      const span = Math.min(days, 90) - 1;
      const series = await db.execute<{ day: string; conversations: number; leads: number }>(sql`
        with days as (
          select generate_series(
            date_trunc('day', now() at time zone ${org.timezone}) - make_interval(days => ${span}::int),
            date_trunc('day', now() at time zone ${org.timezone}),
            interval '1 day'
          ) as day
        )
        select to_char(d.day, 'YYYY-MM-DD') as day,
          (select count(*)::int from ${conversations} c where c.org_id = ${org.id}
             and date_trunc('day', c.created_at at time zone ${org.timezone}) = d.day) as conversations,
          (select count(*)::int from ${leads} l where l.org_id = ${org.id}
             and date_trunc('day', l.created_at at time zone ${org.timezone}) = d.day) as leads
        from days d order by d.day`);

      const [attention, recentLeads, upcoming, unansweredList, todays] = await Promise.all([
        db
          .select({
            id: conversations.id,
            status: conversations.status,
            reason: conversations.attentionReason,
            lastMessageAt: conversations.lastMessageAt,
            leadId: leads.id,
            leadName: leads.name,
            leadPhone: leads.phone,
          })
          .from(conversations)
          .leftJoin(leads, eq(leads.id, conversations.leadId))
          .where(and(eq(conversations.orgId, org.id), eq(conversations.needsAttention, true)))
          .orderBy(desc(conversations.lastMessageAt))
          .limit(10),
        db.select().from(leads).where(eq(leads.orgId, org.id)).orderBy(desc(leads.createdAt)).limit(8),
        db
          .select({ appointment: appointments, leadName: leads.name, leadPhone: leads.phone })
          .from(appointments)
          .leftJoin(leads, eq(leads.id, appointments.leadId))
          .where(and(eq(appointments.orgId, org.id), inArray(appointments.status, ['REQUESTED', 'CONFIRMED']), gte(appointments.startsAt, new Date())))
          .orderBy(asc(appointments.startsAt))
          .limit(8),
        db
          .select({ conversationId: messages.conversationId, meta: messages.meta, createdAt: messages.createdAt })
          .from(messages)
          .where(and(eq(messages.orgId, org.id), sql`${messages.meta}->>'unanswered' = 'true'`))
          .orderBy(desc(messages.createdAt))
          .limit(10),
        db
          .select({ appointment: appointments, leadName: leads.name, leadPhone: leads.phone })
          .from(appointments)
          .leftJoin(leads, eq(leads.id, appointments.leadId))
          .where(and(eq(appointments.orgId, org.id), ne(appointments.status, 'CANCELLED'), gte(appointments.startsAt, dayStart), lt(appointments.startsAt, new Date(dayStart.getTime() + 86_400_000))))
          .orderBy(asc(appointments.startsAt))
          .limit(40),
      ]);

      res.json({
        days,
        kpis: {
          conversations: convos.n,
          leads: leadStats.n,
          highIntent: leadStats.high,
          appointmentsRequested: appts.n,
          booked: leadStats.booked,
          bookingRate: leadStats.n ? Math.round((leadStats.booked / leadStats.n) * 100) : 0,
          pipelineValue: leadStats.pipeline,
          followupsSent: followups.n,
          answerRate: answered.n ? Math.round(((answered.n - unanswered.n) / answered.n) * 100) : 100,
        },
        previous: { conversations: prevConvos.n, leads: prevLeads.n, highIntent: prevLeads.high, appointmentsRequested: prevAppts.n, pipelineValue: prevLeads.pipeline },
        afterHours: {
          conversations: started.filter((c) => closed(c.at)).length,
          leads: lateLeads.length,
          value: lateLeads.filter((l) => !['LOST', 'DO_NOT_CONTACT'].includes(l.status)).reduce((sum, l) => sum + l.value, 0),
        },
        openNow: isOpenAt(org.hours, new Date(), org.timezone),
        today: todays.map((t) => ({ ...visit(t.appointment), leadName: t.leadName, leadPhone: t.leadPhone })),
        series: series.rows,
        attention,
        recentLeads,
        upcoming: upcoming.map((u) => ({ ...visit(u.appointment), leadName: u.leadName, leadPhone: u.leadPhone })),
        unanswered: unansweredList.map((m) => ({
          conversationId: m.conversationId,
          question: (m.meta as { question?: string }).question ?? '',
          createdAt: m.createdAt,
        })),
      });
    })
  );

  // ---------------------------------------------------------------- leads
  r.get(
    '/leads',
    route(async (req, res) => {
      const org = req.auth!.org;
      const { limit, offset } = page(req.query);
      const filters: SQL[] = [eq(leads.orgId, org.id)];
      const status = String(req.query.status ?? '');
      if (LEAD_STATUSES.includes(status as LeadStatus)) filters.push(eq(leads.status, status as LeadStatus));
      const tier = String(req.query.tier ?? '');
      if (TIERS.includes(tier as LeadTier)) filters.push(eq(leads.tier, tier as LeadTier));
      const q = String(req.query.q ?? '').trim();
      if (q) {
        const like = `%${q.replace(/[%_]/g, '')}%`;
        filters.push(or(ilike(leads.name, like), ilike(leads.email, like), ilike(leads.phone, like), ilike(leads.serviceInterest, like))!);
      }
      const where = and(...filters);
      const order = req.query.sort === 'score' ? [desc(leads.score), desc(leads.createdAt)] : [desc(leads.createdAt)];
      const [items, [{ n }]] = await Promise.all([
        db.select().from(leads).where(where).orderBy(...order).limit(limit).offset(offset),
        db.select({ n: count() }).from(leads).where(where),
      ]);
      res.json({ items, total: n });
    })
  );

  /** The pipeline: every stage with its count, total value and most promising leads. */
  r.get(
    '/leads/board',
    route(async (req, res) => {
      const org = req.auth!.org;
      const totals = await db
        .select({ status: leads.status, n: count(), value: sql<number>`coalesce(sum(${leads.estimatedValue}), 0)::int` })
        .from(leads)
        .where(eq(leads.orgId, org.id))
        .groupBy(leads.status);
      const columns = await Promise.all(
        BOARD.map(async (status) => {
          const t = totals.find((x) => x.status === status);
          const items = t
            ? await db.select().from(leads).where(and(eq(leads.orgId, org.id), eq(leads.status, status))).orderBy(desc(leads.urgent), desc(leads.score), desc(leads.lastActivityAt)).limit(BOARD_COLUMN)
            : [];
          return { status, total: t?.n ?? 0, value: t?.value ?? 0, items };
        })
      );
      res.json({ columns });
    })
  );

  /** One box that finds a lead, something said in a chat, or a knowledge article. */
  r.get(
    '/search',
    route(async (req, res) => {
      const org = req.auth!.org;
      const q = String(req.query.q ?? '').trim().slice(0, 80);
      if (q.length < 2) return void res.json({ leads: [], conversations: [], articles: [] });
      const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
      const digits = q.replace(/\D/g, '');
      const [foundLeads, said, articles] = await Promise.all([
        db
          .select({ id: leads.id, name: leads.name, email: leads.email, phone: leads.phone, serviceInterest: leads.serviceInterest, status: leads.status })
          .from(leads)
          .where(and(eq(leads.orgId, org.id), or(ilike(leads.name, like), ilike(leads.email, like), ilike(leads.serviceInterest, like), digits.length >= 3 ? ilike(leads.phone, `%${digits}%`) : undefined)))
          .orderBy(desc(leads.lastActivityAt))
          .limit(6),
        db
          .selectDistinctOn([messages.conversationId], { id: messages.conversationId, body: messages.body, createdAt: messages.createdAt, leadName: leads.name })
          .from(messages)
          .innerJoin(conversations, eq(conversations.id, messages.conversationId))
          .leftJoin(leads, eq(leads.id, conversations.leadId))
          .where(and(eq(messages.orgId, org.id), eq(messages.role, 'visitor'), ilike(messages.body, like)))
          .orderBy(messages.conversationId, desc(messages.createdAt))
          .limit(40),
        db
          .select({ id: knowledgeArticles.id, title: knowledgeArticles.title, category: knowledgeArticles.category })
          .from(knowledgeArticles)
          .where(and(eq(knowledgeArticles.orgId, org.id), ilike(knowledgeArticles.title, like)))
          .orderBy(asc(knowledgeArticles.title))
          .limit(5),
      ]);
      res.json({
        leads: foundLeads,
        conversations: said
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .slice(0, 5)
          .map((m) => ({ id: m.id, leadName: m.leadName, createdAt: m.createdAt, text: excerpt(m.body, q) })),
        articles,
      });
    })
  );

  r.post(
    '/leads',
    requireRole('STAFF'),
    route(async (req, res) => {
      const org = req.auth!.org;
      const b = body(req);
      const name = str(b, 'name', { max: 120 });
      const leadEmail = email(b, 'email');
      const phone = str(b, 'phone', { max: 40 })?.replace(/[^\d+]/g, '');
      if (!name && !leadEmail && !phone) throw new HttpError(400, 'Enter at least a name, email or phone number.');
      const [lead] = await db
        .insert(leads)
        .values({
          orgId: org.id,
          name: name ?? null,
          email: leadEmail ?? null,
          phone: phone || null,
          serviceInterest: str(b, 'serviceInterest', { max: 120 }) ?? null,
          notes: str(b, 'notes', { max: 5000 }) ?? null,
          source: 'MANUAL',
          unsubscribeToken: newUnsubscribeToken(),
        })
        .returning();
      await logActivity(db, org.id, 'LEAD_CREATED', 'LEAD', lead.id, { source: 'MANUAL' }, req.auth!.user.id);
      res.status(201).json(lead);
    })
  );

  r.get(
    '/leads/:id',
    route(async (req, res) => {
      const org = req.auth!.org;
      const id = uuidParam(req);
      const [lead] = await db.select().from(leads).where(and(eq(leads.id, id), eq(leads.orgId, org.id))).limit(1);
      if (!lead) throw new HttpError(404, 'Lead not found.');
      const convos = await db
        .select()
        .from(conversations)
        .where(and(eq(conversations.leadId, id), eq(conversations.orgId, org.id)))
        .orderBy(desc(conversations.lastMessageAt));
      const transcript = convos.length
        ? await db
            .select()
            .from(messages)
            .where(inArray(messages.conversationId, convos.map((c) => c.id)))
            .orderBy(asc(messages.createdAt))
        : [];
      const [appts, outbound, log] = await Promise.all([
        db.select().from(appointments).where(and(eq(appointments.leadId, id), eq(appointments.orgId, org.id))).orderBy(desc(appointments.startsAt)),
        db.select().from(outboundMessages).where(and(eq(outboundMessages.leadId, id), eq(outboundMessages.orgId, org.id))).orderBy(asc(outboundMessages.scheduledFor)),
        db
          .select()
          .from(activity)
          .where(and(eq(activity.orgId, org.id), eq(activity.entityId, id)))
          .orderBy(desc(activity.createdAt))
          .limit(50),
      ]);
      res.json({
        lead,
        conversations: convos.map((c) => ({ ...c, state: undefined, messages: transcript.filter((m) => m.conversationId === c.id) })),
        appointments: appts.map(visit),
        outbound,
        activity: log,
      });
    })
  );

  r.patch(
    '/leads/:id',
    requireRole('STAFF'),
    route(async (req, res) => {
      const org = req.auth!.org;
      const id = uuidParam(req);
      const b = body(req);
      let [lead] = await db.select().from(leads).where(and(eq(leads.id, id), eq(leads.orgId, org.id))).limit(1);
      if (!lead) throw new HttpError(404, 'Lead not found.');
      const status = oneOf(b, 'status', LEAD_STATUSES);
      const patch: Partial<typeof lead> = {};
      const name = nullableStr(b, 'name', 120);
      if (name !== undefined) patch.name = name;
      if ('email' in b) patch.email = b.email ? email(b, 'email')! : null;
      const phone = nullableStr(b, 'phone', 40);
      if (phone !== undefined) patch.phone = phone ? phone.replace(/[^\d+]/g, '') : null;
      const service = nullableStr(b, 'serviceInterest', 120);
      if (service !== undefined) patch.serviceInterest = service;
      const notes = nullableStr(b, 'notes', 5000);
      if (notes !== undefined) patch.notes = notes;
      const waitlist = bool(b, 'waitlist');
      if (waitlist !== undefined && waitlist !== lead.waitlist) {
        patch.waitlist = waitlist;
        patch.waitlistSince = waitlist ? new Date() : null;
      }
      if (Object.keys(patch).length) {
        [lead] = await db.update(leads).set({ ...patch, updatedAt: new Date() }).where(eq(leads.id, id)).returning();
        await logActivity(db, org.id, 'LEAD_UPDATED', 'LEAD', id, { fields: Object.keys(patch) }, req.auth!.user.id);
      }
      if (status && status !== lead.status) lead = await setLeadStatus(db, lead, status, req.auth!.user.id);
      res.json(lead);
    })
  );

  r.delete(
    '/leads/:id',
    requireRole('ADMIN'),
    route(async (req, res) => {
      const org = req.auth!.org;
      const id = uuidParam(req);
      // A patient who asks to be forgotten takes their chats along; otherwise the chats stay, without a name.
      const withChats = req.query.chats === '1';
      await db.transaction(async (tx) => {
        if (withChats) await tx.delete(conversations).where(and(eq(conversations.leadId, id), eq(conversations.orgId, org.id)));
        const deleted = await tx.delete(leads).where(and(eq(leads.id, id), eq(leads.orgId, org.id))).returning({ id: leads.id });
        if (!deleted.length) throw new HttpError(404, 'Lead not found.');
      });
      await logActivity(db, org.id, 'LEAD_DELETED', 'LEAD', id, { withChats }, req.auth!.user.id);
      res.json({ ok: true });
    })
  );

  // ---------------------------------------------------------------- conversations
  r.get(
    '/conversations',
    route(async (req, res) => {
      const org = req.auth!.org;
      const { limit, offset } = page(req.query);
      const filters: SQL[] = [eq(conversations.orgId, org.id)];
      if (req.query.filter === 'attention') filters.push(eq(conversations.needsAttention, true));
      if (req.query.filter === 'leads') filters.push(sql`${conversations.leadId} is not null`);
      const where = and(...filters);
      const [rows, [{ n }]] = await Promise.all([
        db
          .select({
            id: conversations.id,
            status: conversations.status,
            needsAttention: conversations.needsAttention,
            attentionReason: conversations.attentionReason,
            messageCount: conversations.messageCount,
            createdAt: conversations.createdAt,
            lastMessageAt: conversations.lastMessageAt,
            pageUrl: conversations.pageUrl,
            leadId: conversations.leadId,
            leadName: leads.name,
            leadTier: leads.tier,
          })
          .from(conversations)
          .leftJoin(leads, eq(leads.id, conversations.leadId))
          .where(where)
          .orderBy(desc(conversations.lastMessageAt))
          .limit(limit)
          .offset(offset),
        db.select({ n: count() }).from(conversations).where(where),
      ]);
      const ids = rows.map((r) => r.id);
      const firstQuestions = ids.length
        ? await db
            .selectDistinctOn([messages.conversationId], { conversationId: messages.conversationId, body: messages.body })
            .from(messages)
            .where(and(inArray(messages.conversationId, ids), eq(messages.role, 'visitor')))
            .orderBy(messages.conversationId, asc(messages.createdAt))
        : [];
      const preview = new Map(firstQuestions.map((m) => [m.conversationId, m.body]));
      res.json({ items: rows.map((r) => ({ ...r, preview: preview.get(r.id) ?? '' })), total: n });
    })
  );

  r.get(
    '/conversations/:id',
    route(async (req, res) => {
      const org = req.auth!.org;
      const id = uuidParam(req);
      const [convo] = await db.select().from(conversations).where(and(eq(conversations.id, id), eq(conversations.orgId, org.id))).limit(1);
      if (!convo) throw new HttpError(404, 'Conversation not found.');
      const [rows, lead] = await Promise.all([
        db.select().from(messages).where(eq(messages.conversationId, id)).orderBy(asc(messages.createdAt)),
        convo.leadId ? db.select().from(leads).where(eq(leads.id, convo.leadId)).then((l) => l[0] ?? null) : Promise.resolve(null),
      ]);
      res.json({ conversation: { ...convo, state: undefined }, lead, messages: rows });
    })
  );

  r.patch(
    '/conversations/:id',
    requireRole('STAFF'),
    route(async (req, res) => {
      const org = req.auth!.org;
      const id = uuidParam(req);
      const b = body(req);
      const status = oneOf(b, 'status', ['OPEN', 'CLOSED'] as const);
      const patch: Partial<typeof conversations.$inferInsert> = {};
      if (status) patch.status = status;
      if (b.needsAttention === false || status === 'CLOSED') patch.needsAttention = false;
      const [updated] = await db
        .update(conversations)
        .set(patch)
        .where(and(eq(conversations.id, id), eq(conversations.orgId, org.id)))
        .returning({ id: conversations.id, status: conversations.status, needsAttention: conversations.needsAttention });
      if (!updated) throw new HttpError(404, 'Conversation not found.');
      res.json(updated);
    })
  );

  // ---------------------------------------------------------------- appointments
  r.get(
    '/appointments',
    route(async (req, res) => {
      const org = req.auth!.org;
      const from = parseDate(req.query.from, 'from') ?? new Date(Date.now() - 86_400_000);
      const to = parseDate(req.query.to, 'to') ?? new Date(Date.now() + 60 * 86_400_000);
      const filters: SQL[] = [eq(appointments.orgId, org.id), gte(appointments.startsAt, from), lte(appointments.startsAt, to)];
      const status = String(req.query.status ?? '');
      if (APPT_STATUSES.includes(status as AppointmentStatus)) filters.push(eq(appointments.status, status as AppointmentStatus));
      const rows = await db
        .select({ appointment: appointments, leadName: leads.name, leadPhone: leads.phone, leadEmail: leads.email })
        .from(appointments)
        .leftJoin(leads, eq(leads.id, appointments.leadId))
        .where(and(...filters))
        .orderBy(asc(appointments.startsAt))
        .limit(500);
      res.json({ items: rows.map((r) => ({ ...visit(r.appointment), leadName: r.leadName, leadPhone: r.leadPhone, leadEmail: r.leadEmail })) });
    })
  );

  /** Free start times on one clinic-local day, for booking or moving a visit. */
  r.get(
    '/appointments/open-times',
    route(async (req, res) => {
      const org = req.auth!.org;
      const date = String(req.query.date ?? '');
      if (!LOCAL_DATE.test(date)) throw new HttpError(400, 'date must be YYYY-MM-DD.');
      const exclude = String(req.query.exclude ?? '');
      const dayStart = zonedToUtc(date, '00:00', org.timezone);
      const taken = await db
        .select({ id: appointments.id, start: appointments.startsAt, end: appointments.endsAt })
        .from(appointments)
        .where(
          and(
            eq(appointments.orgId, org.id),
            inArray(appointments.status, ['REQUESTED', 'CONFIRMED']),
            gt(appointments.endsAt, dayStart),
            lt(appointments.startsAt, new Date(dayStart.getTime() + 26 * 3_600_000))
          )
        );
      const times = openTimes({
        date,
        now: new Date(),
        tz: org.timezone,
        hours: org.hours,
        slotMinutes: org.slotMinutes,
        // The notice period protects the clinic from the website, not from its own front desk.
        minNoticeHours: 0,
        busy: taken.filter((t) => t.id !== exclude),
      });
      res.json({ date, times: times.map((t) => t.toISOString()) });
    })
  );

  r.post(
    '/appointments',
    requireRole('STAFF'),
    route(async (req, res) => {
      const org = req.auth!.org;
      const b = body(req);
      const startsAt = startFrom(b, org.timezone);
      if (!startsAt) throw new HttpError(400, 'Choose a date and time.');
      const service = str(b, 'service', { required: true, max: 120 })!;
      const minutes = Math.min(480, Number(b.durationMinutes) || org.slotMinutes);
      const endsAt = new Date(startsAt.getTime() + minutes * 60_000);
      if (bool(b, 'allowOverlap') !== true) {
        const [clash] = await clashes(org.id, startsAt, endsAt);
        if (clash) throw new HttpError(409, clashMessage(clash, org.timezone));
      }
      let leadId = str(b, 'leadId');
      if (leadId) {
        const [lead] = await db.select({ id: leads.id }).from(leads).where(and(eq(leads.id, leadId), eq(leads.orgId, org.id))).limit(1);
        if (!lead) throw new HttpError(400, 'Lead not found.');
      } else {
        const name = str(b, 'name', { max: 120 });
        if (!name) throw new HttpError(400, 'Choose a lead or enter the patient name.');
        const [lead] = await db
          .insert(leads)
          .values({
            orgId: org.id,
            name,
            phone: str(b, 'phone', { max: 40 })?.replace(/[^\d+]/g, '') || null,
            email: email(b, 'email') ?? null,
            serviceInterest: service,
            status: 'BOOKED',
            source: 'MANUAL',
            unsubscribeToken: newUnsubscribeToken(),
          })
          .returning();
        leadId = lead.id;
      }
      const [appt] = await db
        .insert(appointments)
        .values({
          orgId: org.id,
          leadId,
          startsAt,
          endsAt,
          service,
          status: oneOf(b, 'status', APPT_STATUSES) ?? 'CONFIRMED',
          notes: str(b, 'notes', { max: 2000 }) ?? null,
          source: 'MANUAL',
          manageToken: newManageToken(),
        })
        .returning();
      const [patient] = await db.select().from(leads).where(eq(leads.id, leadId)).limit(1);
      await scheduleReminders(db, org, appt, patient, new Date());
      await logActivity(db, org.id, 'APPOINTMENT_CREATED', 'APPOINTMENT', appt.id, { leadId, service }, req.auth!.user.id);
      res.status(201).json(visit(appt));
    })
  );

  r.patch(
    '/appointments/:id',
    requireRole('STAFF'),
    route(async (req, res) => {
      const org = req.auth!.org;
      const id = uuidParam(req);
      const b = body(req);
      const [appt] = await db.select().from(appointments).where(and(eq(appointments.id, id), eq(appointments.orgId, org.id))).limit(1);
      if (!appt) throw new HttpError(404, 'Appointment not found.');
      const status = oneOf(b, 'status', APPT_STATUSES);
      const startsAt = startFrom(b, org.timezone);
      const notes = nullableStr(b, 'notes', 2000);
      const patch: Partial<typeof appt> = { updatedAt: new Date() };
      if (status) patch.status = status;
      if (startsAt) {
        patch.startsAt = startsAt;
        patch.endsAt = new Date(startsAt.getTime() + (appt.endsAt.getTime() - appt.startsAt.getTime()));
        // The patient agreed to the old time, not to this one.
        if (startsAt.getTime() !== appt.startsAt.getTime()) patch.patientConfirmedAt = null;
        if (bool(b, 'allowOverlap') !== true) {
          const [clash] = await clashes(org.id, startsAt, patch.endsAt, id);
          if (clash) throw new HttpError(409, clashMessage(clash, org.timezone));
        }
      }
      if (notes !== undefined) patch.notes = notes;
      const [updated] = await db.update(appointments).set(patch).where(eq(appointments.id, id)).returning();
      await onAppointmentChange(db, org, appt, updated, new Date());
      const moved = !!startsAt && startsAt.getTime() !== appt.startsAt.getTime();
      if (moved && bool(b, 'notify') && appt.leadId && startsAt.getTime() > Date.now()) {
        const [patient] = await db.select().from(leads).where(eq(leads.id, appt.leadId)).limit(1);
        if (patient?.email && !patient.optedOut) {
          let manageToken = updated.manageToken;
          if (!manageToken) {
            manageToken = newManageToken();
            await db.update(appointments).set({ manageToken }).where(eq(appointments.id, id));
          }
          const base = deps.config.publicUrl;
          const mail = renderMoved({
            org,
            lead: patient,
            service: updated.service,
            label: formatSlot(updated.startsAt, org.timezone),
            previous: formatSlot(appt.startsAt, org.timezone),
            manageUrl: base ? `${base}/a/${manageToken}` : undefined,
            unsubscribeUrl: base ? `${base}/u/${patient.unsubscribeToken}` : undefined,
          });
          await db.insert(outboundMessages).values({
            orgId: org.id,
            leadId: patient.id,
            appointmentId: id,
            kind: 'CONFIRMATION',
            toAddress: patient.email,
            subject: mail.subject,
            body: mail.text,
            scheduledFor: new Date(),
          });
          deps.kick?.();
        }
      }
      if (status && appt.leadId) {
        const [lead] = await db.select().from(leads).where(eq(leads.id, appt.leadId)).limit(1);
        if (lead && status === 'CONFIRMED' && !['BOOKED', 'WON'].includes(lead.status)) await setLeadStatus(db, lead, 'BOOKED', req.auth!.user.id);
        if (lead && status === 'COMPLETED' && lead.status !== 'WON') await setLeadStatus(db, lead, 'WON', req.auth!.user.id);
      }
      await logActivity(db, org.id, 'APPOINTMENT_UPDATED', 'APPOINTMENT', id, { status, startsAt }, req.auth!.user.id);
      res.json(visit(updated));
    })
  );

  // ---------------------------------------------------------------- outbox & activity
  r.get(
    '/outbox',
    route(async (req, res) => {
      const org = req.auth!.org;
      const { limit, offset } = page(req.query);
      const rows = await db
        .select({ message: outboundMessages, leadName: leads.name })
        .from(outboundMessages)
        .leftJoin(leads, eq(leads.id, outboundMessages.leadId))
        .where(eq(outboundMessages.orgId, org.id))
        .orderBy(desc(outboundMessages.scheduledFor))
        .limit(limit)
        .offset(offset);
      const [{ n }] = await db.select({ n: count() }).from(outboundMessages).where(eq(outboundMessages.orgId, org.id));
      res.json({ items: rows.map((r) => ({ ...r.message, leadName: r.leadName })), total: n, emailLive: deps.mailer.live });
    })
  );

  r.get(
    '/activity',
    route(async (req, res) => {
      const rows = await db.select().from(activity).where(eq(activity.orgId, req.auth!.org.id)).orderBy(desc(activity.createdAt)).limit(100);
      res.json({ items: rows });
    })
  );

  return r;
}
