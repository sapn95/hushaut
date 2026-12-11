// The household notes over HTTP: the page, the API (200, 400, 409 with the
// stored text to read), the rules for who may write, and the promise that the
// text is in the JSON export and in nothing else: no log line, no feed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, NORA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';
import { MAX_NOTES } from '../src/store/notes.mjs';

const json = res => JSON.parse(res.body);
const MARA_JWT = () => token({ email: MARA });
const people = members => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
};
const put = (call, body, jwt) => call('/api/notes', { method: 'PUT', body, ...(jwt ? { jwt } : {}) });
const SECRET = 'Example_Wifi_Pass_7391';

test('before anybody wrote: version 0, an empty page that says so, and a form for the first text', () => withHome(async ({ call, members }) => {
  people(members);
  assert.deepEqual(json(await call('/api/notes')), { body: '', version: 0, updated_by: null, updated_at: null });
  const html = (await call('/notes')).body;
  assert.match(html, /<title>WG-Infos · hushaut<\/title>/);
  assert.match(html, /Noch nichts eingetragen/);
  assert.match(html, /Noch nie geändert/);
  assert.match(html, /<form id="notes-form" method="post" data-version="0"/);
  assert.match(html, /<textarea id="body" name="body" rows="12" aria-describedby/);
  assert.doesNotMatch(html, /<textarea[^>]*maxlength/, 'the store counts characters, a native limit counts UTF-16 units');
  assert.match(html, /Er steht im JSON-Export, aber nicht im Kalender-Abo und in keinem Protokoll/, 'the page says where the text goes');
  assert.match(html, /<script[^>]* src="[^"]*notes\.js"/);
  assert.doesNotMatch(html, /error\.|undefined/);
}));

test('a save is 200 with the stored notes, shows on the page with who and when, and a second one needs the new version', () => withHome(async ({ call, members }) => {
  people(members);
  const first = await put(call, { body: `Wi-Fi: ${SECRET}\nBins: Tuesday`, version: 0 });
  assert.equal(first.status, 200);
  assert.equal(first.headers['cache-control'], 'no-store');
  assert.deepEqual(json(first), { body: `Wi-Fi: ${SECRET}\nBins: Tuesday`, version: 1, updated_by: 1, updated_at: '2026-12-05T14:05:09.000Z' });
  const second = json(await put(call, { body: 'Short', version: 1 }, MARA_JWT()));
  assert.deepEqual([second.version, second.updated_by], [2, 2]);
  const html = (await call('/notes')).body;
  assert.match(html, /<div class="notes-text" id="notes-text">Short<\/div>/);
  assert.match(html, /Zuletzt geändert von Mara, /);
  assert.match(html, /<form id="notes-form" method="post" data-version="2"/);
  assert.match((await call('/notes', { jwt: MARA_JWT() })).body, /Last changed by Mara, /);
}));

test('the editor holds the text as stored: the parser drops one newline after the tag, so one is written first', () => withHome(async ({ call, members }) => {
  people(members);
  await put(call, { body: '\nExample_Wifi', version: 0 });
  assert.match((await call('/notes')).body, /<textarea[^>]*>\n\nExample_Wifi<\/textarea>/);
}));

test('a stale save is 409 with the stored version, writes nothing, and the stored text can be read to offer it', () => withHome(async ({ call, members }) => {
  people(members);
  await put(call, { body: 'One', version: 0 });
  await put(call, { body: 'Two', version: 1 }, MARA_JWT());
  const stale = await put(call, { body: 'Mine', version: 1 });
  assert.deepEqual([stale.status, json(stale).field, json(stale).current], [409, 'version', 2]);
  assert.equal(json(await call('/api/notes')).body, 'Two');
  const missing = await put(call, { body: 'Mine' });
  assert.deepEqual([missing.status, json(missing).field], [400, 'version']);
}));

test('the text is checked: too long, no text, a control character; a refusal names the field in the reader\'s language', () => withHome(async ({ call, members }) => {
  people(members);
  const long = await put(call, { body: 'a'.repeat(MAX_NOTES + 1), version: 0 });
  assert.deepEqual([long.status, json(long).field], [400, 'body']);
  assert.match(json(long).error, /4000/);
  assert.equal((await put(call, { body: 'a'.repeat(MAX_NOTES), version: 0 })).status, 200);
  assert.equal((await put(call, { body: 5, version: 1 })).status, 400);
  assert.equal((await put(call, { body: 'a\u0007b', version: 1 })).status, 400);
  assert.match(json(await put(call, { body: 'a\u0007b', version: 1 }, MARA_JWT())).error, /4000 characters|plain text/i);
}));

test('nothing in the text is turned into markup or a link: it is written escaped, and the stylesheet keeps its lines', () => withHome(async ({ call, members }) => {
  people(members);
  await put(call, { body: '<script>alert(1)</script> **bold** [x](http://example.com) http://example.com\nline two', version: 0 });
  const html = (await call('/notes')).body;
  assert.doesNotMatch(html, /<script>alert|<strong>|<a [^>]*href="http:\/\/example\.com/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; \*\*bold\*\* \[x\]\(http:\/\/example\.com\) http:\/\/example\.com\nline two/);
  assert.match(html, /<textarea id="body"[^>]*>\n&lt;script&gt;/);
}));

test('only members write: another site, no header, a stranger and a switched-off member are all refused', () => withHome(async ({ call, members, stores }) => {
  people(members);
  assert.equal((await call('/api/notes', { method: 'PUT', body: { body: 'x', version: 0 }, site: 'cross-site' })).status, 403);
  assert.equal((await call('/api/notes', { method: 'PUT', body: { body: 'x', version: 0 }, xhr: false })).status, 403);
  const stranger = token({ email: NORA });
  assert.equal((await put(call, { body: 'x', version: 0 }, stranger)).status, 404);
  assert.equal((await call('/notes', { jwt: stranger })).status, 404);
  assert.equal((await call('/api/notes', { jwt: stranger })).status, 404);
  stores.members.setActive(2, { active: false, version: 1 }, { by: 1, now: new Date('2026-12-05T14:05:09Z') });
  const off = await put(call, { body: 'x', version: 0 }, MARA_JWT());
  assert.ok([403, 404].includes(off.status));
  assert.equal(json(await call('/api/notes')).version, 0);
}));

test('the text is in the JSON export, and in no log line and not in the calendar feed', () => withHome(async ({ call, bare, members, lines }) => {
  people(members);
  await put(call, { body: `Wi-Fi: ${SECRET}`, version: 0 });
  await put(call, { body: `Wi-Fi: ${SECRET} (new)`, version: 1 });
  await put(call, { body: 'x', version: 1 });
  await call('/notes');
  await call('/api/notes');
  const data = json(await call('/export/hushaut.json'));
  assert.equal(data.notes.body, `Wi-Fi: ${SECRET} (new)`);
  assert.deepEqual([data.notes.version, data.notes.updated_by], [2, 1]);
  const feed = await call('/api/calendar/feed', { method: 'POST', body: {} });
  const ics = await bare(`/cal/${json(feed).token}.ics`, { jwt: null });
  assert.equal(ics.status, 200);
  assert.ok(!ics.body.includes(SECRET), 'not in the feed');
  assert.ok(!lines.join('\n').includes(SECRET), 'not in a log line');
  assert.ok(!(await call('/calendar')).body.includes(SECRET), 'not on the calendar page');
  assert.ok(!(await call('/')).body.includes(SECRET), 'not on the overview');
  assert.ok(!(await call('/more')).body.includes(SECRET), 'not on the More page');
}));

test('two households have their own notes', () => withHome(async ({ call, bare, members, stores }) => {
  people(members);
  await put(call, { body: 'Mine', version: 0 });
  stores.access.createHousehold({ email: NORA, household: 'Example_Two', name: 'Nora', short: 'NO', language: 'en' }, new Date('2026-12-05T14:05:09Z'));
  const two = (path, init = {}) => bare(`/h/2${path}`, { jwt: token({ email: NORA }), ...init });
  assert.equal(json(await two('/api/notes')).body, '');
  const saved = json(await two('/api/notes', { method: 'PUT', body: { body: 'Theirs', version: 0 } }));
  assert.equal(saved.version, 1);
  assert.equal(json(await call('/api/notes')).body, 'Mine');
}));

test('a form that is sent before the script runs does not put the text into the address: the form posts, and the route takes no POST', () => withHome(async ({ call, members }) => {
  people(members);
  const html = (await call('/notes')).body;
  assert.match(html, /<form id="notes-form" method="post"/);
  const posted = await call('/notes', { method: 'POST', body: { body: SECRET, version: 0 } });
  assert.ok([404, 405].includes(posted.status), String(posted.status));
  assert.doesNotMatch(posted.body, new RegExp(SECRET));
  assert.deepEqual(json(await call('/api/notes')), { body: '', version: 0, updated_by: null, updated_at: null }, 'and nothing was written');
}));
