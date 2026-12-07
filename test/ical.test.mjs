import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCalendar, escapeText, foldLine } from '../src/cal/ical.mjs';

/** The logical lines of iCalendar text: folds undone, CRLF removed. */
const unfold = text => text.replace(/\r\n /g, '').split('\r\n').filter(Boolean);

/** The physical lines of a folded line. */
const physical = folded => folded.split('\r\n');

test('text is escaped: backslash first, then semicolon, comma and every kind of line break', () => {
  assert.equal(escapeText('a\\b'), 'a\\\\b');
  assert.equal(escapeText('a;b'), 'a\\;b');
  assert.equal(escapeText('a,b'), 'a\\,b');
  assert.equal(escapeText('one\ntwo\r\nthree\rfour'), 'one\\ntwo\\nthree\\nfour');
  assert.equal(escapeText('\\;,\n'), '\\\\\\;\\,\\n', 'each one on its own, and a backslash is not escaped twice');
  assert.equal(escapeText('plain äöü €'), 'plain äöü €');
  assert.equal(escapeText(42), '42');
});

test('control characters a TEXT value may not hold are dropped, and tab and line breaks are kept as they are meant', () => {
  const forbidden = [...Array(9).keys(), 0x0b, 0x0c, ...Array.from({ length: 0x20 - 0x0e }, (_, i) => 0x0e + i), 0x7f];
  for (const code of forbidden) {
    const char = String.fromCharCode(code);
    assert.equal(escapeText(`a${char}b`), 'ab', `U+${code.toString(16).padStart(4, '0')}`);
  }
  assert.equal(escapeText('a\tb'), 'a\tb', 'a tab is allowed');
  assert.equal(escapeText('a\u0085b\u00a0c'), 'a\u0085b\u00a0c', 'only the listed ones go');
  assert.equal(escapeText('x\u0000\u001f\u007f;y'), 'x\\;y', 'dropped before escaping, so nothing is left to escape');
});

test('a timed entry without a length has no DTEND, and one with a length has', () => {
  const at = new Date('2026-12-07T17:00:00Z');
  const lines = end => buildCalendar({ name: 'x', stamp: at, events: [{ uid: 'z@x', summary: 's', allDay: false, start: at, end }] }).split('\r\n');
  assert.equal(lines(at).some(line => line.startsWith('DTEND')), false);
  assert.ok(lines(new Date('2026-12-07T18:00:00Z')).includes('DTEND:20261207T180000Z'));
});

test('a UID with a comma, a semicolon and a line break is escaped in the calendar text', () => {
  const stamp = new Date('2026-12-05T14:05:09Z');
  const uid = 'a,b;c\nd@hushaut';
  const text = buildCalendar({ name: 'x', stamp, events: [{ uid, summary: 's', allDay: true, start: '2026-12-05', end: '2026-12-06' }] });
  const lines = unfold(text);
  assert.ok(lines.includes('UID:a\\,b\\;c\\nd@hushaut'), lines.join('|'));
  assert.ok(!text.includes('\r\nd@hushaut'), 'the line break did not start a new line');
});

test('a line of 75 octets is left alone, one of 76 is folded in two', () => {
  assert.equal(foldLine('x'.repeat(75)), 'x'.repeat(75));
  const folded = physical(foldLine('x'.repeat(76)));
  assert.deepEqual(folded, ['x'.repeat(75), ' x']);
});

test('a long line is folded at 75 octets and unfolds to the original', () => {
  const line = `SUMMARY:${'word '.repeat(80)}`;
  const folded = physical(foldLine(line));
  assert.ok(folded.length > 4);
  for (const part of folded) assert.ok(Buffer.byteLength(part) <= 75, 'no physical line is longer than 75 octets');
  for (const part of folded.slice(1)) assert.ok(part.startsWith(' '), 'every continuation starts with one space');
  assert.equal(folded.join('\r\n').replace(/\r\n /g, ''), line);
});

test('folding counts UTF-8 bytes and never splits a character, at every offset', () => {
  for (const char of ['ä', '€', '\u{1F600}']) {
    for (let lead = 60; lead <= 80; lead += 1) {
      const line = `${'a'.repeat(lead)}${char.repeat(30)}`;
      const folded = physical(foldLine(line));
      for (const part of folded) {
        assert.ok(Buffer.byteLength(part) <= 75, `${char} after ${lead}: ${Buffer.byteLength(part)} octets`);
        // A character cut in the middle would not survive being read back as UTF-8.
        assert.ok(!Buffer.from(part, 'utf8').toString('utf8').includes('\ufffd'));
      }
      assert.equal(folded.join('\r\n').replace(/\r\n /g, ''), line);
    }
  }
});

test('a character that does not fit moves whole to the next line', () => {
  // 74 octets, then a 3-octet character: 77 would not fit, so it starts the next line.
  const folded = physical(foldLine(`${'a'.repeat(74)}€`));
  assert.deepEqual(folded, ['a'.repeat(74), ' €']);
});

test('a calendar has the header, CRLF line ends, and entries with the three required properties', () => {
  const text = buildCalendar({
    name: 'My, calendar',
    stamp: new Date('2026-12-05T14:05:09Z'),
    events: [
      { uid: 'a@x', summary: 'All day; one', allDay: true, start: '2026-12-05', end: '2026-12-06' },
      { uid: 'b@x', summary: 'Timed', allDay: false, start: new Date('2026-12-07T17:00:00Z'), end: new Date('2026-12-07T18:00:00Z') },
    ],
  });
  assert.ok(text.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!/(^|[^\r])\n/.test(text), 'no bare line feed');
  assert.deepEqual(unfold(text), [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//hushaut//calendar//EN', 'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:My\\, calendar', 'NAME:My\\, calendar', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H',
    'BEGIN:VEVENT', 'UID:a@x', 'DTSTAMP:20261205T140509Z', 'DTSTART;VALUE=DATE:20261205', 'DTEND;VALUE=DATE:20261206', 'SUMMARY:All day\\; one', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:b@x', 'DTSTAMP:20261205T140509Z', 'DTSTART:20261207T170000Z', 'DTEND:20261207T180000Z', 'SUMMARY:Timed', 'END:VEVENT',
    'END:VCALENDAR',
  ]);
  for (const forbidden of ['METHOD', 'RRULE', 'TZID', 'VTIMEZONE']) assert.ok(!text.includes(forbidden), forbidden);
});

test('long and multi-byte summaries are folded in the finished text, and unfold to what was given', () => {
  const summary = `Ärger mit dem Nachbarn, Geschirr; Einkauf ${'€uro '.repeat(30)}\nzweite Zeile`;
  const text = buildCalendar({ name: 'n', stamp: new Date(0), events: [{ uid: 'u', summary, allDay: true, start: '2026-01-01', end: '2026-01-02' }] });
  for (const line of text.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
  const line = unfold(text).find(l => l.startsWith('SUMMARY:'));
  assert.equal(line, `SUMMARY:${escapeText(summary)}`);
});

test('a calendar without entries is still a calendar', () => {
  const text = buildCalendar({ name: 'empty', stamp: new Date(0), events: [] });
  assert.ok(text.startsWith('BEGIN:VCALENDAR\r\n'));
  assert.ok(!text.includes('VEVENT'));
});

test('a location and a sequence are written when given, escaped and folded, and left out when not', () => {
  const stamp = new Date('2026-12-05T14:05:09Z');
  const base = { uid: 'e1-20261210@hushaut', summary: 'Example_Bins', allDay: true, start: '2026-12-10', end: '2026-12-11' };
  const plain = unfold(buildCalendar({ name: 'x', events: [base], stamp }));
  assert.ok(!plain.some(l => l.startsWith('LOCATION') || l.startsWith('SEQUENCE')));
  const place = 'Example_Zürich, Bärenplatz; Café Über den Dächern der Stadt, im zweiten Stock links';
  const text = buildCalendar({ name: 'x', events: [{ ...base, location: place, sequence: 0 }, { ...base, uid: 'e2@hushaut', location: '', sequence: 4 }], stamp });
  const lines = unfold(text);
  assert.ok(lines.includes(`LOCATION:${place.replaceAll(',', String.raw`\,`).replaceAll(';', String.raw`\;`)}`));
  assert.deepEqual(lines.filter(l => l.startsWith('SEQUENCE')), ['SEQUENCE:0', 'SEQUENCE:4'], 'a sequence of 0 is written');
  assert.equal(lines.filter(l => l.startsWith('LOCATION')).length, 1, 'an empty place is not a location');
  for (const line of text.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
});
