// Rent paid ahead (a booking carries the month it is for), the weekend rule of
// repeating entries, and a fixed split with a period.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clientId, ctxOf, thrown, withLedger } from './fixtures/ledger.mjs';
import { bookingPeriod, checkPeriodOf, checkSchedule, dueBookings, shiftWeekend } from '../public/lib/repeat.js';
import { computeShares, spreadShares } from '../public/lib/split.js';

const at = day => new Date(`${day}T12:00:00Z`);
const system = day => ctxOf(null, at(day));
const FIXED = { mode: 'fixed', members: [1, 2], fixed: { 1: 120000 }, rest: 2 };
const RENT = { kind: 'expense', purpose: 'Example_Rent', amount: 200000, category: 'fixed', paid_by: 1, split: FIXED, first_day: '2026-12-25', day_of_month: 25, period_of: 'next' };
const make = (env, input) => env.stores.repeating.create({ client_id: clientId(), ...input }, env.ctx(1));
const booked = env => env.db.all('SELECT due_day, day, period_from, period_to FROM expense WHERE repeating_id IS NOT NULL ORDER BY due_day');

test('shiftWeekend: Saturday and Sunday move to Friday or Monday, a weekday and the rule on stay', () => {
  // 2026-12-05 is a Saturday, 2026-12-06 a Sunday, 2026-12-04 a Friday.
  assert.deepEqual(['2026-12-05', '2026-12-06'].map(d => shiftWeekend(d, 'before')), ['2026-12-04', '2026-12-04']);
  assert.deepEqual(['2026-12-05', '2026-12-06'].map(d => shiftWeekend(d, 'after')), ['2026-12-07', '2026-12-07']);
  assert.deepEqual(['2026-12-05', '2026-12-06'].map(d => shiftWeekend(d, 'on')), ['2026-12-05', '2026-12-06']);
  assert.equal(shiftWeekend('2026-12-04', 'before'), '2026-12-04');
  assert.equal(shiftWeekend('2026-12-04', 'after'), '2026-12-04');
});

test('shiftWeekend never leaves the month: the nearest weekday the other way is taken', () => {
  // 2026-08-01 is a Saturday: the Friday before is in July.
  assert.equal(shiftWeekend('2026-08-01', 'before'), '2026-08-03');
  assert.equal(shiftWeekend('2026-08-02', 'before'), '2026-08-03');
  // 2026-05-30 and 05-31 are a weekend at the end of May: the Monday after is in June.
  assert.equal(shiftWeekend('2026-05-30', 'after'), '2026-05-29');
  assert.equal(shiftWeekend('2026-05-31', 'after'), '2026-05-29');
});

test('dueBookings: the month end is clamped first, then shifted; the nominal day stays the key', () => {
  // The 31st of May 2026 is a Sunday; the 31st of Feb is the 28th, a Sunday in 2027.
  const may = { first_day: '2026-05-01', last_day: null, day_of_month: 31, interval_months: 1, weekend: 'before' };
  assert.deepEqual(dueBookings(may, '2026-05-01', '2026-05-31'), [{ due_day: '2026-05-31', day: '2026-05-29' }]);
  const feb = { first_day: '2027-01-01', last_day: null, day_of_month: 31, interval_months: 1, weekend: 'before' };
  assert.deepEqual(dueBookings(feb, '2027-02-01', '2027-02-28'), [{ due_day: '2027-02-28', day: '2027-02-26' }]);
  // The shifted day is the one that must lie in the window.
  assert.deepEqual(dueBookings(may, '2026-05-30', '2026-05-31'), []);
  assert.deepEqual(dueBookings(may, '2026-05-29', '2026-05-29'), [{ due_day: '2026-05-31', day: '2026-05-29' }]);
});

test('checkSchedule and checkPeriodOf: the weekend rule and the month of a booking', () => {
  assert.equal(checkSchedule({ first_day: '2026-12-17', weekend: 'after' }).schedule.weekend, 'after');
  assert.deepEqual([checkSchedule({ first_day: '2026-12-17', weekend: 'monday' }).field, checkSchedule({ first_day: '2026-12-17', weekend: 'monday' }).key], ['weekend', 'error.repeat.weekend']);
  for (const none of [undefined, null, '', 'none']) assert.deepEqual(checkPeriodOf(none), { ok: true, value: null }, String(none));
  assert.equal(checkPeriodOf('next').value, 'next');
  assert.equal(checkPeriodOf('later').key, 'error.repeat.period_of');
  assert.deepEqual(bookingPeriod('2026-12-25', 'next'), { from: '2027-01-01', to: '2027-01-31' });
  assert.deepEqual(bookingPeriod('2026-12-25', 'same'), { from: '2026-12-01', to: '2026-12-31' });
  assert.equal(bookingPeriod('2026-12-25', null), null);
});

test('split: a fixed split with a period keeps its amounts, and the month cuts add up to each share', () => {
  const period = { from: '2027-01-01', to: '2027-03-31' };
  const { shares } = computeShares({ amount: 100001, paidBy: 1, split: { mode: 'fixed', members: [1, 2], fixed: { 1: 33333 }, rest: 2 }, period });
  assert.deepEqual(shares, [{ member: 1, amount: 33333 }, { member: 2, amount: 66668 }]);
  const stays = { 1: { moved_in: null, moved_out: null }, 2: { moved_in: '2027-02-10', moved_out: null } };
  const { ok, spread } = spreadShares({ paidBy: 1, split: { mode: 'fixed', members: [1, 2], fixed: { 1: 33333 }, rest: 2 }, period, stays, shares });
  assert.equal(ok, true);
  const sum = member => spread.find(s => s.member === member).months.reduce((total, m) => total + m.amount, 0);
  assert.deepEqual([sum(1), sum(2)], [33333, 66668]);
  assert.deepEqual(spread[0].months.map(m => m.month), ['2027-01', '2027-02', '2027-03']);
  // Even over the days: 31, 28 and 31 days of 90, whatever the stay of the second person.
  assert.deepEqual(spread[0].months.map(m => m.amount), [11481, 10370, 11482]);
});

test('rent paid ahead: due on the 25th for the following month, it books 2026-12-25 for January with a fixed split', () => withLedger(env => {
  make(env, RENT);
  env.stores.repeating.bookDue(system('2026-12-25'));
  assert.deepEqual(booked(env), [{ due_day: '2026-12-25', day: '2026-12-25', period_from: '2027-01-01', period_to: '2027-01-31' }]);
  const expense = env.db.get('SELECT id FROM expense WHERE repeating_id = 1');
  assert.deepEqual(env.stores.expenses.get(expense.id).shares.map(s => [s.member, s.amount]), [[1, 120000], [2, 80000]]);
  // The payment is in December, the cost in January; the next due day (2027-01-25) is projected for February.
  const year = env.stores.ledger.yearView(2026, { now: at('2026-12-25') });
  const dec = year.months.find(m => m.month === '2026-12');
  assert.equal(dec.members[0].paid, 200000);
  assert.equal(dec.members[0].owed, 0, 'nothing is owed in December');
  const next = env.stores.ledger.yearView(2027, { now: at('2026-12-25') });
  const jan = next.months.find(m => m.month === '2027-01');
  assert.deepEqual(jan.members.map(m => m.owed), [120000, 80000], 'the cost of the booking of December falls in January');
  assert.equal(jan.members[0].paid, 200000, 'and January pays its own rent, projected');
  // Running again books nothing, and the balance does not move.
  assert.deepEqual(env.stores.repeating.bookDue(system('2026-12-25')).booked, []);
}));

test('the weekend rule: bookings fall on the shifted day, the key is the nominal day, and a rule changed later does not book twice', () => withLedger(env => {
  // 2026-12-05 is a Saturday.
  const entry = make(env, { ...RENT, split: { mode: 'equal', members: [1, 2] }, period_of: undefined, first_day: '2026-12-01', day_of_month: 5, weekend: 'before' }).entry;
  assert.equal(entry.next_due, '2026-12-04', 'the next due day is the shifted one');
  assert.deepEqual(env.stores.repeating.bookDue(system('2026-12-03')).booked, [], 'not yet: the booking is due on the Friday');
  env.stores.repeating.bookDue(system('2026-12-04'));
  assert.deepEqual(booked(env).map(r => [r.due_day, r.day]), [['2026-12-05', '2026-12-04']]);
  const changed = env.stores.repeating.update(1, { version: 1, weekend: 'after' }, env.ctx(1));
  assert.equal(changed.weekend, 'after');
  env.stores.repeating.bookDue(system('2026-12-08'));
  assert.deepEqual(booked(env).map(r => [r.due_day, r.day]), [['2026-12-05', '2026-12-04']], 'the booked due day is not booked again on the Monday');
  assert.equal(env.stores.repeating.get(1).next_due, '2027-01-05', 'the next one is January (a Tuesday)');
}));

test('rent ahead together with a weekend shift: the period comes from the nominal month', () => withLedger(env => {
  // 2026-08-01 is a Saturday, and "later" moves it to Monday 08-03; the month it is for is still the one after August.
  make(env, { ...RENT, first_day: '2026-12-01', day_of_month: 5, weekend: 'after', period_of: 'same' });
  env.stores.repeating.bookDue(system('2026-12-07'));
  assert.deepEqual(booked(env), [{ due_day: '2026-12-05', day: '2026-12-07', period_from: '2026-12-01', period_to: '2026-12-31' }]);
  // A nominal day at the month end that is shifted back keeps the nominal month.
  assert.deepEqual(bookingPeriod('2026-05-31', 'next'), { from: '2026-06-01', to: '2026-06-30' });
}));

test('a standing order has no month of its own, and a bad value names its field', () => withLedger(env => {
  const order = make(env, { kind: 'settlement', amount: 5, from_member: 2, to_member: 1, way: 'bank', first_day: '2026-12-25', period_of: 'next' }).entry;
  assert.equal(order.period_of, null);
  const bad = thrown(() => make(env, { ...RENT, period_of: 'later' }));
  assert.deepEqual([bad.field, bad.key], ['period_of', 'error.repeat.period_of']);
  const weekend = thrown(() => make(env, { ...RENT, weekend: 'friday' }));
  assert.deepEqual([weekend.field, weekend.key], ['weekend', 'error.repeat.weekend']);
}));

test('the check accepts a fixed split with a period: its shares have no days, and a share with days on it is still reported', () => withLedger(env => {
  const { id } = env.expense({ amount: 77700, category: 'fixed', period: { from: '2026-04-05', to: '2027-04-04' }, split: { mode: 'fixed', members: [1, 2], fixed: { 1: 10000 }, rest: 2 } });
  assert.deepEqual(env.stores.ledger.check(), [], 'a fixed split with a period is whole');
  // A weighed split without days on its shares is the problem the check is for, and so is a fixed one that has days.
  env.db.run('UPDATE share SET days = 5, stay_in = NULL, stay_out = NULL WHERE expense_id = ?', id);
  assert.deepEqual(env.stores.ledger.check(), [{ problem: 'period_days', id }]);
}));

test('the year view counts a rent once: booked on the shifted day, then the rule changed, in the week before or after', () => withLedger(env => {
  // 2026-12-05 is a Saturday: "before" books on Friday the 4th, "after" on Monday the 7th, in the next week.
  const entry = make(env, { ...RENT, split: { mode: 'equal', members: [1, 2] }, period_of: undefined, first_day: '2026-12-01', day_of_month: 5, weekend: 'before' }).entry;
  const rents = (now, year = 2026) => env.stores.ledger.yearView(year, { now: at(now) }).months.reduce((sum, m) => sum + m.members[0].paid, 0);
  // Booked on the 4th: the 5th is the same rent and is not projected again; January to December follow as projections.
  env.stores.repeating.bookDue(system('2026-12-04'));
  assert.equal(rents('2026-12-04'), 200000, 'one rent in December, nothing else in 2026');
  assert.equal(rents('2026-12-04', 2027), 12 * 200000, 'twelve projected rents in 2027');
  for (const rule of ['after', 'on', 'before']) {
    env.stores.repeating.update(entry.id, { version: env.stores.repeating.get(entry.id).version, weekend: rule }, env.ctx(1));
    env.stores.repeating.bookDue(system('2026-12-09'));
    assert.equal(env.db.get('SELECT COUNT(*) AS n FROM expense WHERE repeating_id = ?', entry.id).n, 1, `${rule}: not booked twice`);
    assert.equal(rents('2026-12-09'), 200000, `${rule}: the booked rent is not projected again`);
  }
}));
