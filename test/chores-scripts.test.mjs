// The scripts of the chores page, the management page and the notes page
// (public/chores.js, chores-manage.js, notes.js), run in a node:vm context with
// a fake document and fetch: what they send, and what they do with the answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { element, fakeForm, plain, run, settle } from './fixtures/dom.mjs';

/** A fetch that records its calls and answers from `answer(url, options, n)`. */
function network(answer, hold) {
  const sent = [];
  const fetch = async (url, options) => {
    sent.push([url, options]);
    if (hold) await hold(url, options);
    const { status, data } = answer(url, options, sent.length);
    return { status, json: async () => data };
  };
  return { sent, fetch, body: i => JSON.parse(sent.at(i ?? -1)[1].body) };
}
const location = () => ({ assigned: [], assign(url) { this.assigned.push(url); } });

// --- the week page ----------------------------------------------------------

function weekWorld(answer) {
  const slot = element({ hidden: true });
  const root = element({ dataset: { msgSaved: 'Saved.', msgNetwork: 'No connection.', msgExpired: 'Session expired.', msgServer: 'Server error.' }, querySelector: s => (s === '[data-banner]' ? slot : null) });
  const list = element();
  const status = element();
  const select = element({ value: '2' });
  const row = element({ dataset: { chore: '7', week: '2026-11-30', version: '3' }, querySelector: s => (s === 'select' ? select : null) });
  const button = act => {
    const b = element({ dataset: { act }, closest: s => (s === '[data-chore]' ? row : null) });
    return b;
  };
  const net = network(answer);
  const loc = location();
  run(['lib/api.js', 'chores.js'], {
    document: { body: { dataset: { base: '/h/1' } }, getElementById: id => ({ 'chores-root': root, 'chores-list': list, 'chores-status': status })[id] ?? null },
    fetch: net.fetch, location: loc,
  });
  const press = async b => {
    list.listeners.click({ target: { closest: s => (s === 'button[data-act]' ? b : null) } });
    await settle();
  };
  return { net, loc, press, button, slot, status };
}

test('a tap sends the week and the version of the row, and a good answer reloads the page', async () => {
  const w = weekWorld(() => ({ status: 200, data: {} }));
  await w.press(w.button('done'));
  assert.equal(w.net.sent[0][0], '/h/1/api/chores/7/week');
  assert.equal(w.net.sent[0][1].method, 'POST');
  assert.deepEqual(plain(w.net.body()), { week: '2026-11-30', action: 'done', version: 3 });
  assert.deepEqual(w.loc.assigned, ['/h/1/chores']);
  assert.equal(w.status.textContent, 'Saved.');
  await w.press(w.button('handover'));
  assert.deepEqual(plain(w.net.body()), { week: '2026-11-30', action: 'handover', version: 3, to: 2 }, 'the person chosen in the list');
});

test('a stale answer reloads with the note, other refusals stay in the banner in the server\'s words, a lost connection says so', async () => {
  let answer = { status: 409, data: { field: 'version', error: 'Stale', current: 4 } };
  const w = weekWorld(() => answer);
  const b = w.button('skip');
  await w.press(b);
  assert.deepEqual(w.loc.assigned, ['/h/1/chores?stale=1']);
  answer = { status: 409, data: { field: 'week', error: 'This week is done.' } };
  assert.equal(b.disabled, true, 'a button stays off while the page reloads');
  const c = w.button('done');
  await w.press(c);
  assert.deepEqual([w.slot.hidden, w.slot.textContent, w.slot.className, c.disabled], [false, 'This week is done.', 'banner banner-error', false]);
  answer = { status: 0, data: null };
  await w.press(c);
  assert.equal(w.slot.textContent, 'No connection.');
  answer = { status: 401, data: null };
  await w.press(c);
  assert.equal(w.slot.textContent, 'Session expired.');
  answer = { status: 500, data: null };
  await w.press(c);
  assert.equal(w.slot.textContent, 'Server error.');
  assert.equal(w.loc.assigned.length, 1, 'no reload after a refusal');
});

test('a button that is busy is not sent twice', async () => {
  const w = weekWorld(() => ({ status: 200, data: {} }));
  const b = w.button('done');
  b.disabled = true;
  await w.press(b);
  assert.equal(w.net.sent.length, 0);
});

// --- the management page ----------------------------------------------------

function manageWorld({ answer = () => ({ status: 201, data: {} }), kind = 'chore', values = {}, dataset = {}, ticked = [true, true], order = [2, 1] } = {}) {
  const names = ['name', 'note', 'start_week', 'kind', 'label', 'day', 'every_weeks', 'until_day'];
  const page = fakeForm({ names, values: { name: ' Example_Dishes', note: '', start_week: '2026-11-30', kind: 'paper', label: '', day: '2026-12-08', every_weeks: '', until_day: '', ...values }, dataset: { kind, ...dataset } });
  const items = order.map((id, i) => element({
    dataset: { member: String(id) },
    querySelector: s => (s === 'input[type="checkbox"]' ? { checked: ticked[i] } : s === 'label span' ? { textContent: `P${id}` } : null),
  }));
  const parent = { children: items, insertBefore(node, ref) { items.splice(items.indexOf(node), 1); items.splice(items.indexOf(ref), 0, node); } };
  items.forEach(item => { item.parentNode = parent; Object.defineProperty(item, 'previousElementSibling', { get: () => items[items.indexOf(item) - 1] ?? null }); Object.defineProperty(item, 'nextElementSibling', { get: () => items[items.indexOf(item) + 1] ?? null }); });
  const realAll = page.form.querySelectorAll;
  page.form.querySelectorAll = s => (s === '.rotation-item' ? items : realAll(s));
  const labelBox = element({ hidden: true });
  const realOne = page.form.querySelector;
  page.form.querySelector = s => (s === '.waste-label' ? labelBox : realOne(s));
  const status = element();
  const slot = element({ hidden: true });
  const root = element({ dataset: { msgNetwork: 'No connection.', msgServer: 'Server error.', msgExpired: 'Session expired.', msgReload: 'Reload' }, querySelector: s => (s === '[data-banner]' ? slot : null) });
  const net = network(answer);
  const loc = location();
  const doc = {
    body: { dataset: { base: '/h/1' } },
    getElementById: id => ({ 'manage-status': status, 'manage-root': root })[id] ?? page.slots[id] ?? null,
    querySelectorAll: s => (s === 'form[data-kind]' ? [page.form] : []),
    addEventListener: (type, fn) => { doc.listeners[type] = fn; },
    listeners: {},
    createElement: page.document.createElement,
  };
  run(['lib/api.js', 'lib/form.js', 'chores-manage.js'], { document: doc, fetch: net.fetch, location: loc, crypto: { randomUUID: () => 'Example-uuid-00000001' } });
  const submit = async () => { await page.form.listeners.submit({ preventDefault() {} }); await settle(); };
  const click = async button => { doc.listeners.click({ target: { closest: s => (s === 'button' ? button : null) } }); await settle(); };
  return { page, net, loc, submit, click, items, status, slot, labelBox };
}

test('a new chore sends its name, note, the ticked people in list order and the start week, then reloads', async () => {
  const w = manageWorld();
  await w.submit();
  assert.equal(w.net.sent[0][0], '/h/1/api/chores');
  assert.equal(w.net.sent[0][1].method, 'POST');
  assert.deepEqual(plain(w.net.body()), { name: ' Example_Dishes', note: '', members: [2, 1], start_week: '2026-11-30' });
  assert.deepEqual(w.loc.assigned, ['/h/1/chores/manage']);
});

test('only the ticked people go, and a chore that exists is a PUT with its version and no start week', async () => {
  const w = manageWorld({ ticked: [false, true], dataset: { id: '7', version: '4' }, answer: () => ({ status: 200, data: {} }) });
  await w.submit();
  assert.equal(w.net.sent[0][0], '/h/1/api/chores/7');
  assert.equal(w.net.sent[0][1].method, 'PUT');
  assert.deepEqual(plain(w.net.body()), { name: ' Example_Dishes', note: '', members: [1], version: 4 });
});

test('a refusal shows under the field it names and the page stays', async () => {
  const w = manageWorld({ answer: () => ({ status: 400, data: { field: 'name', error: 'Write the name.' } }) });
  await w.submit();
  assert.equal(w.page.slots['name-error'].textContent, 'Write the name.');
  assert.equal(w.page.slots['name-error'].hidden, false);
  assert.deepEqual(w.loc.assigned, []);
});

test('a collection day sends the kind, the day and the rhythm; the empty fields are null', async () => {
  const w = manageWorld({ kind: 'waste', values: { kind: 'other', label: 'Example_Bulky', every_weeks: '2', until_day: '2027-03-01' } });
  await w.submit();
  assert.equal(w.net.sent[0][0], '/h/1/api/waste');
  assert.deepEqual(plain(w.net.body()), { kind: 'other', label: 'Example_Bulky', day: '2026-12-08', every_weeks: 2, until_day: '2027-03-01' });
  const single = manageWorld({ kind: 'waste', dataset: { id: '3', version: '2' }, answer: () => ({ status: 200, data: {} }) });
  await single.submit();
  assert.equal(single.net.sent[0][1].method, 'PUT');
  assert.deepEqual(plain(single.net.body()), { kind: 'paper', label: '', day: '2026-12-08', every_weeks: null, until_day: null, version: 2 });
});

test('the label box of a collection day shows for the kind "other" only', () => {
  const w = manageWorld({ kind: 'waste' });
  const kind = w.page.fields.kind;
  kind.value = 'other';
  kind.listeners.change();
  assert.equal(w.labelBox.hidden, false);
  kind.value = 'glass_metal';
  kind.listeners.change();
  assert.equal(w.labelBox.hidden, true);
});

test('the arrows move a person in the list and say where they are now; the ends stay', () => {
  const w = manageWorld();
  const arrow = (item, dir) => ({ dataset: { move: dir }, closest: s => (s === '.rotation-item' ? item : null), focus() { this.focused = true; } });
  const [first, second] = w.items;
  const down = arrow(first, 'down');
  const press = b => w.click(b);
  return press(down).then(() => {
    assert.deepEqual(w.items.map(i => i.dataset.member), ['1', '2']);
    assert.equal(w.status.textContent, 'P2: 2');
    assert.equal(down.focused, true);
    return press(arrow(first, 'down'));
  }).then(() => {
    assert.deepEqual(w.items.map(i => i.dataset.member), ['1', '2'], 'the last one cannot go further down');
    return press(arrow(second, 'up'));
  }).then(() => assert.deepEqual(w.items.map(i => i.dataset.member), ['1', '2'], 'the first cannot go further up'));
});

test('pause, delete and restore send the version of their item; waste buttons use the waste routes; a refusal goes to the banner', async () => {
  let answer = { status: 200, data: {} };
  const w = manageWorld({ answer: () => answer });
  const item = dataset => element({ dataset });
  const button = (act, it) => ({ dataset: { act }, closest: s => (s === '[data-version]' ? it : null), disabled: false });
  await w.click(button('pause', item({ chore: '7', version: '2' })));
  assert.equal(w.net.sent.at(-1)[0], '/h/1/api/chores/7/pause');
  assert.deepEqual(plain(w.net.body()), { version: 2 });
  await w.click(button('waste-remove', item({ waste: '3', version: '5' })));
  assert.equal(w.net.sent.at(-1)[0], '/h/1/api/waste/3/remove');
  assert.deepEqual(plain(w.net.body()), { version: 5 });
  assert.deepEqual(w.loc.assigned, ['/h/1/chores/manage', '/h/1/chores/manage']);
  answer = { status: 409, data: { field: 'version', error: 'Stale one.' } };
  const b = button('restore', item({ chore: '7', version: '1' }));
  await w.click(b);
  assert.deepEqual([w.slot.textContent, w.slot.hidden, b.disabled], ['Stale one.', false, false]);
  answer = { status: 0, data: null };
  await w.click(b);
  assert.equal(w.slot.textContent, 'No connection.');
  answer = { status: 401, data: null };
  await w.click(b);
  assert.deepEqual([w.slot.textContent, w.slot.children.at(-1)?.textContent, w.slot.children.at(-1)?.href], ['Session expired.', 'Reload', ''], 'the ended session has its notice and the reload link');
  assert.equal(w.loc.assigned.length, 2);
});

// --- the notes page ---------------------------------------------------------

function notesWorld(answer, version = '2', hold) {
  const page = fakeForm({ names: ['body'], values: { body: 'Example_my_text' }, dataset: { version, msgStale: 'Somebody saved first.', msgLast: 'Just changed by somebody else.', msgEmpty: 'Nothing written yet.' } });
  const current = element({ value: '' });
  const box = element({ hidden: true });
  const shown = element({ className: 'hint' });
  shown.textContent = 'Example_old_stored';
  const last = element();
  last.textContent = 'Last changed by Mara.';
  const net = network(answer, hold);
  const loc = location();
  run(['lib/api.js', 'lib/form.js', 'notes.js'], {
    document: { body: { dataset: { base: '/h/1' } }, getElementById: id => ({ 'notes-form': page.form, 'current-body': current, 'notes-current': box, 'notes-text': shown, 'notes-last': last })[id] ?? page.slots[id] ?? null, createElement: page.document.createElement },
    fetch: net.fetch, location: loc, crypto: { randomUUID: () => 'Example-uuid-00000001' },
  });
  const submit = async () => { await page.form.listeners.submit({ preventDefault() {} }); await settle(); };
  return { page, net, loc, submit, current, box, shown, last };
}

test('saving sends the text and the version shown, and reloads the page', async () => {
  const w = notesWorld(() => ({ status: 200, data: {} }));
  await w.submit();
  assert.equal(w.net.sent[0][0], '/h/1/api/notes');
  assert.equal(w.net.sent[0][1].method, 'PUT');
  assert.deepEqual(plain(w.net.body()), { body: 'Example_my_text', version: 2 });
  assert.deepEqual(w.loc.assigned, ['/h/1/notes']);
});

test('a stale save fetches the stored text, shows it beside the person\'s own, moves the version on and keeps what they typed', async () => {
  const w = notesWorld((url, options) => (options.method === 'PUT'
    ? { status: 409, data: { field: 'version', error: 'Stale', current: 5 } }
    : { status: 200, data: { body: 'Example_stored', version: 5 } }));
  await w.submit();
  assert.equal(w.net.sent[1][0], '/h/1/api/notes');
  assert.equal(w.net.sent[1][1].method, 'GET');
  assert.equal(w.current.value, 'Example_stored');
  assert.equal(w.box.hidden, false);
  assert.equal(w.page.form.dataset.version, '5');
  assert.equal(w.page.fields.body.value, 'Example_my_text', 'their own text stays in the box');
  assert.equal(w.page.banner.textContent, 'Somebody saved first.');
  assert.equal(w.page.banner.className, 'banner banner-info', 'a decision for the person, not an error');
  assert.equal(w.page.banner.focused, true, 'the notice has the focus: the form is tall');
  assert.deepEqual([w.shown.textContent, w.shown.className, w.last.textContent], ['Example_stored', 'notes-text', 'Just changed by somebody else.'], 'the card above shows the stored text too');
  assert.deepEqual(w.loc.assigned, []);
  await w.submit();
  assert.equal(w.net.body(-2).version, 5, 'saving again quotes the stored version');
});

test('a stale save whose stored text cannot be read, and any other refusal, shows the server\'s answer', async () => {
  const gone = notesWorld((url, options) => (options.method === 'PUT'
    ? { status: 409, data: { field: 'version', error: 'Stale', current: 5 } }
    : { status: 200, data: { body: '', version: 5 } }));
  await gone.submit();
  assert.deepEqual([gone.shown.textContent, gone.shown.className], ['Nothing written yet.', 'hint'], 'a cleared text is the empty note again');
  const lost = notesWorld((url, options) => (options.method === 'PUT' ? { status: 409, data: { field: 'version', error: 'Stale one.' } } : { status: 500, data: null }));
  await lost.submit();
  assert.equal(lost.box.hidden, true);
  assert.equal(lost.page.banner.textContent, 'Stale one.');
  const long = notesWorld(() => ({ status: 400, data: { field: 'body', error: 'Too long.' } }));
  await long.submit();
  assert.equal(long.page.slots['body-error'].textContent, 'Too long.');
  assert.deepEqual(long.loc.assigned, []);
});

test('while a save is pending the text cannot be edited, and the stored one is read once even when the button is pressed again', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const w = notesWorld((url, options) => (options.method === 'PUT'
    ? { status: 409, data: { field: 'version', error: 'Stale', current: 5 } }
    : { status: 200, data: { body: 'Example_stored', version: 5 } }), '2', () => (w.net.sent.length === 2 ? gate : undefined));
  const first = w.page.form.listeners.submit({ preventDefault() {} });
  assert.equal(w.page.fields.body.readOnly, true, 'the box is locked at once');
  await settle();
  assert.deepEqual(w.net.sent.map(([, o]) => o.method), ['PUT', 'GET'], 'the conflict read is under way');
  await w.submit();
  assert.equal(w.net.sent.length, 2, 'a second press waits for the recovery to end');
  release();
  await first;
  await settle();
  assert.deepEqual([w.page.fields.body.readOnly, w.current.value], [false, 'Example_stored'], 'the box is open again');
  await w.submit();
  assert.equal(w.net.sent[2][1].method, 'PUT', 'and saving works again');
});
