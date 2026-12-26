import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bars } from '../client/components/ActivityChart.tsx';
import { layOut, opening } from '../client/components/WeekCalendar.tsx';
import { toCsv } from '../client/csv.ts';
import { addDays, clock, hhmm, localMinutes, setClinicTimeZone, toMinutes, weekStart } from '../client/format.ts';
import type { Appointment, WeeklyHours } from '../client/types.ts';

setClinicTimeZone('America/New_York');

const visit = (id: string, start: string, minutes = 30) => ({ id, startsAt: start, endsAt: new Date(new Date(start).getTime() + minutes * 60_000).toISOString() }) as Appointment;

describe('clinic dates', () => {
  it('finds the Monday of a week, across months and clock changes', () => {
    assert.equal(weekStart('2026-12-25'), '2026-12-21');
    assert.equal(weekStart('2026-12-27'), '2026-12-21');
    assert.equal(weekStart('2027-03-01'), '2027-03-01');
    assert.equal(addDays('2027-03-13', 1), '2027-03-14');
    assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  });

  it('reads times in the clinic time zone', () => {
    assert.equal(localMinutes('2026-12-28T14:30:00Z'), 9 * 60 + 30);
    assert.equal(localMinutes('2026-07-01T14:30:00Z'), 10 * 60 + 30);
    assert.equal(clock(0), '12 AM');
    assert.equal(clock(12 * 60 + 30), '12:30 PM');
    assert.equal(hhmm(toMinutes('07:05')), '07:05');
  });
});

describe('week calendar', () => {
  it('puts overlapping visits side by side and gives the others the full width', () => {
    const placed = layOut([visit('a', '2026-12-28T14:00:00Z', 60), visit('b', '2026-12-28T14:30:00Z'), visit('c', '2026-12-28T15:00:00Z'), visit('d', '2026-12-28T18:00:00Z')]);
    const by = Object.fromEntries(placed.map((p) => [p.a.id, [p.lane, p.lanes]]));
    assert.deepEqual(by, { a: [0, 2], b: [1, 2], c: [0, 1], d: [0, 1] });
  });

  it('shows no opening hours on a closed day', () => {
    const hours = { sun: [], mon: [['09:00', '17:00']], tue: [], wed: [], thu: [], fri: [], sat: [], closed: ['2026-12-28'] } as WeeklyHours;
    assert.deepEqual(opening(hours, '2026-12-28'), []);
    assert.deepEqual(opening(hours, '2027-01-04'), [[540, 1020]]);
  });
});

describe('activity chart', () => {
  const days = (n: number) => Array.from({ length: n }, (_, i) => ({ day: addDays('2026-10-01', i), conversations: 1, leads: i % 2 }));
  it('draws a bar a day up to a month', () => assert.equal(bars(days(30)).length, 30));
  it('sums whole weeks over a longer period, counted back from today', () => {
    const weeks = bars(days(90));
    assert.equal(weeks.length, 13);
    assert.equal(weeks.at(-1)!.conversations, 7);
    assert.equal(weeks.reduce((s, w) => s + w.conversations, 0), 90);
  });
});

describe('spreadsheet export', () => {
  it('quotes what needs quoting', () => {
    assert.equal(toCsv(['Name', 'Notes'], [['Lopez, Maria', 'said "call me"\nafter 5'], [null, 3]]), 'Name,Notes\r\n"Lopez, Maria","said ""call me""\nafter 5"\r\n,3\r\n');
  });
  it('never lets a patient’s text run as a formula', () => {
    assert.equal(toCsv(['x'], [['=HYPERLINK("http://bad","hi")'], ['@SUM(1)'], ['-2+3'], ['+15551234567']]), 'x\r\n"\'=HYPERLINK(""http://bad"",""hi"")"\r\n\'@SUM(1)\r\n\'-2+3\r\n+15551234567\r\n');
  });
});
