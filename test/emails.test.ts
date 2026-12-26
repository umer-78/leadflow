/** What the emails say, and how they are handed to the provider. No database and no network. */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { KnowledgeArticle, Lead, Organization } from '../server/db/schema.ts';
import { renderConfirmation, renderDigest, renderFollowup, renderMoved, renderNoShow, renderReactivation, renderReminder, renderReviewRequest, renderStaffAlert, renderWaitlistOffer } from '../server/emails.ts';
import { createMailer, textToHtml } from '../server/mailer.ts';
import { demoArticles } from '../server/knowledge/demo.ts';

const org = { name: 'Harbor Dental', phone: '5550102000', address: '12 Harbor Way' } as Organization;
const lead = { name: 'Nina Patel', email: 'nina@example.com', phone: '5550199999', serviceInterest: 'Dental implants', score: 80, tier: 'HIGH' } as Lead;
const article = demoArticles().find((a) => a.service === 'Dental implants') as unknown as KnowledgeArticle;
const base = { org, lead, bookingUrl: 'https://app.test/book', unsubscribeUrl: 'https://app.test/u/1' };

describe('patient emails', () => {
  it('writes the four follow-ups about the treatment they asked for, each with a way out', () => {
    const steps = [0, 1, 3, 7].map((step) => renderFollowup(step, { ...base, article }));
    assert.equal(new Set(steps.map((m) => m.subject)).size, 4);
    for (const m of steps) {
      assert.match(m.text, /^Hi Nina,/);
      assert.match(m.text, /dental implants/i);
      assert.match(m.text, /https:\/\/app\.test\/book/);
      assert.match(m.text, /Unsubscribe: https:\/\/app\.test\/u\/1/);
      assert.doesNotMatch(m.text, /undefined|null|\[/);
    }
    assert.match(steps[1].text, /How long does it take\? .+/);
    assert.match(steps[3].text, /last check-in/);
  });

  it('still reads well when all we have is an email address', () => {
    const bare = { org: { name: 'Harbor Dental' } as Organization, lead: { email: 'x@example.com' } as Lead };
    for (const step of [0, 1, 3, 7]) {
      const m = renderFollowup(step, bare);
      assert.match(m.text, /^Hi there,/);
      assert.match(m.text, /simply reply to this email/);
      assert.doesNotMatch(`${m.subject} ${m.text}`, /undefined|null/);
    }
    assert.equal(renderReactivation(bare).subject, 'Still looking for a dentist?');
  });

  it('gives the time, the place and the link in every message about a visit', () => {
    const visit = { ...base, service: 'Dental implants', label: 'Tue, Oct 20 at 10:30 AM', manageUrl: 'https://app.test/a/1' };
    const all = [
      renderConfirmation(org, lead, 'Consultation', visit.label, base.unsubscribeUrl),
      renderMoved({ ...visit, previous: 'Mon, Oct 19 at 9:00 AM' }),
      renderReminder({ ...visit, when: 'tomorrow', confirmed: false }),
      renderNoShow(visit),
      renderWaitlistOffer(visit),
    ];
    for (const m of all) assert.match(`${m.subject} ${m.text}`, /Oct 20 at 10:30 AM/);
    assert.match(all[0].text, /a consultation on/);
    assert.match(all[1].text, /It was booked for Mon, Oct 19 at 9:00 AM/);
    assert.match(all[2].text, /Please confirm you can make it/);
    assert.match(renderReminder({ ...visit, when: 'soon', confirmed: true }).text, /Need to reschedule or cancel\?/);
    assert.match(renderMoved({ ...visit, manageUrl: undefined, previous: 'Monday' }).text, /call us on \(555\) 010-2000 or reply/);
    assert.match(renderReviewRequest({ ...base, reviewUrl: 'https://g.page/r/x/review' }).text, /https:\/\/g\.page\/r\/x\/review/);
  });
});

describe('team emails', () => {
  it('puts what matters in the subject of each alert', () => {
    const transcript = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'visitor', body: `line ${i}` }));
    const alert = (kind: Parameters<typeof renderStaffAlert>[0]['kind'], more = {}) => renderStaffAlert({ org, kind, lead, transcript, link: 'https://app.test/#/leads/1', ...more });
    assert.equal(alert('NEW_LEAD').subject, 'New high intent lead: Nina Patel (Dental implants)');
    assert.match(alert('ER', { reason: 'trouble breathing' }).text, /call 911 .*trouble breathing/);
    assert.match(alert('URGENT', { reason: 'knocked-out tooth' }).subject, /^Urgent: knocked-out tooth/);
    assert.match(alert('CANCELLED', { detail: 'Tue 10:30' }).subject, /Nina Patel.*Tue 10:30/);
    assert.match(alert('HANDOFF', { lead: null }).subject, /A website visitor/);
    // The last eight lines of the chat, not all of it.
    assert.doesNotMatch(alert('NEW_LEAD').text, /line 3\b/);
    assert.match(alert('NEW_LEAD').text, /Visitor: line 4[\s\S]*Assistant: line 11/);
  });

  it('counts one thing as one thing in the morning digest', () => {
    const quiet = renderDigest({ org, dayLabel: 'Thursday, October 29', leads: { total: 1, high: 0, top: [] }, conversations: { total: 0, handled: 0, unanswered: 0 }, bookings: 1, attention: [], today: [], emails: { sent: 0, failed: 0 } });
    assert.equal(quiet.subject.includes('1 new lead, 1 booking'), true);
    assert.match(quiet.text, /No appointments booked for today yet/);
    const busy = renderDigest({
      org,
      dayLabel: 'Friday, October 30',
      leads: { total: 3, high: 1, top: [{ name: 'Nina', service: 'Veneers', tier: 'HIGH' }] },
      conversations: { total: 9, handled: 8, unanswered: 1 },
      bookings: 2,
      attention: [{ name: 'Sam', reason: 'asked for a call' }],
      today: [{ time: '9:00 AM', name: 'Ann', service: 'Cleaning', status: 'REQUESTED' }],
      emails: { sent: 4, failed: 1 },
      link: 'https://app.test',
    });
    for (const part of [/3 \(1 high intent\)/, /Nina — Veneers \(high\)/, /8 handled/, /Sam — asked for a call/, /not confirmed yet/, /4, 1 failed/]) assert.match(busy.text, part);
  });
});

describe('sending', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const message = { to: 'nina@example.com', subject: 'Hello', text: 'Hi' };

  it('sends nothing without a provider key', async () => {
    globalThis.fetch = () => assert.fail('nothing should be requested');
    const mailer = createMailer({ from: 'a@b.test' });
    assert.equal(mailer.live, false);
    assert.deepEqual(await mailer.send(message), {});
  });

  it('hands the message to Resend and passes a refusal on in words', async () => {
    const seen: { url: string; body: Record<string, unknown> }[] = [];
    globalThis.fetch = async (url, init) => {
      seen.push({ url: String(url), body: JSON.parse(String(init!.body)) });
      return seen.length === 1 ? Response.json({ id: 'msg_1' }) : seen.length === 2 ? Response.json({ message: 'Domain not verified' }, { status: 403 }) : new Response('oops', { status: 502, statusText: 'Bad Gateway' });
    };
    const mailer = createMailer({ resendApiKey: 're_test', from: 'Harbor <hi@harbor.test>' });
    assert.deepEqual(await mailer.send(message), { id: 'msg_1' });
    assert.equal(seen[0].url, 'https://api.resend.com/emails');
    assert.deepEqual(seen[0].body, { from: 'Harbor <hi@harbor.test>', to: ['nina@example.com'], subject: 'Hello', text: 'Hi' });
    await assert.rejects(mailer.send(message), /403.*Domain not verified/);
    await assert.rejects(mailer.send(message), /502.*Bad Gateway/);
  });

  it('turns text into HTML without letting anything through', () => {
    const html = textToHtml('Hi <b>Nina</b> & co\nline two\n\nBook: https://app.test/a?x=1&y=2 now');
    assert.match(html, /Hi &lt;b&gt;Nina&lt;\/b&gt; &amp; co<br>line two/);
    assert.match(html, /<a href="https:\/\/app\.test\/a\?x=1&amp;y=2">/);
    assert.equal(html.match(/<p /g)!.length, 2);
  });
});
