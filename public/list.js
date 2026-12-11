// The shopping list page. The server writes every item as a row; this script
// adds, checks, edits and removes through the API. Adding and editing change
// the page in place, so that the focus stays where the person is (several
// items in a row keep the keyboard open on a phone) and a polite status line
// says what happened. Checking is optimistic: the row moves to the cart at
// the tap, keeps the focus, and goes back when the server refuses. A removal
// and "empty the cart" reload the page, which shows the undo line. A conflict
// (somebody else changed the item) reloads the page, which shows what is
// stored. Item texts are only ever read from data- attributes and written
// with textContent, never as markup. The link that books the trip as an
// expense is rebuilt after each tap from the checked items, with the same
// function the server used for the first render.
import { call, go, withBase } from './lib/api.js';
import { report, send, values } from './lib/form.js';
import { expenseHref, purposeOf } from './lib/list.js';

const root = document.getElementById('list-root');
const addForm = document.getElementById('list-add');
const editForm = document.getElementById('list-edit');
const openList = document.getElementById('list-open');
const doneList = document.getElementById('list-done');
const emptyNote = document.getElementById('list-empty');
const doneWrap = document.getElementById('list-done-wrap');
const expenseLink = document.getElementById('list-expense');
const statusLine = document.getElementById('list-status');
const rowTemplate = document.getElementById('list-row');
const noteMore = document.getElementById('list-note-more');

/** The rows of a list, as an array. */
const rowsOf = list => Array.from(list.children);

/** The text of a pattern from the page's data- attributes, with the item's name in it. */
const said = (key, name) => (root.dataset[key] ?? '').replace('{name}', () => name);

/** Says something to assistive technology, in the polite status line. */
function announce(key, name) {
  statusLine.textContent = said(key, name);
}

/** The row of an item id, in either list, or undefined. */
const rowOfId = id => [...rowsOf(openList), ...rowsOf(doneList)].find(row => row.dataset.id === String(id));

/** Writes an item (as the API answers it) into a row: its data, its texts and the labels of its two tools. */
function fill(row, item) {
  Object.assign(row.dataset, { id: String(item.id), version: String(item.version), text: item.text, note: item.note, done: item.done ? '1' : '0' });
  row.querySelector('.shop-text').textContent = item.text;
  const note = row.querySelector('.shop-note');
  note.textContent = item.note;
  note.hidden = !item.note;
  row.querySelector('[data-act="edit"]').setAttribute('aria-label', said('msgEdit', item.text));
  row.querySelector('[data-act="remove"]').setAttribute('aria-label', said('msgRemove', item.text));
  row.querySelector('[data-act="toggle"]').setAttribute('aria-pressed', String(item.done));
}

/** Shows or hides what depends on how many rows each list has, and points the expense link at the checked items. */
function refresh() {
  emptyNote.hidden = rowsOf(openList).length > 0;
  doneWrap.hidden = rowsOf(doneList).length === 0;
  expenseLink.href = withBase(expenseHref(purposeOf(rowsOf(doneList).map(row => row.dataset.text))));
}

/** Puts a row in the open list or in the cart, and says so to assistive technology. */
function place(row, done) {
  row.dataset.done = done ? '1' : '0';
  const tick = row.querySelector('[data-act="toggle"]');
  tick.setAttribute('aria-pressed', String(done));
  // The cart shows the newest first, the open list keeps the order of adding.
  if (done) doneList.prepend(row);
  else openList.append(row);
  refresh();
  // Moving a node drops the keyboard focus to the page, so it is given back.
  tick.focus();
  announce(done ? 'msgCart' : 'msgOpen', row.dataset.text);
}

/** Reads a failed call that no field owns: the add form's banner shows it. A conflict means the page is out of date, so it reloads. */
function failed(result) {
  if (result.status === 409) {
    go('/list');
    return;
  }
  report(addForm, result);
}

/** Taps an item: checks it or opens it again. */
async function toggle(row) {
  if (row.dataset.busy) return;
  const was = row.dataset.done === '1';
  const home = was ? doneList : openList;
  const index = [...home.children].indexOf(row);
  row.dataset.busy = '1';
  place(row, !was);
  const result = await call('POST', `/api/list/${row.dataset.id}/${was ? 'uncheck' : 'check'}`, { version: Number(row.dataset.version) });
  delete row.dataset.busy;
  if (result.status === 200) {
    row.dataset.version = String(result.data.version);
    return;
  }
  place(row, was);
  // Back to where it was, not to the end the normal move would give it.
  home.insertBefore(row, [...home.children].filter(other => other !== row)[index] ?? null);
  failed(result);
}

/** Takes an item off the list, and shows the page with the undo line. */
async function remove(row) {
  if (row.dataset.busy) return;
  row.dataset.busy = '1';
  const result = await call('POST', `/api/list/${row.dataset.id}/remove`, { version: Number(row.dataset.version) });
  delete row.dataset.busy;
  if (result.status === 200) {
    go(`/list?removed=${row.dataset.id}`);
    return;
  }
  failed(result);
}

/** Closes the edit form and gives the focus back to the pencil of the row that was edited. */
function closeEdit() {
  const row = rowOfId(editForm.dataset.id);
  editForm.hidden = true;
  if (!row) return;
  delete row.dataset.editing;
  row.querySelector('[data-act="edit"]').focus();
}

/** Opens the edit form with the row's text and note, and marks the row. */
function edit(row) {
  for (const other of [...rowsOf(openList), ...rowsOf(doneList)]) delete other.dataset.editing;
  row.dataset.editing = '1';
  editForm.dataset.id = row.dataset.id;
  editForm.dataset.version = row.dataset.version;
  editForm.querySelector('[name="text"]').value = row.dataset.text;
  editForm.querySelector('[name="note"]').value = row.dataset.note;
  editForm.hidden = false;
  const field = editForm.querySelector('[name="text"]');
  field.focus();
  // A long text would open scrolled to its end, with its start cut off.
  field.setSelectionRange?.(0, 0);
  field.scrollLeft = 0;
}

/** Puts a new item at the end of the open list, from the template the server wrote. */
function addRow(item) {
  const row = rowTemplate.content.firstElementChild.cloneNode(true);
  fill(row, item);
  openList.append(row);
}

/** The item the add form made: a new row, or the row that was listed already (a checked one goes back to open). */
function added(item) {
  const row = rowOfId(item.id);
  if (!row) addRow(item);
  else if (row.dataset.version !== String(item.version) || row.dataset.done === '1') {
    fill(row, item);
    place(row, false);
  }
  refresh();
  addForm.querySelector('[name="text"]').value = '';
  addForm.querySelector('[name="note"]').value = '';
  if (noteMore) noteMore.open = false;
  announce('msgAdded', item.text);
  addForm.querySelector('[name="text"]').focus();
}

if (root) {
  root.addEventListener('click', event => {
    const control = event.target.closest('[data-act]');
    const row = control?.closest('[data-id]');
    if (!control || !row) return;
    if (control.dataset.act === 'toggle') void toggle(row);
    else if (control.dataset.act === 'edit') edit(row);
    else if (control.dataset.act === 'remove') void remove(row);
  });

  addForm.addEventListener('submit', async event => {
    event.preventDefault();
    const result = await send(addForm, 'POST', '/api/list', values(addForm, ['text', 'note']));
    if (result.busy) return;
    if (result.status === 200 || result.status === 201) {
      added(result.data);
      return;
    }
    // The note sits in a closed <details>, which cannot take the focus an error asks for.
    if (result.data?.field === 'note' && noteMore) noteMore.open = true;
    report(addForm, result);
  });

  editForm.addEventListener('submit', async event => {
    event.preventDefault();
    // The form can be opened for another item while this call is on its way, so the id is kept.
    const id = editForm.dataset.id;
    const body = { ...values(editForm, ['text', 'note']), version: Number(editForm.dataset.version) };
    const result = await send(editForm, 'PUT', `/api/list/${id}`, body);
    if (result.busy) return;
    const same = editForm.dataset.id === id;
    if (result.status === 200) {
      const row = rowOfId(id);
      if (!row) {
        go('/list');
        return;
      }
      fill(row, result.data);
      refresh();
      if (same) closeEdit();
      announce('msgSaved', result.data.text);
      return;
    }
    if (same) report(editForm, result);
    else failed(result);
  });

  document.getElementById('list-edit-cancel').addEventListener('click', closeEdit);

  document.getElementById('list-clear').addEventListener('click', async () => {
    const result = await call('POST', '/api/list/clear-done', {});
    if (result.status === 200) {
      go('/list');
      return;
    }
    failed(result);
  });
}

// "Removed. Undo" after a removal: the page knows the item and its version.
const undoBox = document.getElementById('undo-box');
document.getElementById('undo')?.addEventListener('click', async () => {
  const result = await send(undoBox, 'POST', `/api/list/${undoBox.dataset.id}/restore`, { version: Number(undoBox.dataset.version) });
  if (result.busy) return;
  if (result.status === 200) {
    go('/list');
    return;
  }
  report(undoBox, result);
});
