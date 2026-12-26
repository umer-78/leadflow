import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderCalendar, shortName } from '../server/calendar.ts';
import { DEFAULT_HOURS, openTimes, utcToZoned } from '../server/scheduling.ts';

const event = {
  id: 'abc',
  start: new Date('2030-01-15T14:00:00Z'),
  end: new Date('2030-01-15T14:30:00Z'),
  title: 'Maria L.: Cleaning, check-up; X-ray',
  description: 'Line one\nLine two',
  location: '12 High Street, Springfield',
  updatedAt: new Date('2030-01-01T00:00:00Z'),
};

describe('calendar feed', () => {
  it('writes an event other calendars can read', () => {
    const ics = renderCalendar('Brightside Dental', [event]);
    assert.match(ics, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\n/);
    assert.match(ics, /\r\nDTSTART:20300115T140000Z\r\nDTEND:20300115T143000Z\r\n/);
    assert.match(ics, /SUMMARY:Maria L\.: Cleaning\\, check-up\\; X-ray\r\n/);
    assert.match(ics, /DESCRIPTION:Line one\\nLine two\r\n/);
    assert.match(ics, /STATUS:CONFIRMED\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n$/);
  });

  it('marks a visit nobody has confirmed as tentative', () => {
    assert.match(renderCalendar('Clinic', [{ ...event, tentative: true }]), /STATUS:TENTATIVE/);
  });

  it('folds long lines at 75 bytes without splitting a character', () => {
    const ics = renderCalendar('Clinic', [{ ...event, title: 'é'.repeat(120) }]);
    for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
    assert.ok(ics.replace(/\r\n /g, '').includes('é'.repeat(120)));
  });

  it("can't be broken out of by a patient's text", () => {
    const ics = renderCalendar('Clinic', [{ ...event, title: 'x\r\nEND:VEVENT\r\nBEGIN:VEVENT' }]);
    assert.equal(ics.match(/\r\nBEGIN:VEVENT/g)?.length, 1);
  });

  it('shortens names for a shared calendar', () => {
    assert.equal(shortName('Maria del Carmen Lopez'), 'Maria L.');
    assert.equal(shortName('  Sam '), 'Sam');
    assert.equal(shortName(null), 'Patient');
  });
});

describe('open times on a day', () => {
  const base = { now: new Date('2030-01-14T15:00:00Z'), tz: 'America/New_York', hours: DEFAULT_HOURS, slotMinutes: 60, minNoticeHours: 0, busy: [] as { start: Date; end: Date }[] };
  const local = (d: Date) => utcToZoned(d, base.tz).time;

  it('lists every start time inside opening hours', () => {
    assert.deepEqual(openTimes({ ...base, date: '2030-01-15' }).map(local), ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00']);
  });

  it('leaves out booked times, times that have passed and closed days', () => {
    const busy = [{ start: new Date('2030-01-15T15:30:00Z'), end: new Date('2030-01-15T16:30:00Z') }];
    assert.deepEqual(openTimes({ ...base, date: '2030-01-15', busy }).map(local), ['09:00', '12:00', '13:00', '14:00', '15:00', '16:00']);
    assert.deepEqual(openTimes({ ...base, date: '2030-01-14' }).map(local), ['10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00']);
    assert.deepEqual(openTimes({ ...base, date: '2030-01-19' }), []);
    assert.deepEqual(openTimes({ ...base, date: '2030-01-15', hours: { ...DEFAULT_HOURS, closed: ['2030-01-15'] } }), []);
  });

  it('respects the notice the clinic asks for', () => {
    assert.deepEqual(openTimes({ ...base, date: '2030-01-14', minNoticeHours: 4 }).map(local), ['14:00', '15:00', '16:00']);
  });
});
