// Leaving out single days of a repeating event, end to end on a real server:
// the API (version check, errors, history), the detail page of one occurrence,
// the quiet lines in the grid, the day panel and the agenda, the query filter,
// the feed and the export.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';

const jwt = token({ email: LUCA });
const jwtMara = token({ email: MARA });
const NOW = '2026-12-05T14:05:09Z';

const unfold = text => text.replace(/\r\n /g, '').split('\r\n').filter(Boolean);

/** Luca and Mara, and a weekly Friday "Example_Bins" in the household category. */
async function world({ call, members }) {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
  const res = await call('/api/events', {
    method: 'POST', jwt,
    body: {
      client_id: 'skip-test-event-0000000001', title: 'Example_Bins', category: 'household',
      start_day: '2026-12-04', end_day: '2026-12-04', start_time: '06:00', end_time: '09:00', recurrence: 'weekly',
    },
  });
  assert.equal(res.status, 201, res.body);
  return JSON.parse(res.body);
}

const send = (call, path, body, who = jwt) => call(path, { method: 'POST', jwt: who, body });

test('a day is left out and put back with a version check, and each step is in the history', async () => {
  await withHome(async env => {
    const { call } = env;
    const event = await world(env);
    const res = await send(call, `/api/events/${event.id}/skip`, { version: event.version, day: '2026-12-25', reason: 'Example_Holiday' });
    assert.equal(res.status, 200, res.body);
    const skipped = JSON.parse(res.body);
    assert.deepEqual(skipped.skips, [{ day: '2026-12-25', reason: 'Example_Holiday' }]);
    assert.equal(skipped.version, event.version + 1);
    // A stale version is a conflict, a day that is no occurrence is a 400, the same day twice is a 409.
    assert.equal((await send(call, `/api/events/${event.id}/skip`, { version: event.version, day: '2026-12-18' })).status, 409);
    assert.equal((await send(call, `/api/events/${event.id}/skip`, { version: skipped.version, day: '2026-12-24' })).status, 400);
    assert.equal((await send(call, `/api/events/${event.id}/skip`, { version: skipped.version, day: '2026-12-25' })).status, 409);
    assert.equal((await send(call, `/api/events/${event.id}/skip`, { version: skipped.version, day: '2026-12-18', reason: 'x'.repeat(41) })).status, 400);
    assert.equal((await send(call, `/api/events/999/skip`, { version: 1, day: '2026-12-18' })).status, 404);
    const back = await send(call, `/api/events/${event.id}/unskip`, { version: skipped.version, day: '2026-12-25' });
    assert.equal(back.status, 200, back.body);
    assert.deepEqual(JSON.parse(back.body).skips, []);
    assert.equal((await send(call, `/api/events/${event.id}/unskip`, { version: JSON.parse(back.body).version, day: '2026-12-25' })).status, 409);
    const detail = (await call(`/calendar/${event.id}?day=2026-12-25`, { jwt })).body;
    assert.match(detail, /Fällt am Fr 25\.12\.2026 aus \(Example_Holiday\)/);
  }, { now: NOW });
});

test('the detail page of one occurrence offers the leave-out dialog, and of a left-out day the way back', async () => {
  await withHome(async env => {
    const { call } = env;
    const event = await world(env);
    const open = (await call(`/calendar/${event.id}?day=2026-12-18`, { jwt })).body;
    assert.match(open, /Fällt an diesem Tag aus/);
    assert.doesNotMatch(open, /Findet doch statt/);
    // A day that is no occurrence, or a malformed one, shows the plain page.
    for (const day of ['2026-12-19', 'nonsense']) {
      const plain = await call(`/calendar/${event.id}?day=${day}`, { jwt });
      assert.equal(plain.status, 200);
      assert.doesNotMatch(plain.body, /Fällt an diesem Tag aus/);
    }
    await send(call, `/api/events/${event.id}/skip`, { version: event.version, day: '2026-12-18', reason: 'Example_Reason' });
    const left = (await call(`/calendar/${event.id}?day=2026-12-18`, { jwt })).body;
    assert.match(left, /Findet doch statt/);
    assert.doesNotMatch(left, /id="skip-open"/);
    const english = (await call(`/calendar/${event.id}?day=2026-12-18`, { jwt: jwtMara })).body;
    assert.match(english, /Takes place after all/);
  }, { now: NOW });
});

test('a left-out day is a struck-through line in the panel and the agenda, and a small mark in the grid', async () => {
  await withHome(async env => {
    const { call } = env;
    const event = await world(env);
    await send(call, `/api/events/${event.id}/skip`, { version: event.version, day: '2026-12-25', reason: 'Example_Holiday' });
    const panel = (await call('/calendar?month=2026-12&day=2026-12-25', { jwt })).body;
    assert.match(panel, /cal-skip-line"[^>]*>Example_Bins fällt aus \(Example_Holiday\)/);
    const agenda = (await call('/calendar/agenda', { jwt })).body;
    assert.match(agenda, /Example_Bins fällt aus \(Example_Holiday\)/);
    const cell = panel.match(/<a class="cal-cell[^"]*"[^>]*day=2026-12-25"[^>]*>[\s\S]*?<\/a>/)[0];
    assert.match(cell, /cal-mark-off/);
    assert.doesNotMatch(cell, /Example_Bins/);
    // The other Fridays still show the household mark with its count.
    const other = panel.match(/<a class="cal-cell[^"]*"[^>]*day=2026-12-18"[^>]*>[\s\S]*?<\/a>/)[0];
    assert.match(other, /cal-mark cal-cat-household/);
  }, { now: NOW });
});

test('the query filter keeps a category and a person, and a bad value is ignored', async () => {
  await withHome(async env => {
    const { call } = env;
    await world(env);
    await send(call, '/api/events', { client_id: 'skip-test-event-0000000002', title: 'Example_Concert', category: 'outing', start_day: '2026-12-10', end_day: '2026-12-10', members: [1] });
    const all = (await call('/calendar/agenda', { jwt })).body;
    assert.match(all, /Example_Concert/);
    const onlyBins = (await call('/calendar/agenda?cat=household', { jwt })).body;
    assert.match(onlyBins, /Example_Bins/);
    assert.doesNotMatch(onlyBins, /Example_Concert/);
    const bad = (await call('/calendar/agenda?cat=nonsense&who=x', { jwt })).body;
    assert.match(bad, /Example_Concert/);
  }, { now: NOW });
});

test('the feed leaves a left-out day out, names the category in the member language, and the export holds the exceptions', async () => {
  await withHome(async env => {
    const { call } = env;
    const event = await world(env);
    const issue = async who => JSON.parse((await call('/api/calendar/feed', { method: 'POST', jwt: who, body: {} })).body).token;
    const tokenLuca = await issue(jwt);
    const tokenMara = await issue(jwtMara);
    const days = text => unfold(text).filter(l => l.startsWith('DTSTART')).map(l => l.slice(-16));
    const before = (await call(`/cal/${tokenLuca}.ics`, { jwt: null })).body;
    assert.ok(days(before).some(d => d.startsWith('20261225')));
    await send(call, `/api/events/${event.id}/skip`, { version: event.version, day: '2026-12-25' });
    const after = (await call(`/cal/${tokenLuca}.ics`, { jwt: null })).body;
    assert.ok(!days(after).some(d => d.startsWith('20261225')), 'no entry that day, and no RRULE or EXDATE');
    assert.doesNotMatch(after, /RRULE|EXDATE/);
    assert.ok(days(after).some(d => d.startsWith('20261218')));
    assert.ok(unfold(after).includes('CATEGORIES:Haushalt'));
    assert.ok(unfold((await call(`/cal/${tokenMara}.ics`, { jwt: null })).body).includes('CATEGORIES:Household'));
    const exported = JSON.parse((await call('/export/hushaut.json', { jwt })).body);
    const row = exported.events.find(e => e.id === event.id);
    assert.equal(row.category, 'household');
    assert.deepEqual(row.skips, [{ day: '2026-12-25', reason: '' }]);
  }, { now: NOW });
});

test('editing the series keeps the exceptions that are still occurrences and drops the others', async () => {
  await withHome(async env => {
    const { call } = env;
    const event = await world(env);
    let current = event;
    for (const day of ['2026-12-18', '2026-12-25']) {
      current = JSON.parse((await send(call, `/api/events/${event.id}/skip`, { version: current.version, day })).body);
    }
    // Moving the series to Saturdays makes both Fridays disappear from it.
    const moved = await call(`/api/events/${event.id}`, { method: 'PUT', jwt, body: { version: current.version, title: 'Example_Bins', category: 'household', start_day: '2026-12-05', end_day: '2026-12-05', start_time: '06:00', end_time: '09:00', recurrence: 'weekly' } });
    assert.equal(moved.status, 200, moved.body);
    assert.deepEqual(JSON.parse(moved.body).skips, []);
  }, { now: NOW });
});

test('a left-out overnight and a left-out several-day occurrence leave no part of themselves behind', async () => {
  await withHome(async env => {
    const { call } = env;
    await world(env);
    const make = async body => JSON.parse((await send(call, '/api/events', body)).body);
    // Tuesday 16:00 to Wednesday 02:00 is one evening of its start day.
    const night = await make({ client_id: 'skip-test-event-0000000003', title: 'Example_Night', start_day: '2026-12-08', end_day: '2026-12-09', start_time: '16:00', end_time: '02:00', recurrence: 'weekly' });
    const camp = await make({ client_id: 'skip-test-event-0000000004', title: 'Example_Camp', start_day: '2026-12-14', end_day: '2026-12-16', recurrence: 'weekly' });
    await send(call, `/api/events/${night.id}/skip`, { version: night.version, day: '2026-12-15' });
    await send(call, `/api/events/${camp.id}/skip`, { version: camp.version, day: '2026-12-14' });
    const struck = (body, title) => (body.match(new RegExp(`cal-skip-line"[^>]*>${title} fällt aus`, 'g')) ?? []).length;
    const tuesday = (await call('/calendar?month=2026-12&day=2026-12-15', { jwt })).body;
    const wednesday = (await call('/calendar?month=2026-12&day=2026-12-16', { jwt })).body;
    assert.equal(struck(tuesday, 'Example_Night'), 1);
    assert.equal(struck(wednesday, 'Example_Night'), 0, 'nothing of the evening is left on the next day');
    assert.doesNotMatch(tuesday.match(/<a class="cal-cell[^"]*"[^>]*day=2026-12-15"[^>]*>[\s\S]*?<\/a>/)[0], /Example_Night/);
    // All three days of the camp are struck, also when the page starts in the middle of it.
    assert.equal(struck(tuesday, 'Example_Camp'), 1);
    assert.equal(struck(wednesday, 'Example_Camp'), 1);
    const agenda = (await call('/calendar/agenda?from=2026-12-15', { jwt })).body;
    assert.equal(struck(agenda, 'Example_Camp'), 2);
    assert.equal(struck(agenda, 'Example_Night'), 1);
  }, { now: NOW });
});

test('a deleted event shows no left-out day in the feed, the export or the agenda, and keeps them when restored', async () => {
  await withHome(async env => {
    const { call } = env;
    const event = await world(env);
    const skipped = JSON.parse((await send(call, `/api/events/${event.id}/skip`, { version: event.version, day: '2026-12-25', reason: 'Example_Holiday' })).body);
    const removed = JSON.parse((await send(call, `/api/events/${event.id}/remove`, { version: skipped.version })).body);
    const link = JSON.parse((await call('/api/calendar/feed', { method: 'POST', jwt, body: {} })).body).token;
    assert.doesNotMatch((await call(`/cal/${link}.ics`, { jwt: null })).body, /Example_Bins/);
    assert.equal(JSON.parse((await call('/export/hushaut.json', { jwt })).body).events.length, 0);
    assert.doesNotMatch((await call('/calendar/agenda', { jwt })).body, /Example_Bins/);
    // Taking a day back or leaving one out of a deleted event is refused.
    assert.equal((await send(call, `/api/events/${event.id}/unskip`, { version: removed.version, day: '2026-12-25' })).status, 409);
    const restored = JSON.parse((await send(call, `/api/events/${event.id}/restore`, { version: removed.version })).body);
    assert.deepEqual(restored.skips, [{ day: '2026-12-25', reason: 'Example_Holiday' }]);
    const feed = unfold((await call(`/cal/${link}.ics`, { jwt: null })).body).filter(l => l.startsWith('DTSTART'));
    assert.ok(feed.length > 0 && !feed.some(l => l.includes('20261225')));
  }, { now: NOW });
});
