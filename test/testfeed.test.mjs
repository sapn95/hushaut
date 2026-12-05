import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testFeed } from '../src/cal/testfeed.mjs';
import { addDays, localDate, zonedToUtc } from '../src/cal/zone.mjs';

/** The entries of a feed as objects: each property of each VEVENT. */
function entries(text) {
  const lines = text.replace(/\r\n /g, '').split('\r\n').filter(Boolean);
  const out = [];
  let current;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') current = {};
    else if (line === 'END:VEVENT') out.push(current);
    else if (current) {
      const at = line.indexOf(':');
      current[line.slice(0, at)] = line.slice(at + 1);
    }
  }
  return out;
}

/** What a wall clock shows at `instant`, from Intl and so independent of zone.mjs: `YYYY-MM-DD HH:MM`. */
function wallClock(instant, timeZone) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(instant).replace(/\u00a0/g, ' ');
}

test('four entries: today with the fetch time, tomorrow, a two-day entry in three days, and an evening in two', () => {
  const now = new Date('2026-12-05T14:05:09Z');
  const found = entries(testFeed({ now, timeZone: 'Europe/Zurich' }));
  assert.equal(found.length, 4);
  const [fetched, tomorrow, span, evening] = found;
  assert.equal(fetched.SUMMARY, 'hushaut test\\, fetched 14:05 UTC');
  assert.equal(fetched['DTSTART;VALUE=DATE'], '20261205');
  assert.equal(fetched['DTEND;VALUE=DATE'], '20261206', 'the end is exclusive');
  assert.equal(tomorrow['DTSTART;VALUE=DATE'], '20261206');
  assert.equal(tomorrow['DTEND;VALUE=DATE'], '20261207');
  assert.equal(span['DTSTART;VALUE=DATE'], '20261208');
  assert.equal(span['DTEND;VALUE=DATE'], '20261210', 'two days long');
  assert.equal(evening.DTSTART, '20261207T170000Z');
  assert.equal(evening.DTEND, '20261207T180000Z');
  for (const entry of found) {
    assert.ok(entry.UID && entry.DTSTAMP === '20261205T140509Z' && entry.SUMMARY, 'UID, DTSTAMP and SUMMARY on every entry');
    assert.equal(new Set(found.map(e => e.UID)).size, 4);
  }
});

test('the day is the day in the display zone, not in UTC', () => {
  const justBefore = entries(testFeed({ now: new Date('2026-12-05T22:59:00Z'), timeZone: 'Europe/Zurich' }))[0];
  const justAfter = entries(testFeed({ now: new Date('2026-12-05T23:01:00Z'), timeZone: 'Europe/Zurich' }))[0];
  assert.equal(justBefore['DTSTART;VALUE=DATE'], '20261205');
  assert.equal(justAfter['DTSTART;VALUE=DATE'], '20261206', 'already tomorrow in Zurich');
  assert.equal(justAfter.SUMMARY, 'hushaut test\\, fetched 23:01 UTC', 'the fetch time itself is UTC');
  const utc = entries(testFeed({ now: new Date('2026-12-05T23:01:00Z'), timeZone: 'UTC' }))[0];
  assert.equal(utc['DTSTART;VALUE=DATE'], '20261205');
});

test('UIDs are stable for a kind and a date, and change with the date', () => {
  const morning = entries(testFeed({ now: new Date('2026-12-05T04:00:00Z'), timeZone: 'Europe/Zurich' }));
  const evening = entries(testFeed({ now: new Date('2026-12-05T20:00:00Z'), timeZone: 'Europe/Zurich' }));
  assert.deepEqual(morning.map(e => e.UID), evening.map(e => e.UID));
  const nextDay = entries(testFeed({ now: new Date('2026-12-06T12:00:00Z'), timeZone: 'Europe/Zurich' }));
  for (let i = 0; i < 4; i += 1) assert.notEqual(nextDay[i].UID, morning[i].UID);
});

test('the evening entry is 18:00 to 19:00 local on both sides of every clock change', () => {
  const zones = ['Europe/Zurich', 'America/New_York', 'Pacific/Auckland', 'Asia/Kolkata', 'UTC'];
  for (const timeZone of zones) {
    for (let day = 0; day < 366; day += 1) {
      const now = new Date(Date.UTC(2027, 0, 1 + day, 12));
      const entry = entries(testFeed({ now, timeZone }))[3];
      const date = addDays(localDate(now, timeZone), 2);
      const start = new Date(entry.DTSTART.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
      const end = new Date(entry.DTEND.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
      assert.equal(wallClock(start, timeZone), `${date} 18:00`, `${timeZone}, now ${now.toISOString()}`);
      assert.equal(wallClock(end, timeZone), `${date} 19:00`, `${timeZone}, now ${now.toISOString()}`);
      assert.match(entry.DTSTART, /Z$/);
    }
  }
});

test('Zurich: 18:00 is 17:00 UTC in winter and 16:00 UTC in summer, each side of the change in March and October', () => {
  const hourUtc = now => entries(testFeed({ now: new Date(now), timeZone: 'Europe/Zurich' }))[3].DTSTART.slice(9, 11);
  // The clocks go forward on Sunday 28 March 2027 and back on Sunday 31 October 2027.
  assert.equal(hourUtc('2027-03-25T12:00:00Z'), '17', 'the evening of Saturday 27 March, still winter time');
  assert.equal(hourUtc('2027-03-26T12:00:00Z'), '16', 'the evening of Sunday 28 March, summer time');
  assert.equal(hourUtc('2027-10-28T12:00:00Z'), '16', 'Saturday 30 October, summer time');
  assert.equal(hourUtc('2027-10-29T12:00:00Z'), '17', 'Sunday 31 October, winter time again');
});

test('date arithmetic: month, year and leap-day ends', () => {
  assert.equal(addDays('2026-12-30', 3), '2027-01-02');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2027-02-28', 1), '2027-03-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(localDate(new Date('2026-06-30T22:30:00Z'), 'Europe/Zurich'), '2026-07-01');
  assert.equal(zonedToUtc('2026-12-05', '18:00', 'Europe/Zurich').toISOString(), '2026-12-05T17:00:00.000Z');
});
