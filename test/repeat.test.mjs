// The calendar and the arithmetic behind repeating entries, the spread of a
// period over months, and the year view. All pure: no store, no server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMonths, dayInMonth, daysInMonth, monthsOf } from '../public/lib/period.js';
import { INTERVALS, buildYear, checkSchedule, dueDays } from '../public/lib/repeat.js';
import { computeShares, spreadShares } from '../public/lib/split.js';

const entry = (over = {}) => ({ first_day: '2026-01-01', last_day: null, day_of_month: 1, interval_months: 1, ...over });

test('a month has 28, 29, 30 or 31 days, and the 31st falls on the last day of a short month', () => {
  assert.deepEqual(['2027-02', '2028-02', '2026-04', '2026-12', '2100-02', '2400-02'].map(daysInMonth), [28, 29, 30, 31, 28, 29]);
  assert.deepEqual(['2027-02', '2028-02', '2026-04', '2026-12'].map(month => dayInMonth(month, 31)), ['2027-02-28', '2028-02-29', '2026-04-30', '2026-12-31']);
  assert.equal(dayInMonth('2027-02', 29), '2027-02-28');
  assert.equal(dayInMonth('2028-02', 29), '2028-02-29');
  assert.equal(dayInMonth('2026-04', 15), '2026-04-15');
});

test('addMonths crosses a year in both directions', () => {
  assert.equal(addMonths('2026-11', 3), '2027-02');
  assert.equal(addMonths('2026-01', -1), '2025-12');
  assert.equal(addMonths('2026-05', 0), '2026-05');
  assert.equal(addMonths('2026-05', 24), '2028-05');
});

test('monthsOf cuts a period along its months, in day numbers that lie inside the period', () => {
  const cuts = monthsOf({ from: '2026-11-20', to: '2027-01-05' });
  assert.deepEqual(cuts.map(c => c.month), ['2026-11', '2026-12', '2027-01']);
  assert.deepEqual(cuts.map(c => c.last - c.first + 1), [11, 31, 5]);
  assert.equal(monthsOf({ from: '2026-06-10', to: '2026-06-10' }).length, 1);
});

test('the last supported month ends the walks: monthsOf, dueDays and spreadShares stop after 9999-12', () => {
  assert.deepEqual(monthsOf({ from: '9999-11-20', to: '9999-12-31' }).map(c => c.month), ['9999-11', '9999-12']);
  assert.deepEqual(dueDays(entry({ first_day: '9999-11-01', day_of_month: 5 }), '9999-11-01', '9999-12-31'), ['9999-11-05', '9999-12-05']);
  assert.deepEqual(dueDays(entry({ first_day: '9999-06-01', interval_months: 6 }), '9999-01-01', '9999-12-31'), ['9999-06-01', '9999-12-01']);
  const split = { mode: 'equal', members: [1, 2] };
  const period = { from: '9999-12-01', to: '9999-12-31' };
  const stays = { 1: { moved_in: null, moved_out: null }, 2: { moved_in: null, moved_out: null } };
  const { shares } = computeShares({ amount: 3100, paidBy: 1, split, period, stays });
  const cut = spreadShares({ paidBy: 1, split, period, stays, shares });
  assert.equal(cut.ok, true);
  assert.deepEqual(cut.spread.map(row => row.months.map(m => m.month)), [['9999-12'], ['9999-12']]);
});

test('due days of a monthly entry on the 31st: the short months take their last day', () => {
  const days = dueDays(entry({ first_day: '2026-12-31', day_of_month: 31 }), '2026-12-01', '2028-03-31');
  assert.deepEqual(days.slice(0, 5), ['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  assert.ok(days.includes('2028-02-29'), 'a leap February has its 29th');
  assert.ok(days.includes('2027-06-30'));
  assert.equal(days.length, 16);
  assert.equal(new Set(days).size, days.length, 'one due day per month');
});

test('due days respect the first day, the last day and the window asked for', () => {
  const rent = entry({ first_day: '2026-03-15', day_of_month: 1, last_day: '2026-08-31' });
  assert.deepEqual(dueDays(rent, '2000-01-01', '2099-12-31'), ['2026-04-01', '2026-05-01', '2026-06-01', '2026-07-01', '2026-08-01'], 'the 1 March is before the first day');
  assert.deepEqual(dueDays(rent, '2026-05-01', '2026-06-01'), ['2026-05-01', '2026-06-01'], 'both ends of a window are inclusive');
  assert.deepEqual(dueDays(rent, '2026-06-02', '2026-06-30'), []);
  assert.deepEqual(dueDays(rent, '2027-01-01', '2027-12-31'), []);
  assert.deepEqual(dueDays(entry({ last_day: '2026-01-01' }), '2026-01-01', '2026-12-31'), ['2026-01-01'], 'the last day itself counts');
});

test('an interval skips months and starts from the month of the first day', () => {
  const quarterly = entry({ first_day: '2026-02-10', day_of_month: 10, interval_months: 3 });
  assert.deepEqual(dueDays(quarterly, '2026-01-01', '2027-03-31'), ['2026-02-10', '2026-05-10', '2026-08-10', '2026-11-10', '2027-02-10']);
  const yearly = entry({ first_day: '2026-06-01', interval_months: 12 });
  assert.deepEqual(dueDays(yearly, '2026-01-01', '2030-12-31'), ['2026-06-01', '2027-06-01', '2028-06-01', '2029-06-01', '2030-06-01']);
  assert.deepEqual(dueDays(yearly, '2029-01-01', '2029-12-31'), ['2029-06-01'], 'a later window jumps to its due month');
  assert.deepEqual(dueDays(quarterly, '2026-06-01', '2026-07-31'), [], 'a window between two due months is empty');
});

test('checkSchedule: the day of the month and the interval have defaults, and each refusal names its field and key', () => {
  assert.deepEqual(checkSchedule({ first_day: '2026-12-17' }), { ok: true, schedule: { first_day: '2026-12-17', last_day: null, day_of_month: 17, interval_months: 1, weekend: 'on' } });
  assert.deepEqual(checkSchedule({ first_day: '2026-12-17', last_day: '', day_of_month: 31, interval_months: 12 }).schedule, { first_day: '2026-12-17', last_day: null, day_of_month: 31, interval_months: 12, weekend: 'on' });
  const bad = input => { const r = checkSchedule(input); return [r.field, r.key]; };
  assert.deepEqual(bad({ first_day: '2026-02-30' }), ['first_day', 'error.repeat.first_day']);
  assert.deepEqual(bad(undefined), ['first_day', 'error.repeat.first_day']);
  assert.deepEqual(bad({ first_day: '2026-12-17', last_day: '2026-12-16' }), ['last_day', 'error.repeat.last_day']);
  assert.deepEqual(bad({ first_day: '2026-12-17', last_day: 'x' }), ['last_day', 'error.repeat.last_day']);
  for (const day_of_month of [0, 32, 1.5, '5']) assert.deepEqual(bad({ first_day: '2026-12-17', day_of_month }), ['day_of_month', 'error.repeat.day_of_month']);
  for (const interval_months of [0, 5, 13, '1']) assert.deepEqual(bad({ first_day: '2026-12-17', interval_months }), ['interval_months', 'error.repeat.interval']);
  assert.deepEqual(INTERVALS, [1, 2, 3, 4, 6, 12]);
});

/** The owner's internet bill: CHF 777.00 over 2026-04-05..2027-04-04, Mara from 2026-10-01, equal, Luca paid. */
const INTERNET = {
  amount: 77700, paidBy: 1, split: { mode: 'equal', members: [1, 2] }, period: { from: '2026-04-05', to: '2027-04-04' },
  stays: { 1: { moved_in: null, moved_out: null }, 2: { moved_in: '2026-10-01', moved_out: null } },
};

test('the internet example: Mara 19797 and Luca 57903, the leftover Rappen to the payer', () => {
  const { shares } = computeShares(INTERNET);
  assert.deepEqual(shares, [{ member: 1, amount: 57903, days: 365 }, { member: 2, amount: 19797, days: 186 }]);
  assert.equal(shares[0].amount + shares[1].amount, 77700);
  assert.deepEqual(computeShares({ ...INTERNET, paidBy: 2 }).shares.map(s => s.amount), [57902, 19798], 'the other payer takes the Rappen');
});

test('spreadShares cuts each share over the months by the days the member carries, and every member adds up exactly', () => {
  const { shares } = computeShares(INTERNET);
  const cut = spreadShares({ ...INTERNET, shares });
  assert.equal(cut.ok, true);
  const [luca, mara] = cut.spread;
  assert.equal(luca.months.length, 13);
  assert.deepEqual(luca.months.map(m => m.month).slice(0, 2), ['2026-04', '2026-05']);
  assert.equal(luca.months.reduce((sum, m) => sum + m.amount, 0), 57903);
  assert.equal(mara.months.reduce((sum, m) => sum + m.amount, 0), 19797);
  // Luca carries 26 of his 272 day-equivalents in April 2026 (the 5th to the 30th, alone): floor(57903 * 26 / 272).
  assert.equal(luca.months[0].amount, 5534);
  // Mara carries half of October (31 days) of her 93: floor(19797 / 6).
  assert.deepEqual(mara.months.slice(0, 6).map(m => m.amount), [0, 0, 0, 0, 0, 0]);
  assert.equal(mara.months.find(m => m.month === '2026-10').amount, 3299);
  assert.ok([...luca.months, ...mara.months].every(m => m.amount >= 0));
});

test('spreadShares: with the same stays for everybody the months follow the days of the month', () => {
  const stays = { 1: { moved_in: null, moved_out: null }, 2: { moved_in: null, moved_out: null } };
  const period = { from: '2027-01-01', to: '2027-02-28' };
  const split = { mode: 'equal', members: [1, 2] };
  const { shares } = computeShares({ amount: 5900, paidBy: 1, split, period, stays });
  const cut = spreadShares({ paidBy: 1, split, period, stays, shares });
  // 31 of 59 days in January: 2950 * 31 / 59 is exactly 1550 for each of the two.
  assert.deepEqual(cut.spread.map(row => row.months.map(m => m.amount)), [[1550, 1400], [1550, 1400]]);
  assert.equal(shares[0].amount + shares[1].amount, 5900);
});

test('spreadShares: a member whose stay was corrected to nothing keeps the stored share, spread by plain days', () => {
  const split = { mode: 'equal', members: [1, 2] };
  const period = { from: '2027-01-01', to: '2027-02-28' };
  const cut = spreadShares({
    paidBy: 1, split, period, shares: [{ member: 1, amount: 3000 }, { member: 2, amount: 2900 }],
    stays: { 1: { moved_in: null, moved_out: null }, 2: { moved_in: '2030-01-01', moved_out: null } },
  });
  assert.deepEqual(cut.spread[1].months.map(m => m.amount), [1523, 1377], 'floor(2900 * 31 / 59), then the rest');
  assert.equal(cut.spread[1].months.reduce((s, m) => s + m.amount, 0), 2900);
});

test('spreadShares refuses what computeShares refuses: a split that does not read and stays that are missing', () => {
  assert.equal(spreadShares({ paidBy: 1, split: { mode: 'x' }, period: INTERNET.period, stays: INTERNET.stays, shares: [] }).ok, false);
  assert.equal(spreadShares({ paidBy: 1, split: INTERNET.split, period: INTERNET.period, stays: {}, shares: [] }).key, 'error.split.members');
});

test('a day nobody was home is carried by the payer, and the spread follows it', () => {
  const split = { mode: 'equal', members: [1, 2] };
  const stays = { 1: { moved_in: '2027-01-11', moved_out: null }, 2: { moved_in: '2027-01-11', moved_out: null } };
  const period = { from: '2027-01-01', to: '2027-01-20' };
  const { shares } = computeShares({ amount: 2000, paidBy: 2, split, period, stays });
  // Ten empty days are the payer's (1000), ten shared days give 500 each.
  assert.deepEqual(shares.map(s => s.amount), [500, 1500]);
  const cut = spreadShares({ paidBy: 2, split, period, stays, shares });
  assert.deepEqual(cut.spread.map(row => row.months[0].amount), [500, 1500]);
});

const luca = { id: 1, moved_in: null, moved_out: null };
const mara = { id: 2, moved_in: '2026-10-01', moved_out: null };
const rent = { id: 1, kind: 'expense', amount: 200000, paid_by: 1, split: { mode: 'equal', members: [1, 2] }, first_day: '2026-12-01', last_day: null, day_of_month: 1, interval_months: 1, paused: 0, skip_before: null, booked: [] };
const standing = { id: 2, kind: 'settlement', amount: 130000, from_member: 2, to_member: 1, first_day: '2026-12-25', last_day: null, day_of_month: 25, interval_months: 1, paused: 0, skip_before: null, booked: [] };
const base = { today: '2026-12-05', members: [luca, mara], expenses: [], settlements: [], entries: [], from: '2026-12-01' };
const cellOf = (view, month, id) => view.months.find(m => m.month === month).members.find(row => row.member === id);

test('year view: twelve months, a status by the calendar, and every member in every month', () => {
  const view = buildYear({ ...base, year: 2026 });
  assert.equal(view.months.length, 12);
  assert.deepEqual(view.months.map(m => m.status), ['past', 'past', 'past', 'past', 'past', 'past', 'past', 'past', 'past', 'past', 'past', 'current']);
  assert.deepEqual(buildYear({ ...base, year: 2027 }).months.map(m => m.status), Array(12).fill('future'));
  assert.deepEqual(buildYear({ ...base, year: 2025 }).months.map(m => m.status), Array(12).fill('past'));
  assert.ok(view.months.every(m => m.members.length === 2 && m.total.owed === 0));
  assert.deepEqual(view.members.map(m => m.member), [1, 2]);
});

test('year view: a repeating expense and a standing order are projected, and marked as planned', () => {
  const view = buildYear({ ...base, year: 2027, entries: [rent, standing] });
  for (const month of view.months) {
    assert.deepEqual(month.members.map(m => [m.owed, m.paid, m.sent, m.received]), [[100000, 200000, 0, 130000], [100000, 0, 130000, 0]], month.month);
    assert.deepEqual(month.total.planned, { owed: 200000, paid: 200000, sent: 130000, received: 130000 }, 'all of it is planned');
  }
  assert.deepEqual(view.members.map(m => [m.owed, m.paid, m.sent, m.received]), [[1200000, 2400000, 0, 1560000], [1200000, 0, 1560000, 0]]);
});

test('year view: a due day that has a booking is real and is not projected again, a deleted one stays booked', () => {
  const view = buildYear({ ...base, year: 2026, entries: [{ ...rent, booked: ['2026-12-01'] }, { ...standing, booked: [] }], expenses: [
    { amount: 200000, paid_by: 1, day: '2026-12-01', split: rent.split, period: null, shares: [{ member: 1, amount: 100000 }, { member: 2, amount: 100000 }] },
  ] });
  const december = view.months[11];
  assert.deepEqual(december.members.map(m => [m.owed, m.paid, m.sent]), [[100000, 200000, 0], [100000, 0, 130000]], 'rent once, the standing order of the 25th projected');
  assert.deepEqual(december.total.planned, { owed: 0, paid: 0, sent: 130000, received: 130000 });
});

test('year view: nothing before the open month, before a resume, while paused or after the last day', () => {
  const view = buildYear({ ...base, year: 2027, entries: [
    { ...rent, id: 1, first_day: '2026-01-01', skip_before: '2027-03-10' },
    { ...rent, id: 3, paused: 1 },
    { ...standing, id: 4, last_day: '2027-02-28' },
  ] });
  assert.deepEqual(view.months.map(m => m.total.paid), [0, 0, 0, 200000, 200000, 200000, 200000, 200000, 200000, 200000, 200000, 200000], 'the resumed rent starts on 1 April');
  assert.deepEqual(view.months.map(m => m.total.sent), [130000, 130000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 'the standing order stops with its last day');
  const early = buildYear({ ...base, year: 2026, entries: [{ ...rent, first_day: '2026-01-01' }] });
  assert.deepEqual(early.months.map(m => m.total.paid).slice(9), [0, 0, 200000], 'only December is in the open month');
});

test('year view: a period expense counts in the months it is for and its payment in the month it was paid', () => {
  const { shares } = computeShares(INTERNET);
  const internet = { amount: 77700, paid_by: 1, day: '2026-12-04', split: INTERNET.split, period: INTERNET.period, shares };
  const y2026 = buildYear({ ...base, year: 2026, expenses: [internet] });
  const y2027 = buildYear({ ...base, year: 2027, expenses: [internet] });
  assert.equal(cellOf(y2026, '2026-12', 1).paid, 77700, 'paid in December');
  assert.equal(cellOf(y2026, '2026-04', 1).paid, 0);
  assert.equal(cellOf(y2026, '2026-04', 1).owed, 5534, 'owed in April, the month it is for');
  assert.equal(cellOf(y2026, '2026-12', 1).planned.owed, 0, 'a booked row is not a plan');
  assert.equal(y2026.months[0].status, 'past');
  assert.equal(y2027.months[0].status, 'future');
  // The two years together hold the whole of each share.
  const owed = id => y2026.members.find(m => m.member === id).owed + y2027.members.find(m => m.member === id).owed;
  assert.deepEqual([owed(1), owed(2)], [57903, 19797]);
  assert.equal(cellOf(y2027, '2027-05', 1).owed, 0, 'the period ended on 4 April 2027');
  assert.ok(cellOf(y2027, '2027-04', 2).owed > 0);
});

test('year view: a plain expense counts in the month of its day and a settlement moves money between two people', () => {
  const view = buildYear({ ...base, year: 2026, expenses: [{ amount: 4580, paid_by: 1, day: '2026-12-04', split: rent.split, period: null, shares: [{ member: 1, amount: 2290 }, { member: 2, amount: 2290 }] }],
    settlements: [{ from_member: 2, to_member: 1, amount: 1000, day: '2026-12-05' }] });
  assert.deepEqual(view.months[11].members.map(m => [m.owed, m.paid, m.sent, m.received]), [[2290, 4580, 0, 1000], [2290, 0, 1000, 0]]);
  assert.deepEqual(view.months[10].total, { owed: 0, paid: 0, sent: 0, received: 0, planned: { owed: 0, paid: 0, sent: 0, received: 0 } });
});

test('year view: a person who has left stays in the rows when they have something, and a split that no longer reads is left out', () => {
  const view = buildYear({ ...base, year: 2026, members: [luca], shown: [1], settlements: [{ from_member: 7, to_member: 1, amount: 500, day: '2026-12-02' }],
    expenses: [{ amount: 100, paid_by: 1, day: '2026-12-04', split: { mode: 'nonsense' }, period: { from: '2026-12-01', to: '2026-12-31' }, shares: [{ member: 1, amount: 100 }] }] });
  assert.deepEqual(view.members.map(m => m.member), [1, 7]);
  assert.equal(cellOf(view, '2026-12', 7).sent, 500);
  assert.equal(cellOf(view, '2026-12', 1).owed, 0, 'the unreadable period expense is not guessed');
});

test('year view: an entry whose payer, participant or order party is inactive is not projected, as the store books nothing for it', () => {
  const gone = { ...mara, active: 0 };
  const view = buildYear({ ...base, members: [luca, gone], year: 2027, entries: [rent, standing] });
  assert.ok(view.months.every(m => m.total.planned.paid === 0 && m.total.planned.sent === 0), 'neither the rent nor the standing order');
  const other = buildYear({ ...base, members: [{ ...luca, active: 0 }, mara], year: 2027, entries: [{ ...rent, paid_by: 2 }] });
  assert.equal(other.months[0].total.planned.paid, 0, 'an inactive person in the split counts too');
});
