/**
 * Public endpoints used by the website widget, the unsubscribe link, and the
 * confirm / cancel page linked from appointment reminders.
 */
import express, { Router } from 'express';
import { and, eq, gt, gte, inArray, lt, ne } from 'drizzle-orm';
import { rateLimit } from '../auth.ts';
import type { AppDeps } from '../app.ts';
import { onAppointmentChange } from '../automations.ts';
import { chatTurn, conversationHistory, widgetConfig } from '../chat.ts';
import { appointments, leads, organizations, type Appointment, type Organization } from '../db/schema.ts';
import { HttpError, body, route, str } from '../http.ts';
import { logActivity, queueStaffAlert, skipPendingFollowups, type Queryable } from '../leads.ts';
import { formatPhone } from '../../packages/localbrain/src/index.ts';
import { renderCalendar, shortName } from '../calendar.ts';
import { formatDate, formatSlot, formatTime, openTimes, utcToZoned } from '../scheduling.ts';

const KEY = /^pk_[A-Za-z0-9_-]{6,64}$/;
const VISITOR = /^[A-Za-z0-9_-]{8,64}$/;

function key(raw: string | undefined): string {
  if (!raw || !KEY.test(raw)) throw new HttpError(404, 'This chat is not available.');
  return raw;
}

export function publicRoutes(deps: AppDeps): Router {
  const r = Router();
  const chatLimiter = rateLimit({ windowMs: 60_000, max: 30, key: (req) => req.params.key ?? '' });

  r.get(
    '/widget/:key',
    route(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      res.json(await widgetConfig(deps, key(req.params.key)));
    })
  );

  r.get(
    '/chat/:key/:conversationId',
    route(async (req, res) => {
      const visitorId = String(req.query.visitorId ?? '');
      if (!VISITOR.test(visitorId)) throw new HttpError(400, 'visitorId is required.');
      res.json(await conversationHistory(deps, key(req.params.key), req.params.conversationId, visitorId));
    })
  );

  r.post(
    '/chat/:key',
    chatLimiter,
    route(async (req, res) => {
      const b = body(req);
      const visitorId = str(b, 'visitorId', { required: true, max: 64 })!;
      if (!VISITOR.test(visitorId)) throw new HttpError(400, 'Invalid visitorId.');
      const message = str(b, 'message', { required: true, max: 1000 })!;
      const result = await chatTurn(deps, {
        publicKey: key(req.params.key),
        conversationId: str(b, 'conversationId', { max: 64 }),
        visitorId,
        message,
        pageUrl: str(b, 'pageUrl', { max: 500 }),
      });
      res.json(result);
    })
  );

  return r;
}

const page = (title: string, text: string, extra = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f6f7f9;color:#1f2937;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px}
main{background:#fff;border:1px solid #e5e7eb;border-radius:14px;padding:32px;max-width:440px;text-align:center}h1{font-size:20px;margin:0 0 8px}p{margin:0 0 8px;line-height:1.5;color:#4b5563}
form{display:inline}button,.button{display:inline-block;font:inherit;text-decoration:none;border-radius:10px;padding:10px 18px;margin:12px 6px 0;cursor:pointer;border:1px solid #d1d5db;background:#fff;color:#1f2937}
button.primary{background:#0f766e;border-color:#0f766e;color:#fff}button:hover,.button:hover{border-color:#0f766e}button:focus-visible,a:focus-visible{outline:3px solid #0f766e66;outline-offset:2px}
.links{margin-top:16px;font-size:14px}.links a{color:#0f766e}.days{text-align:left;margin:20px 0 4px}.days h2{font-size:14px;margin:18px 0 0;color:#1f2937}.days button{margin:8px 8px 0 0;padding:9px 13px}</style>
</head><body><main><h1>${title}</h1><p>${text}</p>${extra}</main></body></html>`;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** GET /u/:token — one-click unsubscribe from follow-up emails. */
export function unsubscribeRoute(deps: AppDeps): Router {
  const r = Router();
  r.get(
    '/u/:token',
    route(async (req, res) => {
      const token = req.params.token;
      const [lead] = /^[A-Za-z0-9_-]{20,64}$/.test(token)
        ? await deps.db.select().from(leads).where(eq(leads.unsubscribeToken, token)).limit(1)
        : [];
      if (!lead) {
        res.status(404).type('html').send(page('Link not recognised', 'This unsubscribe link is not valid or has expired.'));
        return;
      }
      if (!lead.optedOut) {
        await deps.db.update(leads).set({ optedOut: true, status: 'DO_NOT_CONTACT', updatedAt: new Date() }).where(eq(leads.id, lead.id));
        await skipPendingFollowups(deps.db, lead.id, 'Lead unsubscribed');
        await logActivity(deps.db, lead.orgId, 'LEAD_UNSUBSCRIBED', 'LEAD', lead.id);
      }
      const [org] = await deps.db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, lead.orgId));
      res.type('html').send(page("You're unsubscribed", `You won't receive any more follow-up emails from ${escapeHtml(org?.name ?? 'this clinic')}.`));
    })
  );
  return r;
}

const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;

/**
 * GET /a/:token — the patient's confirm / cancel page from a reminder email.
 * Changes happen only on POST, so link scanners that open the email can't cancel a visit.
 */
export function appointmentLinksRoute(deps: AppDeps): Router {
  const { db } = deps;
  const r = Router();
  const limiter = rateLimit({ windowMs: 60_000, max: 20, key: (req) => req.ip ?? '' });

  async function find(token: string) {
    if (!TOKEN.test(token)) return undefined;
    const [appt] = await db.select().from(appointments).where(eq(appointments.manageToken, token)).limit(1);
    if (!appt) return undefined;
    const [org] = await db.select().from(organizations).where(eq(organizations.id, appt.orgId));
    const [lead] = appt.leadId ? await db.select().from(leads).where(eq(leads.id, appt.leadId)) : [];
    return org ? { appt, org, lead } : undefined;
  }
  const missing = () => page('Link not recognised', 'This appointment link is not valid or has expired. Please contact the clinic.');
  const callUs = (org: { phone: string | null }) => (org.phone ? ` call us on ${escapeHtml(formatPhone(org.phone))} or` : '');

  const isActive = (appt: Appointment) => (appt.status === 'REQUESTED' || appt.status === 'CONFIRMED') && appt.startsAt.getTime() > Date.now();
  const back = (token: string) => `/a/${encodeURIComponent(token)}`;

  /** Times this patient can move to over the next two weeks (their own current time is not one of them). */
  async function movableTimes(q: Queryable, org: Organization, appt: Appointment, now: Date): Promise<{ date: string; times: Date[] }[]> {
    const horizon = 14;
    const taken = await q
      .select({ start: appointments.startsAt, end: appointments.endsAt })
      .from(appointments)
      .where(
        and(
          eq(appointments.orgId, org.id),
          ne(appointments.id, appt.id),
          inArray(appointments.status, ['REQUESTED', 'CONFIRMED']),
          gt(appointments.endsAt, now),
          lt(appointments.startsAt, new Date(now.getTime() + (horizon + 2) * 86_400_000))
        )
      );
    const length = appt.endsAt.getTime() - appt.startsAt.getTime();
    const days: { date: string; times: Date[] }[] = [];
    for (let i = 0; i <= horizon; i++) {
      const date = utcToZoned(new Date(now.getTime() + i * 86_400_000), org.timezone).date;
      if (days.some((d) => d.date === date)) continue;
      const times = openTimes({ date, now, tz: org.timezone, hours: org.hours, slotMinutes: org.slotMinutes, minNoticeHours: org.minNoticeHours, busy: taken }).filter(
        (t) => t.getTime() !== appt.startsAt.getTime() && !taken.some((b) => t.getTime() < b.end.getTime() && t.getTime() + length > b.start.getTime())
      );
      if (times.length) days.push({ date, times });
    }
    return days;
  }

  r.get(
    '/a/:token',
    limiter,
    route(async (req, res) => {
      const found = await find(req.params.token);
      res.set('Cache-Control', 'no-store');
      if (!found) return void res.status(404).type('html').send(missing());
      const { appt, org } = found;
      const when = escapeHtml(formatSlot(appt.startsAt, org.timezone));
      const what = `${escapeHtml(appt.service)} at ${escapeHtml(org.name)}`;
      if (!isActive(appt)) {
        const state = appt.status === 'CANCELLED' ? 'has been cancelled' : appt.startsAt.getTime() <= Date.now() ? 'has already taken place' : `is ${appt.status.toLowerCase().replace('_', '-')}`;
        return void res.type('html').send(page('Your appointment', `${what} on ${when} ${state}. To book again,${callUs(org)} reply to our email.`));
      }
      const base = back(req.params.token);
      // Cancelling asks once more on a page of its own: pages here run no scripts.
      if (req.query.cancel === '1') {
        const buttons = `<form method="post" action="${base}/cancel"><button type="submit">Yes, cancel it</button></form><a class="button" href="${base}">Keep it</a>`;
        return void res.type('html').send(page('Cancel this appointment?', `${what}<br><strong>${when}</strong>`, `${buttons}<p class="links">You can also <a href="${base}/times">pick another time</a>.</p>`));
      }
      const buttons = [
        appt.patientConfirmedAt ? '' : `<form method="post" action="${base}/confirm"><button class="primary" type="submit">I'll be there</button></form>`,
        `<a class="button" href="${base}/times">Pick another time</a>`,
      ].join('');
      const note = appt.patientConfirmedAt ? '<p>Thanks, you’ve confirmed you can make it.</p>' : '';
      const links = `<p class="links"><a href="${base}/calendar.ics">Add to my calendar</a> · <a href="${base}?cancel=1">Cancel appointment</a></p>`;
      const where = org.address ? `<p>${escapeHtml(org.address)}</p>` : '';
      res.type('html').send(page('Your appointment', `${what}<br><strong>${when}</strong>`, `${where}${note}${buttons}${links}`));
    })
  );

  r.get(
    '/a/:token/times',
    limiter,
    route(async (req, res) => {
      const found = await find(req.params.token);
      res.set('Cache-Control', 'no-store');
      if (!found) return void res.status(404).type('html').send(missing());
      const { appt, org } = found;
      const base = back(req.params.token);
      if (!isActive(appt)) return void res.redirect(303, base);
      const days = await movableTimes(db, org, appt, new Date());
      const now = `Your ${escapeHtml(appt.service)} is booked for <strong>${escapeHtml(formatSlot(appt.startsAt, org.timezone))}</strong>.`;
      const taken = req.query.taken === '1' ? '<p role="alert"><strong>That time was just taken. Please pick another.</strong></p>' : '';
      if (!days.length) {
        return void res.type('html').send(page('No other times right now', `${now} There is nothing else free in the next two weeks.`, `<p class="links">Please${callUs(org)} reply to our email. <a href="${base}">Go back</a></p>`));
      }
      const list = days
        .map((d) => {
          const times = d.times.map((t) => `<button type="submit" name="startsAt" value="${t.toISOString()}">${formatTime(utcToZoned(t, org.timezone).time)}</button>`).join('');
          return `<h2>${escapeHtml(formatDate(d.date))}</h2><div>${times}</div>`;
        })
        .join('');
      res
        .type('html')
        .send(page('Pick another time', now, `${taken}<form class="days" style="display:block" method="post" action="${base}/move">${list}</form><p class="links"><a href="${base}">Keep my current time</a></p>`));
    })
  );

  r.post(
    '/a/:token/move',
    limiter,
    express.urlencoded({ extended: false, limit: '2kb' }),
    route(async (req, res) => {
      const found = await find(req.params.token);
      if (!found) return void res.status(404).type('html').send(missing());
      const { org, lead } = found;
      const base = back(req.params.token);
      const wanted = new Date(String((req.body as Record<string, unknown> | undefined)?.startsAt ?? ''));
      if (Number.isNaN(wanted.getTime())) return void res.redirect(303, `${base}/times`);
      const now = new Date();
      const result = await db.transaction(async (tx) => {
        // The clinic's row is locked, so two people can't take the same time.
        await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, org.id)).for('update');
        const [appt] = await tx.select().from(appointments).where(eq(appointments.id, found.appt.id)).limit(1);
        if (!appt || !isActive(appt)) return 'gone' as const;
        const free = await movableTimes(tx, org, appt, now);
        if (!free.some((d) => d.times.some((t) => t.getTime() === wanted.getTime()))) return 'taken' as const;
        const endsAt = new Date(wanted.getTime() + (appt.endsAt.getTime() - appt.startsAt.getTime()));
        // Back to "requested": the front desk confirms every time the clinic didn't choose itself.
        const [updated] = await tx
          .update(appointments)
          .set({ startsAt: wanted, endsAt, status: 'REQUESTED', patientConfirmedAt: now, updatedAt: now })
          .where(eq(appointments.id, appt.id))
          .returning();
        await onAppointmentChange(tx, org, appt, updated, now);
        const from = formatSlot(appt.startsAt, org.timezone);
        const to = formatSlot(wanted, org.timezone);
        await logActivity(tx, org.id, 'APPOINTMENT_MOVED_BY_PATIENT', 'APPOINTMENT', appt.id, { leadId: appt.leadId, from: appt.startsAt, to: wanted });
        await queueStaffAlert(tx, { org, kind: 'MOVED', lead: lead ?? null, detail: `${appt.service}: from ${from} to ${to} (please confirm the new time)`, publicUrl: deps.config.publicUrl });
        return updated;
      });
      if (result === 'taken') return void res.redirect(303, `${base}/times?taken=1`);
      if (result === 'gone') return void res.redirect(303, base);
      deps.kick?.();
      res
        .type('html')
        .send(page('Your appointment has moved', `${escapeHtml(result.service)} at ${escapeHtml(org.name)}<br><strong>${escapeHtml(formatSlot(result.startsAt, org.timezone))}</strong>`, `<p>We'll be in touch if anything needs to change.</p><p class="links"><a href="${base}/calendar.ics">Add to my calendar</a></p>`));
    })
  );

  r.get(
    '/a/:token/calendar.ics',
    limiter,
    route(async (req, res) => {
      const found = await find(req.params.token);
      res.set('Cache-Control', 'no-store');
      if (!found || !isActive(found.appt)) return void res.status(404).type('html').send(missing());
      const { appt, org } = found;
      const phone = org.phone ? `Questions? Call ${formatPhone(org.phone)}.` : '';
      res
        .type('text/calendar; charset=utf-8')
        .attachment('appointment.ics')
        .send(
          renderCalendar(org.name, [
            { id: appt.id, start: appt.startsAt, end: appt.endsAt, title: `${appt.service} at ${org.name}`, description: phone, location: org.address, tentative: appt.status === 'REQUESTED', updatedAt: appt.updatedAt },
          ])
        );
    })
  );

  r.post(
    '/a/:token/confirm',
    limiter,
    route(async (req, res) => {
      const found = await find(req.params.token);
      if (!found) return void res.status(404).type('html').send(missing());
      const { appt, org } = found;
      if (!(appt.status === 'REQUESTED' || appt.status === 'CONFIRMED') || appt.startsAt.getTime() <= Date.now()) {
        return void res.redirect(303, `/a/${encodeURIComponent(req.params.token)}`);
      }
      if (!appt.patientConfirmedAt) {
        await db.update(appointments).set({ patientConfirmedAt: new Date(), updatedAt: new Date() }).where(eq(appointments.id, appt.id));
        await logActivity(db, org.id, 'APPOINTMENT_CONFIRMED_BY_PATIENT', 'APPOINTMENT', appt.id, { leadId: appt.leadId });
      }
      res.type('html').send(page('See you soon!', `Thanks for confirming your appointment at ${escapeHtml(org.name)} on ${escapeHtml(formatSlot(appt.startsAt, org.timezone))}.`));
    })
  );

  r.post(
    '/a/:token/cancel',
    limiter,
    route(async (req, res) => {
      const found = await find(req.params.token);
      if (!found) return void res.status(404).type('html').send(missing());
      const { appt, org, lead } = found;
      const now = new Date();
      if (!(appt.status === 'REQUESTED' || appt.status === 'CONFIRMED') || appt.startsAt.getTime() <= now.getTime()) {
        return void res.redirect(303, `/a/${encodeURIComponent(req.params.token)}`);
      }
      const label = formatSlot(appt.startsAt, org.timezone);
      await db.transaction(async (tx) => {
        const [updated] = await tx.update(appointments).set({ status: 'CANCELLED', updatedAt: now }).where(eq(appointments.id, appt.id)).returning();
        await onAppointmentChange(tx, org, appt, updated, now);
        await logActivity(tx, org.id, 'APPOINTMENT_CANCELLED_BY_PATIENT', 'APPOINTMENT', appt.id, { leadId: appt.leadId, startsAt: appt.startsAt });
        await queueStaffAlert(tx, { org, kind: 'CANCELLED', lead: lead ?? null, detail: `${appt.service} on ${label}`, publicUrl: deps.config.publicUrl });
      });
      res
        .type('html')
        .send(page('Appointment cancelled', `Your appointment on ${escapeHtml(label)} has been cancelled. Whenever you'd like to book again,${callUs(org)} reply to our email.`));
    })
  );
  return r;
}

/**
 * GET /cal/:token.ics: the clinic's schedule for Google Calendar, Outlook or
 * Apple Calendar to subscribe to. Read only, and patients appear as "Maria L."
 */
export function calendarFeedRoute(deps: AppDeps): Router {
  const { db } = deps;
  const r = Router();
  r.get(
    '/cal/:token.ics',
    rateLimit({ windowMs: 60_000, max: 30, key: (req) => req.ip ?? '' }),
    route(async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const token = req.params.token;
      const [org] = TOKEN.test(token) ? await db.select().from(organizations).where(eq(organizations.calendarToken, token)).limit(1) : [];
      if (!org) return void res.status(404).type('text').send('This calendar address is not valid any more.');
      const rows = await db
        .select({ appt: appointments, name: leads.name })
        .from(appointments)
        .leftJoin(leads, eq(leads.id, appointments.leadId))
        .where(and(eq(appointments.orgId, org.id), ne(appointments.status, 'CANCELLED'), gte(appointments.startsAt, new Date(Date.now() - 30 * 86_400_000))))
        .orderBy(appointments.startsAt)
        .limit(1000);
      const base = deps.config.publicUrl;
      res.type('text/calendar; charset=utf-8').send(
        renderCalendar(
          `${org.name} appointments`,
          rows.map(({ appt, name }) => ({
            id: appt.id,
            start: appt.startsAt,
            end: appt.endsAt,
            title: `${shortName(name)}: ${appt.service}`,
            description: [appt.status === 'REQUESTED' ? 'Not confirmed yet.' : '', base ? `Open in LeadFlow: ${base}/#/appointments` : ''].filter(Boolean).join('\n'),
            tentative: appt.status === 'REQUESTED',
            updatedAt: appt.updatedAt,
          }))
        )
      );
    })
  );
  return r;
}
