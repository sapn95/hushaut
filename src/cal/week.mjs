// ISO weeks, worked out on plain calendar days. Pure code: no clock and no
// time zone. A week is named by its Monday, `YYYY-MM-DD`, so the same week is
// one text in the database, in the page and in the feed. The household's zone
// only decides which day "today" is (`localDate` in zone.mjs), and that is the
// caller's business: a week is never worked out from an instant here.
import { addDays } from './zone.mjs';

const dayNumber = day => {
  const [year, month, date] = day.split('-').map(Number);
  return Date.UTC(year, month - 1, date) / 86_400_000;
};

/** The weekday of a day, 0 for Monday up to 6 for Sunday. 1970-01-01 was a Thursday. */
export const weekdayOf = day => (((dayNumber(day) + 3) % 7) + 7) % 7;

/** The Monday of the ISO week `day` is in. */
export const weekStart = day => addDays(day, -weekdayOf(day));

/** True when `day` is a Monday. */
export const isMonday = day => weekdayOf(day) === 0;

/** The whole weeks from the week of `from` to the week of `to` (negative when `to` is earlier). */
export const weeksBetween = (from, to) => Math.round((dayNumber(weekStart(to)) - dayNumber(weekStart(from))) / 7);

/** The Monday `n` weeks after the week of `day` (before, if negative). */
export const addWeeks = (day, n) => addDays(weekStart(day), 7 * n);

/**
 * The ISO year and week number of a day: the week belongs to the year its
 * Thursday is in, so 1 January can be in week 52 or 53 of the year before, and
 * 31 December in week 1 of the next. `label` is `2026-W53` style text.
 */
export function isoWeek(day) {
  const thursday = addDays(weekStart(day), 3);
  const year = Number(thursday.slice(0, 4));
  const first = `${year}-01-01`;
  const week = Math.floor((dayNumber(thursday) - dayNumber(first)) / 7) + 1;
  return { year, week, label: `${year}-W${String(week).padStart(2, '0')}` };
}
