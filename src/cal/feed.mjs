// A member's calendar as the feed serves it: the events that concern them or
// everybody, from a month before today to a year after, each occurrence of a
// repeating event written as an entry of its own.
//
// No RRULE and no VTIMEZONE, as ical.mjs says: expanding here keeps 07:00 at
// 07:00 over a clock change, because each occurrence goes through the zone on
// its own date. Nothing that names a person is written except the short code
// of the people an event concerns: no name, no sign-in address, no organizer,
// no attendee, and not the note, which stays in the app because calendar
// services keep a copy of a feed on their own servers.
import { instants, expand } from './occurrences.mjs';
import { buildCalendar } from './ical.mjs';
import { addDays, localDate } from './zone.mjs';

/** How many days before today and after it the feed reaches. */
export const DAYS_BACK = 31;
export const DAYS_AHEAD = 366;
/** The most entries one feed holds. The earliest are kept. */
export const MAX_ENTRIES = 1000;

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
  const shorts = new Map(bound.members.list().map(m => [m.id, m.short]));
  const today = localDate(now, timeZone);
  const from = addDays(today, -DAYS_BACK);
  const to = addDays(today, DAYS_AHEAD);
  const entries = [];
  for (const event of bound.events.listEvents()) {
    // An event with people is for them; one without is for everybody.
    if (event.members.length > 0 && !event.members.includes(found.member)) continue;
    // Short codes only, in the order of the member ids (listEvents sorts them).
    const who = event.members.map(id => shorts.get(id)).filter(Boolean);
    const summary = who.length > 0 ? `${event.title} (${who.join(', ')})` : event.title;
    for (const occurrence of expand(event, from, to)) {
      const when = instants(occurrence, timeZone);
      entries.push({
        sort: `${occurrence.start_day} ${occurrence.start_time ?? ''}`,
        entry: {
          uid: `e${event.id}-${occurrence.start_day.replaceAll('-', '')}@${host}`,
          summary,
          location: event.place,
          // A client takes an edit when the sequence is higher than before.
          sequence: event.version - 1,
          ...(when.allDay
            ? { allDay: true, start: when.startDay, end: when.endDayExclusive }
            : { allDay: false, start: when.start, end: when.end }),
        },
      });
    }
  }
  entries.sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0));
  return buildCalendar({ name: 'hushaut', events: entries.slice(0, MAX_ENTRIES).map(e => e.entry), stamp: now });
}
