// The shopping list over HTTP: the API (shapes, errors, versions, origin
// checks), the page (items, the cart, the expense link, the undo line,
// escaping, both languages), the card on the overview, the link on the More
// page, the prefill of the new-expense form and the export.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, NORA, withApp, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';
import { purposeOf } from '../public/lib/list.js';

const MARA_JWT = () => token({ email: MARA });
const people = members => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
};
const json = res => JSON.parse(res.body);

/** Makes the API calls of a test short. */
function api(call) {
  const send = (method, path, body, jwt) => call(`/api/list${path}`, { method, body, ...(jwt ? { jwt } : {}) });
  return {
    add: (text, note, jwt) => send('POST', '', { text, ...(note ? { note } : {}) }, jwt),
    put: (id, body) => send('PUT', `/${id}`, body),
    act: (id, action, version, jwt) => send('POST', `/${id}/${action}`, { version }, jwt),
    clear: () => send('POST', '/clear-done', {}),
    read: () => call('/api/list'),
  };
}

test('the API: add is 201 for a new item and 200 for one that is listed already; the list comes back with the suggestions', () => withHome(async ({ call, members }) => {
  people(members);
  const list = api(call);
  const first = await list.add('Example_Milk', '2 l');
  assert.equal(first.status, 201);
  assert.deepEqual([json(first).text, json(first).note, json(first).added_by, json(first).version], ['Example_Milk', '2 l', 1, 1]);
  const again = await list.add('example_milk', undefined, MARA_JWT());
  assert.equal(again.status, 200);
  assert.equal(json(again).id, json(first).id);
  await list.add('Example_Bread');
  const read = json(await list.read());
  assert.deepEqual(read.items.map(i => i.text), ['Example_Milk', 'Example_Bread']);
  assert.deepEqual(read.suggestions, ['Example_Bread', 'Example_Milk']);
  assert.equal((await list.read()).headers['cache-control'], 'no-store');
}));

test('the API: check, uncheck, update, remove, restore and clear done, each with the version, and the answers carry the new one', () => withHome(async ({ call, members }) => {
  people(members);
  const list = api(call);
  const { id } = json(await list.add('Example_Eggs'));
  const checked = json(await list.act(id, 'check', 1, MARA_JWT()));
  assert.deepEqual([checked.done, checked.done_by, checked.version], [true, 2, 2]);
  assert.equal(json(await list.act(id, 'uncheck', 2)).done, false);
  const changed = json(await list.put(id, { text: 'Example_Free_Range_Eggs', note: '10', version: 3 }));
  assert.deepEqual([changed.text, changed.note, changed.version], ['Example_Free_Range_Eggs', '10', 4]);
  const removed = json(await list.act(id, 'remove', 4));
  assert.deepEqual([removed.removed, removed.version], [true, 5]);
  assert.deepEqual(json(await list.read()).items, []);
  assert.equal(json(await list.act(id, 'restore', 5)).removed, false);
  await list.act(id, 'check', 6);
  assert.deepEqual(json(await list.clear()), { removed: 1 });
  assert.deepEqual(json(await list.clear()), { removed: 0 });
}));

test('the API: a wrong field is a 400 that names it, a stale version is a 409 with the stored one, a wrong state is a 409, an unknown id is a 404', () => withHome(async ({ call, members }) => {
  people(members);
  const list = api(call);
  const empty = await list.add('   ');
  assert.equal(empty.status, 400);
  assert.deepEqual([json(empty).field, json(empty).error], ['text', 'Schreibe den Artikel mit 1 bis 80 Zeichen.']);
  const english = await call('/api/list', { method: 'POST', body: { text: '' }, jwt: MARA_JWT() });
  assert.equal(json(english).error, 'Write the item in 1 to 80 characters.');
  assert.equal(json(await call('/api/list', { method: 'POST', body: { text: 'Example_X', note: 'n'.repeat(81) } })).field, 'note');
  const { id } = json(await list.add('Example_Rice'));
  const stale = await list.act(id, 'check', 7);
  assert.equal(stale.status, 409);
  assert.deepEqual([json(stale).field, json(stale).current], ['version', 1]);
  assert.equal((await list.act(id, 'check')).status, 400, 'no version is a 400');
  assert.equal(json(await list.act(id, 'check')).field, 'version');
  const notRemoved = await list.act(id, 'restore', 1);
  assert.deepEqual([notRemoved.status, json(notRemoved).field], [409, 'id']);
  await list.act(id, 'remove', 1);
  assert.equal((await list.act(id, 'check', 2)).status, 409, 'a removed item cannot be checked');
  assert.equal((await list.put(id, { text: 'Example_X', version: 2 })).status, 409);
  for (const [method, path] of [['PUT', '/999'], ['POST', '/999/check'], ['POST', '/999/uncheck'], ['POST', '/999/remove'], ['POST', '/999/restore']]) {
    assert.equal((await call(`/api/list${path}`, { method, body: { text: 'Example_X', version: 1 } })).status, 404, `${method} ${path}`);
  }
  assert.equal((await call('/api/list/0/check', { method: 'POST', body: { version: 1 } })).status, 404);
}));

test('the API: a write from another site or without the header is refused like every write, and a stranger sees nothing', () => withHome(async ({ call, members, db }) => {
  people(members);
  const stranger = { jwt: token({ email: NORA }) };
  assert.equal((await call('/api/list', { method: 'POST', body: { text: 'Example_X' }, site: 'cross-site' })).status, 403);
  assert.equal((await call('/api/list', { method: 'POST', body: { text: 'Example_X' }, xhr: false })).status, 403);
  assert.equal((await call('/api/list', { method: 'POST', body: { text: 'Example_X' }, ...stranger })).status, 404);
  assert.equal((await call('/api/list', stranger)).status, 404);
  assert.equal((await call('/list', stranger)).status, 404);
  assert.equal((await call('/api/list/clear-done', { method: 'POST', body: {}, ...stranger })).status, 404);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM list_item').n, 0);
}));

test('the page: open items, the cart, the notes, and the add form with the earlier items as suggestions', () => withHome(async ({ call, members }) => {
  people(members);
  const list = api(call);
  const milk = json(await list.add('Example_Milk', '2 l'));
  const bread = json(await list.add('Example_Bread'));
  await list.add('Example_Eggs');
  await list.act(bread.id, 'check', 1);
  const html = (await call('/list')).body;
  assert.match(html, /<title>Einkaufsliste · hushaut<\/title>/);
  const openPart = html.slice(html.indexOf('id="list-open"'), html.indexOf('id="list-done-wrap"'));
  const donePart = html.slice(html.indexOf('id="list-done"'));
  assert.deepEqual([...openPart.matchAll(/data-text="([^"]*)"/g)].map(m => m[1]), ['Example_Milk', 'Example_Eggs']);
  assert.deepEqual([...donePart.matchAll(/data-text="([^"]*)"/g)].map(m => m[1]), ['Example_Bread']);
  assert.match(html, new RegExp(`<li class="shop-item" data-id="${milk.id}" data-version="1" data-text="Example_Milk" data-note="2 l" data-done="0" data-added-by="1" data-created="[^"]+" data-done-by="" data-done-at="">`));
  assert.match(html, /<span class="shop-note">2 l<\/span>/);
  assert.match(html, /<span class="shop-note" hidden><\/span>/, 'an empty note is hidden, not left out, so that the script can fill it');
  assert.match(donePart, /data-done="1"[\s\S]*aria-pressed="true"/);
  assert.match(html, /<input id="text" name="text"[^>]*maxlength="80"[^>]*list="list-suggestions"/);
  assert.deepEqual([...html.matchAll(/<option value="([^"]*)">/g)].map(m => m[1]).sort(), ['Example_Bread', 'Example_Eggs', 'Example_Milk']);
  assert.doesNotMatch(html, /id="list-done-wrap" hidden/, 'the cart shows when it holds an item');
  assert.match(html, /id="list-empty" hidden>/, 'the empty note is hidden, the list is not empty');
  assert.match(html, /<script[^>]* src="[^"]*list\.js"/);
  assert.match(html, /data-base="\/h\/1"/);
  // Every control has a name for assistive technology, the item's own.
  assert.match(html, /aria-label="Example_Milk bearbeiten"/);
  assert.match(html, /aria-label="Example_Milk löschen"/);
  // The script adds a row from the template and says what it did in the status line, with the texts of the page's language.
  assert.match(html, /<template id="list-row"><li class="shop-item" data-id="0"/);
  assert.match(html, /<p class="sr-only" id="list-status" role="status" aria-live="polite"><\/p>/);
  assert.match(html, /data-msg-edit="\{name\} bearbeiten"[^>]*data-msg-remove="\{name\} löschen"[^>]*data-msg-added="\{name\} hinzugefügt"/);
  // Two headings under the h1, one per card: no h3 jumps a level, and the edit form is a card of its own.
  assert.deepEqual([...html.matchAll(/<h([1-6])[ >]/g)].map(m => m[1]).filter(level => level !== '1'), ['2', '2', '2', '2']);
  assert.match(html, /<form id="list-edit" class="card" novalidate hidden/);
  assert.match(html, /<details class="shop-more" id="list-note-more">\s*<summary>Menge oder Hinweis<\/summary>/);
  const english = (await call('/list', { jwt: MARA_JWT() })).body;
  assert.match(english, /data-msg-added="\{name\} added"/);
  assert.match(english, /<title>Shopping list · hushaut<\/title>/);
  assert.match(english, /aria-label="Edit Example_Milk"/);
  assert.match(english, />In the cart<\/h2>/);
}));

test('the API: a text that is on the list already is a 409 on update and restore, with the key under the field text', () => withHome(async ({ call, members }) => {
  people(members);
  const list = api(call);
  await list.add('Example_Milk');
  const bread = json(await list.add('Example_Bread'));
  const clash = await list.put(bread.id, { text: 'EXAMPLE_milk', note: '', version: 1 });
  assert.equal(clash.status, 409);
  assert.deepEqual([json(clash).field, json(clash).error], ['text', 'Dieser Artikel steht schon auf der Liste.']);
  await list.act(bread.id, 'remove', 1);
  await list.add('Example_Bread');
  const back = await list.act(bread.id, 'restore', 2);
  assert.deepEqual([back.status, json(back).field], [409, 'text']);
  const english = await call(`/api/list/${bread.id}/restore`, { method: 'POST', body: { version: 2 }, jwt: MARA_JWT() });
  assert.equal(json(english).error, 'This item is on the list already.');
}));

test('the page: an empty list says so and hides the cart, and the expense link has no purpose yet', () => withHome(async ({ call, members }) => {
  people(members);
  const html = (await call('/list')).body;
  assert.match(html, /<div class="empty shop-empty" id="list-empty">[\s\S]*<p class="empty-title">Nichts zu kaufen<\/p>/);
  assert.match(html, /id="list-done-wrap" hidden>/);
  assert.match(html, /href="\/h\/1\/expenses\/new\?category=groceries" id="list-expense"/);
}));

test('the page: the link "record as expense" carries the checked items as the purpose and the category groceries, and the form takes it', () => withHome(async ({ call, members }) => {
  people(members);
  const list = api(call);
  const a = json(await list.add('Example_Milk'));
  const b = json(await list.add('Example_Bread & Butter'));
  await list.add('Example_Open');
  await list.act(a.id, 'check', 1);
  await list.act(b.id, 'check', 1);
  const html = (await call('/list')).body;
  const href = /<a class="btn btn-primary" href="([^"]*)" id="list-expense"/.exec(html)[1];
  // The newest checked comes first, as in the cart.
  assert.equal(href, `/h/1/expenses/new?purpose=${encodeURIComponent('Example_Bread & Butter, Example_Milk')}&amp;category=groceries&amp;finish=${b.id}.${a.id}`);
  const form = (await call(href.replaceAll('&amp;', '&'))).body;
  assert.match(form, /<input id="purpose" name="purpose"[^>]* value="Example_Bread &amp; Butter, Example_Milk"/);
  assert.match(form, /<option value="groceries" selected>Lebensmittel<\/option>/);
  assert.doesNotMatch(form, /<option value="" selected>/);
  // The ids go on to the form, which sends them with the expense: the cart is emptied by that save and by nothing else.
  assert.match(form, new RegExp(`data-finish="${b.id},${a.id}"`));
}));

test('the new-expense form without a query is as it was, and a bad purpose or category is left out', () => withHome(async ({ call, members }) => {
  people(members);
  const plain = (await call('/expenses/new')).body;
  assert.match(plain, /<input id="purpose" name="purpose"[^>]* value=""/);
  assert.match(plain, /<option value="" selected>/);
  const bad = (await call(`/expenses/new?purpose=${'x'.repeat(81)}&category=nonsense`)).body;
  assert.match(bad, /<input id="purpose" name="purpose"[^>]* value=""/);
  assert.match(bad, /<option value="" selected>/);
  const control = (await call('/expenses/new?purpose=a%07b&category=drinks')).body;
  assert.match(control, /<input id="purpose" name="purpose"[^>]* value=""/);
  assert.match(control, /<option value="drinks" selected>/);
  const markup = (await call(`/expenses/new?purpose=${encodeURIComponent('<b onmouseover=x>"')}`)).body;
  assert.match(markup, / value="&lt;b onmouseover=x&gt;&quot;"/);
  assert.doesNotMatch(markup, /<b onmouseover/);
  // An edit ignores the query: it shows what is stored.
  assert.equal((await call('/expenses/1/edit?purpose=Example_X')).status, 404);
}));

test('the page: item texts and notes that carry markup are escaped everywhere they are written', () => withHome(async ({ call, members }) => {
  people(members);
  const evil = '<img src=x onerror=alert(1)>';
  const list = api(call);
  const { id } = json(await list.add(evil, '"><script>1</script>'));
  await list.act(id, 'remove', 1);
  const removed = (await call(`/list?removed=${id}`)).body;
  await list.add(evil, '"><script>1</script>');
  const open = (await call('/list')).body;
  for (const html of [open, removed]) {
    assert.doesNotMatch(html, /<img src=x/);
    assert.doesNotMatch(html, /<script>1<\/script>/);
  }
  assert.match(open, /data-text="&lt;img src=x onerror=alert\(1\)&gt;"/);
  assert.match(open, /<option value="&lt;img src=x onerror=alert\(1\)&gt;">/);
}));

test('the page: after a removal the address names the item and the page offers the undo with its version; an item that is not removed, or not there, offers nothing', () => withHome(async ({ call, members }) => {
  people(members);
  const list = api(call);
  const { id } = json(await list.add('Example_Milk'));
  assert.doesNotMatch((await call(`/list?removed=${id}`)).body, /id="undo"/, 'not removed: no undo');
  await list.act(id, 'remove', 1);
  const html = (await call(`/list?removed=${id}`)).body;
  assert.match(html, new RegExp(`<div class="undo" id="undo-box" data-id="${id}" data-version="2"`));
  assert.match(html, /Gelöscht: Example_Milk\./);
  assert.match(html, /<button type="button" class="banner-action" id="undo">Rückgängig<\/button>/);
  assert.doesNotMatch((await call('/list?removed=999')).body, /id="undo"/);
  assert.doesNotMatch((await call('/list?removed=abc')).body, /id="undo"/);
  assert.equal((await call('/list?removed=999')).status, 200);
  assert.match((await call(`/list?removed=${id}`, { jwt: MARA_JWT() })).body, /Deleted: Example_Milk\./);
  assert.equal(json(await list.act(id, 'restore', 2)).removed, false);
  assert.doesNotMatch((await call(`/list?removed=${id}`)).body, /id="undo"/, 'after the undo the address offers nothing');
}));

test('a GET of the page and of the API writes nothing', () => withHome(async ({ call, members, db }) => {
  people(members);
  const { id } = json(await api(call).add('Example_Milk'));
  await api(call).act(id, 'remove', 1);
  const rows = () => [db.get('SELECT COUNT(*) AS n FROM list_item').n, db.get('SELECT COUNT(*) AS n FROM op').n, db.get('SELECT SUM(version) AS v FROM list_item').v];
  const before = rows();
  await call('/list');
  await call(`/list?removed=${id}`);
  await call('/api/list');
  await call('/');
  assert.deepEqual(rows(), before);
}));

test('the overview shows the number of open items and a way to the list; the More page links to it in the planning card', () => withHome(async ({ call, members }) => {
  people(members);
  const list = api(call);
  assert.match((await call('/')).body, /<h2 class="card-title">Einkaufsliste<\/h2>\s*<p>Im Moment ist nichts zu kaufen\.<\/p>/);
  const { id } = json(await list.add('Example_Milk'));
  assert.match((await call('/')).body, /<p>Ein Artikel zu kaufen\.<\/p>/);
  await list.add('Example_Bread');
  await list.add('Example_Eggs');
  assert.match((await call('/')).body, /<p>3 Artikel zu kaufen\.<\/p>/);
  assert.match((await call('/', { jwt: MARA_JWT() })).body, /<p>3 items to buy\.<\/p>/);
  await list.act(id, 'check', 1);
  assert.match((await call('/')).body, /<p>2 Artikel zu kaufen\.<\/p>/, 'a checked item is not open any more');
  assert.match((await call('/')).body, /<a class="btn btn-secondary" href="\/h\/1\/list">Liste öffnen<\/a>/);
  assert.match((await call('/more')).body, /<h2 class="card-title">Planung und Listen<\/h2>/);
  assert.match((await call('/more')).body, /<a class="menu-row" href="\/h\/1\/list"><span class="menu-label">Einkaufsliste<\/span>/);
}));

test('the overview of a household with one person has the card too: the list needs nobody to split with', () => withHome(async ({ call, members }) => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  const alone = (await call('/')).body;
  assert.match(alone, /<h2 class="card-title">Einkaufsliste<\/h2>\s*<p>Im Moment ist nichts zu kaufen\.<\/p>/);
  assert.match(alone, /href="\/h\/1\/list">Liste öffnen<\/a>/);
  await call('/api/list', { method: 'POST', body: { text: 'Example_Milk' } });
  assert.match((await call('/')).body, /<p>Ein Artikel zu kaufen\.<\/p>/);
}));

test('the JSON export holds the list', () => withHome(async ({ call, members }) => {
  people(members);
  const list = api(call);
  const { id } = json(await list.add('Example_Milk', '2 l'));
  await list.add('Example_Gone');
  await list.act(id, 'check', 1, MARA_JWT());
  await call('/api/list/2/remove', { method: 'POST', body: { version: 1 } });
  const data = json(await call('/export/hushaut.json'));
  assert.deepEqual(data.list, [{
    id, text: 'Example_Milk', note: '2 l', added_by: 1, created_at: data.list[0].created_at, done: true, done_by: 2, done_at: data.list[0].done_at, removed: false, removed_at: null, version: 2,
  }]);
}));

test('purposeOf: distinct texts in order, cut at an item, an ellipsis, and nothing for nothing', () => {
  assert.equal(purposeOf([]), '');
  assert.equal(purposeOf(['Milk', ' milk ', 'Bread', '', '  ']), 'Milk, Bread');
  assert.equal(purposeOf(['a'.repeat(80)]), 'a'.repeat(80), 'exactly the limit is kept');
  const many = Array.from({ length: 30 }, (_, i) => `Item${i}`);
  const cut = purposeOf(many);
  assert.ok([...cut].length <= 80);
  assert.match(cut, /^Item0, Item1, .*Item\d+…$/, 'cut after a whole item');
  assert.ok(!cut.slice(0, -1).endsWith(','), 'no comma before the ellipsis');
  const long = purposeOf(['b'.repeat(200), 'c']);
  assert.equal([...long].length, 80);
  assert.ok(long.endsWith('…'));
  assert.equal(purposeOf(['ä'.repeat(100)]).length, 80, 'counted in characters');
});

test('the page: it carries what the offline script needs (the person, the status lines, the words for "not sent yet") in both languages, and no row leaves the "not sent" word out', () => withHome(async ({ call, members }) => {
  people(members);
  const list = api(call);
  await list.add('Example_Milk');
  for (const [jwt, language, words] of [[undefined, 'de', 'noch nicht gesendet'], [MARA_JWT(), 'en', 'not sent yet']]) {
    const html = (await call('/list', { jwt })).body;
    assert.match(html, /<p class="sync-line" id="list-sync" role="status" hidden><svg [^>]*aria-hidden="true"[^>]*>.*<\/svg><span id="list-sync-text"><\/span><\/p>/, 'one status box with an icon, which the script fills');
    assert.match(html, /id="list-dropped" role="status" hidden/);
    assert.doesNotMatch(html, /list-online-only/, 'the hint is the last sentence of the one state line');
    assert.match(html, /data-msg-online-only="[^"]+"/);
    assert.equal([...html.matchAll(/id="list-sync"/g)].length, 1);
    assert.match(html, new RegExp(`id="list-root" data-base="/h/1" data-member="${language === 'de' ? 1 : 2}"`));
    // The row and the template hold the hidden words, so the script only shows them.
    assert.equal([...html.matchAll(new RegExp(`<span class="shop-pending" hidden>${words}</span>`, 'g'))].length, 2, `${language}: the row and the template`);
    for (const attr of ['online-only', 'unavailable', 'offline', 'waiting-one', 'waiting', 'sending', 'sent', 'denied', 'dropped', 'full', 'invalid']) assert.match(html, new RegExp(`data-msg-${attr}="[^"]+"`), `${language}: ${attr}`);
    assert.match(html, /data-msg-waiting="[^"]*\{count\}/);
    assert.match(html, /data-msg-dropped="[^"]*\{names\}/);
  }
}));

test('every page of a household names the ids of the person\'s memberships for the service worker, and nothing else does', () => withApp(async ({ call, stores }) => {
  const one = stores.access.createHousehold({ email: LUCA, household: 'Example_One', name: 'Luca', short: 'LU', language: 'en' }, new Date('2026-12-05T14:05:09Z'));
  const two = stores.access.createHousehold({ email: LUCA, household: 'Example_Two', name: 'Luca', short: 'LU', language: 'en' }, new Date('2026-12-05T14:05:09Z'));
  const expected = `${one.household}.${one.member},${two.household}.${two.member}`;
  for (const path of [`/h/${one.household}/list`, `/h/${two.household}/list`, `/h/${one.household}/more`]) {
    const res = await call(path);
    assert.equal(res.headers['x-hushaut-memberships'], expected, path);
    assert.equal(res.headers['cache-control'], 'no-store', 'the page stays no-store: the worker keeps its own copy, the browser none');
    assert.match(res.headers['content-security-policy'], /script-src 'self'/);
  }
  // A person who is not a member gets the 404 of any unknown household, with no ids in it.
  const stranger = await call(`/h/${one.household}/list`, { jwt: token({ email: 'nora@example.com' }) });
  assert.equal(stranger.status, 404);
  assert.equal(stranger.headers['x-hushaut-memberships'], undefined);
  // The API, a redirect and a download carry none.
  assert.equal((await call(`/h/${one.household}/api/list`)).headers['x-hushaut-memberships'], undefined);
  assert.equal((await call('/static/0.0.0-test/app.css')).headers['x-hushaut-memberships'], undefined);
}));

// ---- the navigation, who and when, the symbols, the layout -----------------------------

test('the page: the list has its own place in the navigation, between expenses and calendar, and is the current one (exactly) on its own page', () => withHome(async ({ call, members }) => {
  people(members);
  const html = (await call('/list')).body;
  const keys = [...html.matchAll(/data-nav="([a-z]+)"/g)].map(m => m[1]);
  assert.deepEqual(keys, ['new', 'overview', 'expenses', 'list', 'calendar', 'settle', 'more']);
  assert.match(html, /<a class="nav-item" data-nav="list" href="\/h\/1\/list" aria-current="page" title="Einkaufsliste">/);
  assert.equal(html.match(/aria-current/g).length, 1, 'only the list is current, no longer "more"');
  assert.match(html, /<span class="nav-label">Einkaufsliste<\/span><span class="nav-short" aria-hidden="true">Liste<\/span>/, 'the full name for a screen reader and the rail, the short word for the phone bar');
  assert.doesNotMatch(html, /class="back"/, 'a place of the bar needs no way back to More');
  const en = (await call('/list', { jwt: MARA_JWT() })).body;
  assert.match(en, /<span class="nav-label">Shopping list<\/span><span class="nav-short" aria-hidden="true">List<\/span>/);
  // Any other page leaves it unmarked.
  assert.doesNotMatch((await call('/more')).body, /data-nav="list"[^>]*aria-current/);
}));

test('the More page has the statement at its top for the phone, in a card the rail hides', () => withHome(async ({ call, members }) => {
  people(members);
  const html = (await call('/more')).body;
  assert.match(html, /<div class="col">\n<section class="card phone-only">\n<nav class="menu" aria-label="Abrechnung">\n<a class="menu-row" href="\/h\/1\/settle"><span class="menu-label">Abrechnung<\/span>/);
  assert.equal(html.match(/class="menu-row" href="\/h\/1\/settle"/g).length, 1);
}));

test('the page: every row says who added the item and when, in the hue of the person, and an item in the cart says who checked it', () => withHome(async ({ call, members }) => {
  people(members);
  const list = api(call);
  const milk = json(await list.add('Example_Milk'));
  const bread = json(await list.add('Example_Bread', undefined, MARA_JWT()));
  await list.act(bread.id, 'check', 1);
  await list.add('Example_Eggs', undefined, MARA_JWT());
  const html = (await call('/list')).body;
  const rowOf = id => html.match(new RegExp(`<li class="shop-item" data-id="${id}"[\\s\\S]*?</li>`))[0];
  const open = rowOf(milk.id);
  assert.match(open, /<span class="shop-meta"><span class="cal-badge shop-badge cal-hue-blue" aria-hidden="true">LU<\/span><span class="sr-only shop-by">Hinzugefügt von <\/span><span class="shop-who">Luca, heute<\/span><\/span>/);
  const checked = rowOf(bread.id);
  assert.match(checked, /data-done="1" data-added-by="2" data-created="[^"]+" data-done-by="1" data-done-at="[^"]+"/);
  assert.match(checked, /<span class="cal-badge shop-badge cal-hue-blue" aria-hidden="true">LU<\/span><span class="sr-only shop-by">Abgehakt von <\/span><span class="shop-who">Luca, heute<\/span>/, 'checked by Luca, who is not the one who added it');
  const english = (await call('/list', { jwt: MARA_JWT() })).body;
  assert.match(english, /<span class="cal-badge shop-badge cal-hue-green" aria-hidden="true">MA<\/span><span class="sr-only shop-by">Added by <\/span><span class="shop-who">Mara, today<\/span>/);
  // Nothing of an address, and the people for the script are ids, names, short codes and hues.
  assert.doesNotMatch(html, new RegExp(`${LUCA.replace('.', '\\.')}|${MARA.replace('.', '\\.')}`));
  const people_ = JSON.parse(html.match(/data-people="([^"]*)"/)[1].replaceAll('&quot;', '"'));
  assert.deepEqual(people_, [{ id: 1, name: 'Luca', short: 'LU', hue: 'blue' }, { id: 2, name: 'Mara', short: 'MA', hue: 'green' }]);
  assert.match(html, /data-zone="Europe\/Zurich" /);
}));

test('the page: the day words follow the household\'s zone and the clock of the server', () => withHome(async ({ call, members, db }) => {
  people(members);
  const list = api(call);
  const old = json(await list.add('Example_Old'));
  const yesterday = json(await list.add('Example_Yesterday'));
  // The clock of the test app is 2026-12-05 14:05 UTC, a Saturday.
  db.run('UPDATE list_item SET created_at = ? WHERE id = ?', '2026-12-04T10:00:00.000Z', yesterday.id);
  db.run('UPDATE list_item SET created_at = ? WHERE id = ?', '2025-03-04T12:00:00.000Z', old.id);
  const html = (await call('/list')).body;
  assert.match(html, /<span class="shop-who">Luca, gestern<\/span>/);
  assert.match(html, /<span class="shop-who">Luca, 4\.3\.2025<\/span>/);
}));

test('the page: the symbol of a row follows its words, the sprite holds every group once, and the template has the neutral one', () => withHome(async ({ call, members }) => {
  people(members);
  const list = api(call);
  const milk = json(await list.add('Example_Milch'));
  await list.add('Example_Zahnpasta');
  await list.add('Example_Nothing_Known');
  const html = (await call('/list')).body;
  const rowOf = id => html.match(new RegExp(`<li class="shop-item" data-id="${id}"[\\s\\S]*?</li>`))[0];
  assert.match(rowOf(milk.id), /<span class="shop-sym"><svg class="icon"[^>]*><use class="shop-use" href="#sym-dairy"><\/use><\/svg><\/span>/);
  assert.deepEqual([...html.matchAll(/href="#sym-([a-z]+)"/g)].map(m => m[1]), ['other', 'dairy', 'hygiene', 'other'], 'the template, then the rows');
  assert.deepEqual([...html.matchAll(/<symbol id="sym-([a-z]+)" viewBox="0 0 24 24">/g)].map(m => m[1]), ['produce', 'bread', 'dairy', 'meat', 'drinks', 'frozen', 'pantry', 'household', 'hygiene', 'pets', 'other']);
  assert.match(html, /<svg class="sprite" width="0" height="0" aria-hidden="true" focusable="false">/);
  assert.doesNotMatch(html.slice(html.indexOf('<body')), /<svg[^>]*\sstyle=|<img|\.svg"/, 'the symbols are in the page: no file, no image, no style attribute');
  // The list is not sorted by them: the order is still the order of adding.
  assert.deepEqual([...html.slice(html.indexOf('id="list-open"')).matchAll(/data-text="([^"]*)"/g)].map(m => m[1]).slice(0, 3), ['Example_Milch', 'Example_Zahnpasta', 'Example_Nothing_Known']);
}));

test('the page: the heading of the open items carries their number, the add form is the narrow column and the list the main one, and an empty list has a real empty state', () => withHome(async ({ call, members }) => {
  people(members);
  const empty = (await call('/list')).body;
  assert.match(empty, /<h2 class="card-title">Zu kaufen <span class="shop-count" id="list-count">0<\/span><\/h2>/);
  assert.match(empty, /<div class="empty shop-empty" id="list-empty">\n<svg class="icon"[^>]*>[\s\S]*?<\/svg>\n<p class="empty-title">Nichts zu kaufen<\/p>\n<p>Schreib ins Feld, was du brauchst\. Alle im Haushalt sehen die Liste\.<\/p>\n<\/div>/);
  const list = api(call);
  await list.add('Example_Milk');
  await list.add('Example_Bread');
  const two = (await call('/list')).body;
  assert.match(two, /id="list-count">2<\/span>/);
  const eggs = json(await list.add('Example_Eggs'));
  await list.act(eggs.id, 'check', 1);
  assert.match((await call('/list')).body, /id="list-count">2<\/span>/, 'an item in the cart is not counted');
  assert.match(two, /id="list-empty" hidden>/);
  // The grid: the first column (the form) is the narrow one, the second holds the list.
  assert.match(two, /<div class="page-grid list-cols" id="list-root"/);
  assert.ok(two.indexOf('class="col list-side"') < two.indexOf('id="list-open"'), 'the form comes first, as on a phone');
}));
