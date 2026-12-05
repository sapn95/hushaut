// The calendar of 0.1.0: four entries around today, there to prove that
// Google Calendar and Outlook can subscribe through Cloudflare, and to show
// when they last fetched (the first entry carries the fetch time). It is
// written in the format the real feed will use, so what works here works there.
import { buildCalendar } from './ical.mjs';
import { addDays, localDate, zonedToUtc } from './zone.mjs';

/** `2026-12-05` as `20261205`, for the stable part of a UID. */
const compact = date => date.replaceAll('-', '');

/** The test calendar for the instant `now`, with its days counted in `timeZone`. */
export function testFeed({ now, timeZone }) {
  const today = localDate(now, timeZone);
  const timedDay = addDays(today, 2);
  const events = [
    {
      uid: `test-fetched-${compact(today)}@hushaut`,
      summary: `hushaut test, fetched ${now.toISOString().slice(11, 16)} UTC`,
      allDay: true,
      start: today,
      end: addDays(today, 1),
    },
    {
      uid: `test-tomorrow-${compact(addDays(today, 1))}@hushaut`,
      summary: 'hushaut test, tomorrow',
      allDay: true,
      start: addDays(today, 1),
      end: addDays(today, 2),
    },
    {
      uid: `test-two-days-${compact(addDays(today, 3))}@hushaut`,
      summary: 'hushaut test, two days',
      allDay: true,
      start: addDays(today, 3),
      end: addDays(today, 5),
    },
    {
      uid: `test-evening-${compact(timedDay)}@hushaut`,
      summary: 'hushaut test, evening',
      allDay: false,
      // Local 18:00 to 19:00, written as the UTC instants they are.
      start: zonedToUtc(timedDay, '18:00', timeZone),
      end: zonedToUtc(timedDay, '19:00', timeZone),
    },
  ];
  return buildCalendar({ name: 'hushaut test', events, stamp: now });
}
