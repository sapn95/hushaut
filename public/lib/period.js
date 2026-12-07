// Days and periods. An expense can be for a period (an electricity bill for a
// year), and a member can have lived in the household for only part of it.
// This file runs unchanged in the browser, where it drives the live preview of
// a form, and on the server. It has no DOM, no Node API and no import, and it
// is the one place that knows what a day is.

/** Every i18n key `normalizePeriod` can answer with. */
export const PERIOD_ERROR_KEYS = [
  'error.period.incomplete',
  'error.period.day',
  'error.period.order',
  'error.period.long',
];

/** The longest period one expense can cover: ten years. */
export const MAX_PERIOD_DAYS = 3660;

const LENGTHS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * True for a real calendar day written `YYYY-MM-DD` with a year from 2000.
 * Worked out by hand and not with `Date`, which would turn 30 February into
 * 2 March and call it a day.
 */
export function isDay(value) {
  const m = typeof value === 'string' ? /^([2-9][0-9]{3})-(0[1-9]|1[0-2])-([0-9]{2})$/.exec(value) : null;
  if (!m) return false;
  const year = Number(m[1]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const length = Number(m[2]) === 2 && leap ? 29 : LENGTHS[Number(m[2]) - 1];
  return Number(m[3]) >= 1 && Number(m[3]) <= length;
}

/**
 * Days since 1970-01-01 of a real day, by integer arithmetic on the civil
 * calendar. `Date` is left out so that the answer cannot depend on a time zone
 * or a clock change. The caller has checked the day with `isDay`.
 */
export function dayNumber(day) {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const date = Number(day.slice(8, 10));
  // March is the first month of the shifted year, so the leap day is its last.
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + date - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/**
 * The day `YYYY-MM-DD` of a day number, the inverse of `dayNumber`, by the
 * same integer arithmetic on the civil calendar and with no `Date` in it.
 */
export function dayFromNumber(number) {
  const z = number + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const date = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`;
}

const empty = value => value === null || value === undefined || value === '';

/**
 * Reads `input` as `{ from, to }`, both inclusive, or as no period at all.
 * Returns `{ ok: true, period }` with a clean copy (or null for none), or
 * `{ ok: false, key }`.
 */
export function normalizePeriod(input) {
  if (empty(input)) return { ok: true, period: null };
  if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, key: 'error.period.day' };
  const { from, to } = input;
  if (empty(from) && empty(to)) return { ok: true, period: null };
  if (empty(from) || empty(to)) return { ok: false, key: 'error.period.incomplete' };
  if (!isDay(from) || !isDay(to)) return { ok: false, key: 'error.period.day' };
  if (from > to) return { ok: false, key: 'error.period.order' };
  if (periodDays({ from, to }) > MAX_PERIOD_DAYS) return { ok: false, key: 'error.period.long' };
  return { ok: true, period: { from, to } };
}

/** The number of days of a period, both ends counted. */
export const periodDays = ({ from, to }) => dayNumber(to) - dayNumber(from) + 1;

/**
 * The first and the last day number of a stay inside a period, or null when
 * the stay and the period share no day. An empty `moved_in` means there from
 * the start and an empty `moved_out` means still there.
 */
export function stayRange(period, stay) {
  const lo = stay.moved_in && stay.moved_in > period.from ? stay.moved_in : period.from;
  const hi = stay.moved_out && stay.moved_out < period.to ? stay.moved_out : period.to;
  return lo > hi ? null : [dayNumber(lo), dayNumber(hi)];
}

/** The whole days of the period inside the stay, 0 when there are none. */
export function daysInStay(period, stay) {
  const range = stayRange(period, stay);
  return range ? range[1] - range[0] + 1 : 0;
}

const isLeap = year => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);

/** The number of days of a month written `YYYY-MM`. */
export function daysInMonth(month) {
  const year = Number(month.slice(0, 4));
  const number = Number(month.slice(5, 7));
  return number === 2 && isLeap(year) ? 29 : LENGTHS[number - 1];
}

/** The month `count` months after `month` (before it when negative), both as `YYYY-MM`. */
export function addMonths(month, count) {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + count;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/**
 * The day of `month` on which something due "on the `dayOfMonth`th" falls. A
 * month that is too short takes its last day, so the 31st lands on 30 April
 * and on 28 or 29 February.
 */
export function dayInMonth(month, dayOfMonth) {
  return `${month}-${String(Math.min(dayOfMonth, daysInMonth(month))).padStart(2, '0')}`;
}

/**
 * The months a period touches, in order, each with the first and the last day
 * number of the period that lies inside it: `[{ month, first, last }]`. The
 * month spread of an expense is cut along these.
 */
export function monthsOf(period) {
  const first = dayNumber(period.from);
  const last = dayNumber(period.to);
  const out = [];
  const lastMonth = period.to.slice(0, 7);
  // The loop stops at the last month before it steps on: after 9999-12 comes
  // "10000-01", which sorts before "9999-12" as text and would never end.
  for (let month = period.from.slice(0, 7); ; month = addMonths(month, 1)) {
    const start = dayNumber(`${month}-01`);
    out.push({ month, first: Math.max(first, start), last: Math.min(last, start + daysInMonth(month) - 1) });
    if (month >= lastMonth) break;
  }
  return out;
}
