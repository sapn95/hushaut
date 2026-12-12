// The words of a shopping list item's second line: the day an item was added
// or checked, as "today", "yesterday", a weekday or a date, always in the
// household's zone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayIn, whenWords } from '../public/lib/list-meta.js';

const WORDS = { de: { today: 'heute', yesterday: 'gestern' }, en: { today: 'today', yesterday: 'yesterday' } };
const NOW = new Date('2026-12-12T10:00:00Z');
const say = (at, language = 'en', zone = 'Europe/Zurich', now = NOW) => whenWords({ at, now, zone, language, words: WORDS[language] });

test('dayIn is the day of the zone, not the day in UTC', () => {
  assert.equal(dayIn(new Date('2026-12-11T23:30:00Z'), 'Europe/Zurich'), '2026-12-12');
  assert.equal(dayIn(new Date('2026-12-11T23:30:00Z'), 'UTC'), '2026-12-11');
  assert.equal(dayIn(new Date('2026-07-01T22:30:00Z'), 'Europe/Zurich'), '2026-07-02', 'summer time is one hour more');
});

test('today, yesterday, a weekday for the days before, and a date from a week back', () => {
  assert.equal(say('2026-12-12T07:00:00Z'), 'today');
  assert.equal(say('2026-12-11T09:00:00Z'), 'yesterday');
  assert.equal(say('2026-12-10T09:00:00Z'), 'Thursday');
  assert.equal(say('2026-12-06T09:00:00Z'), 'Sunday', 'six days back is still a weekday');
  assert.equal(say('2026-12-05T09:00:00Z'), '5 Dec', 'a week back is a date: a weekday would be one of this week again');
  assert.equal(say('2026-12-10T09:00:00Z', 'de'), 'Donnerstag');
  assert.equal(say('2026-12-05T09:00:00Z', 'de'), '5.12.');
  assert.equal(say('2026-12-11T09:00:00Z', 'de'), 'gestern');
});

test('a date of another year carries the year, one of this year does not', () => {
  assert.equal(say('2025-11-01T09:00:00Z'), '1 Nov 2025');
  assert.equal(say('2025-11-01T09:00:00Z', 'de'), '1.11.2025');
  assert.equal(say('2026-01-02T09:00:00Z'), '2 Jan');
  assert.equal(say('2026-09-10T09:00:00Z'), '10 Sept', 'en-GB writes four letters for September; a test on a date must not expect three');
});

test('the day is the household\'s: 23:30 UTC on the 11th is today in Zurich and yesterday in UTC', () => {
  assert.equal(say('2026-12-11T23:30:00Z', 'en', 'Europe/Zurich'), 'today');
  assert.equal(say('2026-12-11T23:30:00Z', 'en', 'UTC'), 'yesterday');
  // The turn of the day follows the zone for "now" as well.
  assert.equal(say('2026-12-12T00:30:00Z', 'en', 'America/New_York', new Date('2026-12-12T04:00:00Z')), 'today', 'both are the 11th in New York');
  assert.equal(say('2026-12-12T00:30:00Z', 'en', 'America/New_York', new Date('2026-12-12T06:00:00Z')), 'yesterday', 'an hour after midnight in New York it is the 12th there');
});

test('a clock that runs ahead and a text that is no time do not break the line', () => {
  assert.equal(say('2026-12-12T11:00:00Z', 'en', 'Europe/Zurich', new Date('2026-12-12T09:00:00Z')), 'today', 'after now: read as today');
  assert.equal(say('2026-12-20T09:00:00Z'), 'today');
  assert.equal(say('not a time'), '');
  assert.equal(say(''), '');
});
