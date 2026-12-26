/** Clinic settings, the team, my account and billing, through the real API. */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import Stripe from 'stripe';
import { organizations } from '../server/db/schema.ts';
import { needsDatabase, startApp, type Call, type TestApp } from './app.ts';

const WEBHOOK_SECRET = 'whsec_test_only';

describe('settings, team and billing', needsDatabase, () => {
  let app: TestApp;
  let owner: Call;

  const signIn = async (email: string, password: string) => {
    const c = app.client();
    assert.equal((await c('POST', '/api/auth/login', { email, password })).status, 200);
    return c;
  };

  before(async () => {
    app = await startApp({ stripe: { secretKey: 'sk_test_only', webhookSecret: WEBHOOK_SECRET } });
    owner = app.client();
    await owner('POST', '/api/auth/signup', { clinicName: 'Harbor Dental', name: 'Olive Owner', email: 'olive@harbor.test', password: 'correct horse 1' });
  });
  after(() => app?.close());

  it('saves clinic details, hours and closed days, and keeps what was not sent', async () => {
    const saved = await owner('PATCH', '/api/settings', {
      phone: '(555) 010-2000',
      address: '12 Harbor Way',
      email: 'Hello@Harbor.test',
      timezone: 'America/Chicago',
      slotMinutes: 45,
      minNoticeHours: 0,
      followupsEnabled: false,
      hours: { mon: [['09:00', '12:00'], ['13:00', '17:00']], closed: ['2026-12-25', '2026-12-25', '2026-07-04'] },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.phone, '5550102000');
    assert.equal(saved.body.email, 'hello@harbor.test');
    assert.equal(saved.body.minNoticeHours, 0);
    assert.equal(saved.body.name, 'Harbor Dental');
    assert.deepEqual(saved.body.hours.mon, [['09:00', '12:00'], ['13:00', '17:00']]);
    assert.deepEqual(saved.body.hours.tue, []);
    assert.deepEqual(saved.body.hours.closed, ['2026-07-04', '2026-12-25']);
    const read = (await owner('GET', '/api/settings')).body;
    assert.equal(read.timezone, 'America/Chicago');
    assert.equal(read.followupsEnabled, false);
    // Clearing a field empties it.
    assert.equal((await owner('PATCH', '/api/settings', { email: '' })).body.email, null);
  });

  it('refuses settings that make no sense, and says why', async () => {
    const bad: [unknown, RegExp][] = [
      [{ timezone: 'Mars/Olympus' }, /time zone/],
      [{ hours: 'always' }, /object keyed by day/],
      [{ hours: { mon: [['17:00', '09:00']] } }, /opening before closing/],
      [{ hours: { mon: [['9am', '5pm']] } }, /HH:MM/],
      [{ hours: { mon: Array(4).fill(['09:00', '10:00']) } }, /up to 3/],
      [{ hours: { closed: ['25 December'] } }, /YYYY-MM-DD/],
      [{ slotMinutes: 5 }, /slotMinutes/],
      [{ email: 'not an address' }, /email/i],
    ];
    for (const [body, why] of bad) {
      const r = await owner('PATCH', '/api/settings', body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.match(r.body.error, why);
    }
  });

  it('gives each role what it may do and nothing more', async () => {
    const add = (role: string, email: string) => owner('POST', '/api/team', { name: `The ${role}`, email, role, password: 'password-123' });
    assert.equal((await add('ADMIN', 'ada@harbor.test')).status, 201);
    assert.equal((await add('STAFF', 'stan@harbor.test')).status, 201);
    assert.equal((await add('STAFF', 'STAN@harbor.test')).status, 409);
    const admin = await signIn('ada@harbor.test', 'password-123');
    const staff = await signIn('stan@harbor.test', 'password-123');
    const people = (await owner('GET', '/api/team')).body.items as { id: string; role: string; email: string }[];
    const id = (role: string) => people.find((p) => p.role === role)!.id;

    assert.equal((await staff('PATCH', '/api/settings', { name: 'Mine now' })).status, 403);
    assert.equal((await staff('POST', '/api/team', { name: 'X', email: 'x@harbor.test', password: 'password-123' })).status, 403);
    assert.equal((await staff('GET', '/api/settings')).body.calendarToken, undefined, 'only admins see the calendar address');
    assert.equal((await admin('POST', '/api/team', { name: 'X', email: 'x@harbor.test', role: 'OWNER', password: 'password-123' })).status, 403);
    assert.equal((await admin('PATCH', `/api/team/${id('OWNER')}`, { role: 'VIEWER' })).status, 403);
    assert.equal((await admin('DELETE', `/api/team/${id('OWNER')}`)).status, 403);
    assert.equal((await admin('POST', '/api/settings/rotate-key')).status, 403);

    // The last owner can't step down or remove themselves.
    assert.match((await owner('PATCH', `/api/team/${id('OWNER')}`, { role: 'STAFF' })).body.error, /at least one owner/);
    assert.match((await owner('DELETE', `/api/team/${id('OWNER')}`)).body.error, /remove yourself/);
    assert.equal((await owner('PATCH', `/api/team/${id('STAFF')}`, {})).status, 400);
    assert.equal((await owner('PATCH', `/api/team/${id('STAFF')}`, { role: 'VIEWER' })).body.role, 'VIEWER');
    assert.equal((await owner('DELETE', `/api/team/${id('STAFF')}`)).status, 200);
    assert.equal((await staff('GET', '/api/leads')).status, 401, 'someone removed is signed out');
    assert.equal((await owner('DELETE', `/api/team/${id('STAFF')}`)).status, 404);
  });

  it('changes a name and a password, and asks for the old one', async () => {
    assert.equal((await owner('PATCH', '/api/me', { name: 'Olive O. Owner' })).body.name, 'Olive O. Owner');
    assert.equal((await owner('PATCH', '/api/me', { newPassword: 'a new password 1', currentPassword: 'guess' })).status, 400);
    assert.equal((await owner('PATCH', '/api/me', { newPassword: 'a new password 1', currentPassword: 'correct horse 1' })).status, 200);
    await signIn('olive@harbor.test', 'a new password 1');
  });

  it('gives the chat a new key, and the old one stops working', async () => {
    const before = (await owner('GET', '/api/settings')).body.publicKey;
    const after = (await owner('POST', '/api/settings/rotate-key')).body.publicKey;
    assert.notEqual(after, before);
    const visitor = app.client();
    assert.equal((await visitor('GET', `/api/public/widget/${before}`)).status, 404);
    assert.equal((await visitor('GET', `/api/public/widget/${after}`)).status, 200);
  });

  it('activates a plan only for a payment Stripe signed', async () => {
    const [org] = await app.database.db.select().from(organizations).where(eq(organizations.name, 'Harbor Dental'));
    const stripe = new Stripe('sk_test_only');
    const event = (type: string, planId: string) =>
      JSON.stringify({ id: 'evt_1', object: 'event', type, data: { object: { object: 'checkout.session', metadata: { orgId: org.id, planId } } } });
    const post = (payload: string, secret: string) =>
      app.client()('POST', '/api/billing/webhook', payload, { 'stripe-signature': stripe.webhooks.generateTestHeaderString({ payload, secret }) });
    const plan = async () => (await owner('GET', '/api/billing/config')).body;

    const start = await plan();
    assert.equal(start.enabled, true);
    assert.equal((await post(event('checkout.session.completed', 'pro'), 'whsec_someone_else')).status, 400);
    assert.equal((await app.client()('POST', '/api/billing/webhook', event('checkout.session.completed', 'pro'))).status, 400);
    assert.equal((await post(event('checkout.session.expired', 'pro'), WEBHOOK_SECRET)).status, 200);
    assert.equal((await post(event('checkout.session.completed', 'platinum'), WEBHOOK_SECRET)).status, 200);
    assert.deepEqual((await plan()).current, start.current, 'none of those changed the plan');

    assert.equal((await post(event('checkout.session.completed', 'growth'), WEBHOOK_SECRET)).status, 200);
    assert.deepEqual((await plan()).current, { plan: 'growth', status: 'active' });
    assert.equal((await owner('POST', '/api/billing/checkout', { planId: 'platinum' })).status, 400);
  });
});
