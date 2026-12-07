import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RECURRENCES, daysBetween, expand, instants } from '../src/cal/occurrences.mjs';
import { addDays } from '../src/cal/zone.mjs';

const event = (over = {}) => ({
  start_day: '2027-01-07', start_time: '07:00', end_day: '2027-01-07', end_time: '08:00', recurrence: 'none', recur_until: null, ...over,
});
const starts = (e, from, to) => expand(e, from, to).map(o => o.start_day);

test('the repetitions are a list in code', () => {
  assert.deepEqual(RECURRENCES, ['none', 'weekly', 'monthly', 'yearly']);
});

test('daysBetween counts whole days, also over a month, a leap day and backwards', () => {
  assert.equal(daysBetween('2027-01-31', '2027-02-01'), 1);
  assert.equal(daysBetween('2028-02-28', '2028-03-01'), 2);
  assert.equal(daysBetween('2027-03-01', '2027-02-01'), -28);
});

test('weekly keeps the weekday, and the occurrence is the stored one with its length', () => {
  const e = event({ recurrence: 'weekly', end_day: '2027-01-08', end_time: '09:00' });
  const found = expand(e, '2027-01-01', '2027-01-31');
  assert.deepEqual(found.map(o => o.start_day), ['2027-01-07', '2027-01-14', '2027-01-21', '2027-01-28']);
  assert.deepEqual(found[1], { start_day: '2027-01-14', start_time: '07:00', end_day: '2027-01-15', end_time: '09:00' });
  for (const o of found) assert.equal(new Date(`${o.start_day}T00:00:00Z`).getUTCDay(), 4, 'always a Thursday');
});

test('monthly on the 31st falls on the last day of a short month and returns to the 31st, with no drift', () => {
  const e = event({ start_day: '2027-01-31', end_day: '2027-01-31', recurrence: 'monthly' });
  assert.deepEqual(starts(e, '2027-01-01', '2027-06-30'), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31', '2027-06-30']);
  assert.deepEqual(starts(e, '2028-02-01', '2028-03-31'), ['2028-02-29', '2028-03-31'], 'a leap year');
});

test('monthly runs over the end of a year', () => {
  const e = event({ start_day: '2027-11-15', end_day: '2027-11-15', recurrence: 'monthly' });
  assert.deepEqual(starts(e, '2027-11-01', '2028-02-28'), ['2027-11-15', '2027-12-15', '2028-01-15', '2028-02-15']);
});

test('yearly on 29 February takes 28 February in a common year and 29 in a leap year', () => {
  const e = event({ start_day: '2028-02-29', end_day: '2028-02-29', recurrence: 'yearly' });
  assert.deepEqual(starts(e, '2028-01-01', '2032-12-31'), ['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29']);
});

test('an event that started long ago is not walked from its first day, and the answer is the same', () => {
  const weekly = event({ start_day: '2000-01-06', end_day: '2000-01-06', recurrence: 'weekly' });
  assert.deepEqual(starts(weekly, '2099-12-01', '2099-12-31'), ['2099-12-03', '2099-12-10', '2099-12-17', '2099-12-24', '2099-12-31']);
  const monthly = event({ start_day: '2000-01-31', end_day: '2000-01-31', recurrence: 'monthly' });
  assert.deepEqual(starts(monthly, '2099-02-01', '2099-03-31'), ['2099-02-28', '2099-03-31']);
  const yearly = event({ start_day: '2000-03-05', end_day: '2000-03-05', recurrence: 'yearly' });
  assert.deepEqual(starts(yearly, '2099-01-01', '2099-12-31'), ['2099-03-05']);
});

test('recur_until is the last day an occurrence may start on: inclusive, and one day earlier it is out', () => {
  const e = event({ recurrence: 'weekly', recur_until: '2027-01-21' });
  assert.deepEqual(starts(e, '2027-01-01', '2027-03-01'), ['2027-01-07', '2027-01-14', '2027-01-21']);
  assert.deepEqual(starts({ ...e, recur_until: '2027-01-20' }, '2027-01-01', '2027-03-01'), ['2027-01-07', '2027-01-14']);
});

test('window edges: both ends are inclusive, and an occurrence that ends on the first day still shows', () => {
  const e = event({ recurrence: 'weekly', end_day: '2027-01-09' });
  assert.deepEqual(starts(e, '2027-01-14', '2027-01-14'), ['2027-01-14'], 'one day window on a start');
  assert.deepEqual(starts(e, '2027-01-16', '2027-01-16'), ['2027-01-14'], 'the last day of an occurrence');
  assert.deepEqual(starts(e, '2027-01-17', '2027-01-17'), [], 'the day after an occurrence ended');
  assert.deepEqual(starts(e, '2027-01-09', '2027-01-09'), ['2027-01-07'], 'starts before the window, ends on its first day');
  assert.deepEqual(starts(e, '2027-01-10', '2027-01-13'), []);
  assert.deepEqual(starts(e, '2027-01-01', '2027-01-07'), ['2027-01-07'], 'starts on the last day of the window');
  assert.deepEqual(starts(e, '2027-01-01', '2027-01-06'), [], 'starts after the window');
});

test('a multi-day event that starts before the window and one that ends after it both show', () => {
  const e = event({ start_day: '2027-03-30', end_day: '2027-04-03', start_time: null, end_time: null });
  assert.deepEqual(expand(e, '2027-04-01', '2027-04-02').map(o => [o.start_day, o.end_day]), [['2027-03-30', '2027-04-03']]);
  assert.deepEqual(expand(e, '2027-03-25', '2027-03-30').map(o => o.start_day), ['2027-03-30']);
});

test('a single event shows once or not at all', () => {
  assert.equal(expand(event(), '2027-01-01', '2027-12-31').length, 1);
  assert.deepEqual(expand(event(), '2027-01-08', '2027-12-31'), [], 'outside the window');
  assert.deepEqual(expand(event(), '2026-01-01', '2027-01-06'), [], 'starts after `to`');
});

test('a weekly event has as many occurrences as plain day arithmetic counts (property)', () => {
  // A fixed sequence stands in for random data, so a failure repeats.
  let seed = 7;
  const next = max => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % max; };
  for (let i = 0; i < 200; i += 1) {
    const start = addDays('2027-01-01', next(900));
    const span = next(7);
    const from = addDays('2027-01-01', next(1200));
    const to = addDays(from, next(63));
    const e = event({ start_day: start, end_day: addDays(start, span), recurrence: 'weekly' });
    // Count the occurrences that touch the window, by plain day arithmetic.
    let expected = 0;
    for (let n = 0; ; n += 1) {
      const s = addDays(start, 7 * n);
      if (s > to) break;
      if (addDays(s, span) >= from) expected += 1;
    }
    assert.equal(expand(e, from, to).length, expected, `${start} +${span} in ${from}..${to}`);
  }
});

test('a weekly 07:00 keeps 07:00 on the wall clock over the clock change of 2027-03-28, in UTC 06:00 before and 05:00 after', () => {
  const e = event({ start_day: '2027-03-18', end_day: '2027-03-18', recurrence: 'weekly' });
  const hours = expand(e, '2027-03-18', '2027-04-08').map(o => [o.start_day, instants(o, 'Europe/Zurich').start.toISOString().slice(11, 16)]);
  assert.deepEqual(hours, [['2027-03-18', '06:00'], ['2027-03-25', '06:00'], ['2027-04-01', '05:00'], ['2027-04-08', '05:00']]);
});

test('the same holds in autumn, when the clock goes back on 2027-10-31', () => {
  const e = event({ start_day: '2027-10-21', end_day: '2027-10-21', recurrence: 'weekly' });
  const hours = expand(e, '2027-10-21', '2027-11-04').map(o => instants(o, 'Europe/Zurich').start.toISOString().slice(11, 16));
  assert.deepEqual(hours, ['05:00', '05:00', '06:00']);
});

test('an 18:00 event on the day of the change is 17:00 UTC (CEST has begun), and the end is converted on its own day', () => {
  const o = { start_day: '2027-03-28', start_time: '18:00', end_day: '2027-03-29', end_time: '01:30' };
  const { start, end } = instants(o, 'Europe/Zurich');
  assert.equal(start.toISOString(), '2027-03-28T16:00:00.000Z');
  assert.equal(end.toISOString(), '2027-03-28T23:30:00.000Z');
});

test('an all-day event has no time and an exclusive end, also across the change', () => {
  const o = { start_day: '2027-03-27', start_time: null, end_day: '2027-03-28', end_time: null };
  assert.deepEqual(instants(o, 'Europe/Zurich'), { allDay: true, startDay: '2027-03-27', endDayExclusive: '2027-03-29' });
});

test('a timed event that starts in the spring gap never ends before it starts', () => {
  const e = event({ start_day: '2027-03-28', start_time: '02:30', end_day: '2027-03-28', end_time: '03:00' });
  const [o] = expand(e, '2027-03-28', '2027-03-28');
  const { start, end } = instants(o, 'Europe/Zurich');
  assert.ok(end >= start, `${start.toISOString()} to ${end.toISOString()}`);
});
