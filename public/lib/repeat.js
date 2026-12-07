// Repeating entries and the year view. Both live here because the booking on
// the server and the projection that a page may draw must agree on what a due
// day is. Like split.js, this file runs unchanged in the browser and on the
// server: no DOM, no Node API, and its only imports are its siblings.
import { addMonths, dayInMonth, isDay } from './period.js';
import { computeShares, spreadShares } from './split.js';

/** The gaps between two due months an entry may have: monthly up to yearly. */
export const INTERVALS = [1, 2, 3, 4, 6, 12];

/** The kinds of repeating entry. */
export const REPEAT_KINDS = ['expense', 'settlement'];

/** Every i18n key `checkSchedule` can answer with. */
export const REPEAT_ERROR_KEYS = [
  'error.repeat.first_day',
  'error.repeat.last_day',
  'error.repeat.day_of_month',
  'error.repeat.interval',
];

const monthIndex = month => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;

/**
 * Reads the schedule fields of an entry: `{ first_day, last_day, day_of_month,
 * interval_months }`. A missing `day_of_month` is the day of the month of the
 * first day, a missing interval is 1 and a missing `last_day` is open.
 * Returns `{ ok: true, schedule }` with a clean copy, or `{ ok: false, field, key }`.
 */
export function checkSchedule(input) {
  const fields = typeof input === 'object' && input !== null ? input : {};
  const { first_day: first } = fields;
  if (!isDay(first)) return { ok: false, field: 'first_day', key: 'error.repeat.first_day' };
  const last = fields.last_day === undefined || fields.last_day === null || fields.last_day === '' ? null : fields.last_day;
  if (last !== null && (!isDay(last) || last < first)) return { ok: false, field: 'last_day', key: 'error.repeat.last_day' };
  const dayOfMonth = fields.day_of_month === undefined || fields.day_of_month === null ? Number(first.slice(8, 10)) : fields.day_of_month;
  if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) return { ok: false, field: 'day_of_month', key: 'error.repeat.day_of_month' };
  const interval = fields.interval_months === undefined || fields.interval_months === null ? 1 : fields.interval_months;
  if (!INTERVALS.includes(interval)) return { ok: false, field: 'interval_months', key: 'error.repeat.interval' };
  return { ok: true, schedule: { first_day: first, last_day: last, day_of_month: dayOfMonth, interval_months: interval } };
}

/**
 * The due days of an entry from `from` to `to`, both inclusive, in order. The
 * entry holds `first_day`, `last_day` (or null), `day_of_month` and
 * `interval_months`. The due months are the month of the first day and every
 * `interval_months` after it; in each, the due day is the day of the month,
 * cut to the length of the month. A due day before the first day or after the
 * last day is no due day. A paused entry and a `skip_before` are the caller's
 * business: this is only the calendar.
 */
export function dueDays(entry, from, to) {
  const lo = from > entry.first_day ? from : entry.first_day;
  const hi = entry.last_day && entry.last_day < to ? entry.last_day : to;
  const out = [];
  if (lo > hi) return out;
  const anchor = entry.first_day.slice(0, 7);
  const step = entry.interval_months;
  // Jump to the last due month that is not after the month of `lo`, so that a
  // year view of 2030 for an entry from 2026 does not walk four years.
  const behind = Math.max(0, monthIndex(lo.slice(0, 7)) - monthIndex(anchor));
  // Counted in months, not compared as text: past 9999-12 the text "10000-01"
  // sorts before "9999-12" and the walk would never end.
  const end = monthIndex(hi.slice(0, 7));
  for (let offset = Math.floor(behind / step) * step; monthIndex(anchor) + offset <= end; offset += step) {
    const month = addMonths(anchor, offset);
    const day = dayInMonth(month, entry.day_of_month);
    if (day >= lo && day <= hi) out.push(day);
  }
  return out;
}

const zero = () => ({ owed: 0, paid: 0, sent: 0, received: 0 });
const FIELDS = ['owed', 'paid', 'sent', 'received'];

/**
 * The year view: for each month of `year` and each member, what is owed (the
 * cost the member carries in that month), what the member paid for others,
 * and what was sent and received as settlements.
 *
 * Real rows count where they belong. A period expense counts in the months
 * its days fall in (its stored shares, cut by `spreadShares`), not in the
 * month of its booking; its `paid` stays in the month it was paid. The future
 * is projected from the repeating entries: every due day of the year that has
 * no booked row yet (`entry.booked` lists the due days that have one, deleted
 * ones too) is treated as a booking made on that day. Such an amount is also
 * counted in `planned`, so a page can show it differently. A paused entry adds
 * nothing, an ended entry stops at its last day, and nothing before `from`
 * (the first day of the open month) or before the entry's `skip_before` is
 * projected, because the app never books there.
 *
 * Input: `year`; `today` (a day); `members`, `[{ id, moved_in, moved_out }]`, all of
 * them because the stays weigh a period; `shown`, the ids that get a row even
 * with nothing in it (default: all);
 * `expenses`, live rows with `amount, paid_by, day, split, period, shares`;
 * `settlements`, live rows; `entries`, each with the fields of a repeating row
 * and `booked`; `from`, a day.
 *
 * Output: `{ year, today, months: [{ month, status, members: [{ member, owed,
 * paid, sent, received, planned }], total }], members: [...] }`, where `status`
 * is `past`, `current` or `future` by the calendar, `total` sums the month,
 * and the last `members` list holds the sums of the year.
 */
export function buildYear({ year, today, members, shown, expenses, settlements, entries, from }) {
  const months = Array.from({ length: 12 }, (_, index) => `${String(year).padStart(4, '0')}-${String(index + 1).padStart(2, '0')}`);
  const cells = months.map(() => new Map());
  const cell = (month, id) => {
    const row = cells[months.indexOf(month)];
    if (!row.has(id)) row.set(id, { member: id, ...zero(), planned: zero() });
    return row.get(id);
  };
  const add = (month, id, field, amount, planned) => {
    if (!months.includes(month)) return;
    const target = cell(month, id);
    target[field] += amount;
    if (planned) target.planned[field] += amount;
  };
  for (const id of shown ?? members.map(m => m.id)) for (const month of months) cell(month, id);
  const stays = Object.fromEntries(members.map(m => [String(m.id), { moved_in: m.moved_in ?? null, moved_out: m.moved_out ?? null }]));

  const book = (row, planned, shares) => {
    add(row.day.slice(0, 7), row.paid_by, 'paid', row.amount, planned);
    for (const share of shares) add(row.day.slice(0, 7), share.member, 'owed', share.amount, planned);
  };

  for (const expense of expenses) {
    if (!expense.period) {
      book(expense, false, expense.shares);
      continue;
    }
    add(expense.day.slice(0, 7), expense.paid_by, 'paid', expense.amount, false);
    const cut = spreadShares({ paidBy: expense.paid_by, split: expense.split, period: expense.period, stays: { ...stays, ...expense.stays }, shares: expense.shares });
    // A split that no longer reads (a hand edit) is left out rather than guessed.
    if (cut.ok) for (const { member, months: parts } of cut.spread) for (const part of parts) add(part.month, member, 'owed', part.amount, false);
  }
  for (const settlement of settlements) {
    add(settlement.day.slice(0, 7), settlement.from_member, 'sent', settlement.amount, false);
    add(settlement.day.slice(0, 7), settlement.to_member, 'received', settlement.amount, false);
  }

  const yearStart = `${year}-01-01`;
  const inactive = new Set(members.filter(m => m.active === 0).map(m => m.id));
  for (const entry of entries) {
    if (entry.paused) continue;
    // The store books nothing while a person of the entry is inactive, so nothing is planned either.
    const people = entry.kind === 'settlement' ? [entry.from_member, entry.to_member] : [entry.paid_by, ...entry.split.members];
    if (people.some(id => inactive.has(id))) continue;
    let lo = from > yearStart ? from : yearStart;
    if (entry.skip_before && entry.skip_before > lo) lo = entry.skip_before;
    const taken = new Set(entry.booked);
    for (const day of dueDays(entry, lo, `${year}-12-31`)) {
      if (taken.has(day)) continue;
      if (entry.kind === 'settlement') {
        add(day.slice(0, 7), entry.from_member, 'sent', entry.amount, true);
        add(day.slice(0, 7), entry.to_member, 'received', entry.amount, true);
      } else {
        const computed = computeShares({ amount: entry.amount, paidBy: entry.paid_by, split: entry.split });
        if (computed.ok) book({ day, paid_by: entry.paid_by, amount: entry.amount }, true, computed.shares);
      }
    }
  }

  // A person who has activity but is not in `members` (somebody removed from
  // the list) still gets a row in every month, so the rows line up.
  const ids = [...new Set(cells.flatMap(row => [...row.keys()]))].sort((a, b) => a - b);
  for (const id of ids) for (const month of months) cell(month, id);

  const thisMonth = today.slice(0, 7);
  const sum = rows => {
    const total = { ...zero(), planned: zero() };
    for (const row of rows) for (const field of FIELDS) {
      total[field] += row[field];
      total.planned[field] += row.planned[field];
    }
    return total;
  };
  const result = months.map((month, index) => {
    const rows = ids.map(id => cells[index].get(id));
    return { month, status: month < thisMonth ? 'past' : month === thisMonth ? 'current' : 'future', members: rows, total: sum(rows) };
  });
  return {
    year,
    today,
    months: result,
    members: ids.map(id => ({ member: id, ...sum(result.map(m => m.members.find(row => row.member === id))) })),
  };
}
