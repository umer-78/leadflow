/**
 * Reminders and follow-ups against a real PostgreSQL database (see api.test.ts).
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { and, eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { createApp } from '../server/app.ts';
import { loadConfig } from '../server/config.ts';
import { connect, runMigrations, type Database } from '../server/db/client.ts';
import { appointments, leads, messages, organizations, outboundMessages } from '../server/db/schema.ts';
import type { Answerer, CloudPrompt } from '../server/cloud-ai.ts';
import { mergeAutomations, DEFAULT_AUTOMATIONS } from '../server/automations.ts';
import { newUnsubscribeToken } from '../server/leads.ts';
import type { MailMessage, Mailer } from '../server/mailer.ts';
import { processDue, runSweeps } from '../server/worker.ts';
import { utcToZoned, zonedToUtc } from '../server/scheduling.ts';

const ADMIN_URL = process.env.TEST_DATABASE_URL;
const HOUR = 3_600_000;

type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any; text: string }>;

describe('automation settings', () => {
  it('validates changes and keeps the defaults for the rest', () => {
    const next = mergeAutomations(DEFAULT_AUTOMATIONS, { reminders: { hoursBefore: [2, 48, 2] }, recall: { months: 12 } });
    assert.deepEqual(next.reminders.hoursBefore, [48, 2]);
    assert.equal(next.recall.months, 12);
    assert.equal(next.noShow.enabled, true);
    assert.throws(() => mergeAutomations(DEFAULT_AUTOMATIONS, { reviews: { enabled: true } }), /review link/);
    assert.throws(() => mergeAutomations(DEFAULT_AUTOMATIONS, { reviews: { url: 'javascript:alert(1)' } }), /https/);
    assert.throws(() => mergeAutomations(DEFAULT_AUTOMATIONS, { recall: { months: 0 } }), /1 to 24/);
    assert.throws(() => mergeAutomations(DEFAULT_AUTOMATIONS, { teleport: {} }), /Unknown automation/);
  });
});

describe('automations', { skip: !ADMIN_URL && 'set TEST_DATABASE_URL to run the automation tests' }, () => {
  const dbName = `leadflow_auto_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  let database: Database;
  let server: Server;
  let base = '';
  const sent: MailMessage[] = [];
  const mailer: Mailer = {
    live: true,
    async send(m) {
      sent.push(m);
      return { id: `test-${sent.length}` };
    },
  };
  const config = loadConfig({ env: 'test', publicUrl: 'https://app.test', seedDemo: false });
  const deps = () => ({ db: database.db, mailer, config });
  const mailTo = (to: string) => sent.filter((m) => m.to === to);

  function client(at?: () => string): Call {
    let cookie = '';
    return async (method, path, body) => {
      const res = await fetch((at?.() ?? base) + path, {
        method,
        redirect: 'manual',
        headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      const text = await res.text();
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        /* html */
      }
      return { status: res.status, body: parsed, text };
    };
  }

  let owner: Call;
  let orgId = '';

  before(async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`create database ${dbName}`);
    await admin.end();
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${dbName}`;
    database = connect(url.toString());
    await runMigrations(database.db);
    server = createApp({ db: database.db, config, mailer }).listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    owner = client();
    const signup = await owner('POST', '/api/auth/signup', { clinicName: 'Reminder Dental', name: 'Rae', email: 'rae@reminder.test', password: 'password123' });
    assert.equal(signup.status, 201);
    const settings = await owner('PATCH', '/api/settings', { notificationEmail: 'team@reminder.test', phone: '5552223333' });
    assert.equal(settings.status, 200);
    orgId = settings.body.id;
  });

  after(async () => {
    server?.close();
    await database?.close();
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`drop database if exists ${dbName} with (force)`);
    await admin.end();
  });

  const hourFrom = (ms: number) => new Date(Math.ceil((Date.now() + ms) / HOUR) * HOUR);

  async function book(name: string, email: string, startsAt: Date, extra: Record<string, unknown> = {}) {
    const r = await owner('POST', '/api/appointments', { startsAt: startsAt.toISOString(), service: 'Check-up and cleaning', name, email, ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    // The patient's private link is never in an API answer: read it where the reminder does.
    assert.equal('manageToken' in r.body, false);
    const [row] = await database.db.select({ manageToken: appointments.manageToken }).from(appointments).where(eq(appointments.id, r.body.id));
    return { ...(r.body as { id: string; leadId: string }), manageToken: row.manageToken! };
  }

  const queued = (appointmentId: string) => database.db.select().from(outboundMessages).where(eq(outboundMessages.appointmentId, appointmentId));

  it('reminds patients before a visit, with confirm and cancel links, and offers a cancelled slot to the waitlist', async () => {
    const db = database.db;
    const startsAt = hourFrom(3 * 24 * HOUR);
    const appt = await book('Pat Lee', 'pat@example.com', startsAt);
    const reminders = (await queued(appt.id)).filter((m) => m.kind === 'REMINDER');
    assert.deepEqual(reminders.map((m) => [m.step, m.scheduledFor.getTime()]).sort(), [
      [2, startsAt.getTime() - 2 * HOUR],
      [24, startsAt.getTime() - 24 * HOUR],
    ].sort());

    // A patient waiting for an earlier slot.
    await db.insert(leads).values({ orgId, name: 'Wren Wait', email: 'wren@example.com', waitlist: true, waitlistSince: new Date(), unsubscribeToken: newUnsubscribeToken() });

    await processDue(deps(), new Date(startsAt.getTime() - 24 * HOUR + 60_000));
    const [reminder] = mailTo('pat@example.com');
    assert.ok(reminder, 'reminder sent');
    assert.match(reminder.subject, /^Reminder: your appointment/);
    const link = `https://app.test/a/${appt.manageToken}`;
    assert.ok(reminder.text.includes(link), reminder.text);
    assert.match(reminder.text, /Please confirm you can make it/);

    // Opening the link changes nothing; the buttons do.
    const patient = client();
    const page = await patient('GET', `/a/${appt.manageToken}`);
    assert.equal(page.status, 200);
    assert.match(page.text, /I'll be there/);
    assert.equal((await patient('GET', '/a/not-a-real-token-at-all-xx')).status, 404);
    const confirmed = await patient('POST', `/a/${appt.manageToken}/confirm`);
    assert.match(confirmed.text, /Thanks for confirming/);
    const [afterConfirm] = await db.select().from(appointments).where(eq(appointments.id, appt.id));
    assert.ok(afterConfirm.patientConfirmedAt);
    assert.equal(afterConfirm.status, 'CONFIRMED');

    const cancelled = await patient('POST', `/a/${appt.manageToken}/cancel`);
    assert.match(cancelled.text, /has been cancelled/);
    const rows = await queued(appt.id);
    assert.equal(rows.find((m) => m.kind === 'REMINDER' && m.step === 2)?.status, 'SKIPPED');
    assert.equal(rows.find((m) => m.kind === 'REMINDER' && m.step === 2)?.statusReason, 'Appointment cancelled');
    const offer = rows.find((m) => m.kind === 'WAITLIST');
    assert.equal(offer?.toAddress, 'wren@example.com');
    const [alert] = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.orgId, orgId), eq(outboundMessages.kind, 'STAFF_ALERT')));
    assert.match(alert.subject, /cancelled by the patient: Pat Lee/);
    // Cancelling again just shows the page.
    assert.equal((await patient('POST', `/a/${appt.manageToken}/cancel`)).status, 303);

    await processDue(deps(), new Date());
    const [waitlistMail] = mailTo('wren@example.com');
    assert.match(waitlistMail.subject, /An earlier appointment just opened up/);
    assert.match(waitlistMail.text, /chat\.html\?key=/);
  });

  it("doesn't offer a waitlist slot that has been taken again", async () => {
    const db = database.db;
    const startsAt = hourFrom(5 * 24 * HOUR);
    const first = await book('Cal Cancel', 'cal@example.com', startsAt);
    await owner('PATCH', `/api/appointments/${first.id}`, { status: 'CANCELLED' });
    // Someone else books the same time before the offer goes out.
    await book('Quinn Quick', 'quinn@example.com', startsAt);
    await processDue(deps(), new Date());
    const [offer] = (await queued(first.id)).filter((m) => m.kind === 'WAITLIST');
    assert.equal(offer.status, 'SKIPPED');
    assert.equal(offer.statusReason, 'Opening has been taken');
    assert.equal(mailTo('wren@example.com').length, 1);
    void db;
  });

  it('follows up after the visit: review request, recall, and a no-show email unless they rebooked', async () => {
    const db = database.db;
    assert.equal((await owner('PATCH', '/api/settings', { automations: { reviews: { enabled: true } } })).status, 400);
    const saved = await owner('PATCH', '/api/settings', { automations: { reviews: { enabled: true, url: 'https://g.page/r/reminder-dental/review' } } });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.automations.reviews.enabled, true);
    assert.equal(saved.body.automations.recall.months, 6);

    const visit = await book('Vic Visit', 'vic@example.com', new Date(Date.now() - 3 * HOUR));
    const done = await owner('PATCH', `/api/appointments/${visit.id}`, { status: 'COMPLETED' });
    assert.equal(done.status, 200);
    const rows = await queued(visit.id);
    const review = rows.find((m) => m.kind === 'REVIEW')!;
    const recall = rows.find((m) => m.kind === 'RECALL')!;
    assert.ok(review && recall);
    const months = (recall.scheduledFor.getTime() - Date.now()) / (30.44 * 24 * HOUR);
    assert.ok(months > 5.7 && months < 6.3, `recall in ${months} months`);
    assert.equal(utcToZoned(recall.scheduledFor, 'America/New_York').time, '10:00');

    await processDue(deps(), new Date(Date.now() + 3 * HOUR));
    const [reviewMail] = mailTo('vic@example.com');
    assert.match(reviewMail.subject, /How was your visit/);
    assert.match(reviewMail.text, /https:\/\/g\.page\/r\/reminder-dental\/review/);

    await processDue(deps(), new Date(recall.scheduledFor.getTime() + 60_000));
    const recallMail = mailTo('vic@example.com').find((m) => /check-up/.test(m.subject));
    assert.ok(recallMail, 'recall sent');
    assert.match(recallMail.text, /about 6 months since your last visit/);

    // A no-show who rebooks within the hour isn't chased.
    const missed = await book('Nia Noshow', 'nia@example.com', new Date(Date.now() - HOUR));
    await owner('PATCH', `/api/appointments/${missed.id}`, { status: 'NO_SHOW' });
    const [noShow] = (await queued(missed.id)).filter((m) => m.kind === 'NO_SHOW');
    assert.ok(noShow.scheduledFor.getTime() > Date.now() + 50 * 60_000);
    await book('Nia Noshow', 'nia@example.com', hourFrom(48 * HOUR), { leadId: missed.leadId, name: undefined, email: undefined });
    await processDue(deps(), new Date(Date.now() + 2 * HOUR));
    const [skipped] = (await queued(missed.id)).filter((m) => m.kind === 'NO_SHOW');
    assert.equal(skipped.status, 'SKIPPED');
    assert.equal(skipped.statusReason, 'Patient has already rebooked');
    void db;
  });

  it('reopening and re-completing a visit queues one review and one recall, not two', async () => {
    const visit = await book('Dee Double', 'dee@example.com', new Date(Date.now() - 2 * HOUR));
    await owner('PATCH', `/api/appointments/${visit.id}`, { status: 'COMPLETED' });
    await owner('PATCH', `/api/appointments/${visit.id}`, { status: 'CONFIRMED' });
    await owner('PATCH', `/api/appointments/${visit.id}`, { status: 'COMPLETED' });
    const pending = (await queued(visit.id)).filter((m) => m.status === 'PENDING');
    assert.deepEqual(pending.map((m) => m.kind).sort(), ['RECALL', 'REVIEW']);
  });

  it('invites quiet leads back once and sends the team one digest each morning', async () => {
    const db = database.db;
    assert.equal((await owner('PATCH', '/api/settings', { automations: { reactivation: { enabled: true, afterDays: 30 } } })).status, 200);
    const [quiet] = await db
      .insert(leads)
      .values({
        orgId,
        name: 'Quinn Quiet',
        email: 'quiet@example.com',
        status: 'CONTACTED',
        serviceInterest: 'Teeth whitening',
        lastActivityAt: new Date(Date.now() - 60 * 24 * HOUR),
        unsubscribeToken: newUnsubscribeToken(),
      })
      .returning();
    const first = await runSweeps(deps(), new Date());
    assert.ok(first.reactivations >= 1);
    assert.equal((await runSweeps(deps(), new Date())).reactivations, 0, 'only once');
    const [row] = await db.select().from(outboundMessages).where(and(eq(outboundMessages.leadId, quiet.id), eq(outboundMessages.kind, 'REACTIVATION')));
    await processDue(deps(), new Date(row.scheduledFor.getTime() + 60_000));
    const [mail] = mailTo('quiet@example.com');
    assert.match(mail.subject, /Still thinking about teeth whitening\?/);
    assert.match(mail.text, /Unsubscribe: https:\/\/app\.test\/u\//);

    // Tomorrow at 9am clinic time: one digest covering today.
    const [org] = await db.select().from(organizations).where(eq(organizations.id, orgId));
    const today = utcToZoned(new Date(), org.timezone).date;
    const nineTomorrow = new Date(zonedToUtc(today, '09:00', org.timezone).getTime() + 24 * HOUR);
    assert.equal((await runSweeps(deps(), nineTomorrow)).digests, 1);
    assert.equal((await runSweeps(deps(), new Date(nineTomorrow.getTime() + HOUR))).digests, 0);
    // (A sweep earlier in the day may also have queued today's digest; this is tomorrow's.)
    const step = Number(utcToZoned(nineTomorrow, org.timezone).date.replace(/-/g, ''));
    const [digest] = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.orgId, orgId), eq(outboundMessages.kind, 'DIGEST'), eq(outboundMessages.step, step)));
    assert.equal(digest.toAddress, 'team@reminder.test');
    assert.equal(digest.status, 'PENDING');
    assert.match(digest.subject, /^Reminder Dental: \d+ new leads?, \d+ bookings?/);
    assert.match(digest.body, /New leads: \d+/);
  });

  it('AI Center: workload, unanswered questions, setup checks, self-test and library updates', async () => {
    const { publicKey } = (await owner('GET', '/api/settings')).body;
    const chat = (message: string, visitorId: string, conversationId?: string) =>
      client()('POST', `/api/public/chat/${publicKey}`, { visitorId, conversationId, message });
    const first = await chat('do you sell gift cards', 'visitor_gift_cards_1');
    assert.equal(first.status, 200);
    await chat('what are your opening hours', 'visitor_gift_cards_1', first.body.conversationId);
    await chat("that's not what i asked", 'visitor_gift_cards_1', first.body.conversationId);

    const activity = await owner('GET', '/api/ai/activity?days=7');
    assert.equal(activity.status, 200);
    assert.ok(activity.body.workload.conversations >= 1);
    assert.equal(activity.body.workload.byHour.length, 24);
    assert.equal(activity.body.workload.byDay.length, 7);
    assert.ok(activity.body.workload.emails.some((e: { kind: string; sent: number }) => e.kind === 'WAITLIST' && e.sent >= 1));
    assert.deepEqual(
      activity.body.quality.gaps.map((g: { question: string }) => g.question),
      ['do you sell gift cards']
    );
    assert.equal(activity.body.quality.corrections[0]?.question, 'what are your opening hours');

    const checks = (await owner('GET', '/api/ai/checks')).body.checks as { id: string; status: string }[];
    const status = Object.fromEntries(checks.map((c) => [c.id, c.status]));
    assert.equal(status.phone, 'ok');
    assert.equal(status.alerts, 'ok');
    assert.equal(status.placeholders, 'fail', 'a new clinic still has policy templates to fill in');
    assert.equal(status.prices, 'fail', 'and no prices yet');

    const test = await owner('POST', '/api/ai/self-test');
    assert.equal(test.status, 200);
    const probe = Object.fromEntries((test.body.probes as { id: string; ok: boolean }[]).map((p) => [p.id, p.ok]));
    assert.equal(probe.urgent, true);
    assert.equal(probe.er, true);
    assert.equal(probe.hours, true);
    assert.ok('insurance' in probe);

    const updates = (await owner('GET', '/api/ai/updates')).body;
    assert.equal(updates.pending, 0);
    assert.equal(updates.available, 0);
    assert.ok(updates.upToDate > 50);
    const applied = await owner('POST', '/api/ai/updates/apply');
    assert.deepEqual(applied.body.changed, { updated: 0, added: 0, retired: 0 });
  });

  it('Cloud AI answers open questions when it is on, within the daily limit, and never sees safety or booking turns', async () => {
    const db = database.db;
    const asked: CloudPrompt[] = [];
    const fake: Answerer = {
      model: 'test-model',
      async answer(prompt) {
        asked.push(prompt);
        return { text: 'Gift cards are available at the front desk.', answered: true, model: 'test-model', usage: { input: 500, output: 20, cacheRead: 4000, cacheWrite: 0 }, ms: 5 };
      },
    };
    const withCloudAi = createApp({ db, config: { ...config, anthropic: { ...config.anthropic, dailyLimit: 2 } }, mailer, cloudAi: fake }).listen(0);
    const url = `http://127.0.0.1:${(withCloudAi.address() as AddressInfo).port}`;
    try {
      const staff = client(() => url);
      await staff('POST', '/api/auth/login', { email: 'rae@reminder.test', password: 'password123' });
      const settings = (await staff('GET', '/api/settings')).body;
      assert.deepEqual(settings.cloudAi, { model: 'test-model' });
      assert.equal(settings.cloudAiEnabled, true);
      const say = async (message: string) =>
        (await client(() => url)('POST', `/api/public/chat/${settings.publicKey}`, { visitorId: `visitor_cloud_${Math.random().toString(36).slice(2, 10)}`, message })).body;

      const first = await say('do you sell gift cards');
      assert.equal(first.reply.text, 'Gift cards are available at the front desk.');
      assert.equal(asked.length, 1);
      assert.match(asked[0].system, /front-desk assistant for Reminder Dental/);
      assert.match(asked[0].user, /do you sell gift cards/);
      const [saved] = await db.select().from(messages).where(and(eq(messages.conversationId, first.conversationId), eq(messages.role, 'assistant')));
      const meta = saved.meta as { llm?: { model: string; builtin: string }; unanswered?: boolean; question?: string };
      assert.equal(saved.body, first.reply.text);
      assert.equal(meta.llm?.model, 'test-model');
      assert.match(meta.llm?.builtin ?? '', /not sure|rather not guess/);
      assert.equal(meta.unanswered, false);
      assert.equal(meta.question, undefined);

      // Emergencies and booking never go to the cloud model.
      assert.match((await say('I knocked my tooth out playing football')).reply.text, /see a dentist immediately/);
      await say('can you see me this week?');
      assert.equal(asked.length, 1);

      // The daily limit (2 here): the third open question gets the built-in answer.
      await say('can i bring my dog to the appointment');
      assert.equal(asked.length, 2);
      const third = await say('do you have wifi in the waiting room');
      assert.equal(asked.length, 2);
      assert.doesNotMatch(third.reply.text, /Gift cards/);

      // The AI Center counts the cloud model's answers.
      const activity = (await staff('GET', '/api/ai/activity?days=7')).body;
      assert.equal(activity.workload.cloudAi.answers, 2);
      assert.equal(activity.workload.cloudAi.tokens.cacheRead, 8000);
      const checks = (await staff('GET', '/api/ai/checks')).body.checks as { id: string; status: string }[];
      assert.equal(checks.find((c) => c.id === 'cloudAi')?.status, 'ok');

      // A clinic can switch it off.
      assert.equal((await staff('PATCH', '/api/settings', { cloudAiEnabled: false })).body.cloudAiEnabled, false);
      await db.delete(messages).where(sql`${messages.meta} ? 'llm'`);
      await say('do you sell gift cards');
      assert.equal(asked.length, 2);
    } finally {
      withCloudAi.close();
    }
  });

  /** The first weekday morning at least `days` away, clinic time. */
  function weekday(days: number, time = '10:00') {
    let at = new Date(Date.now() + days * 24 * HOUR);
    while ([0, 6].includes(new Date(`${utcToZoned(at, 'America/New_York').date}T12:00:00Z`).getUTCDay())) at = new Date(at.getTime() + 24 * HOUR);
    const { date } = utcToZoned(at, 'America/New_York');
    return { date, at: zonedToUtc(date, time, 'America/New_York') };
  }
  const post = (path: string, form: Record<string, string>) =>
    fetch(base + path, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });

  it('lets a patient move their own visit to a free time', async () => {
    const db = database.db;
    const { date, at } = weekday(4);
    const appt = await book('Mo Vella', 'mo@example.com', at);
    const other = await book('Olga Other', 'olga@example.com', zonedToUtc(date, '11:00', 'America/New_York'));
    const patient = client();
    const page = await patient('GET', `/a/${appt.manageToken}/times`);
    assert.match(page.text, /Pick another time/);
    const free = zonedToUtc(date, '14:00', 'America/New_York');
    assert.ok(page.text.includes(`value="${free.toISOString()}"`), 'a free time is offered');
    assert.ok(!page.text.includes(`value="${at.toISOString()}"`), 'their current time is not');
    assert.ok(!page.text.includes(`value="${zonedToUtc(date, '11:00', 'America/New_York').toISOString()}"`), "someone else's time is not");

    // Only times on the page can be taken, whatever the form says.
    const taken = await post(`/a/${appt.manageToken}/move`, { startsAt: zonedToUtc(date, '11:00', 'America/New_York').toISOString() });
    assert.equal(taken.status, 303);
    assert.match(taken.headers.get('location')!, /times\?taken=1$/);
    const night = await post(`/a/${appt.manageToken}/move`, { startsAt: zonedToUtc(date, '23:00', 'America/New_York').toISOString() });
    assert.equal(night.status, 303);

    const moved = await post(`/a/${appt.manageToken}/move`, { startsAt: free.toISOString() });
    assert.equal(moved.status, 200);
    assert.match(await moved.text(), /Your appointment has moved/);
    const [row] = await db.select().from(appointments).where(eq(appointments.id, appt.id));
    assert.equal(row.startsAt.toISOString(), free.toISOString());
    assert.equal(row.status, 'REQUESTED');
    const reminders = (await queued(appt.id)).filter((m) => m.kind === 'REMINDER' && m.status === 'PENDING');
    assert.deepEqual(reminders.map((m) => m.scheduledFor.getTime()).sort(), [free.getTime() - 24 * HOUR, free.getTime() - 2 * HOUR].sort());
    const alerts = await db.select().from(outboundMessages).where(and(eq(outboundMessages.orgId, orgId), eq(outboundMessages.kind, 'STAFF_ALERT')));
    assert.ok(alerts.some((a) => a.subject === 'The patient picked another time: Mo Vella'));

    const ics = await patient('GET', `/a/${appt.manageToken}/calendar.ics`);
    assert.match(ics.text, /BEGIN:VEVENT[\s\S]*SUMMARY:Check-up and cleaning at Reminder Dental/);
    // Asking to cancel from the page asks once more, and changes nothing by itself.
    assert.match((await patient('GET', `/a/${appt.manageToken}?cancel=1`)).text, /Cancel this appointment\?/);
    assert.equal((await db.select().from(appointments).where(eq(appointments.id, other.id)))[0].status, 'CONFIRMED');
  });

  it('moves a visit from the dashboard: warns about clashes and tells the patient', async () => {
    const { date, at } = weekday(6, '09:00');
    const appt = await book('Dana Drag', 'dana@example.com', at);
    await book('Busy Bea', 'bea@example.com', zonedToUtc(date, '13:00', 'America/New_York'));
    const times = await owner('GET', `/api/appointments/open-times?date=${date}&exclude=${appt.id}`);
    assert.ok(times.body.times.includes(at.toISOString()), 'its own time counts as free');
    assert.ok(!times.body.times.includes(zonedToUtc(date, '13:00', 'America/New_York').toISOString()));

    const clash = await owner('PATCH', `/api/appointments/${appt.id}`, { date, time: '13:00' });
    assert.equal(clash.status, 409);
    assert.match(clash.body.error, /Busy Bea is already booked then/);
    assert.equal((await owner('POST', '/api/appointments', { date, time: '13:00', name: 'Second Chair', service: 'Check-up' })).status, 409);
    assert.equal((await owner('POST', '/api/appointments', { date, time: '13:00', name: 'Second Chair', service: 'Check-up', allowOverlap: true })).status, 201);

    const moved = await owner('PATCH', `/api/appointments/${appt.id}`, { date, time: '15:00', notify: true });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.startsAt, zonedToUtc(date, '15:00', 'America/New_York').toISOString());
    const mail = (await queued(appt.id)).find((m) => m.kind === 'CONFIRMATION');
    assert.match(mail!.subject, /^Your appointment has moved to/);
    assert.ok(mail!.body.includes(`https://app.test/a/${appt.manageToken}`));
  });

  it('shares the schedule as a calendar feed only while it is switched on', async () => {
    const anyone = client();
    assert.equal((await anyone('GET', '/cal/abcdefghijklmnopqrstuvwxyz.ics')).status, 404);
    assert.equal((await owner('GET', '/api/settings')).body.calendarToken, null);
    const { calendarToken } = (await owner('POST', '/api/settings/calendar')).body;
    const feed = await anyone('GET', `/cal/${calendarToken}.ics`);
    assert.equal(feed.status, 200);
    assert.match(feed.text, /SUMMARY:Mo V\.: Check-up and cleaning/);
    assert.ok(!/Vella|mo@example\.com|Pat L\./.test(feed.text), 'no full names, no contact details, no cancelled visits');
    // A new address replaces the old one, and switching it off closes it.
    const next = (await owner('POST', '/api/settings/calendar')).body.calendarToken;
    assert.notEqual(next, calendarToken);
    assert.equal((await anyone('GET', `/cal/${calendarToken}.ics`)).status, 404);
    await owner('DELETE', '/api/settings/calendar');
    assert.equal((await anyone('GET', `/cal/${next}.ics`)).status, 404);
  });
});
