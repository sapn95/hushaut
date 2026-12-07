// iCalendar (RFC 5545) as text. Written by hand because the format needs few
// rules and a package would add little: escaping, folding at 75 octets, CRLF
// line ends, and the two date forms. No METHOD (PUBLISH would need an
// ORGANIZER, which a household calendar has none of), no RRULE and no
// VTIMEZONE: every entry stands alone, all-day or in UTC.

/**
 * The control characters RFC 5545 does not allow in a TEXT value. Tab and the
 * line breaks are left out of the set: tab is allowed, and line breaks are
 * written as `\n` by escapeText.
 */
// eslint-disable-next-line no-control-regex -- the control characters are the point
const NOT_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/**
 * Escapes text for a TEXT value: control characters dropped, then backslash,
 * comma, semicolon, and line breaks as `\n`.
 */
export function escapeText(text) {
  return String(text).replace(NOT_TEXT, '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n');
}

/**
 * Folds one content line so that no physical line is longer than 75 octets.
 * Lengths are counted in UTF-8 bytes, and a character is never split: it moves
 * whole to the next line, which starts with the single space that marks a
 * continuation (and counts towards the 75).
 */
export function foldLine(line) {
  const lines = [];
  let current = '';
  let bytes = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char);
    if (bytes + size > 75) {
      lines.push(current);
      current = ' ';
      bytes = 1;
    }
    current += char;
    bytes += size;
  }
  lines.push(current);
  return lines.join('\r\n');
}

/** `2026-12-05` as `20261205`. */
const dateValue = date => date.replaceAll('-', '');

/** An instant as `20261205T140500Z`. */
const utcValue = instant => instant.toISOString().replace(/[-:]|\.\d{3}/g, '');

/** The lines of one entry. */
function eventLines(event, stamp) {
  const lines = ['BEGIN:VEVENT', `UID:${escapeText(event.uid)}`, `DTSTAMP:${utcValue(stamp)}`];
  if (event.allDay) {
    // DTEND is exclusive: an entry for one day ends on the next.
    lines.push(`DTSTART;VALUE=DATE:${dateValue(event.start)}`, `DTEND;VALUE=DATE:${dateValue(event.end)}`);
  } else {
    lines.push(`DTSTART:${utcValue(event.start)}`);
    // A timed entry without a length has no DTEND: equal to DTSTART it is
    // what RFC 5545 means by none, and some clients draw it as an error.
    if (event.end > event.start) lines.push(`DTEND:${utcValue(event.end)}`);
  }
  lines.push(`SUMMARY:${escapeText(event.summary)}`);
  // Both are optional. A SEQUENCE that rises with an edit is what makes a
  // client take the changed entry instead of keeping its old copy.
  if (event.location) lines.push(`LOCATION:${escapeText(event.location)}`);
  // One name, in the language of the person the feed is for: calendar apps show it as a tag or a colour group.
  if (event.category) lines.push(`CATEGORIES:${escapeText(event.category)}`);
  if (Number.isInteger(event.sequence)) lines.push(`SEQUENCE:${event.sequence}`);
  lines.push('END:VEVENT');
  return lines;
}

/**
 * The text of a calendar. `events` hold `uid`, `summary` and either
 * `allDay: true` with `start` and `end` as `YYYY-MM-DD` (end exclusive), or
 * `start` and `end` as Dates. `location`, `category` (the text of one category) and `sequence` are optional. `stamp`
 * is the DTSTAMP of every entry.
 */
export function buildCalendar({ name, events, stamp }) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//hushaut//calendar//EN',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${escapeText(name)}`,
    `NAME:${escapeText(name)}`,
    // Wishes to the subscriber, one hour; no source says every service honours them.
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
    ...events.flatMap(event => eventLines(event, stamp)),
    'END:VCALENDAR',
  ];
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}
