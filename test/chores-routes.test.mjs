// The chores over HTTP: the API (shapes, errors, versions, limits, origin
// checks, who may write), the pages (the week, the management page, escaping,
// both languages), the card on the overview, the marks in the calendar, the
// links on the More page, the member's feed and the JSON export.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, NORA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';
import { MAX_CHORES } from '../src/store/chores.mjs';

const MARA_JWT = () => token({ email: MARA });
const NORA_JWT = () => token({ email: NORA });
const json = res => JSON.parse(res.body);
const people = members => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
};
// The test clock is Saturday 5 December 2026: this week is the one of Monday 30 November.
const W0 = '2026-11-30';
const W1 = '2026-12-07';
const W2 = '2026-12-14';

/** Short calls on the API. */
function api(call) {
  const post = (path, body, jwt) => call(path, { method: 'POST', body, ...(jwt ? { jwt } : {}) });
  return {
    add: (body, jwt) => post('/api/chores', { name: 'Example_Dishes', members: [1, 2], ...body }, jwt),
    put: (id, body, jwt) => call(`/api/chores/${id}`, { method: 'PUT', body, ...(jwt ? { jwt } : {}) }),
    act: (id, action, version, jwt) => post(`/api/chores/${id}/${action}`, { version }, jwt),
    week: (id, body, jwt) => post(`/api/chores/${id}/week`, body, jwt),
    read: jwt => call('/api/chores', jwt ? { jwt } : undefined),
    addWaste: (body, jwt) => post('/api/waste', { kind: 'paper', day: '2026-12-08', ...body }, jwt),
  };
}

test('the API: a chore is made with 201, read back with the board of this week and the next, and the answers are never cached', () => withHome(async ({ call, members }) => {
  people(members);
  const chores = api(call);
  const made = await chores.add({ note: 'Every pan' });
  assert.equal(made.status, 201);
  const chore = json(made);
  assert.deepEqual([chore.name, chore.note, chore.members, chore.version, chore.start_week, chore.created_by], ['Example_Dishes', 'Every pan', [1, 2], 1, W0, 1]);
  const read = await chores.read(MARA_JWT());
  assert.equal(read.status, 200);
  assert.equal(read.headers['cache-control'], 'no-store');
  const data = json(read);
  assert.deepEqual([data.week, data.next_week], [W0, W1]);
  assert.deepEqual(data.board.map(r => [r.id, r.name, r.holder, r.status, r.state_version]), [[chore.id, 'Example_Dishes', 1, 'open', 0]]);
  assert.deepEqual(data.preview.map(r => [r.holder, r.rotation]), [[2, 2]]);
  assert.deepEqual(data.waste, []);
}));

test('the API: tick, hand over, skip and their undo, each with the version of the week; the answers carry the new one', () => withHome(async ({ call, members }) => {
  people(members);
  const chores = api(call);
  const { id } = json(await chores.add());
  const done = json(await chores.week(id, { week: W0, action: 'done', version: 0 }, MARA_JWT()));
  assert.deepEqual([done.done.by, done.state_version, done.week], [2, 1, W0]);
  assert.equal(json(await chores.week(id, { week: W0, action: 'undone', version: 1 })).done, null);
  const handed = json(await chores.week(id, { week: W1, action: 'handover', to: 1, version: 0 }));
  assert.deepEqual([handed.handed_to, handed.handed.by], [1, 1]);
  assert.equal(json(await chores.week(id, { week: W1, action: 'unhandover', version: 1 })).handed_to, null);
  assert.equal(json(await chores.week(id, { week: W2, action: 'skip', version: 0 })).skipped.by, 1);
  assert.equal(json(await chores.week(id, { week: W2, action: 'unskip', version: 1 })).skipped, null);
  const board = json(await chores.read()).board[0];
  assert.deepEqual([board.status, board.state_version], ['open', 2]);
}));

test('the API: pause, resume, change, delete and restore, each with the version of the chore', () => withHome(async ({ call, members }) => {
  people(members);
  const chores = api(call);
  const { id } = json(await chores.add());
  assert.equal(json(await chores.act(id, 'pause', 1)).paused, true);
  assert.deepEqual(json(await chores.read()).board, []);
  assert.equal(json(await chores.act(id, 'resume', 2)).paused, false);
  const put = json(await chores.put(id, { name: 'Example_Pots', note: '', members: [2, 1], version: 3 }));
  assert.deepEqual([put.name, put.members, put.version], ['Example_Pots', [2, 1], 4]);
  assert.equal(json(await chores.act(id, 'remove', 4)).deleted_at !== null, true);
  assert.deepEqual(json(await chores.read()).board, []);
  assert.equal(json(await chores.act(id, 'restore', 5)).deleted_at, null);
}));

test('the API: a wrong field is a 400 that names it, a stale version a 409 with the stored one, a wrong state a 409, an unknown id a 404', () => withHome(async ({ call, members }) => {
  people(members);
  const chores = api(call);
  const empty = await chores.add({ name: ' ' });
  assert.deepEqual([empty.status, json(empty).field, json(empty).error], [400, 'name', 'Schreibe den Namen mit 1 bis 60 Zeichen.']);
  assert.equal(json(await call('/api/chores', { method: 'POST', body: { name: '', members: [1] }, jwt: MARA_JWT() })).error, 'Write the name in 1 to 60 characters.');
  assert.equal(json(await chores.add({ members: [] })).field, 'members');
  assert.equal(json(await chores.add({ start_week: '2026-12-08' })).field, 'start_week');
  const { id } = json(await chores.add());
  const stale = await chores.week(id, { week: W0, action: 'done', version: 4 });
  assert.deepEqual([stale.status, json(stale).field, json(stale).current], [409, 'version', 0]);
  const noVersion = await chores.week(id, { week: W0, action: 'done' });
  assert.deepEqual([noVersion.status, json(noVersion).field], [400, 'version']);
  assert.equal(json(await chores.week(id, { week: '2026-12-08', action: 'done', version: 0 })).field, 'week');
  assert.equal(json(await chores.week(id, { week: W0, action: 'dance', version: 0 })).field, 'action');
  assert.equal(json(await chores.week(id, { week: W1, action: 'handover', to: 2, version: 0 })).field, 'to', 'the person who has it anyway');
  const future = await chores.week(id, { week: W1, action: 'done', version: 0 });
  assert.deepEqual([future.status, json(future).field], [409, 'week']);
  await chores.week(id, { week: W0, action: 'skip', version: 0 });
  const clash = await chores.week(id, { week: W0, action: 'done', version: 1 });
  assert.deepEqual([clash.status, json(clash).field, json(clash).error], [409, 'week', 'Diese Woche ist ausgesetzt. Nimm das Aussetzen zuerst zurück.']);
  const notDeleted = await chores.act(id, 'restore', 1);
  assert.deepEqual([notDeleted.status, json(notDeleted).field], [409, 'id']);
  await chores.act(id, 'remove', 1);
  assert.equal((await chores.week(id, { week: W0, action: 'unskip', version: 1 })).status, 409, 'a deleted chore takes no tick');
  for (const [method, path] of [['PUT', '/999'], ['POST', '/999/pause'], ['POST', '/999/resume'], ['POST', '/999/remove'], ['POST', '/999/restore'], ['POST', '/999/week'], ['POST', '/0/week']]) {
    assert.equal((await call(`/api/chores${path}`, { method, body: { name: 'X', members: [1], week: W0, action: 'skip', version: 1 } })).status, 404, `${method} ${path}`);
  }
}));

test('the API: at most MAX_CHORES chores, and a collection day list that has its own limit', () => withHome(async ({ call, members }) => {
  people(members);
  const chores = api(call);
  for (let i = 0; i < MAX_CHORES; i += 1) assert.equal((await chores.add({ name: `Example_Chore_${i}` })).status, 201);
  const full = await chores.add();
  assert.deepEqual([full.status, json(full).field, json(full).error], [400, 'name', 'Mehr als 40 Ämtli sind nicht möglich. Lösche zuerst eines.']);
}));

test('the API: a write from another site, without the header, or from somebody who is no member is refused, and a person who was switched off cannot write', () => withHome(async ({ call, members, db, stores }) => {
  people(members);
  const chores = api(call);
  const { id } = json(await chores.add());
  assert.equal((await call('/api/chores', { method: 'POST', body: { name: 'X', members: [1] }, site: 'cross-site' })).status, 403);
  assert.equal((await call('/api/chores', { method: 'POST', body: { name: 'X', members: [1] }, xhr: false })).status, 403);
  const stranger = { jwt: NORA_JWT() };
  for (const [path, method, body] of [['/api/chores', 'POST', { name: 'X', members: [1] }], ['/api/chores', 'GET'], [`/api/chores/${id}/week`, 'POST', { week: W0, action: 'done', version: 0 }], ['/chores', 'GET'], ['/chores/manage', 'GET'], ['/api/waste', 'POST', { kind: 'paper', day: '2026-12-08' }]]) {
    assert.equal((await call(path, { method, ...(body ? { body } : {}), ...stranger })).status, 404, `${method} ${path}`);
  }
  stores.members.setActive(2, { active: false, version: 1 }, { by: 1, now: new Date('2026-12-05T14:05:09Z') });
  const gone = await call(`/api/chores/${id}/week`, { method: 'POST', body: { week: W0, action: 'done', version: 0 }, jwt: MARA_JWT() });
  assert.ok([403, 404].includes(gone.status), `a switched-off member gets ${gone.status}`);
  assert.equal((await call('/api/chores', { method: 'POST', body: { name: 'X', members: [1] }, jwt: MARA_JWT() })).status, gone.status);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM chore_week').n, 0);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM chore').n, 1);
}));

test('two households: a chore of one is a 404 in the other, for its members and for everybody, and the stranger sees nothing', () => withHome(async ({ call, bare, members, stores }) => {
  people(members);
  const chores = api(call);
  const { id } = json(await chores.add());
  stores.access.createHousehold({ email: NORA, household: 'Example_Two', name: 'Nora', short: 'NO', language: 'en' }, new Date('2026-12-05T14:05:09Z'));
  const two = (path, init = {}) => bare(`/h/2${path}`, { jwt: NORA_JWT(), ...init });
  assert.deepEqual(json(await two('/api/chores')).board, [], 'the other household has no chores');
  for (const [path, method, body] of [[`/api/chores/${id}/week`, 'POST', { week: W0, action: 'done', version: 0 }], [`/api/chores/${id}`, 'PUT', { name: 'X', version: 1 }], [`/api/chores/${id}/remove`, 'POST', { version: 1 }]]) {
    assert.equal((await two(path, { method, body })).status, 404, `${method} ${path}`);
  }
  assert.equal((await bare(`/h/2/api/chores/${id}/week`, { method: 'POST', body: { week: W0, action: 'done', version: 0 } })).status, 404, 'Luca is no member of household 2');
  assert.equal(json(await chores.read()).board[0].status, 'open');
  assert.equal(json(await two('/api/chores', { method: 'POST', body: { name: 'Example_Theirs', members: [1] } })).field, 'members', 'a person of household 1 is not in household 2');
}));

test('the week page: my chores first with who and what became of them, the tools by state, and the texts in both languages', () => withHome(async ({ call, members }) => {
  people(members);
  const chores = api(call);
  const first = json(await chores.add({ name: 'Example_Dishes', members: [2, 1] }));
  const second = json(await chores.add({ name: 'Example_Bins', note: 'Tuesday night', members: [1, 2] }));
  const third = json(await chores.add({ name: 'Example_Stairs', members: [1, 2] }));
  await chores.week(third.id, { week: W0, action: 'done', version: 0 }, MARA_JWT());
  const html = (await call('/chores')).body;
  assert.match(html, /<title>Ämtli · hushaut<\/title>/);
  const rows = [...html.matchAll(/<li class="chore chore-(\w+)( chore-mine)?" data-chore="(\d+)" data-week="([^"]+)" data-version="(\d+)" data-status="(\w+)"/g)];
  const thisWeek = rows.slice(0, 3).map(m => [Number(m[3]), m[1], Boolean(m[2]), m[4], m[5]]);
  assert.deepEqual(thisWeek, [[second.id, 'open', true, W0, '0'], [third.id, 'done', true, W0, '1'], [first.id, 'open', false, W0, '0']], 'Luca\'s chores first, then the others');
  assert.match(html, /Woche 49, 30\.11\. bis 6\.12\./);
  assert.match(html, /Du bist dran/);
  assert.match(html, /Mara ist dran/);
  assert.match(html, /Erledigt von Mara, Mo 30\.11\., 13:05|Erledigt von Mara, Sa 5\.12\., 15:05/);
  const stairs = html.slice(html.indexOf(`data-chore="${third.id}"`), html.indexOf(`data-chore="${first.id}"`));
  assert.doesNotMatch(stairs, /ist dran/, 'a chore that is done does not also say whose turn it is');
  assert.match(html, /<span class="chore-note">Tuesday night<\/span>/);
  const mine = html.slice(html.indexOf(`data-chore="${second.id}"`), html.indexOf(`data-chore="${third.id}"`));
  assert.match(mine, /data-act="done"/);
  assert.match(mine, /data-act="skip"/);
  assert.match(mine, /<details class="chore-hand"><summary class="btn btn-secondary">Übergeben<\/summary>/);
  assert.match(mine, /<option value="2">Mara<\/option>/);
  assert.doesNotMatch(mine, /<option value="1">/, 'a person is not offered their own chore to take');
  const doneRow = html.slice(html.indexOf(`data-chore="${third.id}"`), html.indexOf(`data-chore="${first.id}"`));
  assert.match(doneRow, /data-act="undone"/);
  assert.doesNotMatch(doneRow, /data-act="done"/);
  assert.match(html, /<script[^>]* src="[^"]*chores\.js"/);
  assert.match(html, /data-base="\/h\/1"/);
  assert.match(html, /Nächste Woche/);
  const english = (await call('/chores', { jwt: MARA_JWT() })).body;
  assert.match(english, /<title>Chores · hushaut<\/title>/);
  assert.match(english, /Week 49, 30 Nov to 6 Dec/);
  assert.match(english, /It is your turn/);
  assert.match(english, /It is Luca’s turn/);
  assert.match(english, /Done by you, /);
  assert.doesNotMatch(english, /Done by You/);
  assert.match(english, /data-act="undone"/);
  assert.doesNotMatch(html + english, /error\.|chores\.[a-z_]+<|undefined/);
}));

test('the week page: states are words and icons, next week is a read-only preview, and a stale write says so', () => withHome(async ({ call, members }) => {
  people(members);
  const chores = api(call);
  const { id } = json(await chores.add());
  json(await chores.add({ name: 'Example_Bins', members: [2, 1] }));
  await chores.week(id, { week: W0, action: 'skip', version: 0 });
  await chores.week(id, { week: W1, action: 'handover', to: 1, version: 0 });
  const html = (await call('/chores?stale=1')).body;
  assert.match(html, /Diese Woche ausgesetzt, niemand ist dran/);
  assert.match(html, /data-act="unskip"/);
  assert.match(html, /Jemand hat dieses Ämtli gerade geändert/);
  const preview = html.slice(html.indexOf('chores-preview'));
  assert.match(preview, /Du bist dran/, 'a hand-over that is set already counts in the preview: Dishes is Luca\'s');
  assert.doesNotMatch(preview, /data-act=/, 'no buttons in the preview');
  assert.doesNotMatch((await call('/chores')).body, /Jemand hat dieses/, 'only with ?stale=1');
}));

test('the week page escapes what people typed', () => withHome(async ({ call, members }) => {
  people(members);
  const chores = api(call);
  await chores.add({ name: '<img src=x onerror=alert(1)>', note: '"><script>alert(2)</script>' });
  await chores.addWaste({ kind: 'other', label: '<b>Example_Bulky</b>', day: '2026-12-08' });
  for (const path of ['/chores', '/chores/manage', '/calendar?month=2026-12&day=2026-12-08']) {
    const html = (await call(path)).body;
    assert.doesNotMatch(html, /<img src=x|<script>alert|<b>Example_Bulky/, path);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;|&lt;b&gt;Example_Bulky&lt;\/b&gt;/, path);
  }
}));

test('the waste collection on the week page: the next four weeks, today and tomorrow in words, and a hint that the days are entered by hand', () => withHome(async ({ call, members }) => {
  people(members);
  const chores = api(call);
  assert.match((await call('/chores')).body, /In den nächsten vier Wochen ist keine Entsorgung eingetragen/);
  await chores.addWaste({ kind: 'paper', day: '2026-12-05' });
  await chores.addWaste({ kind: 'organic', day: '2026-12-06', every_weeks: 1 });
  await chores.addWaste({ kind: 'other', label: 'Example_Bulky waste', day: '2026-12-30' });
  await chores.addWaste({ kind: 'glass_metal', day: '2027-01-03' });
  const html = (await call('/chores')).body;
  assert.deepEqual([...html.matchAll(/<span class="waste-what">([^<]*)<\/span>/g)].map(m => m[1]), ['Papier', 'Grüngut', 'Grüngut', 'Grüngut', 'Grüngut', 'Example_Bulky waste'], 'the window ends on 1 January: the glass of 3 January is outside');
  assert.match(html, /<span class="waste-soon">Heute<\/span>/);
  assert.match(html, /<span class="waste-soon">Morgen<\/span>/);
  assert.match(html, /Die Tage sind von Hand eingetragen/);
  const english = (await call('/chores', { jwt: MARA_JWT() })).body;
  assert.match(english, /<span class="waste-what">Paper<\/span>/);
  assert.match(english, /<span class="waste-what">Organic waste<\/span>/);
  assert.match(english, /<span class="waste-soon">Tomorrow<\/span>/);
}));

test('the management page: a form for a new chore, one per chore with the people in order, pause, delete and restore, and the collection days', () => withHome(async ({ call, members }) => {
  people(members);
  const chores = api(call);
  const { id } = json(await chores.add({ name: 'Example_Dishes', members: [2, 1] }));
  const { id: gone } = json(await chores.add({ name: 'Example_Gone' }));
  await chores.act(gone, 'remove', 1);
  await chores.addWaste({ kind: 'paper', day: '2026-12-08', every_weeks: 2, until_day: '2027-03-01' });
  const html = (await call('/chores/manage')).body;
  assert.match(html, /<title>Ämtli verwalten · hushaut<\/title>/);
  const item = html.slice(html.indexOf(`data-chore="${id}" data-version="1"`));
  assert.deepEqual([...item.slice(0, item.indexOf('</ol>')).matchAll(/data-member="(\d+)"[^>]*>\s*<label[^>]*><input type="checkbox"( checked)?>/g)].map(m => [m[1], Boolean(m[2])]), [['2', true], ['1', true]], 'the order of the chore');
  assert.match(item, /data-act="pause"/);
  assert.match(item, /data-act="remove"/);
  assert.match(item, /aria-label="Mara nach oben"/);
  assert.match(html, /<form class="chore-form" data-kind="chore" novalidate/, 'the form of a new chore');
  assert.match(html, /name="start_week"/);
  assert.match(html, /<option value="2026-11-30" selected>Diese Woche \(Mo 30\.11\.\)<\/option><option value="2026-12-07">Nächste Woche/);
  assert.match(html, /Gelöschte Ämtli/);
  assert.match(html, new RegExp(`data-chore="${gone}" data-version="2"[\\s\\S]*data-act="restore"`));
  assert.match(html, /<form class="waste-form" data-kind="waste" data-id="1" data-version="1"/);
  assert.match(html, /Alle 2 Wochen · ab Di 8\.12\.2026 · bis Mo 1\.3\.2027/);
  assert.match(html, /<div class="waste-label" hidden>/, 'the label field is for the kind other');
  assert.match(html, /<script[^>]* src="[^"]*chores-manage\.js"/);
  assert.match(html, /<a class="back" href="\/h\/1\/chores"/);
  assert.doesNotMatch(html, /error\.|undefined/);
  const english = (await call('/chores/manage', { jwt: MARA_JWT() })).body;
  assert.match(english, /Every 2 weeks · from Tue 8 Dec 2026 · until Mon 1 Mar 2027/);
  assert.match(english, /aria-label="Move Mara up"/);
}));

test('a person who is switched off is not in the forms of new chores, and a chore keeps them out from next week', () => withHome(async ({ call, members, stores }) => {
  people(members);
  const chores = api(call);
  const { id } = json(await chores.add());
  stores.members.setActive(2, { active: false, version: 1 }, { by: 1, now: new Date('2026-12-05T14:05:09Z') });
  const html = (await call('/chores/manage')).body;
  assert.doesNotMatch(html, /data-member="2"/);
  assert.deepEqual(json(await call(`/api/chores`)).preview.map(r => [r.id, r.holder, r.status]), [[id, 1, 'open']], 'next week it is Luca\'s alone');
}));

test('the overview has the card with my chores first and their state, the calendar has the marks and a panel, and the More page links to the pages', () => withHome(async ({ call, members }) => {
  people(members);
  const chores = api(call);
  await chores.add({ name: 'Example_Dishes', members: [2, 1] });
  const { id } = json(await chores.add({ name: 'Example_Bins', members: [1, 2] }));
  await chores.week(id, { week: W0, action: 'done', version: 0 });
  await chores.addWaste({ kind: 'paper', day: '2026-12-08' });
  const home = (await call('/')).body;
  assert.match(home, /<h2 class="card-title">Ämtli diese Woche<\/h2>/);
  const card = home.slice(home.indexOf('Ämtli diese Woche'), home.indexOf('Ämtli öffnen'));
  assert.ok(card.indexOf('Example_Bins') < card.indexOf('Example_Dishes'), 'Luca\'s own chore first');
  assert.match(card, /Erledigt von dir, /);
  assert.doesNotMatch(card, /Erledigt von Du/i);
  assert.match(card, /Mara ist dran/);
  assert.match(card, /Du hast diese Woche nichts mehr zu tun/);
  assert.match(home, /href="\/h\/1\/chores"/);
  const englishHome = (await call('/', { jwt: MARA_JWT() })).body;
  assert.match(englishHome, /Chores this week/);
  assert.match(englishHome, /One chore is waiting for you/);
  // The calendar: the week's chores on Monday 30 November, the collection on Tuesday the 8th.
  const cal = (await call('/calendar?month=2026-11&day=2026-11-30')).body;
  assert.match(cal, /aria-label="[^"]*Mo 30\.11\.2026[^"]*, 2 Ämtli[^"]*"/);
  assert.match(cal, /class="cal-mark cal-cat-household" title="2 Ämtli diese Woche"><svg[^>]*>[^]*?<\/svg><span class="cal-mark-n">2<\/span>/);
  assert.match(cal, /<h3 class="cal-extra-title">[^]*Ämtli der Woche<\/h3>/);
  assert.match(cal, /<a href="\/h\/1\/chores">Ämtli öffnen<\/a>/);
  const december = (await call('/calendar?month=2026-12&day=2026-12-08')).body;
  assert.match(december, /aria-label="[^"]*Di 8\.12\.2026[^"]*Entsorgung: Papier[^"]*"/);
  assert.match(december, /Entsorgung<\/h3>/);
  assert.match(december, /class="cal-mark cal-cat-city" title="Entsorgung: Papier"><svg/, 'the collection has its own colour and a title');
  assert.match(december, /<span class="waste-what">Papier<\/span>/);
  assert.match(december, /<a class="btn btn-quiet" href="\/h\/1\/chores">Ämtli<\/a>/, 'the calendar links to the chores');
  const quiet = (await call('/calendar?month=2026-12&day=2026-12-09')).body;
  assert.doesNotMatch(quiet.slice(quiet.indexOf('cal-panel')), /cal-extra/, 'a day without any has no panel part');
  const more = (await call('/more')).body;
  assert.match(more, /href="\/h\/1\/chores"><span class="menu-label">Ämtli<\/span>/);
  assert.match(more, /href="\/h\/1\/notes"><span class="menu-label">WG-Infos<\/span>/);
}));

test('the calendar reaches the ends of the calendar without a refusal', () => withHome(async ({ call, members }) => {
  people(members);
  await api(call).addWaste({ kind: 'paper', day: '2000-01-01', every_weeks: 52 });
  for (const month of ['2000-01', '2099-12']) assert.equal((await call(`/calendar?month=${month}`)).status, 200, month);
}));

test('the overview card of a person on their own, and with no chore at all', () => withHome(async ({ call, members }) => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  const html = (await call('/')).body;
  assert.match(html, /Noch keine Ämtli/);
  assert.match(html, /Ämtli öffnen/);
}));

test('the feed: a member\'s own chores as all-day weeks and the collection days, with no names, no notes and no people', () => withHome(async ({ call, bare, members }) => {
  people(members);
  const chores = api(call);
  const { id } = json(await chores.add({ name: 'Example_Dishes', note: 'Example_private_note', members: [1, 2] }));
  const { id: bins } = json(await chores.add({ name: 'Example_Bins', members: [2] }));
  await chores.week(id, { week: W2, action: 'skip', version: 0 });
  await chores.week(id, { week: '2026-12-21', action: 'handover', to: 1, version: 0 });
  await chores.addWaste({ kind: 'paper', day: '2026-12-08', every_weeks: 2, until_day: '2027-01-05' });
  await chores.addWaste({ kind: 'other', label: 'Example_Bulky waste', day: '2026-12-10' });
  const feed = async who => {
    const res = await call('/api/calendar/feed', { method: 'POST', jwt: who, body: {} });
    const out = await bare(`/cal/${json(res).token}.ics`, { jwt: null });
    assert.equal(out.status, 200);
    return out.body.replace(/\r\n /g, '').split('\r\n');
  };
  const mara = await feed(MARA_JWT());
  const events = mara.join('\n').split('BEGIN:VEVENT\n').slice(1).map(e => Object.fromEntries(e.split('\n').filter(l => l.includes(':')).map(l => [l.split(/[:;]/)[0], l])));
  const chore = events.filter(e => /^SUMMARY:Example_(Dishes|Bins)/.test(e.SUMMARY));
  assert.deepEqual(chore.filter(e => e.SUMMARY === 'SUMMARY:Example_Dishes').map(e => e.DTSTART).slice(0, 3), ['DTSTART;VALUE=DATE:20261207', 'DTSTART;VALUE=DATE:20270104', 'DTSTART;VALUE=DATE:20270118'],
    'Mara has the weeks of the 7th, the 4th of January and the 18th; the 21st was handed over, the 14th is Luca\'s anyway');
  const week = chore.find(e => e.SUMMARY === 'SUMMARY:Example_Dishes');
  assert.equal(week.DTEND, 'DTEND;VALUE=DATE:20261214', 'the whole week: the end is the next Monday');
  assert.equal(week.UID, `UID:c${id}-20261207@hushaut.example.com`);
  assert.equal(week.CATEGORIES, 'CATEGORIES:Chores');
  assert.ok(chore.some(e => e.UID.startsWith(`UID:c${bins}-`)), 'Mara\'s own chore');
  const waste = events.filter(e => /^CATEGORIES:Waste collection/.test(e.CATEGORIES));
  assert.deepEqual(waste.map(e => [e.SUMMARY, e.DTSTART]).slice(0, 3), [['SUMMARY:Paper', 'DTSTART;VALUE=DATE:20261208'], ['SUMMARY:Example_Bulky waste', 'DTSTART;VALUE=DATE:20261210'], ['SUMMARY:Paper', 'DTSTART;VALUE=DATE:20261222']]);
  assert.equal(waste.filter(e => e.SUMMARY === 'SUMMARY:Paper').length, 3, 'every two weeks up to and including 5 January');
  const text = mara.join('\n');
  for (const fragment of ['Example_private_note', 'Luca', 'Mara', 'ATTENDEE', 'ORGANIZER', 'RRULE']) assert.ok(!text.includes(fragment), fragment);
  const luca = await feed(token({ email: LUCA }));
  const lucaChores = luca.filter(l => l.startsWith('DTSTART;VALUE=DATE:')).length;
  assert.ok(lucaChores > 0);
  assert.ok(luca.some(l => l === 'DTSTART;VALUE=DATE:20261221'), 'the handed-over week is Luca\'s');
  assert.ok(!luca.some(l => l === 'DTSTART;VALUE=DATE:20261214'), 'a skipped week is nobody\'s');
}), { now: '2026-12-05T14:05:09Z' });

test('the JSON export holds the chores with their weeks, the collection days and the notes', () => withHome(async ({ call, members }) => {
  people(members);
  const chores = api(call);
  const { id } = json(await chores.add({ note: 'Example_note' }));
  await chores.week(id, { week: W0, action: 'done', version: 0 }, MARA_JWT());
  await chores.addWaste({ kind: 'cardboard', day: '2026-12-08' });
  await call('/api/notes', { method: 'PUT', body: { body: 'Example_Wifi: Example_phrase', version: 0 } });
  const data = json(await call('/export/hushaut.json'));
  assert.deepEqual(data.chores.map(c => [c.name, c.note, c.rotation.length, c.weeks.map(w => [w.week, w.done_by])]), [['Example_Dishes', 'Example_note', 2, [[W0, 2]]]]);
  assert.deepEqual(data.waste.map(w => [w.kind, w.day]), [['cardboard', '2026-12-08']]);
  assert.equal(data.notes.body, 'Example_Wifi: Example_phrase');
  const page = (await call('/more/export')).body;
  assert.match(page, /Die WG-Infos stehen im Klartext darin, auch ein Passwort/);
}));

// --- the review of 0.13.0 ----------------------------------------------------

/** Luca's feed as `[{ UID, SEQUENCE, SUMMARY, ... }]`, one object per entry. */
async function lucaFeed({ call, bare }) {
  const res = await call('/api/calendar/feed', { method: 'POST', jwt: token({ email: LUCA }), body: {} });
  const out = await bare(`/cal/${json(res).token}.ics`, { jwt: null });
  assert.equal(out.status, 200);
  return out.body.replace(/\r\n /g, '').split('\r\n').join('\n').split('BEGIN:VEVENT\n').slice(1)
    .map(e => Object.fromEntries(e.split('\n').filter(l => l.includes(':')).map(l => [l.split(/[:;]/)[0], l.slice(l.indexOf(':') + 1)])));
}

test('the feed: chores and collection days never push an event out of the 1000 entries, and a chore of one person fills a year of weeks', () => withHome(async ({ call, bare, members, db }) => {
  people(members);
  const chores = api(call);
  await chores.add({ name: 'Example_Dishes', members: [1] });
  await chores.addWaste({ kind: 'paper', day: '2026-12-08', every_weeks: 1 });
  for (let i = 0; i < 1005; i += 1) {
    db.run("INSERT INTO event (household_id, title, start_day, end_day, created_at) VALUES (1, ?, '2026-12-20', '2026-12-20', '2026-12-05T00:00:00.000Z')", `Example_Many_${String(i).padStart(4, '0')}`);
  }
  const feed = await lucaFeed({ call, bare });
  assert.equal(feed.filter(e => e.SUMMARY.startsWith('Example_Many_')).length, 1000, 'the events keep their own limit');
  assert.ok(feed.filter(e => e.SUMMARY === 'Example_Dishes').length >= 52, 'and every week of the year of chores is there');
  assert.ok(feed.filter(e => e.SUMMARY === 'Papier').length >= 52, 'and every collection day');
}), { now: '2026-12-05T14:05:09Z' });

test('the feed: a renamed chore and an edited collection day carry a higher SEQUENCE under the same UID, so a calendar app takes the change', () => withHome(async ({ call, bare, members }) => {
  people(members);
  const chores = api(call);
  const { id } = json(await chores.add({ name: 'Example_Dishes', members: [1] }));
  const waste = json(await chores.addWaste({ kind: 'paper', day: '2026-12-08' }));
  const before = await lucaFeed({ call, bare });
  const choreUid = `c${id}-20261130@hushaut.example.com`;
  const wasteUid = `w${waste.id}-20261208@hushaut.example.com`;
  const seq = (feed, uid) => Number(feed.find(e => e.UID === uid).SEQUENCE);
  await chores.put(id, { name: 'Example_Kitchen', note: '', members: [1], version: 1 });
  await chores.week(id, { week: W0, action: 'done', version: 0 });
  await call(`/api/waste/${waste.id}`, { method: 'PUT', body: { kind: 'cardboard', day: '2026-12-08', version: 1 } });
  const after = await lucaFeed({ call, bare });
  assert.equal(after.find(e => e.UID === choreUid).SUMMARY, 'Example_Kitchen');
  assert.ok(seq(after, choreUid) > seq(before, choreUid), 'rename and tick each raise it');
  assert.equal(after.find(e => e.UID === wasteUid).SUMMARY, 'Karton');
  assert.ok(seq(after, wasteUid) > seq(before, wasteUid));
  const renamed = await call(`/api/chores/${id}`, { method: 'PUT', body: { name: 'Example_Kitchen_2', note: '', members: [1], version: 2 } });
  assert.equal(renamed.status, 200);
  assert.ok(seq(await lucaFeed({ call, bare }), choreUid) > seq(after, choreUid), 'a second rename raises it again, though no week changed');
}), { now: '2026-12-05T14:05:09Z' });

test('names in the sentences: "you" has its own form in German and its own case in English, and a done chore does not say whose turn it is', () => withHome(async ({ call, members }) => {
  people(members);
  const chores = api(call);
  const a = json(await chores.add({ name: 'Example_Dishes', members: [2, 1] }));
  const b = json(await chores.add({ name: 'Example_Bins', members: [1, 2] }));
  const c = json(await chores.add({ name: 'Example_Stairs', members: [2, 1] }));
  await chores.week(a.id, { week: W0, action: 'done', version: 0 }, token({ email: LUCA }));
  await chores.week(b.id, { week: W0, action: 'handover', to: 2, version: 0 });
  await chores.week(c.id, { week: W0, action: 'handover', to: 1, version: 0 }, MARA_JWT());
  const de = (await call('/chores')).body;
  const en = (await call('/chores', { jwt: MARA_JWT() })).body;
  assert.match(de, /Erledigt von dir, /);
  assert.match(de, /Übergeben von dir an Mara/);
  assert.match(de, /Übergeben von Mara an dich/);
  assert.doesNotMatch(de, /von Du\b|an Du\b/);
  assert.match(en, /Handed over from Luca to you/);
  assert.match(en, /Handed over from you to Luca/);
  assert.doesNotMatch(en, /\bYou\b/);
  const done = de.slice(de.indexOf(`data-chore="${a.id}"`), de.indexOf('</li>', de.indexOf(`data-chore="${a.id}"`)));
  assert.match(done, /chore-state is-done/);
  assert.doesNotMatch(done, /ist dran|chore-who/, 'the done row has one statement');
  const preview = (await call('/')).body;
  const cardRow = preview.slice(preview.indexOf('Example_Dishes'), preview.indexOf('</li>', preview.indexOf('Example_Dishes')));
  assert.doesNotMatch(cardRow, /ist dran/, 'nor does the overview card');
}));

test('the day panel does not say that nothing is planned when it lists chores or a collection, and its headings carry no icon of their own', () => withHome(async ({ call, members }) => {
  people(members);
  const chores = api(call);
  await chores.add({ name: 'Example_Dishes', members: [1, 2] });
  await chores.addWaste({ kind: 'paper', day: '2026-12-12' });
  const panel = async day => {
    const html = (await call(`/calendar?month=2026-12&day=${day}`)).body;
    return html.slice(html.indexOf('cal-panel'));
  };
  const monday = await panel('2026-12-07');
  assert.match(monday, /cal-extra-title">Ämtli der Woche</);
  assert.doesNotMatch(monday, /nichts geplant/);
  const saturday = await panel('2026-12-12');
  assert.match(saturday, /cal-extra-title">Entsorgung</);
  assert.doesNotMatch(saturday, /nichts geplant/);
  assert.equal((saturday.match(/<svg/g) ?? []).length >= 1, true);
  assert.doesNotMatch(saturday.slice(saturday.indexOf('cal-extra-title'), saturday.indexOf('waste-days')), /<svg/, 'the heading has no bin icon: each row has one');
  assert.match(await panel('2026-12-09'), /nichts geplant/, 'a day with nothing still says so');
}));

test('a household without chores sees the empty sentence once, with the way to add one beside it, and the week line is short and on no management page', () => withHome(async ({ call, members }) => {
  people(members);
  const html = (await call('/chores')).body;
  assert.equal(html.match(/Noch keine Ämtli/g).length, 1);
  const empty = html.slice(html.indexOf('Noch keine Ämtli'));
  assert.ok(empty.indexOf('/h/1/chores/manage') > 0 && empty.indexOf('/h/1/chores/manage') < empty.indexOf('Entsorgung'), 'the button follows the sentence');
  assert.equal(html.match(/\/h\/1\/chores\/manage/g).length, 1, 'and the manage card is not repeated at the bottom');
  assert.doesNotMatch(html, /Nächste Woche/);
  const english = (await call('/chores', { jwt: MARA_JWT() })).body;
  assert.match(english, /under ‘Manage’\./);
  await api(call).add();
  const full = (await call('/chores')).body;
  assert.match(full, /Woche 49, 30\.11\. bis 6\.12\./);
  assert.match(full, /Nächste Woche/);
  assert.doesNotMatch((await call('/chores/manage')).body, /Woche 49/);
}));

test('the overview puts the chores card in its own box, which the stylesheet lifts to the top of the phone stack', () => withHome(async ({ call, members }) => {
  people(members);
  await api(call).add({ members: [1, 2] });
  const html = (await call('/')).body;
  assert.match(html, /<div class="page-grid overview-grid">/);
  assert.match(html, /<div class="chores-first"><section class="card">/);
}));
