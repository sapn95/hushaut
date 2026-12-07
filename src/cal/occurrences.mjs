// The occurrences of a repeating event. Pure code: no database, no clock, so
// the store and the feed expand a series the same way.
//
// An event is stored as wall-clock days and times. Occurrence n is worked out
// from the start day and n alone, never from the previous occurrence. A month
// that is too short for the day (the 31st in February, 29 February in a
// common year) takes its last day for that one occurrence, and the next one
// goes back to the stored day, so nothing is skipped and nothing drifts.
import { addDays, zonedToUtc } from './zone.mjs';

/** The repetitions an event may have. Checked in code, so the list can grow. */
export const RECURRENCES = ['none', 'weekly', 'monthly', 'yearly'];

const parts = day => day.split('-').map(Number);

/** Days since 1970-01-01 of a `YYYY-MM-DD` day. */
const dayNumber = day => {
  const [year, month, date] = parts(day);
  return Date.UTC(year, month - 1, date) / 86_400_000;
};

/** The whole days from `from` to `to` (negative when `to` is earlier). */
export const daysBetween = (from, to) => dayNumber(to) - dayNumber(from);

const monthLength = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

const ymd = (year, month, date) => `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`;

/** The start day of occurrence `n` (0 is the stored start day). */
function startOf(event, n) {
  const [year, month, date] = parts(event.start_day);
  switch (event.recurrence) {
    case 'weekly':
      return addDays(event.start_day, 7 * n);
    case 'monthly': {
      const index = month - 1 + n;
      const y = year + Math.floor(index / 12);
      const m = (index % 12) + 1;
      return ymd(y, m, Math.min(date, monthLength(y, m)));
    }
    case 'yearly':
      return ymd(year + n, month, Math.min(date, monthLength(year + n, month)));
    default:
      return event.start_day;
  }
}

/**
 * A lower bound for the first occurrence that can still touch `from`, so an
 * event that started years ago is not walked through from its first day. A
 * bound that is a little too low is safe: the loop skips what ends too early.
 */
function firstIndex(event, from, span) {
  switch (event.recurrence) {
    case 'weekly':
      return Math.max(0, Math.floor((daysBetween(event.start_day, from) - span) / 7));
    case 'monthly': {
      const [sy, sm] = parts(event.start_day);
      const [fy, fm] = parts(from);
      return Math.max(0, (fy * 12 + fm) - (sy * 12 + sm) - 1);
    }
    case 'yearly':
      return Math.max(0, parts(from)[0] - parts(event.start_day)[0] - 1);
    default:
      return 0;
  }
}

/**
 * The occurrences of `event` that touch the days `from` to `to` (both
 * inclusive, `YYYY-MM-DD`), oldest first. `event` needs `start_day`,
 * `start_time`, `end_day`, `end_time`, `recurrence` and `recur_until`. Every
 * occurrence is `{ start_day, start_time, end_day, end_time }`; the length in
 * days and the times are those of the event. `recur_until` is the last day an
 * occurrence may start on.
 */
export function expand(event, from, to) {
  const span = daysBetween(event.start_day, event.end_day);
  const repeats = event.recurrence !== 'none';
  const found = [];
  for (let n = firstIndex(event, from, span); ; n += 1) {
    const start = startOf(event, n);
    // Starts only move forward, so the first one past a limit ends the search.
    if (start > to || (event.recur_until && start > event.recur_until)) break;
    const end = addDays(start, span);
    if (end >= from) found.push({ start_day: start, start_time: event.start_time, end_day: end, end_time: event.end_time });
    if (!repeats) break;
  }
  return found;
}

/**
 * One occurrence as the feed writes it. An all-day one is
 * `{ allDay: true, startDay, endDayExclusive }` (the end a calendar client
 * wants, one day after the last). A timed one is `{ allDay: false, start,
 * end }`, two Dates: each time goes through the zone on its own date, so
 * 07:00 stays 07:00 on the wall clock across a clock change.
 */
export function instants(occurrence, timeZone) {
  if (occurrence.start_time === null) {
    return { allDay: true, startDay: occurrence.start_day, endDayExclusive: addDays(occurrence.end_day, 1) };
  }
  const start = zonedToUtc(occurrence.start_day, occurrence.start_time, timeZone);
  const end = zonedToUtc(occurrence.end_day, occurrence.end_time, timeZone);
  // A start inside the spring gap lands after the clock change, so an end at
  // 03:00 can come out earlier. An end before its start is invalid iCalendar:
  // the entry gets no length instead.
  return { allDay: false, start, end: end < start ? start : end };
}
