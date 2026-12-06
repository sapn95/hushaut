// Who takes part in an expense and how much each person carries. This file
// runs unchanged in the browser, where it drives the live preview of a form,
// and on the server, which always computes the shares itself. It has no DOM
// and no Node API, and the only import is its sibling.
import { MAX_AMOUNT } from './money.js';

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
 */
export function computeShares({ amount, paidBy, split }) {
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > MAX_AMOUNT) return refuse('error.expense.amount');
  if (!isId(paidBy)) return refuse('error.expense.paid_by');
  const checked = normalizeSplit(split);
  if (!checked.ok) return checked;
  const { mode, members } = checked.split;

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
 * What an expense does to one person's balance: the amount if they paid,
 * minus their share. Positive means the others owe them.
 */
export function effectFor(member, { amount, paidBy, shares }) {
  const own = shares.find(share => share.member === member)?.amount ?? 0;
  return (member === paidBy ? amount : 0) - own;
}
