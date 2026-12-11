// A member's calendar as the feed serves it: the events that concern them or
// everybody, their own chores and the waste collection days, from a month before today to a year after, each occurrence of a
// repeating event written as an entry of its own.
//
// A day of a repeating event that is left out has no entry. The feed writes
// no RRULE, so there is no recurrence set for an EXDATE to take a date out
// of, and a client ignores an EXDATE on a stand-alone entry. The entry that is
// not written is what makes the day vanish from a subscribed calendar, and it
// needs no value type or zone form of its own.
//
// No RRULE and no VTIMEZONE, as ical.mjs says: expanding here keeps 07:00 at
// 07:00 over a clock change, because each occurrence goes through the zone on
// its own date. Nothing that names a person is written except the short code
// of the people an event concerns: no name, no sign-in address, no organizer,
// no attendee, and not the note, which stays in the app because calendar
// services keep a copy of a feed on their own servers.
import { t } from '../i18n/index.mjs';
import { NAME_KEYS } from './categories.mjs';
import { KIND_KEYS } from './waste.mjs';
import { instants, expand } from './occurrences.mjs';
import { buildCalendar } from './ical.mjs';
import { addDays, localDate } from './zone.mjs';

/** How many days before today and after it the feed reaches. */
export const DAYS_BACK = 31;
export const DAYS_AHEAD = 366;
/** The most event entries one feed holds. The earliest are kept. Chores and waste days are not counted in it, so they never push an event out: the stores bound them (MAX_CHORES chores a week each, MAX_WASTE entries). */
export const MAX_ENTRIES = 1000;

const bySort = (a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0);

/**
 * The text of the calendar for `found`, what `stores.feeds.lookup` returned
 * (`{ household, member, short }`). `stores` is the unbound set, `now` a Date.
 * `host` is the host of the public origin: it ends every UID, so two
 * installations never hand a calendar app the same UID for different entries.
 * It does not change with a refresh or a renewed link, so the app keeps
 * matching an entry to its copy.
 */
export function memberCalendar({ stores, found, now, timeZone, host = 'hushaut' }) {
  const bound = stores.forHousehold(found.household);
  const members = bound.members.list();
  const shorts = new Map(members.map(m => [m.id, m.short]));
  // The category is written in the language of the person the feed is for.
  const language = members.find(m => m.id === found.member)?.language ?? 'de';
  const today = localDate(now, timeZone);
  const from = addDays(today, -DAYS_BACK);
  const to = addDays(today, DAYS_AHEAD);
  const entries = [];
  const own = [];
  for (const event of bound.events.listEvents()) {
    // An event with people is for them; one without is for everybody.
    if (event.members.length > 0 && !event.members.includes(found.member)) continue;
    // Short codes only, in the order of the member ids (listEvents sorts them).
    const who = event.members.map(id => shorts.get(id)).filter(Boolean);
    const summary = who.length > 0 ? `${event.title} (${who.join(', ')})` : event.title;
    const left = new Set(event.skips.map(skip => skip.day));
    for (const occurrence of expand(event, from, to)) {
      if (left.has(occurrence.start_day)) continue;
      const when = instants(occurrence, timeZone);
      entries.push({
        sort: `${occurrence.start_day} ${occurrence.start_time ?? ''}`,
        entry: {
          uid: `e${event.id}-${occurrence.start_day.replaceAll('-', '')}@${host}`,
          summary,
          location: event.place,
          category: t(language, NAME_KEYS[event.category]),
          // A client takes an edit when the sequence is higher than before.
          sequence: event.version - 1,
          ...(when.allDay
            ? { allDay: true, start: when.startDay, end: when.endDayExclusive }
            : { allDay: false, start: when.start, end: when.end }),
        },
      });
    }
  }
  entries.sort(bySort);
  entries.length = Math.min(entries.length, MAX_ENTRIES);
  // The member's own chores, a whole week each (an all-day entry from its Monday), and the waste collection days of the household. A chore's note and the names of the people stay in the app, as an event's note does; a week that is skipped has no entry, and a handed-over week is the one it was handed to.
  const chore = t(language, 'chores.feed_category');
  for (const week of bound.chores.weeksOf(found.member, from, to)) {
    own.push({
      sort: `${week.week} `,
      entry: { uid: `c${week.id}-${week.week.replaceAll('-', '')}@${host}`, summary: week.name, location: '', category: chore, sequence: week.version - 1 + week.state_version, allDay: true, start: week.week, end: addDays(week.week, 7) },
    });
  }
  const waste = t(language, 'waste.feed_category');
  for (const day of bound.waste.days({ from, to })) {
    own.push({
      sort: `${day.day} `,
      entry: {
        uid: `w${day.id}-${day.day.replaceAll('-', '')}@${host}`, summary: day.kind === 'other' ? day.label : t(language, KIND_KEYS[day.kind]), location: '', category: waste, sequence: day.version - 1, allDay: true, start: day.day, end: addDays(day.day, 1),
      },
    });
  }
  const all = [...entries, ...own].sort(bySort);
  return buildCalendar({ name: 'hushaut', events: all.map(e => e.entry), stamp: now });
}
