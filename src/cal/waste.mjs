// The days of a waste collection entered by hand. Pure code, so the store, the
// pages, the calendar and the feed expand an entry the same way.
//
// An entry is a kind, a first day and, for a repeating one, the number of
// weeks between two days and the last day it may fall on. Day n is worked out
// from the first day and n alone, as for an event, so nothing drifts.
import { daysBetween } from './occurrences.mjs';
import { addDays } from './zone.mjs';

/** The kinds, in the order the form lists them. Checked in code, so the list can grow. */
export const KINDS = ['general', 'paper', 'cardboard', 'organic', 'glass_metal', 'other'];

/** The text key of each kind's name. Written out in full, because the i18n test finds a key by its literal text. */
export const KIND_KEYS = Object.freeze({
  general: 'waste.kind_general',
  paper: 'waste.kind_paper',
  cardboard: 'waste.kind_cardboard',
  organic: 'waste.kind_organic',
  glass_metal: 'waste.kind_glass_metal',
  other: 'waste.kind_other',
});

/** The collection days of `entry` (`day`, `every_weeks`, `until_day`) from `from` to `to`, both inclusive, oldest first. */
export function wasteDays(entry, from, to) {
  if (!entry.every_weeks) return entry.day >= from && entry.day <= to ? [entry.day] : [];
  const step = 7 * entry.every_weeks;
  const last = entry.until_day && entry.until_day < to ? entry.until_day : to;
  const found = [];
  // The first day that is not before `from`: a bound computed from the distance, so an entry from years ago is not walked through.
  let n = from > entry.day ? Math.ceil(daysBetween(entry.day, from) / step) : 0;
  for (let day = addDays(entry.day, n * step); day <= last; day = addDays(entry.day, (n += 1) * step)) found.push(day);
  return found;
}
