// Calendar dates and local times, worked out with the time zone data that
// ships with Node. A date is the text `YYYY-MM-DD`; adding days to it is plain
// calendar arithmetic and never touches a clock change.

/** The offset of `timeZone` from UTC at `instant`, in milliseconds. */
function offsetMs(instant, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(instant).map(p => [p.type, Number(p.value)]));
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  // The formatter has no milliseconds, so they come off the instant as well.
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** The calendar date at `instant` in `timeZone`, as `YYYY-MM-DD`. */
export function localDate(instant, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(instant).map(part => [part.type, part.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** The wall clock time at `instant` in `timeZone`, as `HH:MM` on 24 hours. */
export function localTime(instant, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })
    .formatToParts(instant).map(part => [part.type, part.value]));
  return `${p.hour}:${p.minute}`;
}

/** The date `days` after `date` (before, if negative). */
export function addDays(date, days) {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/**
 * The instant at which the wall clock of `timeZone` shows `time` (`HH:MM`) on
 * `date`. The offset is looked up twice: the first guess may land on the other
 * side of a clock change, and the second lookup, at the corrected instant,
 * settles it.
 */
export function zonedToUtc(date, time, timeZone) {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const first = wall - offsetMs(new Date(wall), timeZone);
  return new Date(wall - offsetMs(new Date(first), timeZone));
}
