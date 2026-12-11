// public/list.js in a node:vm context with a fake document, fetch and
// location (see dom.mjs). What is checked is the script's own logic: what it
// sends, what it moves at the tap, what it puts back when the server refuses,
// and where it goes afterwards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { element, fakeForm, plain, run, settle } from './fixtures/dom.mjs';

/** A list element that moves a row the way the DOM does: a row is in one list only. */
function listOf(name, all) {
  const list = element({ name });
  const take = row => {
    for (const other of all) if (other.children.includes(row)) other.children.splice(other.children.indexOf(row), 1);
  };
  list.append = row => { take(row); list.children.push(row); };
  list.prepend = row => { take(row); list.children.unshift(row); };
  list.insertBefore = (row, before) => { take(row); list.children.splice(before ? list.children.indexOf(before) : list.children.length, 0, row); };
  return list;
}

/** A control that remembers it was given the focus. */
const control = act => {
  const el = element({ dataset: { act }, focused: 0 });
  el.focus = () => { el.focused += 1; };
  return el;
};

/** One row as the server (or the template) writes it: its data, the three controls and the two texts. */
function rowOf({ id, text, note = '', version = 1, done = false }) {
  const tick = control('toggle');
  const pencil = control('edit');
  const bin = control('remove');
  const label = element({ textContent: text });
  const noteSpan = element({ textContent: note, hidden: !note });
  const row = element({ dataset: { id: String(id), version: String(version), text, note, done: done ? '1' : '0' }, tick, pencil, bin, label, noteSpan });
  const parts = { '[data-act="toggle"]': tick, '[data-act="edit"]': pencil, '[data-act="remove"]': bin, '.shop-text': label, '.shop-note': noteSpan };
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
    sent.push({ url, method: options.method, body: JSON.parse(options.body) });
    const { status, data } = await answer(url, options);
    return { status, json: async () => data };
  };
  return { sent, fetch };
}

/** The list page with `rows` open and `doneRows` in the cart, the script loaded. */
function listPage({ rows = [], doneRows = [], answer = () => ({ status: 200, data: { version: 2 } }), undo = false, base = '/h/1' } = {}) {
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
  const root = element({ dataset: { msgEdit: 'Edit {name}', msgRemove: 'Delete {name}', msgAdded: '{name} added', msgSaved: '{name} saved', msgCart: '{name} in the cart', msgOpen: '{name} to buy' } });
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
    ...(undo ? { 'undo-box': undoBox.form, undo: undoButton } : {}),
  };
  const byId = id => elements[id] ?? add.slots[id] ?? null;
  const net = network(answer);
  const location = { assigned: [], assign(url) { this.assigned.push(url); } };
  run(['lib/api.js', 'lib/form.js', 'lib/list.js', 'list.js'], { document: { body: { dataset: { base } }, getElementById: byId, createElement: add.document.createElement, activeElement: null }, fetch: net.fetch, location });
  const tap = async (row, act = 'toggle') => {
    root.listeners.click(click(row, act));
    await settle();
  };
  return { root, status, noteMore, rowTemplate, add, edit, openList, doneList, emptyNote, doneWrap, expenseLink, cancel, clear, undoButton, undoBox, rows: open, done, location, tap, ...net };
}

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
  assert.equal(page.expenseLink.href, '/h/1/expenses/new?purpose=Example_Milk&category=groceries');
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
  assert.equal(page.expenseLink.href, `/h/1/expenses/new?purpose=${encodeURIComponent('Example_Bread, Example_Milk')}&category=groceries`);
  assert.equal(page.emptyNote.hidden, false, 'nothing left to buy');
  await page.tap(page.rows[0]);
  assert.deepEqual(plain(page.sent.at(-1)), { url: '/h/1/api/list/1/uncheck', method: 'POST', body: { version: 2 } });
  assert.deepEqual(page.openList.children.map(r => r.dataset.text), ['Example_Milk']);
  assert.equal(page.rows[0].tick.attributes['aria-pressed'], 'false');
  assert.equal(page.expenseLink.href, '/h/1/expenses/new?purpose=Example_Bread&category=groceries');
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
  assert.deepEqual(plain(row.dataset), { id: '5', version: '1', text: 'Example_Tea', note: '1 box', done: '0' });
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
  assert.deepEqual(plain(page.rows[0].dataset), { id: '1', version: '2', text: 'Example_Oat_Milk', note: '', done: '0' });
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
  assert.equal(page.expenseLink.href, '/h/4/expenses/new?purpose=Example_Milk&category=groceries');
  await page.tap(page.rows[0], 'remove');
  assert.deepEqual(page.location.assigned, ['/h/4/list?removed=1']);
});
