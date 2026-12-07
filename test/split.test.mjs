import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_AMOUNT } from '../public/lib/money.js';
import { MAX_PARTICIPANTS, SPLIT_ERROR_KEYS, computeShares, effectFor, normalizeSplit } from '../public/lib/split.js';

const equal = members => ({ mode: 'equal', members });
const sum = shares => shares.reduce((total, share) => total + share.amount, 0);
const key = result => (result.ok ? null : result.key);

/** A small deterministic generator, so a failing case can be run again. */
function lcg(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

/** A percent split of 100 over `n` members, zeros allowed. */
function randomPercent(random, n) {
  const cuts = Array.from({ length: n - 1 }, () => Math.floor(random() * 101)).sort((a, b) => a - b);
  const parts = [...cuts, 100].map((cut, i) => cut - (i === 0 ? 0 : cuts[i - 1]));
  return { mode: 'percent', members: parts.map((_, i) => i + 1), percent: Object.fromEntries(parts.map((p, i) => [String(i + 1), p])) };
}

test('the concept: 23.15 paid by Mara, split equally, is 11.57 for Luca and 11.58 for Mara', () => {
  const result = computeShares({ amount: 2315, paidBy: 2, split: equal([1, 2]) });
  assert.deepEqual(result, { ok: true, shares: [{ member: 1, amount: 1157 }, { member: 2, amount: 1158 }] });
});

test('many amounts, one to five members and many percent sets: the shares add up exactly, none is negative, and a second call agrees', () => {
  const random = lcg(2026);
  let cases = 0;
  const amounts = [0, 1, 2, 3, 7, 99, 100, 101, 999, 1001, 2315, 4580, 19050, 99999, 123457, MAX_AMOUNT - 1, MAX_AMOUNT];
  while (amounts.length < 120) amounts.push(Math.floor(random() * (MAX_AMOUNT + 1)));
  for (const amount of amounts) {
    for (let n = 1; n <= 5; n += 1) {
      const ids = Array.from({ length: n }, (_, i) => i + 1);
      const splits = [equal(ids)];
      for (let k = 0; k < 6; k += 1) splits.push(randomPercent(random, n));
      // The payer is one of the members, or somebody outside the split.
      for (const split of splits) {
        for (const paidBy of [...ids, n + 1]) {
          const first = computeShares({ amount, paidBy, split });
          assert.equal(first.ok, true, JSON.stringify({ amount, paidBy, split }));
          assert.equal(sum(first.shares), amount, JSON.stringify({ amount, paidBy, split }));
          assert.ok(first.shares.every(share => Number.isSafeInteger(share.amount) && share.amount >= 0), 'no negative share');
          assert.deepEqual(first.shares.map(share => share.member), ids, 'in ascending member order');
          assert.deepEqual(computeShares({ amount, paidBy, split }), first, 'the same call gives the same shares');
          cases += 1;
        }
      }
    }
  }
  assert.ok(cases > 5000, `${cases} cases ran`);
});

test('fixed splits over many amounts add up too, with the rest never negative', () => {
  const random = lcg(7);
  for (let i = 0; i < 300; i += 1) {
    const amount = Math.floor(random() * 500_000);
    const n = 1 + Math.floor(random() * 5);
    const ids = Array.from({ length: n }, (_, k) => k + 1);
    const rest = ids[Math.floor(random() * n)];
    const fixed = {};
    let left = amount;
    for (const id of ids.filter(m => m !== rest)) {
      const typed = Math.floor(random() * (left + 1));
      fixed[String(id)] = typed;
      left -= typed;
    }
    const result = computeShares({ amount, paidBy: ids[0], split: { mode: 'fixed', members: ids, fixed, rest } });
    assert.equal(result.ok, true);
    assert.equal(sum(result.shares), amount);
    assert.equal(result.shares.find(s => s.member === rest).amount, left);
  }
});

test('the leftover goes to the payer who takes part, and only then', () => {
  // 10.00 over three: 3.33 each and one Rappen left.
  const split = equal([1, 2, 3]);
  assert.deepEqual(computeShares({ amount: 1000, paidBy: 3, split }).shares.map(s => s.amount), [333, 333, 334]);
  assert.deepEqual(computeShares({ amount: 1000, paidBy: 2, split }).shares.map(s => s.amount), [333, 334, 333]);
  assert.deepEqual(computeShares({ amount: 1000, paidBy: 1, split }).shares.map(s => s.amount), [334, 333, 333]);
});

test('a payer at 0 percent is not charged by rounding: the largest weight takes the leftover, the lowest id on a tie', () => {
  // 10.01 over 33 / 67 / 0, paid by the member at 0: 3.30 and 6.70 and one Rappen left.
  const percent = { mode: 'percent', members: [1, 2, 3], percent: { 1: 33, 2: 67, 3: 0 } };
  assert.deepEqual(computeShares({ amount: 1001, paidBy: 3, split: percent }).shares.map(s => s.amount), [330, 671, 0]);
  // The payer is the first member and at 0 percent: the first member must not get it just for being first.
  const first = { mode: 'percent', members: [1, 2, 3], percent: { 1: 0, 2: 33, 3: 67 } };
  assert.deepEqual(computeShares({ amount: 1001, paidBy: 1, split: first }).shares.map(s => s.amount), [0, 330, 671]);
  // A tie between the largest weights goes to the lower id.
  const tie = { mode: 'percent', members: [1, 2, 3], percent: { 1: 0, 2: 50, 3: 50 } };
  assert.deepEqual(computeShares({ amount: 1001, paidBy: 1, split: tie }).shares.map(s => s.amount), [0, 501, 500]);
});

test('a payer who does not take part leaves the leftover to the largest weight, and an equal split to the lowest id', () => {
  const percent = { mode: 'percent', members: [1, 2, 3], percent: { 1: 30, 2: 30, 3: 40 } };
  assert.deepEqual(computeShares({ amount: 1001, paidBy: 9, split: percent }).shares.map(s => s.amount), [300, 300, 401]);
  assert.deepEqual(computeShares({ amount: 1000, paidBy: 9, split: equal([1, 2, 3]) }).shares.map(s => s.amount), [334, 333, 333]);
  assert.deepEqual(computeShares({ amount: 1000, paidBy: 9, split: equal([2, 3, 4]) }).shares.map(s => s.amount), [334, 333, 333]);
});

test('percent: 100 percent for the payer is no leftover, and 100 for the other person charges only them', () => {
  const split = { mode: 'percent', members: [1, 2], percent: { 1: 100, 2: 0 } };
  assert.deepEqual(computeShares({ amount: 777, paidBy: 1, split }).shares, [{ member: 1, amount: 777 }, { member: 2, amount: 0 }]);
  assert.deepEqual(computeShares({ amount: 777, paidBy: 2, split }).shares, [{ member: 1, amount: 777 }, { member: 2, amount: 0 }]);
});

test('fixed: the typed amounts as they are and the rest to the one named, which may be 0', () => {
  const split = { mode: 'fixed', members: [1, 2, 3], fixed: { 1: 1000, 3: 500 }, rest: 2 };
  assert.deepEqual(computeShares({ amount: 4000, paidBy: 1, split }).shares, [{ member: 1, amount: 1000 }, { member: 2, amount: 2500 }, { member: 3, amount: 500 }]);
  // A rest of 0: what was typed adds up to the amount.
  assert.deepEqual(computeShares({ amount: 1500, paidBy: 3, split }).shares, [{ member: 1, amount: 1000 }, { member: 2, amount: 0 }, { member: 3, amount: 500 }]);
  // One person alone carries it all.
  assert.deepEqual(computeShares({ amount: 900, paidBy: 5, split: { mode: 'fixed', members: [5], fixed: {}, rest: 5 } }).shares, [{ member: 5, amount: 900 }]);
});

test('fixed above the amount is refused, and so is a fixed share above the largest booking', () => {
  const split = { mode: 'fixed', members: [1, 2, 3], fixed: { 1: 1000, 3: 501 }, rest: 2 };
  assert.equal(key(computeShares({ amount: 1500, paidBy: 1, split })), 'error.split.fixed_over');
  assert.equal(computeShares({ amount: 1501, paidBy: 1, split }).ok, true);
  assert.equal(key(normalizeSplit({ mode: 'fixed', members: [1, 2], fixed: { 1: MAX_AMOUNT + 1 }, rest: 2 })), 'error.split.fixed');
});

test('an amount that is no whole number of Rappen in range is refused, a payer must be an id', () => {
  const split = equal([1, 2]);
  for (const amount of [-1, 1.5, NaN, '100', null, undefined, MAX_AMOUNT + 1, 2 ** 53]) assert.equal(key(computeShares({ amount, paidBy: 1, split })), 'error.expense.amount', String(amount));
  assert.equal(computeShares({ amount: 0, paidBy: 1, split }).ok, true);
  for (const paidBy of [0, -1, 1.5, '1', null, undefined]) assert.equal(key(computeShares({ amount: 100, paidBy, split })), 'error.expense.paid_by', String(paidBy));
  assert.equal(key(computeShares({ amount: 100, paidBy: 1, split: { mode: 'nope' } })), 'error.split.mode', 'the split is checked first');
});

test('the keys __proto__ and constructor are refused, and nothing reaches Object.prototype', () => {
  for (const evil of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', '01', '1e3', '-1', '0', '1.5', ' 1', '1 ', '', '9999999999999999']) {
    const percent = JSON.parse(`{"mode":"percent","members":[1],"percent":{${JSON.stringify(evil)}:100}}`);
    assert.equal(key(normalizeSplit(percent)), 'error.split.percent', `percent ${evil}`);
    const fixed = JSON.parse(`{"mode":"fixed","members":[1,2],"fixed":{${JSON.stringify(evil)}:100},"rest":2}`);
    assert.equal(key(normalizeSplit(fixed)), 'error.split.fixed', `fixed ${evil}`);
  }
  // A good key next to a bad one is still refused: the table has exactly the members.
  const mixed = JSON.parse('{"mode":"percent","members":[1],"percent":{"1":100,"__proto__":0}}');
  assert.equal(key(normalizeSplit(mixed)), 'error.split.percent');
  const polluted = JSON.parse('{"mode":"percent","members":[1],"percent":{"__proto__":{"polluted":true}}}');
  assert.equal(normalizeSplit(polluted).ok, false);
  assert.equal({}.polluted, undefined);
  // An inherited property is not a value: a table without own keys is refused.
  const inherited = Object.create({ 1: 100 });
  assert.equal(key(normalizeSplit({ mode: 'percent', members: [1], percent: inherited })), 'error.split.percent');
  // The key count fits, but the value for member 1 is inherited and not the caller's own.
  const lent = Object.assign(Object.create({ 1: 100 }), { 2: 0 });
  assert.equal(key(normalizeSplit({ mode: 'percent', members: [1], percent: lent })), 'error.split.percent');
});

test('duplicate and unsorted member lists: a duplicate is refused, an unsorted list is stored sorted', () => {
  assert.equal(key(normalizeSplit(equal([1, 1]))), 'error.split.members');
  assert.equal(key(normalizeSplit(equal([2, 1, 2]))), 'error.split.members');
  assert.deepEqual(normalizeSplit(equal([3, 1, 2])), { ok: true, split: equal([1, 2, 3]) });
  const percent = normalizeSplit({ mode: 'percent', members: [2, 1], percent: { 2: 40, 1: 60 } });
  assert.deepEqual(percent.split, { mode: 'percent', members: [1, 2], percent: { 1: 60, 2: 40 } });
  assert.deepEqual(Object.keys(percent.split.percent), ['1', '2']);
  const given = [3, 1, 2];
  normalizeSplit(equal(given));
  assert.deepEqual(given, [3, 1, 2], 'the input is not changed');
});

test('a member list is one to twenty ids that are whole numbers from 1', () => {
  assert.equal(key(normalizeSplit(equal([]))), 'error.split.members');
  assert.equal(key(normalizeSplit({ mode: 'equal' })), 'error.split.members');
  assert.equal(key(normalizeSplit({ mode: 'equal', members: 'x' })), 'error.split.members');
  for (const bad of [0, -1, 1.5, '1', null, NaN, 1e15, 2 ** 53]) assert.equal(key(normalizeSplit(equal([1, bad]))), 'error.split.members', String(bad));
  assert.equal(normalizeSplit(equal([999999999999999])).ok, true, 'fifteen digits are the largest id');
  const many = Array.from({ length: MAX_PARTICIPANTS }, (_, i) => i + 1);
  assert.equal(normalizeSplit(equal(many)).ok, true);
  assert.equal(key(normalizeSplit(equal([...many, MAX_PARTICIPANTS + 1]))), 'error.split.members');
});

test('the mode and the shape of the input decide what is read', () => {
  for (const bad of [null, undefined, 'equal', 5, [], {}, { mode: 'EQUAL', members: [1] }, { mode: 'weights', members: [1] }, { mode: '__proto__' }]) {
    assert.equal(key(normalizeSplit(bad)), 'error.split.mode', JSON.stringify(bad));
  }
});

test('percent: exactly the members as keys, whole numbers from 0 to 100, adding up to 100', () => {
  const ok = { mode: 'percent', members: [1, 2], percent: { 1: 60, 2: 40 } };
  assert.equal(normalizeSplit(ok).ok, true);
  const refused = [
    [{ ...ok, percent: undefined }, 'error.split.percent'],
    [{ ...ok, percent: [60, 40] }, 'error.split.percent'],
    [{ ...ok, percent: { 1: 60 } }, 'error.split.percent'],
    [{ ...ok, percent: { 1: 60, 2: 40, 3: 0 } }, 'error.split.percent'],
    [{ ...ok, percent: { 1: 60, 3: 40 } }, 'error.split.percent'],
    [{ ...ok, percent: { 1: 60.5, 2: 39.5 } }, 'error.split.percent'],
    [{ ...ok, percent: { 1: '60', 2: '40' } }, 'error.split.percent'],
    [{ ...ok, percent: { 1: 101, 2: -1 } }, 'error.split.percent'],
    [{ ...ok, percent: { 1: 60, 2: 41 } }, 'error.split.percent_sum'],
    [{ ...ok, percent: { 1: 60, 2: 30 } }, 'error.split.percent_sum'],
  ];
  for (const [input, expected] of refused) assert.equal(key(normalizeSplit(input)), expected, JSON.stringify(input));
});

test('fixed: every member but the rest is keyed, the rest is a member, and amounts are whole Rappen from 0', () => {
  const ok = { mode: 'fixed', members: [1, 2, 3], fixed: { 1: 100, 3: 0 }, rest: 2 };
  assert.equal(normalizeSplit(ok).ok, true);
  const refused = [
    [{ ...ok, rest: undefined }, 'error.split.rest'],
    [{ ...ok, rest: 9 }, 'error.split.rest'],
    [{ ...ok, rest: '2' }, 'error.split.rest'],
    [{ ...ok, fixed: undefined }, 'error.split.fixed'],
    [{ ...ok, fixed: { 1: 100 } }, 'error.split.fixed'],
    [{ ...ok, fixed: { 1: 100, 2: 5, 3: 0 } }, 'error.split.fixed'],
    [{ ...ok, fixed: { 1: -1, 3: 0 } }, 'error.split.fixed'],
    [{ ...ok, fixed: { 1: 1.5, 3: 0 } }, 'error.split.fixed'],
    [{ ...ok, fixed: { 1: '100', 3: 0 } }, 'error.split.fixed'],
  ];
  for (const [input, expected] of refused) assert.equal(key(normalizeSplit(input)), expected, JSON.stringify(input));
});

test('the clean copy has the fields of its mode and nothing else, and does not share objects with the input', () => {
  const input = { mode: 'equal', members: [1, 2], percent: { 1: 100 }, extra: true };
  const { split } = normalizeSplit(input);
  assert.deepEqual(split, { mode: 'equal', members: [1, 2] });
  assert.notEqual(split.members, input.members);
  const fixed = normalizeSplit({ mode: 'fixed', members: [2, 1], fixed: { 1: 5 }, rest: 2, percent: {} }).split;
  assert.deepEqual(fixed, { mode: 'fixed', members: [1, 2], fixed: { 1: 5 }, rest: 2 });
  assert.equal(JSON.stringify(normalizeSplit(JSON.parse(JSON.stringify(fixed))).split), JSON.stringify(fixed), 'normalizing twice changes nothing');
});

test('effectFor: the amount if the member paid, minus their share', () => {
  const shares = [{ member: 1, amount: 1157 }, { member: 2, amount: 1158 }];
  assert.equal(effectFor(2, { amount: 2315, paidBy: 2, shares }), 2315 - 1158);
  assert.equal(effectFor(1, { amount: 2315, paidBy: 2, shares }), -1157);
  assert.equal(effectFor(3, { amount: 2315, paidBy: 2, shares }), 0, 'somebody outside the split');
  assert.equal(effectFor(3, { amount: 2315, paidBy: 3, shares }), 2315, 'a payer outside the split is owed everything');
});

test('the keys the module answers with are listed', () => {
  const seen = new Set();
  const bad = [null, { mode: 'x' }, equal([]), { mode: 'percent', members: [1], percent: {} }, { mode: 'percent', members: [1], percent: { 1: 99 } },
    { mode: 'fixed', members: [1, 2], rest: 3 }, { mode: 'fixed', members: [1, 2], rest: 2, fixed: {} }];
  for (const input of bad) seen.add(key(normalizeSplit(input)));
  seen.add(key(computeShares({ amount: 1, paidBy: 1, split: { mode: 'fixed', members: [1, 2], fixed: { 1: 5 }, rest: 2 } })));
  seen.add(key(computeShares({ amount: -1, paidBy: 1, split: equal([1]) })));
  seen.add(key(computeShares({ amount: 1, paidBy: 0, split: equal([1]) })));
  seen.add(key(computeShares({ amount: 1, paidBy: 1, split: { mode: 'fixed', members: [1, 2], fixed: { 1: 5 }, rest: 2 }, period: YEAR, stays: {} })));
  assert.deepEqual([...seen].sort(), [...SPLIT_ERROR_KEYS].sort());
});

// ---- an expense for a period: every day is shared by the people who were there

const YEAR = { from: '2026-04-05', to: '2027-04-04' };
const THERE = { moved_in: null, moved_out: null };
const stayed = (moved_in, moved_out = null) => ({ moved_in, moved_out });
const amounts = result => result.shares.map(share => share.amount);

test('period: CHF 777.00 over a year, Mara moved in on 2026-10-01, equal', () => {
  // 186 of the 365 days have both people, 179 have Luca alone. Mara carries
  // 77700 * 186 / 730 = 19797.53 and Luca 77700 * 544 / 730 = 57902.47. Both
  // round down, 77699 is handed out and the Rappen left goes to the payer by
  // the rule of the plain split. The owner's figure of 19798 for Mara is the
  // figure rounded to the nearest Rappen: it appears when Mara is the payer.
  const stays = { 1: THERE, 2: stayed('2026-10-01') };
  const result = computeShares({ amount: 77700, paidBy: 1, split: equal([1, 2]), period: YEAR, stays });
  assert.deepEqual(result, { ok: true, shares: [{ member: 1, amount: 57903, days: 365 }, { member: 2, amount: 19797, days: 186 }] });
  assert.deepEqual(amounts(computeShares({ amount: 77700, paidBy: 2, split: equal([1, 2]), period: YEAR, stays })), [57902, 19798]);
});

test('period: with both people there the whole time the split is plain', () => {
  const stays = { 1: THERE, 2: THERE };
  const result = computeShares({ amount: 77700, paidBy: 1, split: equal([1, 2]), period: YEAR, stays });
  assert.deepEqual(result, { ok: true, shares: [{ member: 1, amount: 38850, days: 365 }, { member: 2, amount: 38850, days: 365 }] });
  // Odd amounts round as without a period.
  assert.deepEqual(amounts(computeShares({ amount: 2315, paidBy: 2, split: equal([1, 2]), period: YEAR, stays })), [1157, 1158]);
});

test('period: percent weighs the percent on each day', () => {
  // 179 days Luca alone, 186 days 60:40. Luca 61861.9, Mara 15838.1.
  const stays = { 1: THERE, 2: stayed('2026-10-01') };
  const split = { mode: 'percent', members: [1, 2], percent: { 1: 60, 2: 40 } };
  assert.deepEqual(amounts(computeShares({ amount: 77700, paidBy: 1, split, period: YEAR, stays })), [61862, 15838]);
  assert.deepEqual(amounts(computeShares({ amount: 77700, paidBy: 2, split, period: YEAR, stays })), [61861, 15839]);
});

test('period: a day on which nobody was there goes to the payer, or to all by their weight', () => {
  const period = { from: '2026-01-01', to: '2026-01-10' };
  // Member 2 is there on 3 and 4 January, member 3 from 4 January on.
  const stays = { 2: stayed('2026-01-03', '2026-01-04'), 3: stayed('2026-01-04') };
  // Days 1 and 2 are empty: the payer is outside the split, so 2 and 3 share
  // them. Day 3 is 2 alone, day 4 is both, days 5 to 10 are 3 alone.
  // Each day is 100.
  const outside = computeShares({ amount: 1000, paidBy: 1, split: equal([2, 3]), period, stays });
  assert.deepEqual(outside.shares, [{ member: 2, amount: 250, days: 2 }, { member: 3, amount: 750, days: 7 }]);
  // The same with the payer inside the split: the empty days are the payer's.
  const inside = computeShares({ amount: 1000, paidBy: 2, split: equal([2, 3]), period, stays });
  assert.deepEqual(amounts(inside), [350, 650]);
  // Percent: a day on which only a 0 % person was there is empty too. Days 1
  // to 3 are the payer's, days 4 to 10 are member 3's.
  const split = { mode: 'percent', members: [2, 3], percent: { 2: 0, 3: 100 } };
  assert.deepEqual(amounts(computeShares({ amount: 1000, paidBy: 2, split, period, stays })), [300, 700]);
});

test('period: the payer with no days and no weight gets none of the leftover', () => {
  const stays = { 1: stayed('2027-05-01'), 2: THERE, 3: THERE };
  const result = computeShares({ amount: 101, paidBy: 1, split: equal([1, 2, 3]), period: YEAR, stays });
  // 2 and 3 carry 50.5 each. The Rappen goes to the lowest id of the two, not to the payer.
  assert.deepEqual(result.shares, [{ member: 1, amount: 0, days: 0 }, { member: 2, amount: 51, days: 365 }, { member: 3, amount: 50, days: 365 }]);
});

test('period: a fixed split keeps its amounts whatever the stays, and the stays must be complete for the others', () => {
  const fixed = { mode: 'fixed', members: [1, 2], fixed: { 1: 100 }, rest: 2 };
  // The typed sums are for the whole period: a stay changes nothing and the shares carry no days.
  const away = { 1: stayed('2027-05-01'), 2: THERE };
  assert.deepEqual(computeShares({ amount: 500, paidBy: 1, split: fixed, period: YEAR, stays: away }).shares, [{ member: 1, amount: 100 }, { member: 2, amount: 400 }]);
  assert.deepEqual(computeShares({ amount: 500, paidBy: 1, split: fixed, period: YEAR }).shares, [{ member: 1, amount: 100 }, { member: 2, amount: 400 }], 'the stays are not even asked for');
  assert.equal(key(computeShares({ amount: 50, paidBy: 1, split: fixed, period: YEAR })), 'error.split.fixed_over', 'the amounts must still fit the expense');
  const bad = [undefined, null, {}, { 1: THERE }, { 1: THERE, 2: null }, { 1: THERE, 2: { moved_in: '2026-02-30', moved_out: null } }, { 1: THERE, 2: { moved_in: null } }, Object.create({ 2: THERE }, { 1: { value: THERE, enumerable: true } })];
  for (const stays of bad) assert.equal(key(computeShares({ amount: 500, paidBy: 1, split: equal([1, 2]), period: YEAR, stays })), 'error.split.members', JSON.stringify(stays));
  // Checks that come first still come first.
  assert.equal(key(computeShares({ amount: -1, paidBy: 1, split: equal([1]), period: YEAR })), 'error.expense.amount');
  assert.equal(key(computeShares({ amount: 5, paidBy: 1, split: { mode: 'x' }, period: YEAR })), 'error.split.mode');
});

test('period: absent or null period gives the answer of today, with no days field', () => {
  for (const period of [undefined, null]) {
    assert.deepEqual(computeShares({ amount: 2315, paidBy: 2, split: equal([1, 2]), period, stays: { 1: THERE } }), { ok: true, shares: [{ member: 1, amount: 1157 }, { member: 2, amount: 1158 }] });
  }
});

/** The old formula, as it was before periods existed, for equal and percent. */
function plain(amount, paidBy, split) {
  const weight = id => (split.mode === 'equal' ? 1 : split.percent[String(id)]);
  const total = split.mode === 'equal' ? split.members.length : 100;
  const shares = split.members.map(member => ({ member, amount: Math.floor(amount * weight(member) / total) }));
  const left = amount - shares.reduce((a, b) => a + b.amount, 0);
  let target = paidBy;
  if (!split.members.includes(paidBy) || weight(paidBy) === 0) {
    target = split.members[0];
    for (const id of split.members) if (weight(id) > weight(target)) target = id;
  }
  if (left > 0) shares.find(share => share.member === target).amount += left;
  return { ok: true, shares };
}

test('period: without a period the result equals the old formula on random splits', () => {
  const random = lcg(7);
  for (let i = 0; i < 400; i++) {
    const n = 1 + Math.floor(random() * 6);
    const split = random() < 0.5 ? equal(Array.from({ length: n }, (_, k) => k + 1)) : randomPercent(random, Math.max(n, 2));
    const amount = Math.floor(random() * 100000);
    const paidBy = 1 + Math.floor(random() * 8);
    assert.deepEqual(computeShares({ amount, paidBy, split }), plain(amount, paidBy, split));
  }
});

/**
 * An independent way to the exact shares, with the common denominator
 * lcm(1..100) for every day and no grouping of days.
 */
function reference(amount, paidBy, split, period, stays) {
  const L = Array.from({ length: 100 }, (_, k) => BigInt(k + 1)).reduce((a, b) => { let x = a, y = b; while (y) [x, y] = [y, x % y]; return a / x * b; });
  const base = id => BigInt(split.mode === 'equal' ? 1 : split.percent[String(id)]);
  const first = Date.parse(period.from) / 86400000;
  const last = Date.parse(period.to) / 86400000;
  const carried = new Map(split.members.map(id => [id, 0n]));
  for (let d = first; d <= last; d++) {
    const iso = new Date(d * 86400000).toISOString().slice(0, 10);
    const there = split.members.filter(id => base(id) > 0n && (!stays[id].moved_in || stays[id].moved_in <= iso) && (!stays[id].moved_out || iso <= stays[id].moved_out));
    const takers = there.length ? there : split.members.includes(paidBy) ? [paidBy] : split.members;
    const weigh = id => (there.length ? base(id) : takers.length === 1 && split.members.includes(paidBy) ? 1n : base(id));
    const total = takers.reduce((sum, id) => sum + weigh(id), 0n);
    for (const id of takers) carried.set(id, carried.get(id) + weigh(id) * (L / total));
  }
  const whole = BigInt(last - first + 1) * L;
  const shares = split.members.map(member => ({ member, amount: Number(BigInt(amount) * carried.get(member) / whole) }));
  const left = amount - shares.reduce((a, b) => a + b.amount, 0);
  let target = paidBy;
  if (!split.members.includes(paidBy) || carried.get(paidBy) === 0n) {
    target = split.members[0];
    for (const id of split.members) if (carried.get(id) > carried.get(target)) target = id;
  }
  shares.find(share => share.member === target).amount += left;
  return shares.map(share => share.amount);
}

test('period: random splits agree with an independent exact calculation and always add up', () => {
  const random = lcg(11);
  const day = n => new Date(Date.parse('2026-01-01') + n * 86400000).toISOString().slice(0, 10);
  for (let i = 0; i < 300; i++) {
    const n = 2 + Math.floor(random() * 4);
    const split = random() < 0.5 ? equal(Array.from({ length: n }, (_, k) => k + 1)) : randomPercent(random, n);
    const length = 1 + Math.floor(random() * 700);
    const period = { from: day(0), to: day(length - 1) };
    const stays = {};
    for (const id of split.members) {
      const a = Math.floor(random() * (length + 60)) - 30;
      const b = a + Math.floor(random() * length);
      stays[id] = { moved_in: random() < 0.3 ? null : day(a), moved_out: random() < 0.3 ? null : day(b) };
    }
    const amount = Math.floor(random() * 2000000);
    const paidBy = 1 + Math.floor(random() * (n + 1));
    const result = computeShares({ amount, paidBy, split, period, stays });
    assert.equal(result.ok, true);
    assert.equal(sum(result.shares), amount, 'the shares add up to the amount');
    assert.ok(result.shares.every(share => share.amount >= 0 && Number.isInteger(share.amount)));
    assert.deepEqual(amounts(result), reference(amount, paidBy, split, period, stays), JSON.stringify({ amount, paidBy, split, period, stays }));
  }
});

test('period: the largest period and amount stay exact', () => {
  const period = { from: '2020-01-01', to: '2030-01-07' };
  const split = { mode: 'percent', members: [1, 2, 3], percent: { 1: 33, 2: 33, 3: 34 } };
  const stays = { 1: stayed('2022-02-02', '2028-08-08'), 2: stayed('2021-03-03'), 3: stayed(null, '2025-05-05') };
  const result = computeShares({ amount: MAX_AMOUNT, paidBy: 3, split, period, stays });
  assert.equal(sum(result.shares), MAX_AMOUNT);
  assert.deepEqual(amounts(result), reference(MAX_AMOUNT, 3, split, period, stays));
});
