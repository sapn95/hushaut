// public/list.js in a node:vm context with a fake document, fetch and
// location (see dom.mjs). What is checked is the script's own logic: what it
// sends, what it moves at the tap, what it puts back when the server refuses,
// and where it goes afterwards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { element, fakeForm, plain, run, settle } from './fixtures/dom.mjs';
import { fakeIndexedDb } from './fixtures/idb.mjs';
import { enqueue, pendingOf } from '../public/lib/offline-queue.js';
import { indexedStorage } from '../public/lib/queue-store.js';

/** A list element that moves a row the way the DOM does: a row is in one list only. */
function listOf(name, all) {
  const list = element({ name });
  const take = row => {
    for (const other of all) if (other.children.includes(row)) other.children.splice(other.children.indexOf(row), 1);
  };
  list.append = row => { take(row); list.children.push(row); };
  list.prepend = row => { take(row); list.children.unshift(row); };
  list.insertBefore = (row, before) => { take(row); list.children.splice(before ? list.children.indexOf(before) : list.children.length, 0, row); };
  list.replaceChildren = (...rows) => { for (const row of rows) take(row); list.children.splice(0, list.children.length, ...rows); };
  return list;
}

/** A control that remembers it was given the focus. */
const control = act => {
  const el = element({ dataset: { act }, focused: 0 });
  el.focus = () => { el.focused += 1; };
  return el;
};

/** One row as the server (or the template) writes it: its data, the three controls and the two texts. */
function rowOf({ id, text, note = '', version = 1, done = false, dataset = {} }) {
  const tick = control('toggle');
  const pencil = control('edit');
  const bin = control('remove');
  const label = element({ textContent: text });
  const noteSpan = element({ textContent: note, hidden: !note });
  const tag = element({ hidden: true });
  // The quiet second line and the symbol: who and when, the badge, the words for a screen reader, and the `<use>` of the sprite.
  const meta = element({ hidden: true });
  const badge = element({ hidden: true });
  const by = element();
  const who = element();
  const use = element();
  const row = element({ dataset: { id: String(id), version: String(version), text, note, done: done ? '1' : '0', ...dataset }, tick, pencil, bin, label, noteSpan, tag, meta, badge, by, who, use });
  const parts = { '[data-act="toggle"]': tick, '[data-act="edit"]': pencil, '[data-act="remove"]': bin, '.shop-text': label, '.shop-note': noteSpan, '.shop-pending': tag, '.shop-meta': meta, '.shop-badge': badge, '.shop-by': by, '.shop-who': who, '.shop-use': use };
  row.querySelector = selector => parts[selector] ?? null;
  row.cloneNode = () => rowOf({ id: 0, text: '', version: 1 });
  return row;
}

/** A control inside a row, and the click event it makes. */
const click = (row, act) => {
  const target = element({ dataset: { act } });
  target.closest = selector => (selector === '[data-id]' ? row : selector === '[data-act]' ? target : null);
  return { target: { closest: selector => (selector === '[data-act]' ? target : null) } };
};

/** A fetch whose answers the test hands out: `answer(url, options)` gives `{ status, data }`, or a promise of it. */
function network(answer) {
  const sent = [];
  const fetch = async (url, options) => {
    sent.push({ url, method: options.method, body: options.body === undefined ? undefined : JSON.parse(options.body) });
    const { status, data } = await answer(url, options);
    return { status, json: async () => data };
  };
  return { sent, fetch };
}

/** The list page with `rows` open and `doneRows` in the cart, the script loaded. */
function listPage({ rows = [], doneRows = [], answer = () => ({ status: 200, data: { version: 2 } }), undo = false, base = '/h/1', offline = null, elementsExtra = {} } = {}) {
  const lists = [];
  const openList = listOf('open', lists);
  const doneList = listOf('done', lists);
  lists.push(openList, doneList);
  const open = rows.map(rowOf);
  const done = doneRows.map(r => rowOf({ ...r, done: true }));
  openList.children.push(...open);
  doneList.children.push(...done);

  const add = fakeForm({ names: ['text', 'note'] });
  for (const field of Object.values(add.fields)) field.focus = () => { field.focused = (field.focused ?? 0) + 1; };
  const edit = fakeForm({ names: ['text', 'note'] });
  edit.form.hidden = true;
  // As on the page: the edit form's fields have ids of their own, so each error slot is found by its own field.
  for (const name of ['text', 'note']) edit.fields[name].id = `edit_${name}`;
  for (const field of Object.values(edit.fields)) field.focus = () => { field.focused = true; field.setSelectionRange = (a, b) => { field.selection = [a, b]; }; };
  // With `offline` the page gets what the offline queue needs: a person, IndexedDB, the browser's online state, the status lines and a clock that does not run.
  const syncLine = element({ hidden: true });
  const droppedLine = element({ hidden: true });
  const syncText = element();
  const timers = [];
  const registered = [];
  const windowEvents = {};
  const workerEvents = {};
  const navigator = offline ? { onLine: offline.onLine ?? true, serviceWorker: { addEventListener: (type, fn) => { workerEvents[type] = fn; }, ready: Promise.resolve({ sync: { register: async tag => { registered.push(tag); } } }) } } : undefined;
  const root = element({ dataset: { zone: 'Europe/Zurich', language: 'en', people: JSON.stringify([{ id: 7, name: 'Luca', short: 'LU', hue: 'blue' }, { id: 8, name: 'Mara', short: 'MA', hue: 'green' }]), msgToday: 'today', msgYesterday: 'yesterday', msgMeta: '{name}, {when}', msgByAdded: 'Added by ', msgByDone: 'Checked by ', ...(offline ? { member: String(offline.member ?? 7), msgOffline: 'Offline.', msgOnlineOnly: 'Needs a connection.', msgUnavailable: 'Cannot keep changes.', msgWaitingOne: 'One change waits.', msgWaiting: '{count} changes wait.', msgSending: 'Sending.', msgSent: 'All sent.', msgDenied: 'Signed out.', msgDropped: 'Not sent: {names}.', msgFull: 'Too many.', msgInvalid: 'Write 1 to 80 characters.' } : {}), msgEdit: 'Edit {name}', msgRemove: 'Delete {name}', msgAdded: '{name} added', msgSaved: '{name} saved', msgCart: '{name} in the cart', msgOpen: '{name} to buy' } });
  const status = element();
  const rowTemplate = { content: { firstElementChild: rowOf({ id: 0, text: '' }) } };
  const noteMore = element({ open: true });
  const emptyNote = element({ hidden: false });
  const doneWrap = element({ hidden: true });
  const expenseLink = element({ href: '' });
  const cancel = element();
  const clear = element();
  const undoButton = element();
  const undoBox = undo ? fakeForm({ names: [], dataset: { id: '7', version: '3' } }) : null;
  const elements = {
    'list-root': root, 'list-status': status, 'edit_text-error': edit.slots['text-error'], 'edit_note-error': edit.slots['note-error'], 'list-note-more': noteMore, 'list-row': rowTemplate, 'list-add': add.form, 'list-edit': edit.form, 'list-open': openList, 'list-done': doneList, 'list-empty': emptyNote,
    'list-done-wrap': doneWrap, 'list-expense': expenseLink, 'list-edit-cancel': cancel, 'list-clear': clear,
    ...(offline ? { 'list-sync': syncLine, 'list-sync-text': syncText, 'list-dropped': droppedLine } : {}),
    ...(undo ? { 'undo-box': undoBox.form, undo: undoButton } : {}),
    ...elementsExtra,
  };
  const byId = id => elements[id] ?? add.slots[id] ?? null;
  const net = network(answer);
  const location = { assigned: [], assign(url) { this.assigned.push(url); } };
  const documentEvents = {};
  const globals = { document: { body: { dataset: { base } }, getElementById: byId, createElement: add.document.createElement, activeElement: null, visibilityState: 'visible', addEventListener: (type, fn) => { documentEvents[type] = fn; } }, fetch: net.fetch, location };
  if (offline) {
    Object.assign(globals, {
      navigator,
      window: { addEventListener: (type, fn) => { windowEvents[type] = fn; } },
      indexedDB: offline.indexedDB,
      // The time limit of each fetch is a timer too; only the retry timers are of interest.
      setTimeout: (fn, ms) => { if (ms !== 15_000) timers.push({ fn, ms }); return timers.length; },
      clearTimeout: () => {},
    });
  }
  run(['lib/api.js', 'lib/form.js', 'lib/list.js', 'lib/list-meta.js', 'lib/list-symbols.js', 'lib/offline-queue.js', 'lib/queue-store.js', 'list.js'], globals);
  const tap = async (row, act = 'toggle') => {
    root.listeners.click(click(row, act));
    await settle();
  };
  return { document: globals.document, documentEvents, syncLine, syncText, droppedLine, timers, registered, windowEvents, workerEvents, navigator, root, status, noteMore, rowTemplate, add, edit, openList, doneList, emptyNote, doneWrap, expenseLink, cancel, clear, undoButton, undoBox, rows: open, done, location, tap, ...net };
}

/** Whether a control is switched off the way the page does it: still focusable, so a screen reader reads why. */
const off = control => control.attributes['aria-disabled'] === 'true';

const MILK = { id: 1, text: 'Example_Milk', note: '2 l' };
const BREAD = { id: 2, text: 'Example_Bread', version: 4 };

test('a tap checks the item at once: the row is in the cart before the answer, the link has the purpose, and the version is the answer\'s', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const page = listPage({ rows: [MILK, BREAD], answer: async () => { await gate; return { status: 200, data: { version: 2 } }; } });
  assert.equal(page.doneWrap.hidden, true);
  page.root.listeners.click(click(page.rows[0], 'toggle'));
  assert.deepEqual(page.openList.children, [page.rows[1]], 'moved before the server answered');
  assert.deepEqual(page.doneList.children, [page.rows[0]]);
  assert.equal(page.rows[0].dataset.done, '1');
  assert.equal(page.rows[0].tick.attributes['aria-pressed'], 'true');
  assert.equal(page.doneWrap.hidden, false);
  assert.equal(page.emptyNote.hidden, true);
  assert.equal(page.expenseLink.href, '/h/1/expenses/new?purpose=Example_Milk&category=groceries&finish=1');
  release();
  await settle();
  assert.deepEqual(plain(page.sent), [{ url: '/h/1/api/list/1/check', method: 'POST', body: { version: 1 } }]);
  assert.equal(page.rows[0].dataset.version, '2', 'the next tap quotes the new version');
  assert.equal(page.rows[0].dataset.busy, undefined);
  assert.deepEqual(page.location.assigned, [], 'no reload');
});

test('the cart shows the newest first, the purpose lists the checked items, and a tap in the cart opens the item again', async () => {
  const page = listPage({ rows: [MILK, BREAD] });
  await page.tap(page.rows[0]);
  await page.tap(page.rows[1]);
  assert.deepEqual(page.doneList.children.map(r => r.dataset.text), ['Example_Bread', 'Example_Milk']);
  assert.equal(page.expenseLink.href, `/h/1/expenses/new?purpose=${encodeURIComponent('Example_Bread, Example_Milk')}&category=groceries&finish=2.1`);
  assert.equal(page.emptyNote.hidden, false, 'nothing left to buy');
  await page.tap(page.rows[0]);
  assert.deepEqual(plain(page.sent.at(-1)), { url: '/h/1/api/list/1/uncheck', method: 'POST', body: { version: 2 } });
  assert.deepEqual(page.openList.children.map(r => r.dataset.text), ['Example_Milk']);
  assert.equal(page.rows[0].tick.attributes['aria-pressed'], 'false');
  assert.equal(page.expenseLink.href, '/h/1/expenses/new?purpose=Example_Bread&category=groceries&finish=2');
  await page.tap(page.rows[1]);
  assert.equal(page.doneWrap.hidden, true);
  assert.equal(page.expenseLink.href, '/h/1/expenses/new?category=groceries', 'without checked items the purpose is left to the person');
});

test('a refused check puts the row back and says why; a conflict reloads the page; a second tap while one is in flight does nothing', async () => {
  const failing = listPage({ rows: [MILK], answer: () => ({ status: 500, data: null }) });
  await failing.tap(failing.rows[0]);
  assert.deepEqual(failing.openList.children, failing.rows, 'back where it was');
  assert.equal(failing.rows[0].dataset.done, '0');
  assert.equal(failing.rows[0].tick.attributes['aria-pressed'], 'false');
  assert.equal(failing.add.banner.hidden, false);
  assert.equal(failing.add.banner.textContent, 'Server error.');
  assert.equal(failing.expenseLink.href, '/h/1/expenses/new?category=groceries');
  assert.deepEqual(failing.location.assigned, []);

  const offline = listPage({ rows: [MILK], answer: () => { throw new Error('offline'); } });
  await offline.tap(offline.rows[0]);
  assert.equal(offline.add.banner.textContent, 'No connection.');
  assert.deepEqual(offline.openList.children, offline.rows);

  const conflict = listPage({ rows: [MILK], answer: () => ({ status: 409, data: { error: 'Somebody changed it.', field: 'version', current: 3 } }) });
  await conflict.tap(conflict.rows[0]);
  assert.deepEqual(conflict.openList.children, conflict.rows);
  assert.deepEqual(conflict.location.assigned, ['/h/1/list'], 'a conflict shows what is stored');

  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const slow = listPage({ rows: [MILK], answer: async () => { await gate; return { status: 200, data: { version: 2 } }; } });
  slow.root.listeners.click(click(slow.rows[0], 'toggle'));
  slow.root.listeners.click(click(slow.rows[0], 'toggle'));
  release();
  await settle();
  assert.equal(slow.sent.length, 1, 'one call');
  assert.deepEqual(slow.doneList.children, slow.rows, 'it did not flip back');
});

test('a click that is on no control, or on a control outside a row, does nothing', async () => {
  const page = listPage({ rows: [MILK] });
  page.root.listeners.click({ target: { closest: () => null } });
  const stray = element({ dataset: { act: 'toggle' } });
  stray.closest = () => null;
  page.root.listeners.click({ target: { closest: selector => (selector === '[data-act]' ? stray : null) } });
  await settle();
  assert.deepEqual(page.sent, []);
});

test('remove sends the version and goes to the page that offers the undo; a refusal shows and a conflict reloads', async () => {
  const page = listPage({ rows: [MILK] });
  await page.tap(page.rows[0], 'remove');
  assert.deepEqual(plain(page.sent), [{ url: '/h/1/api/list/1/remove', method: 'POST', body: { version: 1 } }]);
  assert.deepEqual(page.location.assigned, ['/h/1/list?removed=1']);
  const stale = listPage({ rows: [MILK], answer: () => ({ status: 409, data: { error: 'Stale.', field: 'version', current: 2 } }) });
  await stale.tap(stale.rows[0], 'remove');
  assert.deepEqual(stale.location.assigned, ['/h/1/list']);
  const down = listPage({ rows: [MILK], answer: () => ({ status: 503, data: null }) });
  await down.tap(down.rows[0], 'remove');
  assert.deepEqual(down.location.assigned, []);
  assert.equal(down.add.banner.textContent, 'Server error.');
  assert.equal(down.rows[0].dataset.busy, undefined, 'the row can be tapped again');
});

test('add sends the text and the note, puts the row at the end of the open list without a reload, clears the form, keeps the focus in the text field and says so', async () => {
  const item = { id: 5, text: 'Example_Tea', note: '1 box', version: 1, done: false };
  const page = listPage({ rows: [MILK], answer: () => ({ status: 201, data: item }) });
  page.add.fields.text.value = 'Example_Tea';
  page.add.fields.note.value = '1 box';
  await page.add.form.listeners.submit({ preventDefault() {} });
  await settle();
  assert.deepEqual(plain(page.sent), [{ url: '/h/1/api/list', method: 'POST', body: { text: 'Example_Tea', note: '1 box' } }]);
  assert.deepEqual(page.location.assigned, [], 'no reload');
  const row = page.openList.children.at(-1);
  assert.deepEqual(plain(row.dataset), { id: '5', version: '1', text: 'Example_Tea', note: '1 box', done: '0', addedBy: '', created: '', doneBy: '', doneAt: '' });
  assert.equal(row.label.textContent, 'Example_Tea');
  assert.deepEqual([row.noteSpan.textContent, row.noteSpan.hidden], ['1 box', false]);
  assert.equal(row.pencil.attributes['aria-label'], 'Edit Example_Tea');
  assert.equal(row.bin.attributes['aria-label'], 'Delete Example_Tea');
  assert.equal(row.tick.attributes['aria-pressed'], 'false');
  assert.deepEqual([page.add.fields.text.value, page.add.fields.note.value, page.noteMore.open], ['', '', false]);
  assert.equal(page.add.fields.text.focused, 1, 'the next item can be typed at once');
  assert.equal(page.status.textContent, 'Example_Tea added');
  assert.equal(page.emptyNote.hidden, true);
  // The template row is not touched: the next add makes a new one.
  const template = page.rowTemplate.content.firstElementChild;
  assert.notEqual(row, template);
  assert.deepEqual(plain(template.dataset), { id: '0', version: '1', text: '', note: '', done: '0' });
});

test('two adds on one page make two rows, and the template stays as the server wrote it', async () => {
  const items = [{ id: 5, text: 'Example_Tea', note: '', version: 1, done: false }, { id: 6, text: 'Example_Rice', note: '', version: 1, done: false }];
  const page = listPage({ answer: () => ({ status: 201, data: items.shift() }) });
  for (const text of ['Example_Tea', 'Example_Rice']) {
    page.add.fields.text.value = text;
    await page.add.form.listeners.submit({ preventDefault() {} });
    await settle();
  }
  assert.deepEqual(page.openList.children.map(row => row.dataset.id), ['5', '6']);
  assert.notEqual(page.openList.children[0], page.openList.children[1]);
  assert.equal(page.rowTemplate.content.firstElementChild.dataset.id, '0');
});

test('a refused check puts the row back in its old place, not at the end', async () => {
  const page = listPage({ rows: [MILK, BREAD], answer: () => ({ status: 400, data: { error: 'no' } }) });
  await page.tap(page.rows[0]);
  assert.deepEqual(page.openList.children, [page.rows[0], page.rows[1]]);
  assert.deepEqual(page.doneList.children, []);
});

test('an edit answered after the form was opened for another item fills its own row and leaves the form open', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const page = listPage({ rows: [MILK, BREAD], answer: async () => { await gate; return { status: 200, data: { id: 1, text: 'Example_Oat milk', note: '', version: 2, done: false } }; } });
  await page.tap(page.rows[0], 'edit');
  const sending = page.edit.form.listeners.submit({ preventDefault() {} });
  await page.tap(page.rows[1], 'edit');
  release();
  await sending;
  await settle();
  assert.equal(page.sent[0].url, '/h/1/api/list/1');
  assert.deepEqual([page.rows[0].dataset.id, page.rows[0].dataset.text], ['1', 'Example_Oat milk']);
  assert.deepEqual([page.rows[1].dataset.id, page.rows[1].dataset.text], ['2', 'Example_Bread']);
  assert.equal(page.edit.form.hidden, false, 'the form for the second item stays open');
  assert.equal(page.edit.form.dataset.id, '2');
});

test('add of a thing that is listed already makes no second row; a checked one goes back to the open list', async () => {
  const listed = listPage({ rows: [MILK], answer: () => ({ status: 200, data: { ...MILK, note: '2 l', version: 1, done: false } }) });
  listed.add.fields.text.value = 'example_milk';
  await listed.add.form.listeners.submit({ preventDefault() {} });
  await settle();
  assert.deepEqual(listed.openList.children, listed.rows, 'still one row');
  assert.equal(listed.add.fields.text.value, '');
  assert.equal(listed.status.textContent, 'Example_Milk added');

  const checked = listPage({ doneRows: [MILK], answer: () => ({ status: 200, data: { ...MILK, note: '2 l', version: 3, done: false } }) });
  await checked.add.form.listeners.submit({ preventDefault() {} });
  await settle();
  assert.deepEqual(checked.openList.children, checked.done, 'the same row moved');
  assert.deepEqual(checked.doneList.children, []);
  assert.equal(checked.done[0].dataset.version, '3');
  assert.equal(checked.done[0].dataset.done, '0');
  assert.equal(checked.doneWrap.hidden, true);
  assert.equal(checked.add.fields.text.focused, 1, 'the focus ends in the field, not on the moved row');
});

test('add: a refusal goes under the field and nothing is cleared; a note refusal opens the note, which hides in a closed details', async () => {
  const bad = listPage({ answer: () => ({ status: 400, data: { error: 'Write the item.', field: 'text' } }) });
  let prevented = false;
  bad.add.fields.text.value = 'x';
  await bad.add.form.listeners.submit({ preventDefault() { prevented = true; } });
  await settle();
  assert.equal(prevented, true);
  assert.deepEqual(bad.location.assigned, []);
  assert.equal(bad.add.slots['text-error'].textContent, 'Write the item.');
  assert.equal(bad.add.fields.text.attributes['aria-invalid'], 'true');
  assert.equal(bad.add.fields.text.value, 'x');
  assert.deepEqual(bad.openList.children, []);

  const note = listPage({ answer: () => ({ status: 400, data: { error: 'Shorter note.', field: 'note' } }) });
  note.noteMore.open = false;
  await note.add.form.listeners.submit({ preventDefault() {} });
  await settle();
  assert.equal(note.noteMore.open, true);
  assert.equal(note.add.slots['note-error'].textContent, 'Shorter note.');
});

test('a tap keeps the keyboard focus on the moved row and says where the item went', async () => {
  const page = listPage({ rows: [MILK, BREAD] });
  await page.tap(page.rows[1]);
  assert.equal(page.rows[1].tick.focused, 1);
  assert.equal(page.status.textContent, 'Example_Bread in the cart');
  await page.tap(page.rows[1]);
  assert.equal(page.rows[1].tick.focused, 2);
  assert.equal(page.status.textContent, 'Example_Bread to buy');
  // A refused tap puts the row back and keeps the focus on it as well.
  const failing = listPage({ rows: [MILK], answer: () => ({ status: 500, data: null }) });
  await failing.tap(failing.rows[0]);
  assert.equal(failing.rows[0].tick.focused, 2);
  assert.equal(failing.status.textContent, 'Example_Milk to buy');
});

test('edit opens the form with the row\'s text and note at its start and marks the row, saves in place with its version, and returns the focus to the pencil', async () => {
  const page = listPage({ rows: [MILK], answer: () => ({ status: 200, data: { ...MILK, text: 'Example_Oat_Milk', note: '', version: 2, done: false } }) });
  assert.equal(page.edit.form.hidden, true);
  await page.tap(page.rows[0], 'edit');
  assert.equal(page.edit.form.hidden, false);
  assert.deepEqual([page.edit.fields.text.value, page.edit.fields.note.value, page.edit.fields.text.focused], ['Example_Milk', '2 l', true]);
  assert.deepEqual(page.edit.fields.text.selection, [0, 0], 'a long text shows its start');
  assert.equal(page.rows[0].dataset.editing, '1');
  page.edit.fields.text.value = 'Example_Oat_Milk';
  page.edit.fields.note.value = '';
  await page.edit.form.listeners.submit({ preventDefault() {} });
  await settle();
  assert.deepEqual(plain(page.sent), [{ url: '/h/1/api/list/1', method: 'PUT', body: { text: 'Example_Oat_Milk', note: '', version: 1 } }]);
  assert.deepEqual(page.location.assigned, [], 'no reload');
  assert.equal(page.edit.form.hidden, true);
  assert.deepEqual(plain(page.rows[0].dataset), { id: '1', version: '2', text: 'Example_Oat_Milk', note: '', done: '0', addedBy: '', created: '', doneBy: '', doneAt: '' });
  assert.equal(page.rows[0].label.textContent, 'Example_Oat_Milk');
  assert.equal(page.rows[0].noteSpan.hidden, true);
  assert.equal(page.rows[0].pencil.attributes['aria-label'], 'Edit Example_Oat_Milk');
  assert.equal(page.rows[0].pencil.focused, 1);
  assert.equal(page.status.textContent, 'Example_Oat_Milk saved');
  assert.equal(page.expenseLink.href, '/h/1/expenses/new?category=groceries');

  // Cancel closes the form, unmarks the row and gives the focus back too.
  const cancelled = listPage({ rows: [MILK] });
  await cancelled.tap(cancelled.rows[0], 'edit');
  cancelled.cancel.listeners.click();
  assert.equal(cancelled.edit.form.hidden, true);
  assert.equal(cancelled.rows[0].dataset.editing, undefined);
  assert.equal(cancelled.rows[0].pencil.focused, 1);

  // Editing another row moves the mark.
  const two = listPage({ rows: [MILK, BREAD] });
  await two.tap(two.rows[0], 'edit');
  await two.tap(two.rows[1], 'edit');
  assert.deepEqual(two.rows.map(r => r.dataset.editing), [undefined, '1']);

  const refused = listPage({ rows: [MILK], answer: () => ({ status: 409, data: { error: 'This item is on the list already.', field: 'text' } }) });
  await refused.tap(refused.rows[0], 'edit');
  await refused.edit.form.listeners.submit({ preventDefault() {} });
  await settle();
  assert.deepEqual(refused.location.assigned, [], 'an edit keeps what was typed and says why');
  assert.equal(refused.edit.form.hidden, false);
  assert.equal(refused.edit.slots['text-error'].textContent, 'This item is on the list already.');

  const stale = listPage({ rows: [MILK], answer: () => ({ status: 409, data: { error: 'Somebody changed it.', field: 'version', current: 2 } }) });
  await stale.tap(stale.rows[0], 'edit');
  await stale.edit.form.listeners.submit({ preventDefault() {} });
  await settle();
  assert.equal(stale.edit.form.querySelector('[data-banner]').textContent, 'Somebody changed it.');
});

test('an edit whose row is gone from the page reloads it', async () => {
  const page = listPage({ rows: [MILK], answer: () => ({ status: 200, data: { ...MILK, version: 2, done: false } }) });
  await page.tap(page.rows[0], 'edit');
  page.openList.children.length = 0;
  await page.edit.form.listeners.submit({ preventDefault() {} });
  await settle();
  assert.deepEqual(page.location.assigned, ['/h/1/list']);
});

test('clear done sends one call and reloads, and a failure shows', async () => {
  const page = listPage({ doneRows: [MILK], answer: () => ({ status: 200, data: { removed: 1 } }) });
  await page.clear.listeners.click();
  assert.deepEqual(plain(page.sent), [{ url: '/h/1/api/list/clear-done', method: 'POST', body: {} }]);
  assert.deepEqual(page.location.assigned, ['/h/1/list']);
  const down = listPage({ doneRows: [MILK], answer: () => ({ status: 500, data: null }) });
  await down.clear.listeners.click();
  assert.deepEqual(down.location.assigned, []);
  assert.equal(down.add.banner.textContent, 'Server error.');
});

test('undo restores the removed item with the version the page knows, and reloads', async () => {
  const page = listPage({ undo: true, answer: () => ({ status: 200, data: { version: 4 } }) });
  await page.undoButton.listeners.click();
  assert.deepEqual(plain(page.sent), [{ url: '/h/1/api/list/7/restore', method: 'POST', body: { version: 3 } }]);
  assert.deepEqual(page.location.assigned, ['/h/1/list']);
  const stale = listPage({ undo: true, answer: () => ({ status: 409, data: { error: 'Somebody changed it.', field: 'version', current: 5 } }) });
  await stale.undoButton.listeners.click();
  assert.deepEqual(stale.location.assigned, []);
  assert.equal(stale.undoBox.banner.textContent, 'Somebody changed it.');
});

test('a household prefix other than 1 is kept on every call and every move', async () => {
  const page = listPage({ rows: [MILK], base: '/h/4' });
  await page.tap(page.rows[0]);
  assert.equal(page.sent[0].url, '/h/4/api/list/1/check');
  assert.equal(page.expenseLink.href, '/h/4/expenses/new?purpose=Example_Milk&category=groceries&finish=1');
  await page.tap(page.rows[0], 'remove');
  assert.deepEqual(page.location.assigned, ['/h/4/list?removed=1']);
});

// ---------------------------------------------------------------------------
// Without a connection: the queue on the device.

/** Lets the promises of the script, the fake database and the replay run to the end. */
const quiet = async () => { for (let n = 0; n < 40; n += 1) await settle(); };

/** A page with a fake IndexedDB and a network the test switches. */
function shop({ up = true, rows = [MILK, BREAD], doneRows = [], onLine, indexedDB = fakeIndexedDb(), member = 7, serverRows = null, ...rest } = {}) {
  const net = { up, items: serverRows, nextId: 20 };
  const answer = (url, options) => {
    if (!net.up) throw new TypeError('Failed to fetch');
    const body = options.body === undefined ? undefined : JSON.parse(options.body);
    if (net.handler) return net.handler(url, options.method, body);
    if (options.method === 'GET') return { status: 200, data: { items: net.items ?? [], suggestions: [] } };
    if (url.endsWith('/api/list')) return { status: 201, data: { id: net.nextId += 1, text: body.text, note: body.note, done: false, version: 1, removed: false } };
    const [, id, op] = /\/api\/list\/(\d+)\/(check|uncheck)$/.exec(url);
    return { status: 200, data: { id: Number(id), text: 'x', note: '', done: op === 'check', version: body.version + 1, removed: false } };
  };
  const page = listPage({ rows, doneRows, answer, offline: { onLine, indexedDB, member }, ...rest });
  return { ...page, net, indexedDB, storage: () => indexedStorage(indexedDB), member };
}

test('a tap with no connection keeps the change on the device, leaves the row where the tap put it and marks it "not sent yet"', async () => {
  const page = shop({ up: false });
  await quiet();
  await page.tap(page.rows[0]);
  await quiet();
  assert.deepEqual(page.doneList.children, [page.rows[0]], 'in the cart at once');
  assert.equal(page.rows[0].dataset.pending, '1');
  assert.equal(page.rows[0].tag.hidden, false);
  assert.equal(page.add.banner.hidden, true, 'no error: nothing is lost');
  assert.deepEqual(plain(await pendingOf(page.storage(), '/h/1', 7)), [{ id: 1, op: 'check', text: 'Example_Milk', itemId: 1, version: 1 }]);
  assert.match(page.syncText.textContent, /Offline\. One change waits\./);
  assert.equal(page.syncLine.hidden, false);
  // Edit, delete and "empty the cart" need the server: off, with the hint.
  for (const row of [...page.rows]) {
    assert.deepEqual([off(row.pencil), off(row.bin)], [true, true]);
    assert.equal(row.pencil.attributes['aria-describedby'], 'list-sync', 'the reason is what the control points to');
  }
  assert.equal(off(page.clear), true);
  assert.match(page.syncText.textContent, /Needs a connection\.$/, 'the hint is the last sentence of the one line');
  assert.ok(page.timers.length > 0, 'a retry is planned for a connection the browser does not report');
  assert.deepEqual(page.registered, ['hushaut-list-sync'], 'Background Sync is asked for');
  // The next tap does not even try the network.
  const calls = page.sent.length;
  await page.tap(page.rows[1]);
  await quiet();
  assert.equal(page.sent.length, calls);
  assert.match(page.syncText.textContent, /2 changes wait\./);
  await page.tap(page.rows[0]);
  await quiet();
  assert.deepEqual((await pendingOf(page.storage(), '/h/1', 7)).map(e => [e.op, e.itemId]), [['check', 1], ['check', 2], ['uncheck', 1]]);
});

test('edit and delete do nothing while offline or while changes wait, and "empty the cart" neither', async () => {
  const page = shop({ up: false });
  await quiet();
  await page.tap(page.rows[0]);
  await quiet();
  const calls = page.sent.length;
  await page.tap(page.rows[1], 'remove');
  await page.tap(page.rows[1], 'edit');
  page.clear.listeners.click();
  await quiet();
  assert.equal(page.sent.length, calls, 'no call');
  assert.deepEqual(page.location.assigned, []);
  assert.equal(page.edit.form.hidden, true);
  assert.equal(page.rows[1].dataset.editing, undefined);
});

test('an item added with no connection is on the page at once, marked, kept, and the field is empty and focused for the next one', async () => {
  const page = shop({ up: false });
  await quiet();
  page.add.fields.text.value = '  Example_Eggs ';
  page.add.fields.note.value = '12';
  await page.add.form.listeners.submit({ preventDefault() {} });
  await quiet();
  const added = page.openList.children.at(-1);
  assert.deepEqual([added.dataset.text, added.dataset.note, added.dataset.pending, added.tag.hidden], ['Example_Eggs', '12', '1', false]);
  assert.equal(page.add.fields.text.value, '');
  assert.ok(page.add.fields.text.focused);
  assert.equal(page.status.textContent, 'Example_Eggs added');
  const [kept] = plain(await pendingOf(page.storage(), '/h/1', 7));
  assert.match(kept.at, /^\d{4}-\d\d-\d\dT/);
  delete kept.at;
  assert.deepEqual(kept, { id: 1, op: 'add', text: 'Example_Eggs', note: '12', base: null }, 'the time of the addition is kept, apart from that nothing');
  assert.equal(off(added.pencil), true, 'a row with no server id cannot be edited');
  // A text that is listed already is not a second row; one that is in the cart opens again, marked.
  for (const text of ['example_milk', 'EXAMPLE_EGGS']) {
    page.add.fields.text.value = text;
    await page.add.form.listeners.submit({ preventDefault() {} });
    await quiet();
  }
  assert.deepEqual(page.openList.children.map(r => r.dataset.text), ['Example_Milk', 'Example_Bread', 'Example_Eggs']);
  // A tap on the new row is kept by text, because it has no id.
  await page.tap(added);
  await quiet();
  assert.deepEqual(plain((await pendingOf(page.storage(), '/h/1', 7)).at(-1)), { id: 4, op: 'check', text: 'Example_Eggs', itemId: null, version: null });
});

test('an empty or a too long text is refused with the same words offline and online; nothing is kept', async () => {
  const page = shop({ up: false });
  await quiet();
  for (const text of ['   ', 'x'.repeat(81)]) {
    page.add.fields.text.value = text;
    await page.add.form.listeners.submit({ preventDefault() {} });
    await quiet();
  }
  assert.equal(page.add.slots['text-error'].textContent, 'Write 1 to 80 characters.');
  assert.deepEqual(await pendingOf(page.storage(), '/h/1', 7), []);
  assert.equal(page.openList.children.length, 2);
});

test('when the connection is back the queue is sent in order, the rows get their real ids, and the line says all sent', async () => {
  const page = shop({ up: false, rows: [MILK], serverRows: null });
  await quiet();
  page.add.fields.text.value = 'Example_Eggs';
  await page.add.form.listeners.submit({ preventDefault() {} });
  await page.tap(page.rows[0]);
  await quiet();
  assert.equal((await pendingOf(page.storage(), '/h/1', 7)).length, 2);
  page.net.up = true;
  // The server holds milk, open, until the replay has written: the add of eggs is then not on the list yet, and is sent.
  let held = [{ id: 1, text: 'Example_Milk', note: '2 l', done: false, version: 1, removed: false }];
  page.net.handler = (url, method, body) => {
    if (method === 'GET') return { status: 200, data: { items: held, suggestions: [] } };
    if (url.endsWith('/api/list')) {
      held = [...held, { id: 21, text: body.text, note: body.note, done: false, version: 1, removed: false }];
      return { status: 201, data: held.at(-1) };
    }
    held = held.map(i => (i.id === 1 ? { ...i, done: true, version: 2 } : i));
    return { status: 200, data: held[0] };
  };
  const before = page.sent.length;
  page.windowEvents.online();
  await quiet();
  const replay = plain(page.sent.slice(before)).filter(r => r.method !== 'GET');
  assert.deepEqual(replay, [
    { url: '/h/1/api/list', method: 'POST', body: { text: 'Example_Eggs', note: '', reopen_version: 0 } },
    { url: '/h/1/api/list/1/check', method: 'POST', body: { version: 1 } },
  ]);
  assert.deepEqual(await pendingOf(page.storage(), '/h/1', 7), [], 'removed after the answers');
  assert.deepEqual(page.doneList.children.map(r => r.dataset.id), ['1']);
  assert.deepEqual(page.openList.children.map(r => r.dataset.id), ['21'], 'the row made on the device has the server\'s id now');
  assert.equal(page.openList.children[0].dataset.pending, undefined);
  assert.equal(page.openList.children[0].tag.hidden, true);
  assert.equal(page.syncText.textContent, 'All sent.');
  assert.equal(page.droppedLine.hidden, true);
  assert.deepEqual([off(page.rows[0].pencil), off(page.clear), page.rows[0].pencil.attributes['aria-describedby']], [false, false, undefined]);
  // Back to normal: the next tap goes straight to the server.
  const calls = page.sent.length;
  await page.tap(page.doneList.children[0]);
  assert.equal(page.sent.length, calls + 1);
});

test('an entry that no longer makes sense is dropped and named in one line; the rest is sent', async () => {
  const page = shop({ up: false, rows: [MILK, BREAD] });
  await quiet();
  await page.tap(page.rows[0]);
  await page.tap(page.rows[1]);
  await quiet();
  page.net.up = true;
  page.net.handler = (url, method, body) => {
    if (method === 'GET') return { status: 200, data: { items: [{ id: 2, text: 'Example_Bread', note: '', done: true, version: 5, removed: false }], suggestions: [] } };
    if (url.endsWith('/1/check')) return { status: 409, data: { error: 'Stale.', field: 'version', current: 3 } };
    return { status: 200, data: { id: 2, text: 'Example_Bread', note: '', done: true, version: body.version + 1, removed: false } };
  };
  page.windowEvents.online();
  await quiet();
  assert.equal(page.droppedLine.textContent, 'Not sent: Example_Milk.');
  assert.equal(page.droppedLine.hidden, false);
  assert.deepEqual(await pendingOf(page.storage(), '/h/1', 7), []);
  assert.deepEqual(page.doneList.children.map(r => r.dataset.id), ['2'], 'what the server holds');
  assert.deepEqual(page.openList.children, []);
});

test('a refusal of the sign-in (401) discards the queue, says so, and leaves no row marked', async () => {
  const page = shop({ up: false });
  await quiet();
  await page.tap(page.rows[0]);
  await quiet();
  page.net.up = true;
  page.net.handler = () => ({ status: 401, data: { error: 'No access.' } });
  page.windowEvents.online();
  await quiet();
  assert.equal(page.droppedLine.textContent, 'Signed out.');
  assert.deepEqual(await pendingOf(page.storage(), '/h/1', 7), []);
  assert.equal(page.rows[0].dataset.pending, undefined);
});

test('a network that is still down after the online event keeps the queue and tries again later', async () => {
  const page = shop({ up: false });
  await quiet();
  await page.tap(page.rows[0]);
  await quiet();
  page.windowEvents.online();
  await quiet();
  assert.equal((await pendingOf(page.storage(), '/h/1', 7)).length, 1);
  assert.match(page.syncText.textContent, /Offline\./);
  assert.equal(page.timers.length, 1, 'one retry is planned, not one per failure');
  assert.ok(page.timers[0].ms >= 10_000);
  page.net.up = true;
  page.timers[0].fn();
  await quiet();
  assert.deepEqual(await pendingOf(page.storage(), '/h/1', 7), []);
  assert.equal(page.syncText.textContent, 'All sent.');
});

test('a page opened while changes wait shows them marked at once, and sends them when it is online; offline it only shows them', async () => {
  const indexedDB = fakeIndexedDb();
  const storage = indexedStorage(indexedDB);
  await enqueue(storage, '/h/1', 7, 'add', { text: 'Example_Eggs' });
  await enqueue(storage, '/h/1', 7, 'check', { text: 'Example_Milk', itemId: 1, version: 1 });
  const away = shop({ onLine: false, indexedDB });
  await quiet();
  assert.deepEqual(away.openList.children.map(r => r.dataset.text), ['Example_Bread', 'Example_Eggs']);
  assert.deepEqual(away.doneList.children.map(r => r.dataset.text), ['Example_Milk']);
  assert.deepEqual(away.openList.children.map(r => r.dataset.pending), [undefined, '1']);
  assert.equal(away.doneList.children[0].dataset.pending, '1');
  assert.match(away.syncText.textContent, /Offline\. 2 changes wait\./);
  assert.deepEqual(away.sent, [], 'offline, nothing is sent');
  const near = shop({ onLine: true, indexedDB });
  await quiet();
  assert.deepEqual(plain(near.sent.filter(r => r.method === 'POST')).map(r => r.url), ['/h/1/api/list', '/h/1/api/list/1/check']);
  assert.deepEqual(await pendingOf(storage, '/h/1', 7), []);
});

test('a queue another person wrote is not shown and not sent; this person starts with nothing', async () => {
  const indexedDB = fakeIndexedDb();
  await enqueue(indexedStorage(indexedDB), '/h/1', 7, 'add', { text: 'Example_Eggs' });
  const page = shop({ indexedDB, member: 8 });
  await quiet();
  assert.deepEqual(page.sent, []);
  assert.deepEqual(page.openList.children.map(r => r.dataset.text), ['Example_Milk', 'Example_Bread']);
  assert.deepEqual(await pendingOf(indexedStorage(indexedDB), '/h/1', 7), [], 'deleted, not kept for later');
});

test('the worker\'s message after a Background Sync sends the queue; other messages do nothing', async () => {
  const page = shop({ up: false });
  await quiet();
  await page.tap(page.rows[0]);
  await quiet();
  page.net.up = true;
  page.workerEvents.message({ data: { type: 'something else' } });
  page.workerEvents.message({ data: null });
  await quiet();
  assert.equal((await pendingOf(page.storage(), '/h/1', 7)).length, 1);
  page.workerEvents.message({ data: { type: 'hushaut-flush' } });
  await quiet();
  assert.deepEqual(await pendingOf(page.storage(), '/h/1', 7), []);
});

test('the browser going offline switches the tools off, and online sends nothing when nothing waits', async () => {
  const page = shop({});
  await quiet();
  page.windowEvents.offline();
  assert.deepEqual([off(page.rows[0].pencil), page.syncText.textContent], [true, 'Offline. Needs a connection.']);
  const calls = page.sent.length;
  page.windowEvents.online();
  await quiet();
  assert.deepEqual([off(page.rows[0].pencil), page.syncLine.hidden], [false, true]);
  assert.equal(page.sent.length, calls, 'an empty queue sends nothing');
});

test('a browser that keeps nothing (IndexedDB refused) shows the error and puts the row back, as before', async () => {
  const page = shop({ up: false, indexedDB: fakeIndexedDb({ failOpen: true }) });
  await quiet();
  await page.tap(page.rows[0]);
  await quiet();
  assert.deepEqual(page.openList.children, page.rows);
  assert.equal(page.add.banner.textContent, 'No connection.');
  const bare = shop({ up: false, indexedDB: null });
  await quiet();
  await bare.tap(bare.rows[0]);
  assert.equal(bare.add.banner.textContent, 'No connection.');
  assert.deepEqual(bare.openList.children, bare.rows);
});

test('a full queue says so and does not take the tap', async () => {
  const indexedDB = fakeIndexedDb();
  const storage = indexedStorage(indexedDB);
  for (let n = 0; n < 200; n += 1) await enqueue(storage, '/h/1', 7, 'add', { text: `Example_${n}` });
  const page = shop({ up: false, onLine: false, indexedDB });
  await quiet();
  await page.tap(page.rows[0]);
  await quiet();
  assert.equal(page.syncText.textContent, 'Too many.');
  assert.deepEqual(page.openList.children.filter(r => r.dataset.pending === undefined), page.rows, 'the tapped row went back');
});

test('a gateway that says the app is down (502, 503, 504), a timeout (408) and a rate limit (429) keep the tap and the add on the device, like no answer at all', async () => {
  for (const status of [408, 429, 500, 502, 503, 504]) {
    const page = shop({});
    await quiet();
    page.net.handler = () => ({ status, data: null });
    await page.tap(page.rows[0]);
    await quiet();
    assert.deepEqual([page.doneList.children.length, page.rows[0].dataset.pending, page.add.banner.hidden], [1, '1', true], `${status}: kept, marked, no error`);
    page.add.fields.text.value = 'Example_Eggs';
    await page.add.form.listeners.submit({ preventDefault() {} });
    await quiet();
    assert.equal(page.openList.children.at(-1).dataset.text, 'Example_Eggs', `${status}: the add is on the page`);
    assert.deepEqual((await pendingOf(page.storage(), '/h/1', 7)).map(e => e.op), ['check', 'add'], String(status));
    assert.match(page.syncText.textContent, /Offline\./, `${status}: the page is offline now`);
  }
  // A 4xx that is the app's own refusal is not kept.
  const page = shop({});
  await quiet();
  page.net.handler = () => ({ status: 400, data: { error: 'Bad.' } });
  await page.tap(page.rows[0]);
  await quiet();
  assert.deepEqual(await pendingOf(page.storage(), '/h/1', 7), []);
  assert.equal(page.add.banner.hidden, false);
});

test('a device that keeps nothing says so in the state line, with no storage and when storing fails', async () => {
  for (const indexedDB of [null, fakeIndexedDb({ failOpen: true })]) {
    const page = shop({ up: false, indexedDB });
    await quiet();
    await page.tap(page.rows[0]);
    await quiet();
    assert.equal(page.syncText.textContent, 'Cannot keep changes.');
    assert.equal(page.syncLine.hidden, false);
    assert.equal(page.add.banner.hidden, false, 'the error still shows, as before');
    page.syncLine.hidden = true;
    page.add.fields.text.value = 'Example_Eggs';
    await page.add.form.listeners.submit({ preventDefault() {} });
    await quiet();
    assert.equal(page.syncText.textContent, 'Cannot keep changes.');
    assert.equal(page.syncLine.hidden, false);
  }
});

test('while the queue is on its way a tap is queued behind it, edit and delete are off, and the line carries the hint', async () => {
  const indexedDB = fakeIndexedDb();
  await enqueue(indexedStorage(indexedDB), '/h/1', 7, 'check', { text: 'Example_Milk', itemId: 1, version: 1 });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const page = shop({ onLine: true, indexedDB });
  let held = [{ id: 1, text: 'Example_Milk', note: '', done: false, version: 1, removed: false }, { id: 2, text: 'Example_Bread', note: '', done: false, version: 4, removed: false }];
  page.net.handler = async (url, method, body) => {
    if (method === 'GET') return { status: 200, data: { items: held, suggestions: [] } };
    if (url.endsWith('/1/check')) await gate;
    const id = Number(/\/api\/list\/(\d+)\//.exec(url)[1]);
    held = held.map(i => (i.id === id ? { ...i, done: true, version: body.version + 1 } : i));
    return { status: 200, data: held.find(i => i.id === id) };
  };
  await quiet();
  assert.match(page.syncText.textContent, /^Sending\. Needs a connection\.$/);
  for (const row of page.rows) assert.deepEqual([off(row.pencil), off(row.bin)], [true, true], 'locked while sending, the hint says so');
  assert.equal(off(page.clear), true);
  await page.tap(page.rows[1]);
  await quiet();
  assert.deepEqual(plain(page.sent).filter(r => r.method === 'POST').map(r => r.url), ['/h/1/api/list/1/check'], 'no direct call while the queue is on its way');
  release();
  await quiet();
  assert.deepEqual(plain(page.sent).filter(r => r.method === 'POST').map(r => r.url), ['/h/1/api/list/1/check', '/h/1/api/list/2/check'], 'the tap was sent after it');
  assert.deepEqual(await pendingOf(indexedStorage(indexedDB), '/h/1', 7), []);
  assert.equal(page.syncText.textContent, 'All sent.', 'nothing is locked any more, so no hint');
  assert.deepEqual(page.doneList.children.map(r => r.dataset.id).sort(), ['1', '2']);
});

test('a tap on a row made on the device never reaches the server under its local id, even when the page looks online', async () => {
  const page = shop({ up: false, rows: [MILK] });
  await quiet();
  page.add.fields.text.value = 'Example_Eggs';
  await page.add.form.listeners.submit({ preventDefault() {} });
  await quiet();
  const local = page.openList.children.at(-1);
  assert.match(local.dataset.id, /^q/);
  // The queue is sent, but the read that would give the row its real id fails: the page is online, nothing waits, and the row still has its local id.
  page.net.up = true;
  let reads = 0;
  page.net.handler = (url, method, body) => (method === 'GET' ? (reads += 1) === 1 ? { status: 200, data: { items: [], suggestions: [] } } : { status: 500, data: null } : { status: 201, data: { id: 21, text: body.text, note: '', done: false, version: 1, removed: false } });
  page.windowEvents.online();
  await quiet();
  assert.deepEqual(await pendingOf(page.storage(), '/h/1', 7), []);
  assert.match(local.dataset.id, /^q/);
  page.net.handler = (url, method) => ({ status: 200, data: { id: 21, text: 'Example_Eggs', note: '', done: true, version: 2, removed: false, method } });
  const calls = plain(page.sent).length;
  await page.tap(local);
  await quiet();
  assert.equal(plain(page.sent).slice(calls).some(r => r.url.includes('/q')), false, 'no call under a local id');
});

test('the keyboard focus stays on the row it was on when the sent queue puts the rows back, a row made on the device included', async () => {
  const page = shop({ up: false, rows: [MILK] });
  await quiet();
  page.add.fields.text.value = 'Example_Eggs';
  await page.add.form.listeners.submit({ preventDefault() {} });
  await quiet();
  const local = page.openList.children.at(-1);
  // The person is on the tick of the row made on the device.
  page.document.activeElement = Object.assign(local.tick, { closest: selector => (selector === '[data-id]' ? local : null) });
  page.net.up = true;
  let held = [{ id: 1, text: 'Example_Milk', note: '2 l', done: false, version: 1, removed: false }];
  page.net.handler = (url, method, body) => {
    if (method === 'GET') return { status: 200, data: { items: held, suggestions: [] } };
    held = [...held, { id: 21, text: body.text, note: body.note, done: false, version: 1, removed: false }];
    return { status: 201, data: held.at(-1) };
  };
  const before = local.tick.focused;
  page.windowEvents.online();
  await quiet();
  const real = page.openList.children.find(r => r.dataset.id === '21');
  assert.ok(real, 'the row has its real id');
  assert.ok(real.tick.focused > 0, 'the focus went to the tick of the new row');
  assert.equal(before, 0);
});

test('"All changes sent." goes away after a few seconds', async () => {
  const page = shop({ up: false });
  await quiet();
  await page.tap(page.rows[0]);
  await quiet();
  page.net.up = true;
  page.windowEvents.online();
  await quiet();
  assert.equal(page.syncText.textContent, 'All sent.');
  const timer = page.timers.find(t => t.ms === 5000);
  assert.ok(timer, 'a timer ends the line');
  timer.fn();
  assert.equal(page.syncLine.hidden, true);
});

test('writes wait for the first read of the queue: a tap at the start goes behind the changes of an earlier visit', async () => {
  const idb = fakeIndexedDb();
  await enqueue(indexedStorage(idb), '/h/1', 7, 'check', { text: 'Example_Milk', itemId: 1, version: 1 });
  const page = shop({ indexedDB: idb });
  // The queue has not been read yet: edit and delete are off, and the tap is kept, not sent.
  assert.equal(off(page.rows[0].pencil), true);
  await page.tap(page.rows[1]);
  await quiet();
  const posts = plain(page.sent).filter(r => r.method === 'POST').map(r => r.url);
  assert.deepEqual(posts, ['/h/1/api/list/1/check', '/h/1/api/list/2/check'], 'the stored change first, then the tap');
  assert.deepEqual(await pendingOf(page.storage(), '/h/1', 7), []);
});

test('a tap while the page reads the list again after the replay is kept, not sent with the old version', async () => {
  const page = shop({ up: false });
  await quiet();
  await page.tap(page.rows[0]);
  await quiet();
  page.net.up = true;
  const start = page.sent.length;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let reading = false;
  page.net.handler = async (url, method, body) => {
    if (method === 'GET') {
      reading = true;
      await gate;
      return { status: 200, data: { items: [{ id: 1, text: 'Example_Milk', note: '2 l', done: true, version: 2, removed: false }, { id: 2, text: 'Example_Bread', note: '', done: false, version: 1, removed: false }], suggestions: [] } };
    }
    return { status: 200, data: { id: Number(/\/(\d+)\//.exec(url)[1]), text: 'x', note: '', done: true, version: body.version + 1, removed: false } };
  };
  page.windowEvents.online();
  while (!reading) await settle();
  // The replay sent its entry and the page rebuilds the rows: a tap now must wait.
  const before = plain(page.sent.slice(start)).filter(r => r.method === 'POST').length;
  await page.tap(page.rows[1]);
  assert.equal(plain(page.sent.slice(start)).filter(r => r.method === 'POST').length, before, 'no direct write while the replay is not finished');
  assert.match(page.syncText.textContent, /Sending/);
  release();
  await quiet();
  const posts = plain(page.sent.slice(start)).filter(r => r.method === 'POST').map(r => r.url);
  assert.deepEqual(posts, ['/h/1/api/list/1/check', '/h/1/api/list/2/check']);
  assert.deepEqual(await pendingOf(page.storage(), '/h/1', 7), []);
});

test('an add of a text that is in the cart keeps the version and the item of the row the person saw, and one for a new text keeps neither', async () => {
  const page = shop({ up: false, rows: [], doneRows: [{ ...MILK, version: 6 }] });
  await quiet();
  for (const text of ['example_milk', 'Example_Eggs']) {
    page.add.fields.text.value = text;
    await page.add.form.listeners.submit({ preventDefault() {} });
    await quiet();
  }
  assert.deepEqual((await pendingOf(page.storage(), '/h/1', 7)).map(e => [e.text, e.base, e.baseItem]), [['example_milk', 6, 1], ['Example_Eggs', null, undefined]]);
});

test('an add typed with a space around the word still finds the row in the cart: a phone keyboard leaves one after a word it suggested', async () => {
  // A space after the word, one before it, and a no-break space: the server trims all three before it compares, so the page must too.
  for (const typed of ['Example_Milk ', ' Example_Milk', 'example_milk\u00a0']) {
    const page = shop({ up: false, rows: [], doneRows: [{ ...MILK, version: 6 }] });
    await quiet();
    page.add.fields.text.value = typed;
    await page.add.form.listeners.submit({ preventDefault() {} });
    await quiet();
    const label = JSON.stringify(typed);
    assert.deepEqual((await pendingOf(page.storage(), '/h/1', 7)).map(e => [e.text, e.base]), [[typed.trim(), 6]], `${label}: the entry may reopen the row the person saw`);
    assert.deepEqual([page.openList.children.map(row => row.dataset.text), page.doneList.children.length], [['Example_Milk'], 0], `${label}: the row itself is shown open, not a second one`);
  }
});

test('an item added again after the replay has sent its tick is opened again, whenever the add is typed before the page has rebuilt its rows', async () => {
  // Until then the row stands in the cart at the version from before the tick, and that is what the add is written with.
  for (const when of ['while a later tick is on its way', 'after a later tick got no answer and the replay was cut off', 'while the page reads the list after the replay']) {
    const page = shop({ up: false, rows: [MILK, BREAD] });
    await quiet();
    // Two taps without a connection: the milk and the bread go into the cart, both kept on the device.
    await page.tap(page.rows[0]);
    await page.tap(page.rows[1]);
    await quiet();
    // A stand-in for the server that keeps its rules: a stale version is a 409, a check says who made it, and an add reopens a checked item only at `reopen_version`.
    const items = new Map([
      [1, { id: 1, text: 'Example_Milk', note: '2 l', done: false, done_by: null, done_at: null, version: 1, removed: false }],
      [2, { id: 2, text: 'Example_Bread', note: '', done: false, done_by: null, done_at: null, version: 4, removed: false }],
    ]);
    // The moment the add is typed: the first request of that kind is held until then, or gets no answer.
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let reached = false;
    const moment = async () => {
      if (reached) return;
      reached = true;
      if (when.startsWith('after')) throw new TypeError('Failed to fetch');
      await gate;
    };
    page.net.up = true;
    const start = page.sent.length;
    page.net.handler = async (url, method, body) => {
      if (method === 'GET') {
        const list = [...items.values()].map(i => ({ ...i }));
        if (when === 'while the page reads the list after the replay') await moment();
        return { status: 200, data: { items: list, suggestions: [] } };
      }
      if (url.endsWith('/api/list')) {
        const same = [...items.values()].find(i => i.text.toLowerCase() === body.text.toLowerCase());
        if (same.done && body.reopen_version === same.version) Object.assign(same, { done: false, done_by: null, done_at: null, version: same.version + 1 });
        return { status: 200, data: { ...same } };
      }
      const [, id, op] = /\/api\/list\/(\d+)\/(check|uncheck)$/.exec(url);
      const stored = items.get(Number(id));
      if (Number(id) === 2 && when !== 'while the page reads the list after the replay') await moment();
      if (stored.version !== body.version) return { status: 409, data: { error: 'Stale.' } };
      if (stored.done !== (op === 'check')) Object.assign(stored, { done: op === 'check', done_by: op === 'check' ? 7 : null, done_at: null, version: stored.version + 1 });
      return { status: 200, data: { ...stored } };
    };
    page.windowEvents.online();
    while (!reached) await settle();
    await quiet();
    assert.deepEqual([items.get(1).done, items.get(1).version], [true, 2], `${when}: the milk's tick was answered`);
    page.add.fields.text.value = 'Example_Milk';
    await page.add.form.listeners.submit({ preventDefault() {} });
    await quiet();
    assert.deepEqual((await pendingOf(page.storage(), '/h/1', 7)).filter(e => e.op === 'add').map(e => [e.text, e.base]), [['Example_Milk', 1]], when);
    release();
    // The connection is back for the replay that was cut off; the two others are still running, and the event changes nothing for them.
    page.windowEvents.online();
    await quiet();
    const adds = plain(page.sent.slice(start)).filter(r => r.method === 'POST' && r.url === '/h/1/api/list').map(r => r.body.reopen_version);
    assert.deepEqual(adds, [2], `${when}: the add is sent and quotes the version the tick left`);
    assert.equal(items.get(1).done, false, `${when}: the last word for the milk was "on the list"`);
    assert.deepEqual([page.openList.children.map(r => r.dataset.text), page.doneList.children.map(r => r.dataset.text)], [['Example_Milk'], ['Example_Bread']], when);
    assert.deepEqual(await pendingOf(page.storage(), '/h/1', 7), [], when);
  }
});

test('the link to the expense is switched off while a tap is on its way, and on again once the server answered', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const page = listPage({ rows: [MILK], answer: async () => { await gate; return { status: 200, data: { version: 2 } }; } });
  page.root.listeners.click(click(page.rows[0], 'toggle'));
  assert.equal(off(page.expenseLink), true, 'the server still has the item open');
  let prevented = false;
  page.expenseLink.listeners.click({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  release();
  await settle();
  assert.equal(off(page.expenseLink), false);
});

// ---- who and when, and the symbol ----------------------------------------------

const DAY_MS = 86_400_000;

test('after a send the rows are rebuilt from the server and say who added them and when: the initials in the hue of the person, and "Mara, today"', async () => {
  const added = new Date(Date.now() - 2 * DAY_MS).toISOString();
  const page = shop({ up: false });
  await quiet();
  page.add.fields.text.value = 'Example_Eggs';
  await page.add.form.listeners.submit({ preventDefault() {} });
  await quiet();
  page.net.items = [
    { id: 1, text: 'Example_Milk', note: '2 l', done: false, version: 1, added_by: 8, created_at: new Date().toISOString(), done_by: null, done_at: null },
    { id: 2, text: 'Example_Bread', note: '', done: false, version: 4, added_by: 7, created_at: added, done_by: null, done_at: null },
    { id: 21, text: 'Example_Eggs', note: '', done: true, version: 2, added_by: 7, created_at: added, done_by: 8, done_at: new Date().toISOString() },
  ];
  page.net.up = true;
  page.windowEvents.online();
  await quiet();
  const [milk, bread] = page.openList.children;
  assert.deepEqual([milk.meta.hidden, milk.badge.hidden, milk.badge.textContent, milk.badge.className, milk.by.textContent, milk.who.textContent], [false, false, 'MA', 'cal-badge shop-badge cal-hue-green', 'Added by ', 'Mara, today']);
  assert.equal(bread.badge.className, 'cal-badge shop-badge cal-hue-blue');
  assert.match(bread.who.textContent, /^Luca, (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/, 'two days ago is a weekday');
  const [eggs] = page.doneList.children;
  assert.deepEqual([eggs.by.textContent, eggs.who.textContent], ['Checked by ', 'Mara, today'], 'the cart names who checked, not who added');
});

test('a tick puts who checked the item in the cart at once, and an untick shows who added it again; a refusal gives the old line back', async () => {
  const page = shop({ rows: [{ ...MILK, dataset: { addedBy: '8', created: new Date().toISOString() } }] });
  await quiet();
  const row = page.rows[0];
  await page.tap(row);
  await quiet();
  assert.deepEqual([row.by.textContent, row.who.textContent, row.badge.textContent], ['Checked by ', 'Luca, today', 'LU'], 'the person on this page ticked it');
  assert.equal(row.dataset.doneBy, '7');
  await page.tap(row);
  await quiet();
  assert.deepEqual([row.by.textContent, row.who.textContent, row.badge.textContent], ['Added by ', 'Mara, today', 'MA']);

  const refused = shop({ rows: [{ ...MILK, dataset: { addedBy: '8', created: new Date().toISOString() } }], up: true });
  refused.net.handler = () => ({ status: 400, data: { error: 'No.', field: 'version' } });
  await quiet();
  await refused.tap(refused.rows[0]);
  await quiet();
  assert.deepEqual([refused.rows[0].by.textContent, refused.rows[0].who.textContent, refused.rows[0].dataset.doneBy], ['Added by ', 'Mara, today', undefined], 'back where it was, with nobody named as the one who ticked');
});

test('a row added with no connection says "<me>, today" and carries my id, and the symbol is drawn from its text', async () => {
  const page = shop({ up: false });
  await quiet();
  page.add.fields.text.value = 'Example_Milch';
  await page.add.form.listeners.submit({ preventDefault() {} });
  await quiet();
  const row = page.openList.children.at(-1);
  assert.deepEqual([row.dataset.addedBy, row.badge.textContent, row.who.textContent, row.by.textContent, row.meta.hidden], ['7', 'LU', 'Luca, today', 'Added by ', false]);
  assert.equal(row.use.attributes.href, '#sym-dairy', 'the symbol follows the words, as on the server');
  // An item of no known kind gets the neutral symbol, and an edit that changes the words changes the symbol.
  page.add.fields.text.value = 'Example_Zzz';
  await page.add.form.listeners.submit({ preventDefault() {} });
  await quiet();
  assert.equal(page.openList.children.at(-1).use.attributes.href, '#sym-other');
});

test('the count in the heading follows the open list: a tick lowers it, an add raises it', async () => {
  const count = element({ textContent: '2' });
  const page = shop({ elementsExtra: { 'list-count': count } });
  await quiet();
  await page.tap(page.rows[0]);
  assert.equal(count.textContent, '1');
  await page.tap(page.rows[0]);
  assert.equal(count.textContent, '2');
});

test('the day words of the rows the server wrote are worked out again at the start and when the page is shown again', async () => {
  // A page kept by the service worker, or left open past midnight, carries "today" from the clock of the request.
  const old = { ...MILK, dataset: { addedBy: '8', created: new Date(Date.now() - 3 * DAY_MS).toISOString() } };
  const page = shop({ rows: [old] });
  await quiet();
  assert.match(page.rows[0].who.textContent, /^Mara, (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/, 'the start worked out the weekday, not "today"');
  assert.equal(page.rows[0].meta.hidden, false);
  assert.equal(page.rows[0].badge.textContent, 'MA');

  // The person leaves, the day goes by, and the page comes back into view.
  page.rows[0].dataset.created = new Date(Date.now() - 40 * DAY_MS).toISOString();
  page.document.visibilityState = 'hidden';
  page.documentEvents.visibilitychange();
  assert.match(page.rows[0].who.textContent, /^Mara, (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/, 'hidden: nothing is worked out for nobody');
  page.document.visibilityState = 'visible';
  page.documentEvents.visibilitychange();
  assert.match(page.rows[0].who.textContent, /^Mara, \d{1,2} [A-Z][a-z]{2,4}( \d{4})?$/, 'visible again: a date now (en-GB writes "Sept", so the month is three or four letters, whatever day the test runs)');
});

test('a pending add restored on a later day keeps the day it was added on: "yesterday", not "today"', async () => {
  // Noon UTC of the household's yesterday is early afternoon in Zurich on that day, whatever the date the test runs on.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(new Date());
  const yesterday = new Date(Date.parse(`${today}T12:00:00Z`) - DAY_MS).toISOString();
  const indexedDB = fakeIndexedDb();
  const storage = indexedStorage(indexedDB);
  await enqueue(storage, '/h/1', 7, 'add', { text: 'Example_Eggs', at: yesterday });
  // An entry stored by an earlier version has no time: it is shown as added now.
  await enqueue(storage, '/h/1', 7, 'add', { text: 'Example_Rice' });
  const page = shop({ onLine: false, indexedDB });
  await quiet();
  const [eggs, rice] = page.openList.children.slice(-2);
  assert.deepEqual([eggs.dataset.text, eggs.who.textContent], ['Example_Eggs', 'Luca, yesterday']);
  assert.deepEqual([rice.dataset.text, rice.who.textContent], ['Example_Rice', 'Luca, today']);
});
