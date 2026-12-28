// How the shopping list says when somebody put an item on it or checked it:
// "today", "yesterday", the weekday for the last days of the week, else the
// date. The day is the household's day (its time zone), never the device's.
// It runs in the browser and on the server, so a row that the server wrote and
// a row that the script made say the same. No Node and no DOM names in here.

/** The locale each UI language is formatted in; the same two as the server's date helper. */
const LOCALES = { de: 'de-CH', en: 'en-GB' };

/** How many days back the weekday is used: two to six days ago. A week ago the weekday would be a day of this week again. */
const WEEKDAY_DAYS = 6;

/** The day (`YYYY-MM-DD`) an instant falls on in `zone`. */
export function dayIn(instant, zone) {
  const found = {};
  for (const { type, value } of new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(instant)) found[type] = value;
  return `${found.year}-${found.month}-${found.day}`;
}

/** Whole days from `from` to `to`, both `YYYY-MM-DD`. */
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * `at` (an ISO time) as words, seen on the day of `now`, in `zone`. `words` is
 * `{ today, yesterday }` in the person's language. Older than a week it is a
 * date, with the year only when it is not this year's. An unreadable time, or
 * one after `now` (a clock that ran ahead on a device), is read as today.
 */
export function whenWords({ at, now, zone, language, words }) {
  const time = new Date(at);
  if (Number.isNaN(time.getTime())) return '';
  const then = dayIn(time, zone);
  const today = dayIn(now, zone);
  const ago = daysBetween(then, today);
  if (ago <= 0) return words.today;
  if (ago === 1) return words.yesterday;
  const locale = LOCALES[language] ?? LOCALES.de;
  if (ago <= WEEKDAY_DAYS) return new Intl.DateTimeFormat(locale, { timeZone: zone, weekday: 'long' }).format(time);
  const de = language !== 'en';
  const parts = {};
  for (const { type, value } of new Intl.DateTimeFormat(locale, { timeZone: zone, day: 'numeric', month: de ? 'numeric' : 'short', year: 'numeric' }).formatToParts(time)) parts[type] = value;
  const sameYear = then.slice(0, 4) === today.slice(0, 4);
  if (de) return `${parts.day}.${parts.month}.${sameYear ? '' : parts.year}`;
  return `${parts.day} ${parts.month}${sameYear ? '' : ` ${parts.year}`}`;
}

/** What stands after a name when a program wrote for the person, such as " (via crew)"; '' when the person did it. */
export const viaNote = via => (via ? ` (via ${via})` : '');
