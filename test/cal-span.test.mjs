// The rule for which days an occurrence is shown on, and what each day says
// about it (src/cal/span.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOvernight, lastDay, NEXT_DAY_FROM, partOn } from '../src/cal/span.mjs';

const timed = (start_day, start_time, end_day, end_time) => ({ start_day, start_time, end_day, end_time });
const allDay = (start_day, end_day) => ({ start_day, start_time: null, end_day, end_time: null });

test('an event that ends on the next day before 06:00 is one evening on its start day', () => {
  const evening = timed('2026-12-08', '16:00', '2026-12-09', '02:00');
  assert.equal(NEXT_DAY_FROM, '06:00');
  assert.equal(isOvernight(evening), true);
  assert.equal(lastDay(evening), '2026-12-08');
  assert.deepEqual(partOn(evening, '2026-12-08'), { kind: 'overnight', edge: 'single', index: 1, total: 1 });
});

test('the limit is 06:00: 05:59 is still the same evening, 06:00 is a morning of its own', () => {
  assert.equal(isOvernight(timed('2026-12-08', '22:00', '2026-12-09', '05:59')), true);
  assert.equal(isOvernight(timed('2026-12-08', '22:00', '2026-12-09', '06:00')), false);
  assert.equal(isOvernight(timed('2026-12-08', '22:00', '2026-12-09', '11:00')), false);
});

test('an event that ends two days later, a one-day event and an all-day event are not overnight', () => {
  assert.equal(isOvernight(timed('2026-12-08', '22:00', '2026-12-10', '01:00')), false);
  assert.equal(isOvernight(timed('2026-12-08', '16:00', '2026-12-08', '18:00')), false);
  assert.equal(isOvernight(allDay('2026-12-08', '2026-12-09')), false);
  assert.equal(lastDay(allDay('2026-12-08', '2026-12-09')), '2026-12-09');
});

test('an event that lasts a day or more is not an evening, even when it ends before 06:00 the next day', () => {
  // 28.5 hours: the person is busy on the 21st too.
  const long = timed('2026-12-20', '00:30', '2026-12-21', '05:00');
  assert.equal(isOvernight(long), false);
  assert.equal(lastDay(long), '2026-12-21');
  assert.equal(partOn(long, '2026-12-21').kind, 'until');
  assert.equal(isOvernight(timed('2026-12-20', '06:00', '2026-12-21', '05:59')), false, 'almost 24 hours');
  assert.equal(isOvernight(timed('2026-12-20', '02:00', '2026-12-21', '02:00')), false, 'exactly 24 hours');
  assert.equal(isOvernight(timed('2026-12-20', '11:59', '2026-12-21', '05:00')), false, 'an evening starts at noon');
});

test('an evening that ends at exactly 00:00 or starts at noon is still one evening', () => {
  assert.equal(isOvernight(timed('2026-12-20', '20:00', '2026-12-21', '00:00')), true);
  assert.equal(isOvernight(timed('2026-12-20', '12:00', '2026-12-21', '05:59')), true);
});

test('the days of an event that really spans days say where it starts, goes on and ends', () => {
  const trip = timed('2026-12-08', '16:00', '2026-12-10', '11:00');
  assert.deepEqual(partOn(trip, '2026-12-08'), { kind: 'from', edge: 'start', index: 1, total: 3 });
  assert.deepEqual(partOn(trip, '2026-12-09'), { kind: 'through', edge: 'middle', index: 2, total: 3 });
  assert.deepEqual(partOn(trip, '2026-12-10'), { kind: 'until', edge: 'end', index: 3, total: 3 });
});

test('an all-day event keeps its kind on every day, and a one-day timed one is a range', () => {
  const days = allDay('2026-12-08', '2026-12-10');
  assert.deepEqual(['2026-12-08', '2026-12-09', '2026-12-10'].map(d => partOn(days, d).edge), ['start', 'middle', 'end']);
  assert.ok(['2026-12-08', '2026-12-09', '2026-12-10'].every(d => partOn(days, d).kind === 'all_day'));
  assert.deepEqual(partOn(allDay('2026-12-08', '2026-12-08'), '2026-12-08'), { kind: 'all_day', edge: 'single', index: 1, total: 1 });
  assert.equal(partOn(timed('2026-12-08', '16:00', '2026-12-08', '18:00'), '2026-12-08').kind, 'range');
});
