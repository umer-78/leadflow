import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { END, ENQUIRIES, OPENS, START, STOPS, carAway, clockLabel, daylight, filed, flight, moment, staffLights } from '../client/site/night.ts';
import { DEMO_CLINIC, demoArticles } from '../server/knowledge/demo.ts';
import { Receptionist, newChatState } from '../server/receptionist/engine.ts';

describe('the night on the home page', () => {
  it('reads the clock past midnight', () => {
    assert.equal(clockLabel(START), '4:30 PM');
    assert.equal(clockLabel(24 * 60), '12:00 AM');
    assert.equal(clockLabel(26 * 60 + 10), '2:10 AM');
    assert.equal(clockLabel(OPENS), '8:00 AM');
  });

  it('shows a message on its way, then what was done about it', () => {
    const e = ENQUIRIES[2];
    assert.equal(moment(e.at - 10).answered, false);
    assert.equal(moment(e.at - 10).enquiry, e);
    assert.equal(moment(e.at + 5).line, e.result);
    assert.equal(moment(e.at - 1).done, 2);
    assert.equal(moment(END).done, ENQUIRIES.length);
    assert.match(moment(END).line, new RegExp(`${ENQUIRIES.length} enquiries`));
  });

  it('is dark at midnight, with only the front desk lit', () => {
    const midnight = 24 * 60;
    assert.equal(daylight(midnight), 0);
    assert.equal(staffLights(midnight), 0);
    assert.equal(carAway(midnight), 1);
    assert.equal(daylight(END), 1);
    assert.equal(staffLights(END), 1);
    assert.equal(carAway(END), 0);
  });

  it('gives each message time to arrive before the next one', () => {
    ENQUIRIES.forEach((e, i) => {
      assert.equal(flight(e, e.at), 1);
      assert.equal(filed(e, e.at), 0);
      if (i) assert.ok(e.at - 28 > ENQUIRIES[i - 1].at + 14);
    });
    assert.deepEqual([...STOPS].sort((a, b) => a.t - b.t), STOPS);
  });

  // The page says what the assistant does with each message, so ask it.
  it('claims only what the assistant really does', async () => {
    const articles = demoArticles().map((a, i) => ({ ...a, id: `a${i}`, service: a.service ?? null, priceUnit: a.priceUnit ?? null, caseValue: a.caseValue ?? null, published: a.published ?? true }));
    const receptionist = new Receptionist({ ...DEMO_CLINIC, greeting: null }, articles as ConstructorParameters<typeof Receptionist>[1]);
    const slots = [1, 2, 3].map((n) => ({ startsAt: new Date(Date.UTC(2030, 0, 15, 17 + n)).toISOString(), label: `Tue, Jan 15 at ${n} PM` }));
    const port = { findSlots: async () => slots, reserve: async () => ({ ok: true as const, appointmentId: 'x' }) };
    for (const e of ENQUIRIES) {
      const { reply, meta, events } = await receptionist.respond(e.text, newChatState(), port, new Date('2030-01-14T03:00:00Z'));
      if (e.kind === 'visit') assert.equal(reply.ui?.slots?.length, 3, e.text);
      else if (e.kind === 'urgent') {
        if (/911/.test(e.result)) {
          assert.match(reply.text, /call 911/, e.text);
          assert.equal(events.escalate?.level, 'ER', e.text);
        } else {
          assert.equal(meta.safety, 'URGENT', e.text);
          assert.ok(reply.ui?.form?.fields.includes('phone'), e.text);
        }
      } else assert.ok(!meta.unanswered && meta.sources.length > 0, e.text);
      if (/price range/.test(e.result)) assert.match(reply.text, /\$[\d,]+.*\$[\d,]+/, e.text);
    }
  });
});
