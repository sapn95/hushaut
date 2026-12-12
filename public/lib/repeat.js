// Repeating entries and the year view. Both live here because the booking on
// the server and the projection that a page may draw must agree on what a due
// day is. Like split.js, this file runs unchanged in the browser and on the
// server: no DOM, no Node API, and its only imports are its siblings.
import { addMonths, dayFromNumber, dayInMonth, dayNumber, daysInMonth, isDay } from './period.js';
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
  'error.repeat.period_of',
  'error.repeat.weekend',
];

/**
 * What an entry does when its due day falls on a Saturday or a Sunday: `on`
 * books on that day anyway (what every entry did before 0.6.0), `before` on the
 * Friday before, `after` on the Monday after.
 */
export const WEEKEND_RULES = ['on', 'before', 'after'];

/**
 * The day a booking is made on for the nominal due day `day`. A weekday stays.
 * A shift never leaves the month of the nominal day: when the Friday before
 * the 1st or the Monday after the last day would be in the next or the last
 * month, the nearest weekday inside the month in the other direction is
 * taken. A booking therefore stays in its month, in its period and in the
 * months of the year view, and the open month cannot swallow it.
 * The nominal day (after the month-end clamp) is what the booking is keyed by.
 */
export function shiftWeekend(day, rule) {
  const weekday = ((dayNumber(day) + 4) % 7 + 7) % 7; // 1970-01-01 was a Thursday; 0 is Sunday.
  if ((weekday !== 0 && weekday !== 6) || !(rule === 'before' || rule === 'after')) return day;
  const toFriday = weekday === 6 ? -1 : -2;
  const toMonday = weekday === 6 ? 2 : 1;
  const move = by => dayFromNumber(dayNumber(day) + by);
  const wanted = move(rule === 'before' ? toFriday : toMonday);
  if (wanted.slice(0, 7) === day.slice(0, 7)) return wanted;
  return move(rule === 'before' ? toMonday : toFriday);
}

/** Reads the `weekend` a caller sent: absent, null or empty is `on`. Returns `{ ok: true, value }` or `{ ok: false, key }`. */
export function checkWeekend(input) {
  if (input === undefined || input === null || input === '') return { ok: true, value: 'on' };
  return WEEKEND_RULES.includes(input) ? { ok: true, value: input } : { ok: false, key: 'error.repeat.weekend' };
}

/**
 * Which time a booking of a repeating expense is for: `same`, the calendar
 * month of its due day, or `next`, the month after it (rent is paid on the
 * 25th for the month that follows). None is `null`, a booking without a period.
 */
export const PERIOD_OFS = ['same', 'next'];

/**
 * Reads the `period_of` a caller sent. Absent, null, an empty text and `none`
 * all mean none. Returns `{ ok: true, value }` (`null`, `same` or `next`) or
 * `{ ok: false, key }`.
 */
export function checkPeriodOf(input) {
  if (input === undefined || input === null || input === '' || input === 'none') return { ok: true, value: null };
  return PERIOD_OFS.includes(input) ? { ok: true, value: input } : { ok: false, key: 'error.repeat.period_of' };
}

/**
 * The period of the booking made on `day` for an entry with this `periodOf`,
 * as `{ from, to }` (whole days of one calendar month), or null for none. The
 * one function that booking and projection share, like `dueDays`.
 */
export function bookingPeriod(day, periodOf) {
  if (!PERIOD_OFS.includes(periodOf)) return null;
  const month = periodOf === 'next' ? addMonths(day.slice(0, 7), 1) : day.slice(0, 7);
  return { from: `${month}-01`, to: `${month}-${String(daysInMonth(month)).padStart(2, '0')}` };
}

const monthIndex = month => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;

/**
 * Reads the schedule fields of an entry: `{ first_day, last_day, day_of_month,
 * interval_months, weekend }` (`weekend` missing is `on`). A missing `day_of_month` is the day of the month of the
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
  const weekend = checkWeekend(fields.weekend);
  if (!weekend.ok) return { ok: false, field: 'weekend', key: weekend.key };
  return { ok: true, schedule: { first_day: first, last_day: last, day_of_month: dayOfMonth, interval_months: interval, weekend: weekend.value } };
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

/**
 * The bookings of an entry whose booking day lies in `from` to `to`, both
 * inclusive: `[{ due_day, day }]`, in order. `due_day` is the nominal due day
 * (the day of the month cut to the length of the month, then nothing else): it
 * is what a booking is keyed by, so changing the weekend rule later never
 * makes a booked due day look new. `day` is where the booking falls after the
 * weekend rule. The first and the last day of the entry bound the nominal day,
 * `from` and `to` the booking day. A shift stays inside its month, so only the
 * months of `from` to `to` need walking.
 */
export function dueBookings(entry, from, to) {
  if (from > to) return [];
  const out = [];
  for (const dueDay of dueDays(entry, `${from.slice(0, 7)}-01`, `${to.slice(0, 7)}-31`)) {
    const day = shiftWeekend(dueDay, entry.weekend);
    if (day >= from && day <= to) out.push({ due_day: dueDay, day });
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

  // A booking: its amount is paid on its day, and what each person owes falls
  // on the months of its period when it has one (a real expense, or the rent
  // paid ahead), else on the month of the day. Real and projected rows go
  // through the same lines, so a projection cannot differ from a booking.
  const book = (row, planned) => {
    add(row.day.slice(0, 7), row.paid_by, 'paid', row.amount, planned);
    if (!row.period) {
      for (const share of row.shares) add(row.day.slice(0, 7), share.member, 'owed', share.amount, planned);
      return;
    }
    const cut = spreadShares({ paidBy: row.paid_by, split: row.split, period: row.period, stays: { ...stays, ...row.stays }, shares: row.shares });
    // A split that no longer reads (a hand edit) is left out rather than guessed.
    if (cut.ok) for (const { member, months: parts } of cut.spread) for (const part of parts) add(part.month, member, 'owed', part.amount, planned);
  };

  for (const expense of expenses) book(expense, false);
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
    // A booking for the next month that falls due in the month before the year still costs in its first month.
    const reach = entry.period_of === 'next' ? `${addMonths(yearStart.slice(0, 7), -1)}-01` : yearStart;
    let lo = from > reach ? from : reach;
    if (entry.skip_before && entry.skip_before > lo) lo = entry.skip_before;
    const taken = new Set(entry.booked);
    for (const { due_day: dueDay, day } of dueBookings(entry, lo, `${year}-12-31`)) {
      if (taken.has(dueDay)) continue;
      if (entry.kind === 'settlement') {
        add(day.slice(0, 7), entry.from_member, 'sent', entry.amount, true);
        add(day.slice(0, 7), entry.to_member, 'received', entry.amount, true);
      } else {
        // The same period the booking will get, so that a rent paid on the 25th for the next month is projected as such.
        // The period comes from the nominal month, never from the day a weekend rule moved the booking to.
        const period = bookingPeriod(dueDay, entry.period_of);
        if (entry.direct) {
          // Each person pays their own part: the same rows the store books, so a person's `paid` and `owed` rise together and the balance does not move.
          const cut = computeShares({ amount: entry.amount, paidBy: entry.paid_by, split: entry.split, period, stays });
          for (const part of cut.ok ? cut.shares.filter(share => share.amount > 0) : []) {
            const own = { mode: 'equal', members: [part.member] };
            const computed = computeShares({ amount: part.amount, paidBy: part.member, split: own, period, stays });
            if (computed.ok) book({ day, paid_by: part.member, amount: part.amount, split: own, period, shares: computed.shares }, true);
          }
          continue;
        }
        const computed = computeShares({ amount: entry.amount, paidBy: entry.paid_by, split: entry.split, period, stays });
        if (computed.ok) book({ day, paid_by: entry.paid_by, amount: entry.amount, split: entry.split, period, shares: computed.shares }, true);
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

/**
 * What the running templates add up to per month, for the fixed-costs page.
 * `entries` are the stored entries (`status`, `kind`, `amount`, `split`,
 * `interval_months`, `approx`, `direct`, `paid_by`); `viewer` is the member
 * looking. Only running expense entries count: a paused or ended one costs
 * nothing now, and a standing order moves money between people and is no
 * cost. A template's month is its amount over its interval (yearly by 12,
 * quarterly by 3, and so on), rounded to whole Rappen for each template, so
 * the lines of a page add up to its total. The person's part is their share of
 * that rounded month, so the parts of all people add up to it.
 *
 * Returns `{ household, mine, estimate, entries: [{ id, month, mine, approx,
 * direct }] }`: `estimate` is true when any counted template is approximate
 * (the sums are then estimates), `mine` is 0 for a template the person is not
 * in. A split that does not work out counts for the household only.
 */
export function monthlyTotals(entries, viewer) {
  const lines = [];
  let household = 0;
  let mine = 0;
  let estimate = false;
  for (const entry of entries) {
    if (entry.status !== 'active' || entry.kind !== 'expense') continue;
    const month = Math.round(entry.amount / entry.interval_months);
    // The month is cut between the people, not each person's part rounded on its own, so the parts add up to the month to the Rappen.
    const cut = month > 0 ? computeShares({ amount: month, paidBy: entry.paid_by, split: entry.split }) : { ok: false };
    const own = cut.ok ? cut.shares.find(share => share.member === viewer)?.amount ?? 0 : 0;
    household += month;
    mine += own;
    estimate ||= Boolean(entry.approx);
    lines.push({ id: entry.id, month, mine: own, approx: Boolean(entry.approx), direct: Boolean(entry.direct) });
  }
  return { household, mine, estimate, entries: lines };
}
