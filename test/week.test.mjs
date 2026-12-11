// ISO weeks and the rotation arithmetic: the week of a day, week 53, the year
// boundary, the Sunday midnight in the household's zone, and who has a week.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addWeeks, isMonday, isoWeek, weekStart, weekdayOf, weeksBetween } from '../src/cal/week.mjs';
import { localDate } from '../src/cal/zone.mjs';
import { holderOf, inRotation, ringOf } from '../src/store/chores.mjs';

test('a week is its Monday: every day of the week gives the same one, Sunday included', () => {
  const days = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];
  assert.deepEqual(days.map(weekdayOf), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...new Set(days.map(weekStart))], ['2026-12-07']);
  assert.equal(weekStart('2026-12-14'), '2026-12-14', 'the next Monday starts the next week');
  assert.equal(isMonday('2026-12-07'), true);
  assert.equal(isMonday('2026-12-06'), false);
});

test('ISO week numbers: week 53 exists in 2026 and 2020, and 1 January can be in the year before', () => {
  assert.equal(isoWeek('2026-12-31').label, '2026-W53');
  assert.equal(isoWeek('2027-01-01').label, '2026-W53');
  assert.equal(isoWeek('2027-01-03').label, '2026-W53', 'Sunday 3 January 2027 still ends week 53');
  assert.equal(isoWeek('2027-01-04').label, '2027-W01');
  assert.equal(isoWeek('2020-12-31').label, '2020-W53');
  assert.equal(isoWeek('2021-01-01').label, '2020-W53');
  assert.equal(isoWeek('2024-12-30').label, '2025-W01', 'the end of December can be in week 1 of the next year');
  assert.equal(isoWeek('2026-12-05').week, 49);
  assert.equal(isoWeek('2025-12-29').label, '2026-W01');
});

test('the weeks between two days count Mondays, across a year with 53 weeks', () => {
  assert.equal(weeksBetween('2026-12-07', '2026-12-13'), 0);
  assert.equal(weeksBetween('2026-12-07', '2026-12-14'), 1);
  assert.equal(weeksBetween('2026-12-21', '2027-01-04'), 2, 'week 52, 53 and then week 1');
  assert.equal(weeksBetween('2026-01-05', '2027-01-04'), 52, 'from week 2 of 2026 to week 1 of 2027 is 52 weeks, not 51');
  assert.equal(weeksBetween('2027-01-04', '2026-12-28'), -1);
  assert.equal(addWeeks('2026-12-30', 1), '2027-01-04');
  assert.equal(addWeeks('2027-01-04', -2), '2026-12-21');
});

test('the household\'s zone decides which Sunday night a week ends: 23:30 on Sunday and 00:30 on Monday are different weeks in Zurich, not in UTC', () => {
  const sundayLate = new Date('2026-12-13T22:30:00Z'); // 23:30 in Zurich
  const mondayEarly = new Date('2026-12-13T23:30:00Z'); // 00:30 on Monday in Zurich, still Sunday in UTC
  assert.equal(weekStart(localDate(sundayLate, 'Europe/Zurich')), '2026-12-07');
  assert.equal(weekStart(localDate(mondayEarly, 'Europe/Zurich')), '2026-12-14');
  assert.equal(weekStart(localDate(mondayEarly, 'UTC')), '2026-12-07');
  // The other side of the date line: it is already Monday in Auckland when it is Sunday afternoon in Zurich.
  assert.equal(weekStart(localDate(new Date('2026-12-13T12:30:00Z'), 'Pacific/Auckland')), '2026-12-14');
  // The clock change in March does not move a week: 28 March 2027 is the Sunday before the change.
  assert.equal(weekStart(localDate(new Date('2027-03-28T22:30:00Z'), 'Europe/Zurich')), '2027-03-29', '00:30 summer time on Monday');
  assert.equal(weekStart(localDate(new Date('2027-03-28T21:30:00Z'), 'Europe/Zurich')), '2027-03-22');
});

const ring = members => members.map((member, position) => ({ member, position, from_week: '2026-01-05', to_week: null, moved_in: null, moved_out: null }));

test('the rotation: week n since the start takes place n mod length, and it keeps turning over the year boundary and week 53', () => {
  const entries = ring([1, 2, 3]);
  const start = '2026-12-07';
  const who = week => holderOf({ start, week, entries });
  assert.deepEqual(['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28', '2027-01-04', '2027-01-11'].map(who), [1, 2, 3, 1, 2, 3]);
  assert.equal(who('2026-11-30'), null, 'before the start nobody has it');
  // Four people over a longer way: every week has exactly one person, and over 52 weeks everyone has the same share plus the remainder.
  const four = ring([1, 2, 3, 4]);
  const counts = new Map();
  for (let n = 0; n < 53; n += 1) {
    const holder = holderOf({ start: '2026-01-05', week: addWeeks('2026-01-05', n), entries: four });
    counts.set(holder, (counts.get(holder) ?? 0) + 1);
  }
  assert.deepEqual([...counts].sort(), [[1, 14], [2, 13], [3, 13], [4, 13]]);
  // ISO week 53 and week 1 of the next year are two steps of the rotation, not one.
  const w53 = holderOf({ start: '2026-01-05', week: '2026-12-28', entries: four });
  const w01 = holderOf({ start: '2026-01-05', week: '2027-01-04', entries: four });
  assert.deepEqual([w53, w01], [4, 1], "week 53 is turn 51 of the rotation, week 1 of the next year turn 52");
});

test('a person is in the rotation of a week by its rows and by where they live on that Monday', () => {
  const row = { member: 1, position: 0, from_week: '2026-12-07', to_week: '2026-12-21', moved_in: null, moved_out: null };
  assert.equal(inRotation(row, '2026-12-07'), true);
  assert.equal(inRotation(row, '2026-12-14'), true);
  assert.equal(inRotation(row, '2026-12-21'), false, '`to_week` is the first week without them');
  assert.equal(inRotation(row, '2026-11-30'), false);
  const moves = { ...row, to_week: null, moved_in: '2026-12-09', moved_out: '2026-12-20' };
  assert.equal(inRotation(moves, '2026-12-07'), false, 'moved in on Wednesday: not there on that Monday');
  assert.equal(inRotation(moves, '2026-12-14'), true);
  assert.equal(inRotation(moves, '2026-12-21'), false, 'moved out on the Sunday before this Monday');
  assert.equal(inRotation({ ...moves, moved_out: '2026-12-21' }, '2026-12-21'), true, 'the last day they live there is the Monday itself');
  assert.deepEqual(ringOf([{ ...row, member: 2, position: 1 }, { ...row, member: 1, position: 0 }, { ...row, member: 3, position: 2, from_week: '2026-12-14' }], '2026-12-07'), [1, 2]);
});

test('the member-leaves rule in the pure function: the ring of a past week does not change when somebody leaves later', () => {
  const before = [
    { member: 1, position: 0, from_week: '2026-12-07', to_week: null, moved_in: null, moved_out: null },
    { member: 2, position: 1, from_week: '2026-12-07', to_week: null, moved_in: null, moved_out: null },
    { member: 3, position: 2, from_week: '2026-12-07', to_week: null, moved_in: null, moved_out: null },
  ];
  // Person 2 leaves from the week of 28 December: the row is closed there.
  const after = before.map(row => (row.member === 2 ? { ...row, to_week: '2026-12-28' } : row));
  const start = '2026-12-07';
  for (const week of ['2026-12-07', '2026-12-14', '2026-12-21']) {
    assert.equal(holderOf({ start, week, entries: after }), holderOf({ start, week, entries: before }), `${week} is as it was`);
  }
  assert.deepEqual(ringOf(after, '2026-12-28'), [1, 3]);
  assert.deepEqual(['2026-12-28', '2027-01-04', '2027-01-11'].map(week => holderOf({ start, week, entries: after })), [1, 3, 1], 'from then on the others turn in their order');
});
