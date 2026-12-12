// The wall clock of a time zone, as the bill page states when its amount was worked out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localDate, localTime } from '../src/cal/zone.mjs';

test('the local time is HH:MM on 24 hours in the zone, across a clock change, and the date goes with it', () => {
  assert.equal(localTime(new Date('2026-12-05T14:05:09Z'), 'Europe/Zurich'), '15:05');
  assert.equal(localTime(new Date('2026-07-05T14:05:09Z'), 'Europe/Zurich'), '16:05');
  // Midnight is 00:00, not 24:00, and the day has moved on with the zone.
  const late = new Date('2026-12-05T23:30:00Z');
  assert.equal(localTime(late, 'Europe/Zurich'), '00:30');
  assert.equal(localDate(late, 'Europe/Zurich'), '2026-12-06');
  assert.equal(localTime(late, 'UTC'), '23:30');
});
