// The member's feed, end to end: a real server, a real token from the API, and
// what the feed says and leaves out. The path rules are in calendar-path.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, withHome } from './fixtures/app.mjs';
import { token as access } from './fixtures/access.mjs';

const jwt = access({ email: LUCA });
const jwtMara = access({ email: MARA });
const NOW = '2026-12-05T14:05:09Z';

/** The logical lines of iCalendar text: folds undone, CRLF removed. */
const unfold = text => text.replace(/\r\n /g, '').split('\r\n').filter(Boolean);

/** The entries of a calendar as `{ PROPERTY: line }`. */
function entries(text) {
  const out = [];
  let current = null;
  for (const line of unfold(text)) {
    if (line === 'BEGIN:VEVENT') current = {};
    else if (line === 'END:VEVENT') { out.push(current); current = null; }
    else if (current) current[line.split(/[:;]/)[0]] = line;
  }
  return out;
}

const event = (over = {}) => ({
  client_id: `feed-test-event-${Math.random().toString(36).slice(2, 12)}-0000`,
  title: 'Example_Bins', start_day: '2026-12-10', end_day: '2026-12-10', ...over,
});

/** A household of Luca and Mara, with a feed for each, and a way to add events as Luca. */
async function world({ call, members }) {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
  const issue = async who => {
    const res = await call('/api/calendar/feed', { method: 'POST', jwt: who, body: {} });
    assert.ok([200, 201].includes(res.status), res.body);
    return JSON.parse(res.body).token;
  };
  const add = async over => {
    const res = await call('/api/events', { method: 'POST', jwt, body: event(over) });
    assert.equal(res.status, 201, res.body);
    return JSON.parse(res.body);
  };
  return { issue, add, fetchFeed: (token, method = 'GET') => call(`/cal/${token}.ics`, { method, jwt: null }) };
}

test('the feed has CRLF line ends, the header, a fixed name and the headers of a private answer', async () => {
  await withHome(async env => {
    const { issue, add, fetchFeed } = await world(env);
    await add();
    const token = await issue(jwt);
    const res = await fetchFeed(token);
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'text/calendar; charset=utf-8');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.match(res.body, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\n/);
    assert.ok(res.body.endsWith('END:VCALENDAR\r\n'));
    assert.doesNotMatch(res.body.replace(/\r\n/g, ''), /[\r\n]/);
    assert.ok(unfold(res.body).includes('X-WR-CALNAME:hushaut'), 'no household name, no member name');
    // HEAD says the same without a body.
    const head = await fetchFeed(token, 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.equal(head.headers['content-length'], res.headers['content-length']);
  }, { now: NOW });
});

test('an all-day entry ends on the day after its last day, and a timed one is written in UTC across a clock change', async () => {
  await withHome(async env => {
    const { issue, add, fetchFeed } = await world(env);
    // Three days, Monday to Wednesday.
    await add({ title: 'Example_Trip', start_day: '2026-12-07', end_day: '2026-12-09' });
    // 2027-03-28 is the Sunday the clock goes forward in Zurich. A weekly 07:00 is 06:00 UTC before and 05:00 UTC after.
    await add({ title: 'Example_Weekly', start_day: '2027-03-21', end_day: '2027-03-21', start_time: '07:00', end_time: '08:00', recurrence: 'weekly' });
    const text = (await fetchFeed(await issue(jwt))).body;
    const all = entries(text);
    const trip = all.find(e => e.SUMMARY === 'SUMMARY:Example_Trip');
    assert.equal(trip['DTSTART'], 'DTSTART;VALUE=DATE:20261207');
    assert.equal(trip['DTEND'], 'DTEND;VALUE=DATE:20261210');
    const weekly = all.filter(e => e.SUMMARY === 'SUMMARY:Example_Weekly');
    const start = day => weekly.find(e => e.UID.includes(`-${day}@`)).DTSTART;
    assert.equal(start('20270321'), 'DTSTART:20270321T060000Z');
    assert.equal(start('20270328'), 'DTSTART:20270328T050000Z');
    assert.equal(start('20270404'), 'DTSTART:20270404T050000Z');
    assert.match(weekly[0].UID, /^UID:e2-\d{8}@hushaut\.example\.com$/);
  }, { now: NOW });
});

test('only events of this member and of everybody are in a feed, with the short codes of the people as a suffix', async () => {
  await withHome(async env => {
    const { issue, add, fetchFeed } = await world(env);
    await add({ title: 'Example_All' });
    await add({ title: 'Example_Luca', members: [1] });
    await add({ title: 'Example_Both', members: [1, 2] });
    await add({ title: 'Example_Mara', members: [2] });
    const luca = entries((await fetchFeed(await issue(jwt))).body).map(e => e.SUMMARY);
    assert.deepEqual(luca.toSorted(), ['SUMMARY:Example_All', 'SUMMARY:Example_Both (LU\\, MA)', 'SUMMARY:Example_Luca (LU)']);
    const mara = entries((await fetchFeed(await issue(jwtMara))).body).map(e => e.SUMMARY);
    assert.deepEqual(mara.toSorted(), ['SUMMARY:Example_All', 'SUMMARY:Example_Both (LU\\, MA)', 'SUMMARY:Example_Mara (MA)']);
  }, { now: NOW });
});

test('no name, address, organizer, note or token is written, and the place and the sequence are', async () => {
  await withHome(async env => {
    const { issue, add, fetchFeed } = await world(env);
    const made = await add({ title: 'Example_Dinner', place: 'Example_Place, Zürich', note: 'Example_Secret_Note', members: [1, 2] });
    const token = await issue(jwt);
    const body = (await fetchFeed(token)).body;
    for (const sentinel of [LUCA, MARA, 'Luca', 'Mara', 'Example_Secret_Note', token, 'ORGANIZER', 'ATTENDEE', 'DESCRIPTION', 'CREATED', 'client']) {
      assert.ok(!body.includes(sentinel), `the feed holds ${sentinel}`);
    }
    const [one] = entries(body);
    assert.equal(one.LOCATION, 'LOCATION:Example_Place\\, Zürich');
    assert.equal(one.SEQUENCE, 'SEQUENCE:0');
    // An edit raises the sequence, so that a client takes the change.
    const edited = await env.call(`/api/events/${made.id}`, { method: 'PUT', jwt, body: { ...event(), title: 'Example_Dinner', place: 'Example_Place, Zürich', members: [1, 2], version: made.version } });
    assert.equal(edited.status, 200);
    assert.equal(entries((await fetchFeed(token)).body)[0].SEQUENCE, 'SEQUENCE:1');
  }, { now: NOW });
});

test('long multi-byte titles and places are folded at 75 octets and unfold to what was given', async () => {
  await withHome(async env => {
    const { issue, add, fetchFeed } = await world(env);
    const title = 'Example_Äpfel '.repeat(5).trim();
    const place = 'Example_Zürich, Bärenplatz, Café Über';
    await add({ title, place });
    const body = (await fetchFeed(await issue(jwt))).body;
    for (const line of body.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
    const [one] = entries(body);
    assert.equal(one.SUMMARY, `SUMMARY:${title}`);
    assert.equal(one.LOCATION, `LOCATION:${place.replaceAll(',', '\\,')}`);
  }, { now: NOW });
});

test('the window reaches 31 days back and 366 days ahead, and a deleted event is not in it', async () => {
  await withHome(async env => {
    const { issue, add, fetchFeed } = await world(env);
    // Today is 2026-12-05: the window is 2026-11-04 to 2027-12-06.
    for (const [title, day] of [['Example_Before', '2026-11-03'], ['Example_First', '2026-11-04'], ['Example_Last', '2027-12-06'], ['Example_After', '2027-12-07']]) await add({ title, start_day: day, end_day: day });
    const gone = await add({ title: 'Example_Gone' });
    assert.equal((await env.call(`/api/events/${gone.id}/remove`, { method: 'POST', jwt, body: { version: gone.version } })).status, 200);
    const titles = entries((await fetchFeed(await issue(jwt))).body).map(e => e.SUMMARY.slice('SUMMARY:'.length));
    assert.deepEqual(titles.toSorted(), ['Example_First', 'Example_Last']);
  }, { now: NOW });
});

test('a feed holds at most 1000 entries, the earliest ones', async () => {
  await withHome(async env => {
    const { issue, add, fetchFeed } = await world(env);
    // The store caps nothing on its own, so the rows are written with SQL.
    await add({ title: 'Example_Seed' });
    for (let i = 0; i < 1005; i += 1) {
      env.db.run("INSERT INTO event (household_id, title, start_day, end_day, created_at) VALUES (1, ?, '2026-12-20', '2026-12-20', '2026-12-05T00:00:00.000Z')", `Example_Many_${String(i).padStart(4, '0')}`);
    }
    const body = (await fetchFeed(await issue(jwt))).body;
    assert.equal(entries(body).length, 1000);
  }, { now: NOW });
});

test('a rotated, a turned-off and an inactive member\'s link all answer 404, the new one 200', async () => {
  await withHome(async env => {
    const { issue, add, fetchFeed } = await world(env);
    await add();
    const first = await issue(jwt);
    assert.equal((await fetchFeed(first)).status, 200);
    const second = await issue(jwt);
    assert.notEqual(first, second);
    assert.equal((await fetchFeed(first)).status, 404);
    assert.equal((await fetchFeed(second)).status, 200);
    const off = await env.call('/api/calendar/feed/remove', { method: 'POST', jwt, body: {} });
    assert.deepEqual(JSON.parse(off.body), { removed: true });
    assert.equal((await fetchFeed(second)).status, 404);
    // Mara goes inactive: her link is dead at once.
    const hers = await issue(jwtMara);
    assert.equal((await fetchFeed(hers)).status, 200);
    env.members.setActive(2, { active: false, version: env.members.get(2).version }, { by: 1, now: new Date(NOW) });
    assert.equal((await fetchFeed(hers)).status, 404);
  }, { now: NOW });
});

test('a member whose last sign-in address is removed has no link any more, and losing one of two addresses changes nothing', async () => {
  await withHome(async env => {
    const { issue, add, fetchFeed } = await world(env);
    await add();
    const ctx = { by: 1, now: new Date(NOW) };
    const signIns = () => env.members.adminList(ctx).find(m => m.id === 2).signIns;
    const removeSignIn = id => env.call(`/api/signins/${id}/remove`, { method: 'POST', jwt, body: {} });
    const lucas = await issue(jwt);
    const hers = await issue(jwtMara);
    assert.equal((await fetchFeed(hers)).status, 200);

    // With a second address she can still sign in after losing one, so she can still turn the link off: it stays.
    const second = env.members.attach(2, 'mara.private@example.com', ctx);
    assert.equal((await removeSignIn(second.id)).status, 200);
    assert.equal((await fetchFeed(hers)).status, 200);

    // Her last address goes. She cannot sign in any more, and the link must not go on answering with what is entered from now on.
    assert.equal(signIns().length, 1);
    assert.equal((await removeSignIn(signIns()[0].id)).status, 200);
    assert.equal((await env.call('/calendar/feed', { jwt: jwtMara })).status, 404, 'she cannot reach the page that turns a link off');
    await add({ title: 'Example_After' });
    const gone = await fetchFeed(hers);
    assert.equal(gone.status, 404);
    assert.equal(gone.body, (await fetchFeed('A'.repeat(43))).body, 'the same answer as for a link that never existed');
    assert.equal(env.db.get('SELECT COUNT(*) AS n FROM cal_feed WHERE member_id = 2').n, 0);
    assert.equal((await fetchFeed(lucas)).status, 200, 'nobody else loses a link');

    // The link was deleted, not put to sleep: with an address again the old one stays dead, and she makes a new one.
    env.members.attach(2, MARA, ctx);
    assert.equal((await fetchFeed(hers)).status, 404);
    assert.equal((await fetchFeed(await issue(jwtMara))).status, 200);
  }, { now: NOW });
});

test('the log never holds a token, a path under /cal/, an address or a name, for a valid, a wrong, a malformed and a failing lookup', async () => {
  await withHome(async env => {
    const { issue, add, fetchFeed } = await world(env);
    await add();
    const token = await issue(jwt);
    const wrong = 'A'.repeat(43);
    await fetchFeed(token);
    await fetchFeed(wrong);
    await env.call('/cal/short.ics', { jwt: null });
    await env.call(`/cal/${token}.ics/`, { jwt: null });
    await env.bare(`/CAL/${token}.ics`, { jwt: null });
    // A closed database makes the lookup throw: the answer is the same 404.
    const normal = await fetchFeed(wrong);
    env.db.close();
    const failing = await fetchFeed(token);
    assert.equal(failing.status, 404);
    assert.equal(failing.body, normal.body);
    assert.deepEqual({ ...failing.headers, date: 0 }, { ...normal.headers, date: 0 });
    const log = env.lines.join('\n');
    for (const secret of [token, wrong, '/cal/', LUCA, MARA, 'Luca', 'Mara']) assert.ok(!log.includes(secret), `the log holds ${secret}`);
    assert.match(log, /refused GET \(a calendar path\): no Access token/);
    assert.match(log, /cal: feed served \(GET\) to -/);
    assert.match(log, /cal: lookup failed \(\w+\)/);
    for (const line of env.lines.filter(l => l.startsWith('cal:'))) {
      assert.match(line, /^cal: (feed served \((GET|HEAD)\) to|unknown path \((GET|HEAD|POST)\) from|lookup failed \(\w+\)$)/);
    }
  }, { now: NOW });
});

test('the client name in the log is cut at 120 printable ASCII characters', async () => {
  await withHome(async env => {
    const { issue } = await world(env);
    const token = await issue(jwt);
    await env.call(`/cal/${token}.ics`, { jwt: null, headers: { 'user-agent': `Example${'x'.repeat(200)}` } });
    const line = env.lines.find(l => l.startsWith('cal: feed served'));
    assert.equal(line, `cal: feed served (GET) to Example${'x'.repeat(113)}`);
  }, { now: NOW });
});
