// Who takes part in an expense and how much each person carries. This file
// runs unchanged in the browser, where it drives the live preview of a form,
// and on the server, which always computes the shares itself. It has no DOM
// and no Node API, and the only imports are its siblings.
import { MAX_AMOUNT } from './money.js';
import { dayNumber, isDay, monthsOf, stayRange } from './period.js';

/** The ways to split an expense. */
export const SPLIT_MODES = ['equal', 'percent', 'fixed'];

/** The most people one expense can name. A household is small; this is a sanity bound. */
export const MAX_PARTICIPANTS = 20;

/**
 * Every i18n key `normalizeSplit` and `computeShares` can answer with, so a
 * test can check that the text files hold them all.
 */
export const SPLIT_ERROR_KEYS = [
  'error.expense.amount',
  'error.expense.paid_by',
  'error.split.mode',
  'error.split.members',
  'error.split.percent',
  'error.split.percent_sum',
  'error.split.fixed',
  'error.split.fixed_over',
  'error.split.rest',
];

// A member id as the key of a JSON object. A member id matches it, `__proto__`
// and `constructor` never do, and a table is only read at the keys of its
// member ids, so those names never get near a lookup by name.
const ID_KEY = /^[1-9][0-9]{0,14}$/;
const isId = value => Number.isSafeInteger(value) && value >= 1 && ID_KEY.test(String(value));

const refuse = key => ({ ok: false, key });

/** A plain object, not an array and not null. */
const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Reads `input` as a table with exactly the keys `ids`, each holding a value
 * that `valid` accepts, and returns it as a Map from id to value, or null.
 * The table must hold exactly as many keys as there are ids, and each id must
 * be an own key, so a stray key such as `__proto__` leaves one id missing and
 * is refused. A value is read only with `Object.hasOwn` in front of it.
 */
function readTable(input, ids, valid) {
  if (!isRecord(input)) return null;
  const keys = Object.keys(input);
  if (keys.length !== ids.length) return null;
  const table = new Map();
  for (const id of ids) {
    const key = String(id);
    if (!Object.hasOwn(input, key) || !valid(input[key])) return null;
    table.set(id, input[key]);
  }
  return table;
}

/**
 * Checks a split and returns `{ ok: true, split }` with a clean copy, or
 * `{ ok: false, key }`. The copy has its members sorted, only the fields of
 * its mode and no inherited or stray property, so it can be stored as it is.
 */
export function normalizeSplit(input) {
  if (!isRecord(input) || !SPLIT_MODES.includes(input.mode)) return refuse('error.split.mode');
  const given = input.members;
  if (!Array.isArray(given) || given.length < 1 || given.length > MAX_PARTICIPANTS || !given.every(isId)) return refuse('error.split.members');
  const members = [...given].sort((a, b) => a - b);
  // After sorting, a repeated id sits next to its twin.
  if (members.some((id, i) => i > 0 && id === members[i - 1])) return refuse('error.split.members');

  if (input.mode === 'equal') return { ok: true, split: { mode: 'equal', members } };

  if (input.mode === 'percent') {
    const table = readTable(input.percent, members, v => Number.isInteger(v) && v >= 0 && v <= 100);
    if (!table) return refuse('error.split.percent');
    let sum = 0;
    for (const id of members) sum += table.get(id);
    if (sum !== 100) return refuse('error.split.percent_sum');
    return { ok: true, split: { mode: 'percent', members, percent: Object.fromEntries(members.map(id => [String(id), table.get(id)])) } };
  }

  const rest = input.rest;
  if (!isId(rest) || !members.includes(rest)) return refuse('error.split.rest');
  const typed = members.filter(id => id !== rest);
  const table = readTable(input.fixed, typed, v => Number.isSafeInteger(v) && v >= 0 && v <= MAX_AMOUNT);
  if (!table) return refuse('error.split.fixed');
  return { ok: true, split: { mode: 'fixed', members, fixed: Object.fromEntries(typed.map(id => [String(id), table.get(id)])), rest } };
}

/**
 * The share of each person, as `{ ok: true, shares: [{ member, amount }] }` in
 * ascending member order and summing exactly to `amount`, or
 * `{ ok: false, key }`. `split` goes through `normalizeSplit` first, so a
 * caller needs no second check.
 *
 * Equal and percent: each share is the amount times the weight over the
 * total, rounded down, the weight being 1 or the percent. The Rappen left
 * over go to the payer when the payer takes part with a weight above 0, and
 * otherwise to the member with the largest weight (the lowest id on a tie),
 * so that a person who typed 0 % is not charged by rounding.
 * Fixed: what was typed, and the rest to `rest`.
 *
 * With a `period` ({ from, to }, as `normalizePeriod` returns it) and the
 * `stays` of the members ({ '<id>': { moved_in, moved_out } }, each a day or
 * null), the amount is spread over the days of the period instead, see
 * `computeByDay`. Each share then also says `days`, the days of the period the
 * member was in the household. A fixed split may carry a period too: the typed
 * amounts are then for the whole period, they are checked exactly as without
 * one, and no stay changes them (the people typed those sums on purpose), so
 * its shares have no `days`. Only `spreadShares` uses the period of a fixed split.
 */
export function computeShares({ amount, paidBy, split, period, stays }) {
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > MAX_AMOUNT) return refuse('error.expense.amount');
  if (!isId(paidBy)) return refuse('error.expense.paid_by');
  const checked = normalizeSplit(split);
  if (!checked.ok) return checked;
  const { mode, members } = checked.split;

  // A fixed split ignores the period and the stays here: its amounts are what was typed.
  if (period && mode !== 'fixed') return computeByDay({ amount, paidBy, split: checked.split, period, stays });

  if (mode === 'fixed') {
    const { fixed, rest } = checked.split;
    let typed = 0;
    for (const id of members) if (id !== rest) typed += fixed[String(id)];
    if (typed > amount) return refuse('error.split.fixed_over');
    return { ok: true, shares: members.map(member => ({ member, amount: member === rest ? amount - typed : fixed[String(member)] })) };
  }

  const weight = id => (mode === 'equal' ? 1 : checked.split.percent[String(id)]);
  const total = mode === 'equal' ? members.length : 100;
  const shares = members.map(member => ({ member, amount: Math.floor(amount * weight(member) / total) }));
  const left = amount - shares.reduce((sum, share) => sum + share.amount, 0);
  if (left > 0) {
    let target = paidBy;
    if (!members.includes(paidBy) || weight(paidBy) === 0) {
      // Strictly greater, so the lowest id wins a tie.
      target = members[0];
      for (const id of members) if (weight(id) > weight(target)) target = id;
    }
    shares.find(share => share.member === target).amount += left;
  }
  return { ok: true, shares };
}

/**
 * Greatest common divisor and least common multiple of two positive BigInts,
 * for the common denominator of `computeByDay`.
 */
function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

/**
 * Walks the days of a period and says who carries each. Returns
 * `{ ok: false, key }`, or `{ ok: true, days, rows, count, denominator, carried }`:
 * `days` maps a member to the days of the period they were in the household,
 * `rows` holds for each day the list `[id, weight, total]` of those who carry
 * it (the total is the sum of the weights of that day), `carried` maps a
 * member to what they carry of the whole period in units of 1 / `denominator`
 * of a day (BigInt), and `count` is the number of days.
 *
 * Each day of the period carries amount / days. That day is shared by the
 * members who were in the household on it, each weighted by the split mode (1
 * for equal, the percent for percent). When nobody was there, or only people
 * with 0 %, the payer carries the day if the payer is a member of the split,
 * and otherwise all members share it by their weight.
 */
function analyse({ paidBy, split, period, stays }) {
  const { mode, members } = split;
  const base = id => (mode === 'equal' ? 1 : split.percent[String(id)]);

  // The stays must be given for every member, each as a day or null.
  const dayOrNull = value => value === null || isDay(value);
  if (!isRecord(stays)) return refuse('error.split.members');
  const ranges = new Map();
  const days = new Map();
  for (const id of members) {
    const stay = Object.hasOwn(stays, String(id)) ? stays[String(id)] : null;
    if (!isRecord(stay) || !dayOrNull(stay.moved_in) || !dayOrNull(stay.moved_out)) return refuse('error.split.members');
    const range = stayRange(period, stay);
    ranges.set(id, range);
    days.set(id, range ? range[1] - range[0] + 1 : 0);
  }

  const first = dayNumber(period.from);
  const count = dayNumber(period.to) - first + 1;
  const payerTakesPart = members.includes(paidBy);
  const rows = [];
  for (let day = first; day < first + count; day++) {
    const present = members.filter(id => ranges.get(id) && ranges.get(id)[0] <= day && day <= ranges.get(id)[1] && base(id) > 0);
    if (present.length > 0) {
      const total = present.reduce((sum, id) => sum + base(id), 0);
      rows.push(present.map(id => [id, base(id), total]));
    } else if (payerTakesPart) {
      rows.push([[paidBy, 1, 1]]);
    } else {
      // Equal gives n and percent gives 100, so the total is never 0 here.
      const total = members.reduce((sum, id) => sum + base(id), 0);
      rows.push(members.map(id => [id, base(id), total]));
    }
  }

  // The days are grouped by their total weight W, and a member's part of a day
  // is weight / W. The fractions get the common denominator D, the least
  // common multiple of the W that occur, so that the sums are exact integers.
  const totals = new Set(rows.flatMap(row => row.map(([, , total]) => total)));
  let denominator = 1n;
  for (const total of totals) denominator = denominator / gcd(denominator, BigInt(total)) * BigInt(total);
  const carried = new Map(members.map(id => [id, 0n]));
  for (const row of rows) {
    for (const [id, weight, total] of row) carried.set(id, carried.get(id) + BigInt(weight) * (denominator / BigInt(total)));
  }
  return { ok: true, days, rows, count, denominator, carried };
}

/**
 * The shares of an expense for a period, as `computeShares` answers: the
 * amount times what each member carries over the whole carried sum, rounded
 * down. The carried values add up to count * denominator, so the shares add
 * up to the amount before rounding. The Rappen left over go by the rule of the
 * plain split: to the payer when the payer carries part of the amount, and else
 * to the member who carries the most, the lowest id on a tie.
 */
function computeByDay({ amount, paidBy, split, period, stays }) {
  const { members } = split;
  const walked = analyse({ paidBy, split, period, stays });
  if (!walked.ok) return walked;
  const { days, count, denominator, carried } = walked;
  const whole = BigInt(count) * denominator;
  const shares = members.map(member => ({ member, amount: Number(BigInt(amount) * carried.get(member) / whole), days: days.get(member) }));
  const left = amount - shares.reduce((sum, share) => sum + share.amount, 0);
  if (left > 0) {
    let target = paidBy;
    if (!members.includes(paidBy) || carried.get(paidBy) === 0n) {
      target = members[0];
      for (const id of members) if (carried.get(id) > carried.get(target)) target = id;
    }
    shares.find(share => share.member === target).amount += left;
  }
  return { ok: true, shares };
}

/**
 * How the stored shares of a period expense fall on the months of its period:
 * `{ ok: true, spread: [{ member, months: [{ month, amount }] }] }`, the
 * months in order and each member's months adding up to their share exactly.
 *
 * A member's share is cut in proportion to what they carry on each day of the
 * month (the same day table the shares came from), by cumulative rounding: the
 * running total at the end of a month is the share times the carried part so
 * far, rounded down, and a month is the difference. Rounding is thus never
 * lost and never added twice. A member whose stays were changed since the
 * booking so that they carry nothing now, but have a share, is cut by plain
 * days: the stored share is what counts, and saving the expense again
 * recalculates it.
 */
export function spreadShares({ paidBy, split, period, stays, shares }) {
  const checked = normalizeSplit(split);
  if (!checked.ok) return checked;
  // Each fixed amount is for the whole period and is spread evenly over its
  // days: no stay is looked at, so nothing needs walking.
  const fixed = checked.split.mode === 'fixed';
  const walked = fixed ? null : analyse({ paidBy, split: checked.split, period, stays });
  if (walked && !walked.ok) return walked;
  const { rows, denominator, carried } = walked ?? {};
  const first = dayNumber(period.from);
  const cuts = monthsOf(period);
  const spread = [];
  for (const { member, amount } of shares) {
    const weights = cuts.map(cut => {
      if (fixed || (carried.get(member) ?? 0n) === 0n) return BigInt(cut.last - cut.first + 1);
      let sum = 0n;
      for (let day = cut.first; day <= cut.last; day++) {
        for (const [id, weight, total] of rows[day - first]) if (id === member) sum += BigInt(weight) * (denominator / BigInt(total));
      }
      return sum;
    });
    const whole = weights.reduce((sum, w) => sum + w, 0n);
    let running = 0n;
    let given = 0;
    const months = cuts.map((cut, index) => {
      running += weights[index];
      const upTo = whole === 0n ? 0 : Number(BigInt(amount) * running / whole);
      const part = upTo - given;
      given = upTo;
      return { month: cut.month, amount: part };
    });
    spread.push({ member, months });
  }
  return { ok: true, spread };
}

/**
 * What an expense does to one person's balance: the amount if they paid,
 * minus their share. Positive means the others owe them.
 */
export function effectFor(member, { amount, paidBy, shares }) {
  const own = shares.find(share => share.member === member)?.amount ?? 0;
  return (member === paidBy ? amount : 0) - own;
}
