// The calendar pages and the API behind them, on a real server: every page,
// the month grid, the bad query values, the undo line, the form, the feed
// page and its secret, and who may reach any of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEV_EMAIL } from '../src/config.mjs';
import { LUCA, MARA, NORA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';

const jwt = token({ email: LUCA });
const jwtMara = token({ email: MARA });

const body = (over = {}) => ({
  client_id: `pages-test-event-${Math.random().toString(36).slice(2, 12)}`, title: 'Example_Bins', start_day: '2026-12-10', end_day: over.start_day ?? '2026-12-10', ...over,
});

/** Luca (administrator, German) and Mara (English) in one household. */
function people(members) {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
}

const create = async (call, over, who = jwt) => {
  const res = await call('/api/events', { method: 'POST', jwt: who, body: body(over) });
  assert.equal(res.status, 201, res.body);
  return JSON.parse(res.body);
};

/** The rows of the month grid and the heads of its columns. */
const gridOf = html => ({
  rows: (html.match(/<tbody>[\s\S]*?<\/tbody>/)[0].match(/<tr>/g) ?? []).length,
  heads: [...html.matchAll(/<th scope="col">([^<]*)<\/th>/g)].map(m => m[1]),
  cells: [...html.matchAll(/<a class="cal-cell([^"]*)" href="([^"]*)" aria-label="([^"]*)"/g)].map(m => ({ classes: m[1], href: m[2], label: m[3] })),
});

test('every page answers 200 in both languages, and the navigation has the calendar entry', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    const event = await create(call, { place: 'Example_Place', members: [1] });
    for (const [who, word, home] of [[jwt, 'Kalender', 'Monat'], [jwtMara, 'Calendar', 'Month']]) {
      for (const path of ['/calendar', '/calendar?month=2026-12&day=2026-12-10', '/calendar/agenda', '/calendar/new', '/calendar/new?day=2026-12-24', '/calendar/feed', `/calendar/${event.id}`, `/calendar/${event.id}/edit`]) {
        const res = await call(path, { jwt: who });
        assert.equal(res.status, 200, path);
        assert.match(res.body, new RegExp(`data-nav="calendar" href="/h/1/calendar"[^>]*>.*<span class="nav-label">${word}</span>`), `${path}: the entry in the navigation`);
      }
      assert.match((await call('/calendar', { jwt: who })).body, new RegExp(`>${home}</a>`));
    }
    // Under /h/<id>/ only: a path without it is sent on, like every household page.
    const bare = await call('/calendar', { jwt });
    assert.equal(bare.status, 200);
  });
});

test('the month grid starts on Monday and has the rows the month needs', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    const month = async value => gridOf((await call(`/calendar?month=${value}`, { jwt: jwtMara })).body);
    // 2027-02 starts on a Monday and has 28 days: four rows, and no day of another month.
    const february = await month('2027-02');
    assert.equal(february.rows, 4);
    assert.deepEqual(february.heads, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    assert.equal(february.cells.length, 28);
    assert.equal(february.cells.filter(c => c.classes.includes('cal-out')).length, 0);
    // 2028-02 is a leap February that starts on a Tuesday: 29 days and a day of January in front.
    const leap = await month('2028-02');
    assert.equal(leap.rows, 5);
    assert.match(leap.cells[0].href, /month=2028-01&amp;day=2028-01-31$/);
    assert.ok(leap.cells.some(c => /day=2028-02-29$/.test(c.href)));
    // 2027-08 starts on a Sunday: six rows, and the first cell is the Monday before.
    const august = await month('2027-08');
    assert.equal(august.rows, 6);
    assert.match(august.cells[0].href, /day=2027-07-26$/);
    assert.match(august.cells[6].href, /day=2027-08-01$/);
    assert.ok(august.cells[0].classes.includes('cal-out'));
    // The German heads, and the first and last month have only one way to go.
    assert.deepEqual(gridOf((await call('/calendar?month=2000-01', { jwt })).body).heads.slice(0, 2), ['Mo', 'Di']);
    assert.doesNotMatch((await call('/calendar?month=2000-01', { jwt })).body, /aria-label="Voriger Monat"/);
    assert.doesNotMatch((await call('/calendar?month=2099-12', { jwt })).body, /aria-label="Nächster Monat"/);
    assert.equal((await call('/calendar?month=2099-12', { jwt })).status, 200);
  });
});

test('a cell says how many events its day has, a multi-day event is on each of its days, and today and the selected day are marked', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    await create(call, { title: 'Example_One', start_day: '2026-12-10', end_day: '2026-12-10' });
    await create(call, { title: 'Example_Two', start_day: '2026-12-10', end_day: '2026-12-12', start_time: null });
    const grid = gridOf((await call('/calendar?month=2026-12&day=2026-12-11', { jwt: jwtMara })).body);
    const label = day => grid.cells.find(c => c.href.endsWith(`day=${day}`)).label;
    assert.equal(label('2026-12-10'), 'Thu 10 Dec 2026, events: 2');
    assert.equal(label('2026-12-11'), 'Fri 11 Dec 2026, events: 1');
    assert.equal(label('2026-12-12'), 'Sat 12 Dec 2026, events: 1');
    assert.equal(label('2026-12-13'), 'Sun 13 Dec 2026, events: 0');
    assert.ok(grid.cells.find(c => c.href.endsWith('day=2026-12-05')).classes.includes('cal-today'), 'today is 2026-12-05');
    assert.ok(grid.cells.find(c => c.href.endsWith('day=2026-12-11')).classes.includes('cal-selected'));
    assert.equal(grid.cells.filter(c => c.classes.includes('cal-selected')).length, 1);
    // The list under the grid is the selected day's, and an empty day says so calmly.
    const page = (await call('/calendar?month=2026-12&day=2026-12-11', { jwt: jwtMara })).body;
    assert.match(page, /Example_Two/);
    assert.doesNotMatch(page.slice(page.indexOf('cal-day')), /Example_One/);
    assert.match((await call('/calendar?month=2026-12&day=2026-12-20', { jwt: jwtMara })).body, /Nothing planned on this day\./);
  });
});

test('what a person typed is escaped on every page', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    const title = '<script>alert("Example")</script>';
    const event = await create(call, { title, place: '<b>Example_Place</b>', note: '"><img src=x>' });
    for (const path of ['/calendar?month=2026-12&day=2026-12-10', '/calendar/agenda?from=2026-12-01', `/calendar/${event.id}`, `/calendar/${event.id}/edit`]) {
      const html = (await call(path, { jwt })).body;
      assert.ok(!html.includes('<script>alert'), path);
      assert.ok(!html.includes('<b>Example_Place'), path);
      assert.ok(!html.includes('"><img'), path);
      assert.ok(html.includes('&lt;script&gt;alert'), `${path} shows the text, escaped`);
    }
  });
});

test('a query value that is no month, day or start is the "request not possible" page, and a day outside the month is ignored', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    for (const path of ['/calendar?month=2026-13', '/calendar?month=1999-12', '/calendar?month=2100-01', '/calendar?month=x', '/calendar?day=2026-02-30', '/calendar?day=1999-12-31', '/calendar/agenda?from=x', '/calendar/agenda?from=2026-02-30', '/calendar/new?day=nope']) {
      const res = await call(path, { jwt });
      assert.equal(res.status, 400, path);
      assert.match(res.headers['content-type'], /^text\/html/);
      assert.match(res.body, /<main/, `${path} is a page in the frame`);
    }
    // A day that is not in the month asked for: the month's own default day is selected.
    const grid = gridOf((await call('/calendar?month=2026-11&day=2026-12-10', { jwt })).body);
    assert.equal(grid.cells.filter(c => c.classes.includes('cal-selected')).length, 1);
    assert.ok(grid.cells.find(c => c.classes.includes('cal-selected')).href.endsWith('day=2026-11-01'));
    // The first and the last day the calendar has still work.
    assert.equal((await call('/calendar/agenda?from=2000-01-01', { jwt })).status, 200);
    assert.equal((await call('/calendar/agenda?from=2099-12-31', { jwt })).status, 200);
    assert.equal((await call('/calendar?day=2099-12-31', { jwt })).status, 200);
  });
});

test('the agenda lists the days that have something, with a link 60 days each way', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    await create(call, { title: 'Example_Soon', start_day: '2026-12-07' });
    await create(call, { title: 'Example_Late', start_day: '2027-01-20' });
    await create(call, { title: 'Example_Beyond', start_day: '2027-03-01' });
    const html = (await call('/calendar/agenda', { jwt: jwtMara })).body;
    assert.deepEqual([...html.matchAll(/<h2 class="cal-day-title" id="day-[0-9-]+">([^<]*)<\/h2>/g)].map(m => m[1]), ['Monday, 7 December', 'Wednesday, 20 January']);
    assert.ok(!html.includes('Example_Beyond'));
    assert.match(html, /href="\/h\/1\/calendar\/agenda\?from=2026-10-06"/, 'Earlier');
    assert.match(html, /href="\/h\/1\/calendar\/agenda\?from=2027-02-03"/, 'Later');
    const later = (await call('/calendar/agenda?from=2027-02-03', { jwt: jwtMara })).body;
    assert.ok(later.includes('Example_Beyond'));
    // An empty stretch says so once and offers the way to add something.
    const empty = (await call('/calendar/agenda?from=2030-01-01', { jwt: jwtMara })).body;
    assert.match(empty, /Nothing is planned for the next 60 days\./);
    assert.match(empty, /All clear/);
    assert.match(empty, /href="\/h\/1\/calendar\/new"/);
    // Today's own events are shown although their time has passed: the page is for the day.
    await create(call, { title: 'Example_Earlier_Today', start_day: '2026-12-05', start_time: '06:00', end_time: '07:00' });
    assert.ok((await call('/calendar/agenda', { jwt: jwtMara })).body.includes('Example_Earlier_Today'));
  });
});

test('the undo line shows for a deleted event and not for a live one, and makes no change', async () => {
  await withHome(async ({ call, members, db }) => {
    people(members);
    const live = await create(call, { title: 'Example_Live' });
    const gone = await create(call, { title: 'Example_Gone' });
    const removed = await call(`/api/events/${gone.id}/remove`, { method: 'POST', jwt, body: { version: gone.version } });
    const stored = JSON.parse(removed.body);
    const before = db.get('SELECT total_changes() AS n').n;
    const html = (await call(`/calendar?month=2026-12&deleted=${gone.id}`, { jwt })).body;
    assert.match(html, /id="undo-box" data-id="2" data-version="2" data-next="\/h\/1\/calendar\?month=2026-12&amp;day=2026-12-10"/);
    assert.equal(stored.version, 2);
    assert.ok(!(await call(`/calendar?month=2026-12&deleted=${live.id}`, { jwt })).body.includes('undo-box'));
    assert.ok(!(await call('/calendar?month=2026-12&deleted=999', { jwt })).body.includes('undo-box'));
    assert.ok(!(await call('/calendar?month=2026-12&deleted=abc', { jwt })).body.includes('undo-box'));
    assert.equal(db.get('SELECT total_changes() AS n').n, before, 'a GET writes nothing');
  });
});

test('the API creates once for one client id, refuses a stale edit with the stored version, and deletes and restores', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    const input = body({ client_id: 'pages-test-fixed-id-01', members: [2] });
    const first = await call('/api/events', { method: 'POST', jwt, body: input });
    const again = await call('/api/events', { method: 'POST', jwt, body: input });
    assert.deepEqual([first.status, again.status], [201, 200]);
    assert.equal(JSON.parse(first.body).id, JSON.parse(again.body).id);
    assert.ok(!('client_id' in JSON.parse(first.body)));
    const { id, version } = JSON.parse(first.body);
    const edit = { ...input, title: 'Example_Renamed', version };
    delete edit.client_id;
    assert.equal((await call(`/api/events/${id}`, { method: 'PUT', jwt, body: edit })).status, 200);
    const stale = await call(`/api/events/${id}`, { method: 'PUT', jwt: jwtMara, body: edit });
    assert.equal(stale.status, 409);
    assert.deepEqual([JSON.parse(stale.body).field, JSON.parse(stale.body).current], ['version', 2]);
    const bad = await call('/api/events', { method: 'POST', jwt, body: body({ title: '' }) });
    assert.equal(bad.status, 400);
    assert.equal(JSON.parse(bad.body).field, 'title');
    assert.equal((await call(`/api/events/${id}/remove`, { method: 'POST', jwt, body: { version: 2 } })).status, 200);
    assert.equal((await call(`/api/events/${id}/remove`, { method: 'POST', jwt, body: { version: 3 } })).status, 409);
    assert.equal((await call(`/api/events/${id}/restore`, { method: 'POST', jwt: jwtMara, body: { version: 3 } })).status, 200);
    assert.equal((await call('/api/events/999/restore', { method: 'POST', jwt, body: { version: 1 } })).status, 404);
  });
});

test('the page of an event tells when, where and whom, and the history says what changed in a sentence each', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    const made = await create(call, { title: 'Example_Dinner', place: 'Example_Place', note: 'Example_Note', start_time: '18:00', end_time: '20:00', members: [1, 2], recurrence: 'weekly', recur_until: '2027-01-31' });
    const edit = { title: 'Example_Dinner', place: '', note: 'Example_Note', start_day: '2026-12-10', end_day: '2026-12-10', start_time: '19:00', end_time: '20:00', members: [1], recurrence: 'monthly', version: made.version };
    assert.equal((await call(`/api/events/${made.id}`, { method: 'PUT', jwt: jwtMara, body: edit })).status, 200);
    const html = (await call(`/calendar/${made.id}`, { jwt, language: 'de' })).body;
    assert.match(html, /Do 10\.12\.2026, 19:00 bis 20:00/);
    assert.match(html, /Wiederholt sich jeden Monat/);
    assert.match(html, /Von dir erfasst/);
    assert.match(html, /Zeit geändert von Do 10\.12\.2026, 18:00 bis 20:00 zu Do 10\.12\.2026, 19:00 bis 20:00/);
    assert.match(html, /Ort geändert von Example_Place zu nichts/);
    assert.match(html, /Betrifft geändert von Luca und Mara zu Luca/);
    assert.match(html, /Wiederholung geändert von Jede Woche bis So 31\.1\.2027 zu Jeden Monat/);
    assert.match(html, /Termin «Example_Dinner» erfasst\./);
    assert.match(html, /· Mara</, 'who made the change');
    assert.match(html, /id="delete-dialog"/);
    // A deleted event is read only, with the restore.
    await call(`/api/events/${made.id}/remove`, { method: 'POST', jwt, body: { version: 2 } });
    const deleted = (await call(`/calendar/${made.id}`, { jwt })).body;
    assert.match(deleted, /id="restore-form"/);
    assert.doesNotMatch(deleted, /id="delete-open"|id="delete-dialog"/);
    const redirect = await call(`/calendar/${made.id}/edit`, { jwt });
    assert.equal(redirect.status, 303);
    assert.equal(redirect.headers.location, `/h/1/calendar/${made.id}`);
    assert.equal((await call('/calendar/999', { jwt })).status, 404);
  });
});

test('the form carries the version on an edit and none on a new event, and offers the people of the household', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    const made = await create(call, { title: 'Example_Trip', start_day: '2026-12-10', end_day: '2026-12-12', members: [2] });
    const edit = (await call(`/calendar/${made.id}/edit`, { jwt })).body;
    assert.match(edit, new RegExp(`<form id="event-form"[^>]* data-members="1,2" data-id="${made.id}" data-version="1"`));
    assert.match(edit, /id="all_day" name="all_day" checked/, 'an all-day event');
    assert.match(edit, /<div data-time hidden>/);
    assert.match(edit, /id="member-2" name="member_2" checked/);
    assert.doesNotMatch(edit, /id="member-1" name="member_1" checked/);
    assert.match(edit, /id="until-box" hidden/);
    const fresh = (await call('/calendar/new?day=2026-12-24', { jwt })).body;
    assert.doesNotMatch(fresh, /data-version|data-id=/);
    assert.match(fresh, /id="start_day"[^>]* value="2026-12-24"/);
    assert.match(fresh, /id="end_day"[^>]* value="2026-12-24"/);
    assert.match(fresh, /<script type="module" src="\/static\/0\.0\.0-test\/calendar-form\.js">/);
  });
});

test('the feed page never holds the link: only the answer to the call that makes it does, and it is not cached', async () => {
  await withHome(async ({ call, members, db }) => {
    people(members);
    const before = (await call('/calendar/feed', { jwt })).body;
    assert.match(before, /Du hast noch keinen Link\./);
    assert.match(before, /id="feed-create"(?![^>]*hidden)/);
    assert.match(before, /id="feed-rotate"[^>]* hidden/);
    assert.match(before, /<a href="\/cal\/test\.ics">/);
    const made = await call('/api/calendar/feed', { method: 'POST', jwt, body: {} });
    assert.equal(made.status, 201);
    assert.equal(made.headers['cache-control'], 'no-store');
    const { token: secret } = JSON.parse(made.body);
    assert.match(secret, /^[A-Za-z0-9_-]{43}$/);
    const after = await call('/calendar/feed', { jwt });
    assert.match(after.body, /Dein Link ist aktiv seit/);
    assert.match(after.body, /id="feed-create"[^>]* hidden/);
    assert.ok(!after.body.includes(secret), 'the page after a reload has no link');
    assert.ok(!JSON.stringify(db.all('SELECT * FROM op')).includes(secret), 'the history has no link');
    assert.ok(!JSON.stringify(db.all('SELECT * FROM cal_feed')).includes(secret), 'the database has only its hash');
    // A second call renews: 200 and another link.
    const second = await call('/api/calendar/feed', { method: 'POST', jwt, body: {} });
    assert.equal(second.status, 200);
    assert.notEqual(JSON.parse(second.body).token, secret);
    assert.deepEqual(JSON.parse((await call('/api/calendar/feed/remove', { method: 'POST', jwt, body: {} })).body), { removed: true });
    assert.deepEqual(JSON.parse((await call('/api/calendar/feed/remove', { method: 'POST', jwt, body: {} })).body), { removed: false });
    // Each member has a link of their own.
    assert.equal((await call('/api/calendar/feed', { method: 'POST', jwt: jwtMara, body: {} })).status, 201);
  });
});

test('every GET route of the calendar changes nothing in the database', async () => {
  await withHome(async ({ call, members, db }) => {
    people(members);
    const made = await create(call, { recurrence: 'weekly' });
    const gone = await create(call, { title: 'Example_Gone' });
    await call(`/api/events/${gone.id}/remove`, { method: 'POST', jwt, body: { version: 1 } });
    const before = db.get('SELECT total_changes() AS n').n;
    for (const path of ['/calendar', '/calendar?month=2027-01', '/calendar/agenda', '/calendar/new', '/calendar/feed', `/calendar/${made.id}`, `/calendar/${made.id}/edit`, `/calendar/${gone.id}`, `/calendar/${gone.id}/edit`, `/calendar?deleted=${gone.id}`]) {
      assert.ok([200, 303].includes((await call(path, { jwt })).status), path);
    }
    assert.equal(db.get('SELECT total_changes() AS n').n, before);
  });
});

test('a person who is not in the household, and a member who has gone inactive, cannot reach any calendar route', async () => {
  await withHome(async ({ call, members, bare }) => {
    people(members);
    const made = await create(call);
    const routes = [['GET', '/calendar'], ['GET', '/calendar/agenda'], ['GET', '/calendar/new'], ['GET', '/calendar/feed'], ['GET', `/calendar/${made.id}`], ['GET', `/calendar/${made.id}/edit`],
      ['POST', '/api/events'], ['PUT', `/api/events/${made.id}`], ['POST', `/api/events/${made.id}/remove`], ['POST', `/api/events/${made.id}/restore`], ['POST', '/api/calendar/feed'], ['POST', '/api/calendar/feed/remove']];
    const stranger = token({ email: NORA });
    for (const [method, path] of routes) {
      const res = await bare(`/h/1${path}`, { method, jwt: stranger, body: method === 'GET' ? undefined : {} });
      assert.equal(res.status, 404, `${method} ${path}`);
    }
    members.setActive(2, { active: false, version: members.get(2).version }, { by: 1, now: new Date('2026-12-05T14:05:09Z') });
    for (const [method, path] of routes) {
      const res = await bare(`/h/1${path}`, { method, jwt: jwtMara, body: method === 'GET' ? undefined : {} });
      assert.ok(res.status === 403 || res.status === 404, `${method} ${path} gave ${res.status}`);
    }
    assert.equal((await bare('/h/1/calendar', { jwt })).status, 200);
  });
});

test('an event of another household is a 404 here, and the calendar of one household shows nothing of the other', async () => {
  await withHome(async ({ call, members, stores, bare }) => {
    people(members);
    const second = stores.access.createHousehold({ email: MARA, household: 'Example_Flat', name: 'Mara', short: 'MA', language: 'en' }, new Date('2026-12-05T14:05:09Z'));
    const other = await bare(`/h/${second.household}/api/events`, { method: 'POST', jwt: jwtMara, body: body({ title: 'Example_Other' }) });
    assert.equal(other.status, 201, other.body);
    const { id } = JSON.parse(other.body);
    // Household 1 has no such event, and its calendar does not list it. The id may even be the same number.
    await create(call, { title: 'Example_Mine' });
    const own = (await call('/calendar/agenda?from=2026-12-01', { jwt })).body;
    assert.ok(own.includes('Example_Mine') && !own.includes('Example_Other'));
    assert.equal((await call(`/calendar/${id + 5}`, { jwt })).status, 404);
    const foreign = await bare(`/h/${second.household}/calendar/agenda?from=2026-12-01`, { jwt: jwtMara });
    assert.ok(foreign.body.includes('Example_Other') && !foreign.body.includes('Example_Mine'));
  });
});

test('the More page ends the session through Access, and shows no such link without Access', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    const more = await call('/more', { jwt });
    assert.match(more.body, /<a class="btn btn-secondary" href="\/cdn-cgi\/access\/logout">Abmelden<\/a>/);
    assert.match(more.body, /Beendet deine Anmeldung bei Cloudflare Access/);
  });
  await withHome(async ({ call, members }) => {
    members.create({ email: DEV_EMAIL, name: 'Luca', short: 'LU', language: 'en' });
    const more = await call('/more', { jwt: null });
    assert.equal(more.status, 200);
    assert.doesNotMatch(more.body, /cdn-cgi|Sign out/);
  }, { auth: 'none' });
});

test('the form offers the six categories as radio choices with icon and name, the default or the stored one is checked, and there is no select', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    const fresh = (await call('/calendar/new', { jwt: jwtMara })).body;
    assert.doesNotMatch(fresh, /<select id="category"/);
    assert.deepEqual([...fresh.matchAll(/<input type="radio" name="category" value="([a-z]+)"( checked)?>/g)].map(m => [m[1], Boolean(m[2])]), [
      ['appointment', false], ['outing', false], ['household', false], ['city', false], ['holiday', false], ['other', true],
    ]);
    // Each choice has its icon, its name and a tick the stylesheet shows for the chosen one, so that the colour is not the only sign.
    assert.equal([...fresh.matchAll(/<span class="cal-cat-face"><svg class="icon"[\s\S]*?<span class="cal-cat-name">[^<]+<\/span><span class="cal-cat-tick" aria-hidden="true"><svg/g)].length, 6);
    const event = await create(call, { category: 'city' });
    const edit = (await call(`/calendar/${event.id}/edit`, { jwt: jwtMara })).body;
    assert.match(edit, /<input type="radio" name="category" value="city" checked>/);
    assert.equal([...edit.matchAll(/name="category" value="[a-z]+" checked/g)].length, 1);
  });
});

test('the page of an event has its title as the heading of the card, and a left-out day is one whole link with its reason inside', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    const event = await create(call, { title: 'Example_Weekly', recurrence: 'weekly', start_day: '2026-12-10' });
    const skipped = await call(`/api/events/${event.id}/skip`, { method: 'POST', jwt, body: { version: event.version, day: '2026-12-17', reason: 'Example_Trip' } });
    assert.equal(skipped.status, 200, skipped.body);
    const page = (await call(`/calendar/${event.id}?day=2026-12-10`, { jwt: jwtMara })).body;
    assert.match(page, /<h2 class="cal-event-title">Example_Weekly<\/h2>/);
    assert.doesNotMatch(page, /detail-purpose/);
    assert.match(page, /<span class="cal-value">/, 'the values are in the app face, not the mono one');
    assert.match(page, /<li><a href="\/h\/1\/calendar\/\d+\?day=2026-12-17"><span>[^<]+<\/span><span class="cal-meta">Example_Trip<\/span><\/a><\/li>/);
  });
});
