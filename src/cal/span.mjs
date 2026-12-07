// On which days an occurrence is shown, and what each day says about it. Pure
// code, shared by the month view, the agenda and the day panel, so that all
// three agree. The feed does not use it: it writes the exact start and end.
import { addDays } from './zone.mjs';
import { daysBetween } from './occurrences.mjs';

/**
 * A timed event that ends on the next day before this time is one evening, not
 * two days: a person who plans "16:00 to 02:00" does not think of the
 * Wednesday. From this time on the morning counts as a day of its own.
 */
export const NEXT_DAY_FROM = '06:00';

/** An evening starts at noon at the earliest: an event that starts in the morning and ends the next morning lasts about a day. */
export const EVENING_FROM = '12:00';

/**
 * Whether a timed occurrence runs past midnight and ends early enough to belong
 * to its start day alone. It must also start at noon or later, and so end before
 * it started on the clock: otherwise it lasts about a day or more ("00:30 to
 * 05:00 the next day" is 28.5 hours, "06:00 to 05:59" almost 24) and the person
 * is busy on the second day too.
 */
export function isOvernight(o) {
  return o.start_time !== null && o.end_time !== null && o.end_day === addDays(o.start_day, 1)
    && o.end_time < NEXT_DAY_FROM && o.start_time >= EVENING_FROM;
}

/** The last day an occurrence is shown on: its start day for an overnight one, else its end day. */
export const lastDay = o => (isOvernight(o) ? o.start_day : o.end_day);

/**
 * What an occurrence is on `day`, one of the days it is shown on:
 * `kind` is `all_day`, `range` (one day, start and end), `overnight` (starts on
 * this day, ends early on the next), `from` (the first day of a longer one),
 * `through` (a day in the middle) or `until` (the last day). `edge` is
 * `single`, `start`, `middle` or `end`, the place of the day in the span, and
 * `index` and `total` count its days from 1.
 */
export function partOn(o, day) {
  const last = lastDay(o);
  const total = daysBetween(o.start_day, last) + 1;
  const index = daysBetween(o.start_day, day) + 1;
  const edge = total === 1 ? 'single' : index === 1 ? 'start' : index === total ? 'end' : 'middle';
  if (o.start_time === null) return { kind: 'all_day', edge, index, total };
  if (total === 1) return { kind: isOvernight(o) ? 'overnight' : 'range', edge, index, total };
  return { kind: edge === 'start' ? 'from' : edge === 'end' ? 'until' : 'through', edge, index, total };
}
