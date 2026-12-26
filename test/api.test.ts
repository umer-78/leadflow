/** End-to-end API tests against a real PostgreSQL database (see app.ts). */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { and, eq } from 'drizzle-orm';
import type { Config } from '../server/config.ts';
import type { Database } from '../server/db/client.ts';
import { conversations, knowledgeArticles, leads, organizations, outboundMessages } from '../server/db/schema.ts';
import { syncLibrary } from '../server/knowledge/sync.ts';
import type { MailMessage, Mailer } from '../server/mailer.ts';
import { processDue } from '../server/worker.ts';
import { needsDatabase, startApp, type Call, type TestApp } from './app.ts';

describe('API', needsDatabase, () => {
  let app: TestApp;
  let database: Database;
  let sent: MailMessage[];
  let mailer: Mailer;
  let config: Config;
  let client: () => Call;

  before(async () => {
    app = await startApp();
    ({ database, sent, mailer, config, client } = app);
  });
  after(() => app?.close());

  /** A website visitor talking to a clinic's chat. */
  function visitor(key: string, id = `visitor_${Math.random().toString(36).slice(2, 12)}`) {
    const http = client();
    let conversationId: string | undefined;
    return {
      id,
      get conversationId() {
        return conversationId;
      },
      async say(message: string) {
        const r = await http('POST', `/api/public/chat/${key}`, { visitorId: id, conversationId, message });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        conversationId = r.body.conversationId;
        return r.body.reply as { text: string; suggestions?: string[] };
      },
    };
  }

  it('reports health', async () => {
    const r = await client()('GET', '/api/health');
    assert.equal(r.status, 200);
    assert.equal(r.body.database, 'ok');
  });

  it('signs up, signs in and protects the dashboard', async () => {
    const owner = client();
    const signup = await owner('POST', '/api/auth/signup', { clinicName: 'Smile Studio', name: 'Sam Owner', email: 'sam@smile.test', password: 'correct horse 1' });
    assert.equal(signup.status, 201);
    assert.equal((await owner('GET', '/api/auth/me')).body.org.name, 'Smile Studio');
    assert.equal((await client()('POST', '/api/auth/signup', { clinicName: 'X', name: 'Y', email: 'SAM@smile.test', password: 'whatever12' })).status, 409);
    assert.equal((await client()('POST', '/api/auth/login', { email: 'sam@smile.test', password: 'wrong password' })).status, 401);
    assert.equal((await client()('GET', '/api/leads')).status, 401);
    assert.equal((await client()('GET', '/api/auth/me')).body.user, null);
    await owner('POST', '/api/auth/logout');
    assert.equal((await owner('GET', '/api/leads')).status, 401);
  });

  it('turns a chat into a scored lead with follow-ups, then books and stops the follow-ups', async () => {
    const v = visitor('pk_demo_brightside');
    assert.match((await v.say('How much are porcelain veneers?')).text, /\$950–\$2,500 per tooth/);
    await v.say('my email is nina@example.com');

    const db = database.db;
    const [lead] = await db.select().from(leads).where(eq(leads.email, 'nina@example.com'));
    assert.ok(lead, 'lead created');
    assert.equal(lead.serviceInterest, 'Porcelain veneers');
    const pending = await db.select().from(outboundMessages).where(eq(outboundMessages.leadId, lead.id));
    assert.deepEqual(pending.filter((m) => m.kind === 'FOLLOWUP').map((m) => m.step), [0, 1, 3, 7]);
    assert.ok(pending.some((m) => m.kind === 'STAFF_ALERT' && /New .* lead/.test(m.subject)));

    // Day-0 follow-up goes out 15 minutes later, written from the knowledge base.
    await processDue({ db, mailer, config }, new Date(Date.now() + 20 * 60_000));
    const day0 = sent.find((m) => m.to === 'nina@example.com');
    assert.ok(day0, 'day-0 follow-up sent');
    assert.match(day0.subject, /Thanks for reaching out/);
    assert.match(day0.text, /thin, custom-made shells/);
    assert.match(day0.text, /https:\/\/app\.test\/u\//);

    // Booking in the same chat.
    const offer = await v.say("I'd like to book a consultation");
    assert.ok(offer.suggestions?.length);
    assert.match(await v.say('1').then((r) => r.text), /full name/);
    assert.match((await v.say('Nina Patel')).text, /You're all set, Nina/);

    const [booked] = await db.select().from(leads).where(eq(leads.id, lead.id));
    assert.equal(booked.status, 'BOOKED');
    assert.equal(booked.tier, 'HIGH');
    assert.ok(booked.scoreReasons.some((r) => /Requested an appointment/.test(r)));
    const followups = await db.select().from(outboundMessages).where(and(eq(outboundMessages.leadId, lead.id), eq(outboundMessages.kind, 'FOLLOWUP')));
    assert.ok(followups.filter((m) => m.step! > 0).every((m) => m.status === 'SKIPPED'));
    const confirmation = await db.select().from(outboundMessages).where(and(eq(outboundMessages.leadId, lead.id), eq(outboundMessages.kind, 'CONFIRMATION')));
    assert.equal(confirmation.length, 1);
  });

  it('never double-books the same slot', async () => {
    const a = visitor('pk_demo_brightside');
    const b = visitor('pk_demo_brightside');
    const offerA = await a.say('can I book an appointment for next thursday morning?');
    const offerB = await b.say('can I book an appointment for next thursday morning?');
    assert.equal(offerA.suggestions?.[0], offerB.suggestions?.[0]);
    await a.say('1');
    assert.match((await a.say('Al Green, al@example.com')).text, /You're all set/);
    await b.say('1');
    const r = await b.say('Bo Diddley, bo@example.com');
    assert.match(r.text, /was just taken/);
  });

  it('flags emergencies for staff', async () => {
    const v = visitor('pk_demo_brightside');
    assert.match((await v.say('my face is swollen and the swelling is spreading to my eye')).text, /call 911/);
    const [convo] = await database.db.select().from(conversations).where(eq(conversations.id, v.conversationId!));
    assert.equal(convo.needsAttention, true);
    assert.equal(convo.status, 'ESCALATED');
    const alerts = await database.db.select().from(outboundMessages).where(eq(outboundMessages.kind, 'STAFF_ALERT'));
    assert.ok(alerts.some((m) => m.subject === 'Possible medical emergency in website chat'));
  });

  it('unsubscribes with one click', async () => {
    const v = visitor('pk_demo_brightside');
    await v.say('Interested in whitening, reach me at tom@example.com');
    const [lead] = await database.db.select().from(leads).where(eq(leads.email, 'tom@example.com'));
    const r = await client()('GET', `/u/${lead.unsubscribeToken}`);
    assert.equal(r.status, 200);
    assert.match(r.text, /unsubscribed/);
    const [after] = await database.db.select().from(leads).where(eq(leads.id, lead.id));
    assert.equal(after.optedOut, true);
    assert.equal(after.status, 'DO_NOT_CONTACT');
    const pending = await database.db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.leadId, lead.id), eq(outboundMessages.kind, 'FOLLOWUP'), eq(outboundMessages.status, 'PENDING')));
    assert.equal(pending.length, 0);
  });

  it('isolates clinics and enforces roles', async () => {
    const demo = client();
    assert.equal((await demo('POST', '/api/auth/login', { email: 'demo@leadflow.local', password: 'demo1234' })).status, 200);
    const demoLead = (await demo('GET', '/api/leads')).body.items[0];
    assert.ok(demoLead);

    const other = client();
    await other('POST', '/api/auth/signup', { clinicName: 'Other Clinic', name: 'Oz', email: 'oz@other.test', password: 'password123' });
    assert.equal((await other('GET', `/api/leads/${demoLead.id}`)).status, 404);
    assert.equal((await other('PATCH', `/api/leads/${demoLead.id}`, { status: 'LOST' })).status, 404);
    assert.equal((await other('GET', '/api/leads')).body.total, 0);

    await demo('POST', '/api/team', { name: 'Vee Viewer', email: 'vee@demo.test', password: 'viewer-pass-1', role: 'VIEWER' });
    await demo('POST', '/api/team', { name: 'Stu Staff', email: 'stu@demo.test', password: 'staff-pass-1', role: 'STAFF' });
    const viewer = client();
    await viewer('POST', '/api/auth/login', { email: 'vee@demo.test', password: 'viewer-pass-1' });
    assert.equal((await viewer('GET', `/api/leads/${demoLead.id}`)).status, 200);
    assert.equal((await viewer('PATCH', `/api/leads/${demoLead.id}`, { notes: 'x' })).status, 403);
    const staff = client();
    await staff('POST', '/api/auth/login', { email: 'stu@demo.test', password: 'staff-pass-1' });
    assert.equal((await staff('PATCH', `/api/leads/${demoLead.id}`, { notes: 'Called, will think about it' })).status, 200);
    assert.equal((await staff('PATCH', '/api/settings', { name: 'Hacked' })).status, 403);
    assert.equal((await staff('DELETE', `/api/leads/${demoLead.id}`)).status, 403);
  });

  it('answers from knowledge the clinic adds, and only quotes prices it sets', async () => {
    const owner = client();
    await owner('POST', '/api/auth/signup', { clinicName: 'Fresh Dental', name: 'Fay', email: 'fay@fresh.test', password: 'password123' });
    const { publicKey } = (await owner('GET', '/api/settings')).body;

    const v = visitor(publicKey);
    assert.doesNotMatch((await v.say('how much are dental implants?')).text, /\$/);

    const article = await owner('POST', '/api/knowledge', {
      title: 'Saturday appointments',
      category: 'POLICY',
      summary: 'Yes, we open on the first Saturday of every month from 9 AM to 1 PM for check-ups and cleanings.',
      tags: ['saturday', 'weekend'],
    });
    assert.equal(article.status, 201);
    assert.match((await visitor(publicKey).say('do you have saturday appointments?')).text, /first Saturday of every month/);

    await owner('PATCH', `/api/knowledge/${article.body.id}`, { published: false });
    assert.doesNotMatch((await visitor(publicKey).say('do you have saturday appointments?')).text, /first Saturday/);

    const implants = (await owner('GET', '/api/knowledge')).body.items.find((a: { slug: string }) => a.slug === 'dental-implants');
    await owner('PATCH', `/api/knowledge/${implants.id}`, { priceMin: 2800, priceMax: 4200 });
    assert.match((await visitor(publicKey).say('how much are dental implants?')).text, /\$2,800–\$4,200/);
  });

  it('keeps every clinic on the latest library without overwriting its own wording', async () => {
    const owner = client();
    await owner('POST', '/api/auth/signup', { clinicName: 'Library Dental', name: 'Lee', email: 'lee@library.test', password: 'password123' });
    const items = async () => (await owner('GET', '/api/knowledge')).body.items as { id: string; slug: string; summary: string; source: string; references: unknown[] }[];
    const bySlug = async (slug: string) => (await items()).find((a) => a.slug === slug)!;
    const [org] = await database.db.select().from(organizations).where(eq(organizations.name, 'Library Dental'));
    assert.ok((await bySlug('dental-implants')).references.length > 0, 'library articles cite their sources');

    // An outdated copy, a reworded article, a deleted topic and a topic that's new to the library.
    const stale = await bySlug('fillings');
    await database.db.update(knowledgeArticles).set({ summary: 'Old wording.', libraryVersion: 'old' }).where(eq(knowledgeArticles.id, stale.id));
    const crown = await bySlug('dental-crowns');
    await owner('PATCH', `/api/knowledge/${crown.id}`, { summary: 'Our own crown wording.' });
    const priced = await bySlug('dental-bridges');
    await owner('PATCH', `/api/knowledge/${priced.id}`, { ...priced, priceMin: 1500, priceMax: 3000 });
    const gone = await bySlug('mouthwash');
    await owner('DELETE', `/api/knowledge/${gone.id}`);
    const fresh = await bySlug('fluoride');
    await database.db.delete(knowledgeArticles).where(eq(knowledgeArticles.id, fresh.id));

    await syncLibrary(database.db);
    assert.notEqual((await bySlug('fillings')).summary, 'Old wording.');
    assert.equal((await bySlug('dental-crowns')).summary, 'Our own crown wording.');
    assert.equal((await bySlug('dental-crowns')).source, 'edited');
    assert.equal((await bySlug('dental-bridges')).source, 'library', 'saving prices keeps the library wording live');
    assert.equal(await bySlug('mouthwash'), undefined, 'a deleted topic stays deleted');
    assert.ok(await bySlug('fluoride'), 'a new library topic is added');
    const [{ priceMin }] = await database.db.select().from(knowledgeArticles).where(and(eq(knowledgeArticles.orgId, org.id), eq(knowledgeArticles.slug, 'dental-bridges')));
    assert.equal(priceMin, 1500);

    const restored = await owner('POST', `/api/knowledge/${crown.id}/restore`);
    assert.equal(restored.status, 200);
    assert.equal(restored.body.source, 'library');
    assert.notEqual(restored.body.summary, 'Our own crown wording.');
  });

  it("suggests prices, policy drafts and FAQs from the clinic's own website, for admins", async () => {
    const owner = client();
    await owner('POST', '/api/auth/signup', { clinicName: 'Import Dental', name: 'Ida', email: 'ida@import.test', password: 'password123' });
    const r = await owner('POST', '/api/knowledge/import', { url: 'https://www.smilestudio.example' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.prices.some((p: { title: string; priceMin: number }) => p.title === 'Porcelain veneers' && p.priceMin === 1100));
    assert.ok(r.body.policies.some((p: { slug: string }) => p.slug === 'insurance'));
    assert.ok(r.body.faqs.length >= 3);
    assert.equal(r.body.contact.phone, '+15552223333');
    // Suggestions only: nothing changed until the clinic applies them.
    const veneers = (await owner('GET', '/api/knowledge')).body.items.find((a: { slug: string }) => a.slug === 'porcelain-veneers');
    assert.equal(veneers.priceMin, null);

    assert.equal((await owner('POST', '/api/knowledge/import', { url: 'http://127.0.0.1/admin' })).status, 422);
    assert.equal((await owner('POST', '/api/knowledge/import', { url: 'http://169.254.169.254/' })).status, 422);
    await owner('POST', '/api/team', { name: 'Sam Staff', email: 'sam@import.test', password: 'staff-pass-1', role: 'STAFF' });
    const staff = client();
    await staff('POST', '/api/auth/login', { email: 'sam@import.test', password: 'staff-pass-1' });
    assert.equal((await staff('POST', '/api/knowledge/import', { url: 'https://www.smilestudio.example' })).status, 403);
  });

  it('deletes a lead, and their chats too when they ask to be forgotten', async () => {
    const owner = client();
    await owner('POST', '/api/auth/login', { email: 'demo@leadflow.local', password: 'demo1234' });
    for (const forget of [false, true]) {
      const name = forget ? 'forget-me' : 'keep-my-chat';
      const v = visitor('pk_demo_brightside');
      await v.say(`How long do implants last? My email is ${name}@example.com`);
      const lead = (await owner('GET', `/api/leads?q=${name}`)).body.items[0];
      assert.equal((await owner('DELETE', `/api/leads/${lead.id}${forget ? '?chats=1' : ''}`)).status, 200);
      assert.equal((await owner('GET', `/api/leads/${lead.id}`)).status, 404);
      assert.equal((await owner('GET', `/api/conversations/${v.conversationId}`)).status, forget ? 404 : 200);
    }
    // Another clinic can't delete anything, and loses nothing by trying.
    const stranger = client();
    await stranger('POST', '/api/auth/signup', { clinicName: 'Nosy Dental', name: 'Nora', email: 'nora@nosy.test', password: 'password123' });
    const v = visitor('pk_demo_brightside');
    await v.say('Do you do crowns? My email is safe@example.com');
    const safe = (await owner('GET', '/api/leads?q=safe@example.com')).body.items[0];
    assert.equal((await stranger('DELETE', `/api/leads/${safe.id}?chats=1`)).status, 404);
    assert.equal((await owner('GET', `/api/conversations/${v.conversationId}`)).status, 200);
  });

  it('validates input', async () => {
    const http = client();
    assert.equal((await http('POST', '/api/public/chat/pk_demo_brightside', { visitorId: 'visitor_123456', message: 'x'.repeat(1001) })).status, 400);
    assert.equal((await http('POST', '/api/public/chat/pk_demo_brightside', { visitorId: 'bad id!', message: 'hi' })).status, 400);
    assert.equal((await http('POST', '/api/public/chat/pk_unknown_key_123', { visitorId: 'visitor_123456', message: 'hi' })).status, 404);
    const owner = client();
    await owner('POST', '/api/auth/login', { email: 'demo@leadflow.local', password: 'demo1234' });
    assert.equal((await owner('PATCH', '/api/settings', { hours: { mon: [['17:00', '09:00']] } })).status, 400);
    assert.equal((await owner('PATCH', '/api/settings', { timezone: 'Mars/Olympus' })).status, 400);
  });

  it('stores manual appointments in the clinic time zone', async () => {
    const owner = client();
    await owner('POST', '/api/auth/login', { email: 'demo@leadflow.local', password: 'demo1234' });
    const r = await owner('POST', '/api/appointments', { name: 'Walk In', service: 'Check-up and cleaning', date: '2030-01-15', time: '09:00' });
    assert.equal(r.status, 201);
    assert.equal(r.body.startsAt, '2030-01-15T14:00:00.000Z');
  });

  it('sums up the period, the one before it and what came in after hours', async () => {
    const owner = client();
    await owner('POST', '/api/auth/login', { email: 'demo@leadflow.local', password: 'demo1234' });
    const { body } = await owner('GET', '/api/overview?days=7');
    assert.equal(body.series.length, 7);
    assert.equal((await owner('GET', '/api/overview?days=30')).body.series.length, 30);
    assert.ok(body.kpis.conversations > 0);
    assert.ok(body.kpis.booked <= body.kpis.leads);
    assert.deepEqual(Object.keys(body.previous).sort(), ['appointmentsRequested', 'conversations', 'highIntent', 'leads', 'pipelineValue']);
    assert.ok(body.afterHours.conversations <= body.kpis.conversations);
    assert.ok(Array.isArray(body.today));
  });

  it('shows the pipeline by stage and finds leads, chats and articles', async () => {
    const owner = client();
    await owner('POST', '/api/auth/login', { email: 'demo@leadflow.local', password: 'demo1234' });
    const lead = (await owner('POST', '/api/leads', { name: 'Zelda Findme', phone: '555-777-1212', serviceInterest: 'Dental implants' })).body;
    const board = (await owner('GET', '/api/leads/board')).body.columns as { status: string; total: number; items: { id: string }[] }[];
    assert.deepEqual(board.map((c) => c.status), ['NEW', 'CONTACTED', 'QUALIFIED', 'BOOKED', 'WON', 'LOST']);
    assert.ok(board[0].items.some((l) => l.id === lead.id));

    const chat = visitor('pk_demo_brightside');
    await chat.say('Do you have parking near the pineapple statue?');
    const found = (await owner('GET', '/api/search?q=pineapple')).body;
    assert.equal(found.conversations[0].id, chat.conversationId);
    assert.match(found.conversations[0].text, /pineapple/);
    assert.equal((await owner('GET', '/api/search?q=7771212')).body.leads[0].id, lead.id);
    assert.ok((await owner('GET', '/api/search?q=implant')).body.articles.length > 0);
    // A search is a search, not a pattern.
    assert.equal((await owner('GET', '/api/search?q=%25%25')).body.leads.length, 0);

    // Another clinic finds nothing of it.
    const stranger = client();
    await stranger('POST', '/api/auth/signup', { clinicName: 'Elsewhere Dental', name: 'Eve', email: 'eve@elsewhere.test', password: 'password123' });
    const none = (await stranger('GET', '/api/search?q=Zelda')).body;
    assert.deepEqual([none.leads.length, none.conversations.length], [0, 0]);
    assert.ok((await stranger('GET', '/api/leads/board')).body.columns.every((c: { total: number }) => c.total === 0));
  });
});
