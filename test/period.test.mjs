import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_PERIOD_DAYS, PERIOD_ERROR_KEYS, dayNumber, daysInStay, isDay, normalizePeriod, periodDays } from '../public/lib/period.js';

test('isDay accepts real days from 2000 and nothing else', () => {
  for (const day of ['2000-01-01', '2026-04-05', '2028-02-29', '2400-02-29', '9999-12-31']) assert.equal(isDay(day), true, day);
  for (const day of ['2027-02-29', '2100-02-29', '2026-04-31', '2026-13-01', '2026-00-10', '2026-01-00', '1999-12-31', '2026-4-5', '2026-04-05 ', '', null, undefined, 20260405, {}]) assert.equal(isDay(day), false, String(day));
});

test('dayNumber counts days since 1970-01-01, across leap years too', () => {
  assert.equal(dayNumber('1970-01-01'), 0);
  assert.equal(dayNumber('2000-01-01'), 10957);
  assert.equal(dayNumber('2026-12-07'), 20794);
  assert.equal(dayNumber('2028-03-01') - dayNumber('2028-02-28'), 2, '2028 has a 29 February');
  assert.equal(dayNumber('2027-03-01') - dayNumber('2027-02-28'), 1, '2027 has none');
  assert.equal(dayNumber('2100-03-01') - dayNumber('2100-02-28'), 1, '2100 is no leap year');
  assert.equal(dayNumber('2401-01-01') - dayNumber('2400-01-01'), 366);
});

test('dayNumber agrees with Date over a few thousand days', () => {
  const start = Date.UTC(2000, 0, 1);
  for (let n = 0; n < 9000; n += 7) {
    const day = new Date(start + n * 86400000).toISOString().slice(0, 10);
    assert.equal(dayNumber(day), start / 86400000 + n, day);
  }
});

test('normalizePeriod: none, a clean copy, and each refusal', () => {
  for (const none of [null, undefined, {}, { from: '', to: '' }, { from: null, to: undefined }, '']) assert.deepEqual(normalizePeriod(none), { ok: true, period: null });
  assert.deepEqual(normalizePeriod({ from: '2026-04-05', to: '2027-04-04', extra: 1 }), { ok: true, period: { from: '2026-04-05', to: '2027-04-04' } });
  assert.deepEqual(normalizePeriod({ from: '2026-04-05', to: '2026-04-05' }), { ok: true, period: { from: '2026-04-05', to: '2026-04-05' } });
  assert.equal(normalizePeriod({ from: '2026-04-05' }).key, 'error.period.incomplete');
  assert.equal(normalizePeriod({ from: '', to: '2026-04-05' }).key, 'error.period.incomplete');
  assert.equal(normalizePeriod({ from: '2026-02-30', to: '2026-04-05' }).key, 'error.period.day');
  assert.equal(normalizePeriod({ from: '2026-04-05', to: 'x' }).key, 'error.period.day');
  assert.equal(normalizePeriod('2026-04-05').key, 'error.period.day');
  assert.equal(normalizePeriod([]).key, 'error.period.day');
  assert.equal(normalizePeriod({ from: '2026-04-06', to: '2026-04-05' }).key, 'error.period.order');
  assert.equal(normalizePeriod({ from: '2020-01-01', to: '2030-01-08' }).key, 'error.period.long', 'one day more than 3660');
  const edge = { from: '2020-01-01', to: '2030-01-07' };
  assert.equal(periodDays(edge), MAX_PERIOD_DAYS);
  assert.equal(normalizePeriod(edge).ok, true);
  const seen = new Set([{ from: '2026-04-05' }, { from: 'x', to: 'y' }, { from: '2026-04-06', to: '2026-04-05' }, { from: '2020-01-01', to: '2030-01-08' }].map(p => normalizePeriod(p).key));
  assert.deepEqual([...seen].sort(), [...PERIOD_ERROR_KEYS].sort());
});

test('periodDays: one day, a leap year, a normal year', () => {
  assert.equal(periodDays({ from: '2026-04-05', to: '2026-04-05' }), 1);
  assert.equal(periodDays({ from: '2028-01-01', to: '2028-12-31' }), 366);
  assert.equal(periodDays({ from: '2026-04-05', to: '2027-04-04' }), 365);
  assert.equal(periodDays({ from: '2026-11-13', to: '2027-12-31' }), 414);
});

test('daysInStay: before, inside, after, overlapping at either end, one day, open ends', () => {
  const period = { from: '2026-04-05', to: '2027-04-04' };
  const stay = (moved_in, moved_out) => ({ moved_in, moved_out });
  assert.equal(daysInStay(period, stay(null, null)), 365);
  assert.equal(daysInStay(period, stay('2026-10-01', null)), 186);
  assert.equal(daysInStay(period, stay('2027-04-05', null)), 0, 'moved in after the period');
  assert.equal(daysInStay(period, stay(null, '2026-04-04')), 0, 'moved out before the period');
  assert.equal(daysInStay(period, stay('2026-01-01', '2028-01-01')), 365, 'the stay holds the whole period');
  assert.equal(daysInStay(period, stay('2026-06-01', '2026-06-30')), 30, 'inside');
  assert.equal(daysInStay(period, stay('2026-01-01', '2026-04-05')), 1, 'overlaps the first day only');
  assert.equal(daysInStay(period, stay('2027-04-04', null)), 1, 'overlaps the last day only');
  assert.equal(daysInStay(period, stay('2026-07-07', '2026-07-07')), 1, 'a stay of one day');
  assert.equal(daysInStay(period, stay(null, '2026-04-05')), 1);
  assert.equal(daysInStay(period, stay('2026-09-01', '2026-08-01')), 0, 'a reversed stay holds nothing');
});
