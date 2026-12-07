// The kinds of event the calendar tells apart. Pure code: the store checks a
// category against this list, the feed writes its name, and the pages pick a
// colour and an icon by it. The list is checked in code and not by SQL, so a
// new kind needs no migration (SQLite cannot alter a CHECK anyway).

/** In the order the form and the filter row list them. */
export const CATEGORIES = ['appointment', 'outing', 'household', 'city', 'holiday', 'other'];

/** What an event has when nothing says otherwise, and what every event had before categories existed. */
export const DEFAULT_CATEGORY = 'other';

/**
 * Routine kinds: things that come round every week and that nobody looks up.
 * The month grid draws them as a small mark with a count instead of a chip, so
 * five weekly collections do not fill the grid. The day panel shows them in full.
 */
export const ROUTINE = new Set(['household']);

export const isCategory = value => CATEGORIES.includes(value);

/** The text key of each category's name. Written out in full, because the i18n test finds a key by its literal text. */
export const NAME_KEYS = Object.freeze({
  appointment: 'cal.cat_appointment',
  outing: 'cal.cat_outing',
  household: 'cal.cat_household',
  city: 'cal.cat_city',
  holiday: 'cal.cat_holiday',
  other: 'cal.cat_other',
});
