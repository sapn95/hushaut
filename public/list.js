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
//
// Without a connection (in the shop, no reception) an add, a tick and an
// untick are kept on the device in a queue (lib/offline-queue.js, stored by
// lib/queue-store.js), shown at once and marked "not sent yet", and sent in
// order when the connection is back: the browser's online event, the page
// being opened, a message from the service worker after a Background Sync, or
// a retry timer. Edit, delete and "empty the cart" need the server, so they
// are switched off while offline or while changes wait, with a hint.
import { TIMEOUT_MS, baseOf, call, go, withBase } from './lib/api.js';
import { report, send, values } from './lib/form.js';
import { expenseHref, purposeOf, textKey } from './lib/list.js';
import { viaNote, whenWords } from './lib/list-meta.js';
import { symbolOf } from './lib/list-symbols.js';
import { SYNC_TAG, droppedNames, enqueue, flush, pendingOf } from './lib/offline-queue.js';
import { indexedStorage } from './lib/queue-store.js';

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
const clearButton = document.getElementById('list-clear');
const syncLine = document.getElementById('list-sync');
const syncText = document.getElementById('list-sync-text');
const droppedLine = document.getElementById('list-dropped');
const countBadge = document.getElementById('list-count');

// The offline queue. `storage` is null where the browser keeps nothing (then a
// failed write is shown as an error, as it always was); the queue also needs
// to know whose page this is, so a page without a person or a household has none.
const scope = baseOf();
const member = Number(root?.dataset.member);
const storage = root && /^\/h\/[0-9]+$/.test(scope) && Number.isSafeInteger(member) && member > 0 ? indexedStorage() : null;
let offline = typeof navigator !== 'undefined' && navigator.onLine === false;
let waiting = 0;
let sending = false;
// False until the queue of an earlier visit has been read (see the start of the script): writes wait for it, or they would pass changes that are stored but not yet known to the page.
let loaded = !storage;
let justSent = false;
let retryTimer = null;
let retryDelay = 10_000;
let localSeq = 0;
let sentTimer = null;
// How long "All changes sent." stays on screen. The status region has announced it by then.
const SENT_SHOWN_MS = 5000;

// The people of the household, by id, as the server wrote them (name, short code, hue). A row names who put an item on the list or checked it from this.
const people = new Map();
try {
  for (const person of JSON.parse(root?.dataset.people ?? '[]')) people.set(person.id, person);
} catch {
  // A page without the list of people shows the day alone.
}

/** The rows of a list, as an array. */
const rowsOf = list => Array.from(list.children);

/** The text of a pattern from the page's data- attributes, with the item's name in it. */
const said = (key, name) => (root.dataset[key] ?? '').replace('{name}', () => name);

/** Says something to assistive technology, in the polite status line. */
function announce(key, name) {
  statusLine.textContent = said(key, name);
}

/** Every row, open ones first. */
const allRows = () => [...rowsOf(openList), ...rowsOf(doneList)];

/** The row of an item id, in either list, or undefined. */
const rowOfId = id => allRows().find(row => row.dataset.id === String(id));

/** The row that holds a text (the same thing, whatever the case), or undefined. */
const rowOfText = text => allRows().find(row => textKey(row.dataset.text) === textKey(text));

/** Whether the next write may go to the server at once. Not while offline, and not while older changes wait or are on their way: they go first, in order. */
const direct = () => !storage || (loaded && !offline && waiting === 0 && !sending);

/** Edit, delete and "empty the cart" need the server, and the server must not see them before the changes that came earlier. One rule for all three, the same one the hint words. A tap on its way counts too: the expense must not name an item that the server still has open. */
const locked = () => offline || waiting > 0 || sending || !loaded || allRows().some(row => row.dataset.busy);

/**
 * Marks a control as unavailable. It stays focusable (aria-disabled, not
 * disabled), so a screen reader reaches it and reads the reason, which is the
 * state line it points to; the click handler ignores it.
 */
function setLocked(control, on) {
  if (on) {
    control.setAttribute('aria-disabled', 'true');
    control.setAttribute('aria-describedby', 'list-sync');
  } else {
    control.removeAttribute('aria-disabled');
    control.removeAttribute('aria-describedby');
  }
}

/** Switches what needs the server off, or on again: the tools of each row and "empty the cart". The state line says why. */
function lockTools() {
  const off = locked();
  for (const row of allRows()) {
    for (const act of ['edit', 'remove']) {
      const control = row.querySelector(`[data-act="${act}"]`);
      if (control) setLocked(control, off);
    }
  }
  if (clearButton) setLocked(clearButton, off);
  // Finishing the shopping opens a page that is not kept for offline use, and the expense it leads to must not pass changes that wait on this device.
  if (expenseLink) setLocked(expenseLink, off);
}

/** Puts a text in the state line and shows it. */
function sayInSyncLine(text) {
  if (!syncLine) return;
  syncText.textContent = text;
  syncLine.hidden = false;
}

/** Tells the person that this device cannot keep a change for later (no IndexedDB, a private mode, a store that fails). */
const showUnavailable = () => sayInSyncLine(said('msgUnavailable'));

/** True for a call that got no answer from the app: no network, a timeout, a rate limit, or a gateway that says the app is down. Those writes are kept, as the replay keeps them. */
const unanswered = status => status === 0 || status === 408 || status === 429 || status >= 500;

/** Says what the device holds: offline, how many changes wait, sending, all sent, and, while anything is locked, what needs a connection. One line, so the hint is its last sentence. The line is a status region, so a screen reader hears each change. */
function showState() {
  if (!syncLine) return;
  const parts = [];
  if (sending) parts.push(said('msgSending'));
  else {
    if (offline) parts.push(said('msgOffline'));
    if (waiting === 1) parts.push(said('msgWaitingOne'));
    else if (waiting > 1) parts.push((root.dataset.msgWaiting ?? '').replace('{count}', String(waiting)));
    if (!offline && waiting === 0 && justSent) parts.push(said('msgSent'));
  }
  if (locked()) parts.push(said('msgOnlineOnly'));
  syncText.textContent = parts.join(' ');
  syncLine.hidden = parts.length === 0;
}

/** Marks a row as holding a change that has not reached the server (or clears the mark), with the words "not sent yet". */
function markPending(row, on) {
  if (on) row.dataset.pending = '1';
  else delete row.dataset.pending;
  const tag = row.querySelector('.shop-pending');
  if (tag) tag.hidden = !on;
}

/** Records that the page is offline (or not) and shows it. */
function setOffline(value) {
  offline = value;
  if (value) justSent = false;
  lockTools();
  showState();
}

/**
 * Says who put the item on the list (or, in the cart, who checked it) and when:
 * the initials in the person's hue and "Luca, today". The same parts the server
 * writes, so a row made here and a row from the server look alike. The day is
 * the household's day, taken from the page.
 */
function showMeta(row) {
  const meta = row.querySelector('.shop-meta');
  if (!meta) return;
  const done = row.dataset.done === '1';
  const at = done ? row.dataset.doneAt : row.dataset.created;
  meta.hidden = !at;
  if (!at) return;
  const person = people.get(Number(done ? row.dataset.doneBy : row.dataset.addedBy)) ?? null;
  const when = whenWords({ at, now: new Date(), zone: root.dataset.zone, language: root.dataset.language, words: { today: said('msgToday'), yesterday: said('msgYesterday') } });
  const badge = row.querySelector('.shop-badge');
  if (badge) {
    badge.hidden = !person;
    badge.textContent = person ? person.short : '';
    badge.className = person ? `cal-badge shop-badge cal-hue-${person.hue}` : 'cal-badge shop-badge';
  }
  row.querySelector('.shop-by').textContent = said(done ? 'msgByDone' : 'msgByAdded');
  row.querySelector('.shop-who').textContent = person ? (root.dataset.msgMeta ?? '').replace('{name}', () => `${person.name}${done ? '' : viaNote(row.dataset.via)}`).replace('{when}', () => when) : when;
}

/**
 * Words the day of every row again. The server wrote "today" with its clock at
 * the time of the request, and that page may have been kept by the service
 * worker for days, or left open past midnight, so the words are worked out
 * here, from the times in the rows, at the start and whenever the page comes
 * back into view.
 */
function showAllMeta() {
  for (const row of allRows()) showMeta(row);
}

/** Draws the symbol of the item's text: the sprite on the page holds each group. */
function showSymbol(row) {
  row.querySelector('.shop-use')?.setAttribute('href', `#sym-${symbolOf(row.dataset.text)}`);
}

/** Writes an item (as the API answers it) into a row: its data, its texts and the labels of its two tools. */
function fill(row, item) {
  Object.assign(row.dataset, {
    id: String(item.id), version: String(item.version), text: item.text, note: item.note, done: item.done ? '1' : '0',
    addedBy: String(item.added_by ?? ''), created: item.created_at ?? '', doneBy: String(item.done_by ?? ''), doneAt: item.done_at ?? '', ...(item.via ? { via: item.via } : {}),
  });
  showSymbol(row);
  showMeta(row);
  row.querySelector('.shop-text').textContent = item.text;
  const note = row.querySelector('.shop-note');
  note.textContent = item.note;
  note.hidden = !item.note;
  row.querySelector('[data-act="edit"]').setAttribute('aria-label', said('msgEdit', item.text));
  row.querySelector('[data-act="remove"]').setAttribute('aria-label', said('msgRemove', item.text));
  row.querySelector('[data-act="toggle"]').setAttribute('aria-pressed', String(item.done));
  markPending(row, false);
}

/** The id of the person on this page as text, or '' for a page that has none. A row made on the device is theirs. */
const me = () => (Number.isSafeInteger(member) && member > 0 ? String(member) : '');

/** A row of an item made on this device, not sent yet: it has no id the server knows and is the person's own, from now. */
const localItem = (input, seq) => ({ id: `q${seq}`, version: 0, text: input.text, note: input.note, done: false, added_by: me(), created_at: input.at ?? new Date().toISOString() });

/** The numeric id of an item the server knows, or null for a row made on the device that has none yet. */
const serverId = row => (/^[0-9]+$/.test(row.dataset.id) ? Number(row.dataset.id) : null);

/** Shows or hides what depends on how many rows each list has, and points the expense link at the checked items. */
function refresh() {
  emptyNote.hidden = rowsOf(openList).length > 0;
  if (countBadge) countBadge.textContent = String(rowsOf(openList).length);
  doneWrap.hidden = rowsOf(doneList).length === 0;
  const cart = rowsOf(doneList);
  expenseLink.href = withBase(expenseHref(purposeOf(cart.map(row => row.dataset.text)), cart.map(serverId).filter(id => id !== null)));
  lockTools();
}

/** Puts a row in the open list or in the cart, and says so to assistive technology. */
function place(row, done, quiet = false) {
  row.dataset.done = done ? '1' : '0';
  showMeta(row);
  const tick = row.querySelector('[data-act="toggle"]');
  tick.setAttribute('aria-pressed', String(done));
  // The cart shows the newest first, the open list keeps the order of adding.
  if (done) doneList.prepend(row);
  else openList.append(row);
  refresh();
  if (quiet) return;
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
  if (!storage && unanswered(result.status)) showUnavailable();
  report(addForm, result);
}

/** Taps an item: checks it or opens it again. */
async function toggle(row) {
  if (row.dataset.busy) return;
  const was = row.dataset.done === '1';
  const home = was ? doneList : openList;
  const index = [...home.children].indexOf(row);
  row.dataset.busy = '1';
  // The cart says who ticked the item and when, from the tap on; the answer gives the server's own time.
  const before = { doneBy: row.dataset.doneBy, doneAt: row.dataset.doneAt };
  if (!was) Object.assign(row.dataset, { doneBy: me(), doneAt: new Date().toISOString() });
  place(row, !was);
  const op = was ? 'uncheck' : 'check';
  // A row made on the device has no id the server knows: its tap waits behind its add, whatever the state of the queue.
  const tried = direct() && serverId(row) !== null;
  const result = tried ? await call('POST', `/api/list/${row.dataset.id}/${was ? 'uncheck' : 'check'}`, { version: Number(row.dataset.version) }) : { status: 0, data: null };
  if (result.status === 200) {
    delete row.dataset.busy;
    row.dataset.version = String(result.data.version);
    if ('done_at' in result.data) {
      Object.assign(row.dataset, { doneBy: String(result.data.done_by ?? ''), doneAt: result.data.done_at ?? '' });
      showMeta(row);
    }
    reachable();
    lockTools();
    return;
  }
  // No answer: the change is kept on the device and sent later. The row stays where the tap put it.
  if (unanswered(result.status) && await keep(op, row)) {
    delete row.dataset.busy;
    lockTools();
    // A call that got no answer means there is no connection, whatever the browser says.
    if (tried) setOffline(true);
    return;
  }
  delete row.dataset.busy;
  Object.assign(row.dataset, before);
  place(row, was);
  // Back to where it was, not to the end the normal move would give it.
  home.insertBefore(row, [...home.children].filter(other => other !== row)[index] ?? null);
  failed(result);
}

/** Asks the browser for a Background Sync, so the service worker can wake the page when the connection is back. A browser without it relies on the online event. */
function wake() {
  try {
    navigator.serviceWorker?.ready?.then(registration => registration.sync?.register(SYNC_TAG)).catch(() => {});
  } catch {
    // No service worker, no Background Sync: the online event and the retry timer remain.
  }
}

/** The page's own `fetch` with the same time limit `call` has, for the replay of the queue. */
function timedFetch(url, init) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  return fetch(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}

/** The server answered a call: the page is online, and the retry waits no more. */
function reachable() {
  retryDelay = 10_000;
  if (offline) setOffline(false);
}

/** Sends the queue again after a pause that grows, for a connection the browser does not report coming back. */
function scheduleRetry() {
  if (retryTimer !== null || waiting === 0) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void sendQueue();
  }, retryDelay);
  retryDelay = Math.min(retryDelay * 2, 120_000);
}

/** Keeps a write on the device. Resolves true when it is kept (and the row says "not sent yet"), false when it cannot be: no storage, a full queue, an invalid text. */
async function keep(op, rowOrEntry, input) {
  if (!storage) return false;
  const row = input ? null : rowOrEntry;
  const body = input ?? { text: row.dataset.text, itemId: serverId(row), version: serverId(row) === null ? null : Number(row.dataset.version) };
  let saved;
  try {
    saved = await enqueue(storage, scope, member, op, body);
  } catch {
    showUnavailable();
    return false;
  }
  if (!saved.ok) {
    if (saved.reason === 'full') sayInSyncLine(said('msgFull'));
    return false;
  }
  waiting = saved.size;
  if (row) markPending(row, true);
  justSent = false;
  lockTools();
  showState();
  scheduleRetry();
  wake();
  return true;
}

/** Shows what an entry of the queue does on a page that was loaded before it was written, without a sound or a move of the focus. */
function showEntry(entry) {
  if (entry.op === 'add') {
    const same = rowOfText(entry.text);
    if (!same) markPending(addRow(localItem(entry, ++localSeq)), true);
    else if (same.dataset.done === '1') {
      place(same, false, true);
      markPending(same, true);
    }
    return;
  }
  const row = entry.itemId === null ? rowOfText(entry.text) : rowOfId(entry.itemId) ?? rowOfText(entry.text);
  if (!row) return;
  const done = entry.op === 'check';
  if (row.dataset.done !== (done ? '1' : '0')) place(row, done, true);
  markPending(row, true);
}

/** Rebuilds both lists from what the server holds, after the queue was sent: the rows made on the device get their real ids and versions. */
async function reconcile() {
  const result = await call('GET', '/api/list');
  if (result.status !== 200 || !Array.isArray(result.data?.items)) return;
  // Putting the rows back detaches them, and the focus falls to the page. Remember which control had it, and give it back.
  const focused = document.activeElement;
  const heldRow = focused?.closest?.('[data-id]') ?? null;
  const held = heldRow ? { act: focused.dataset?.act, id: heldRow.dataset.id, text: heldRow.dataset.text } : null;
  const rows = { open: [], done: [] };
  const wanted = new Set();
  for (const item of result.data.items) {
    wanted.add(String(item.id));
    const row = rowOfId(item.id) ?? makeRow(item);
    fill(row, item);
    (item.done ? rows.done : rows.open).push(row);
  }
  openList.replaceChildren(...rows.open);
  doneList.replaceChildren(...rows.done);
  if (!editForm.hidden && !wanted.has(editForm.dataset.id)) editForm.hidden = true;
  refresh();
  if (held?.act) {
    // A row made on the device (id q<n>) got a real id: it is found by its text.
    const back = (rowOfId(held.id) ?? rowOfText(held.text))?.querySelector(`[data-act="${held.act}"]`);
    if (back && document.activeElement !== back) back.focus();
  }
}

/** Sends what waits. One run at a time. */
async function sendQueue() {
  if (!storage || sending) return;
  sending = true;
  lockTools();
  showState();
  let again;
  try {
    again = await sendOnce();
  } finally {
    // Only now may a tap go straight to the server: the rows hold the versions the replay left, and what was queued meanwhile has been shown.
    sending = false;
    lockTools();
    showState();
  }
  if (again) void sendQueue();
}

/** One run of the replay, with the page brought up to date after it. Resolves true when changes made meanwhile wait and another run is due. */
async function sendOnce() {
  let outcome;
  try {
    outcome = await flush({ storage, fetch: timedFetch, scope, member, locks: navigator.locks, onStep: left => { waiting = left; showState(); } });
  } catch {
    outcome = { state: 'waiting', sent: 0, dropped: [], left: waiting };
  }
  waiting = outcome.left;
  if (outcome.state === 'waiting') {
    setOffline(true);
    scheduleRetry();
    return false;
  }
  if (outcome.state === 'busy' || outcome.state === 'foreign') {
    // Another tab is sending this queue, or the session is another person's. Neither is a sign of a lost connection: look again later.
    lockTools();
    showState();
    scheduleRetry();
    return false;
  }
  reachable();
  if (outcome.state === 'denied') {
    waiting = 0;
    for (const row of allRows()) markPending(row, false);
    if (droppedLine) {
      droppedLine.textContent = said('msgDenied');
      droppedLine.hidden = false;
    }
    lockTools();
    showState();
    return false;
  }
  if (outcome.sent || outcome.dropped.length) await reconcile();
  const names = droppedNames(outcome.dropped);
  if (droppedLine) {
    droppedLine.textContent = names.length ? (root.dataset.msgDropped ?? '').replace('{names}', () => names.join(', ')) : '';
    droppedLine.hidden = names.length === 0;
  }
  // A change made while the replay ran waits in the queue, and the replay did not see it: show it and send it.
  let rest = [];
  try {
    rest = await pendingOf(storage, scope, member);
  } catch {
    // The queue cannot be read now; the retry timer or the next event looks again.
  }
  waiting = rest.length;
  for (const entry of rest) showEntry(entry);
  justSent = outcome.sent > 0 && rest.length === 0;
  clearTimeout(sentTimer);
  if (justSent) {
    sentTimer = setTimeout(() => {
      justSent = false;
      showState();
    }, SENT_SHOWN_MS);
  }
  lockTools();
  showState();
  return rest.length > 0;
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

/** A new row for an item, from the template the server wrote. It is in no list yet. */
function makeRow(item) {
  const row = rowTemplate.content.firstElementChild.cloneNode(true);
  fill(row, item);
  return row;
}

/** Puts a new item at the end of the open list. Returns its row. */
function addRow(item) {
  const row = makeRow(item);
  openList.append(row);
  return row;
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

/** An item added with no connection: its row is on the page at once, marked as not sent. */
function addedHere(input) {
  const same = rowOfText(input.text);
  if (!same) markPending(addRow(localItem(input, ++localSeq)), true);
  else if (same.dataset.done === '1') {
    place(same, false, true);
    markPending(same, true);
  }
  refresh();
  addForm.querySelector('[name="text"]').value = '';
  addForm.querySelector('[name="note"]').value = '';
  if (noteMore) noteMore.open = false;
  announce('msgAdded', input.text);
  addForm.querySelector('[name="text"]').focus();
}

if (root) {
  root.addEventListener('click', event => {
    const control = event.target.closest('[data-act]');
    const row = control?.closest('[data-id]');
    if (!control || !row) return;
    // Edit and delete need the server; the buttons are disabled too, this is for a tap that got through.
    if (control.dataset.act !== 'toggle' && (locked() || row.dataset.pending === '1')) return;
    if (control.dataset.act === 'toggle') void toggle(row);
    else if (control.dataset.act === 'edit') edit(row);
    else if (control.dataset.act === 'remove') void remove(row);
  });

  addForm.addEventListener('submit', async event => {
    event.preventDefault();
    const input = values(addForm, ['text', 'note']);
    const tried = direct();
    const result = tried ? await send(addForm, 'POST', '/api/list', input) : { status: 0, data: null };
    if (result.busy) return;
    if (result.status === 200 || result.status === 201) {
      reachable();
      added(result.data);
      return;
    }
    // No answer: keep the item on the device. An empty or too long text is no item, offline or not.
    if (unanswered(result.status) && storage) {
      // The text as the server would store it, used for the row, the entry and the look-up alike. A phone keyboard leaves a space after a word it suggested, and the rows hold their texts without one: looked up as typed, the checked row is not found and the add is kept without the version it may reopen.
      const text = input.text.trim();
      const note = input.note.trim();
      // The version of the checked row the person saw, and the item it belongs to: the replay reopens that item only, and only if it is still at that version, or at the one a tick of this person from the same queue has left since (the queue module sees to that).
      const seen = rowOfText(text);
      const base = seen && seen.dataset.done === '1' && serverId(seen) !== null ? Number(seen.dataset.version) : null;
      const baseItem = base === null ? null : serverId(seen);
      const at = new Date().toISOString();
      if (await keep('add', null, { text, note, base, baseItem, at })) {
        addedHere({ text, note, at });
        if (tried) setOffline(true);
        return;
      }
      if (!text || [...text].length > 80 || [...note].length > 80) {
        report(addForm, { status: 400, data: { field: [...note].length > 80 ? 'note' : 'text', error: said('msgInvalid') } });
        return;
      }
    }
    if (!storage && unanswered(result.status)) showUnavailable();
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

  // A link that is switched off must not be followed: the state line says why.
  expenseLink.addEventListener('click', event => {
    if (locked()) event.preventDefault();
  });

  clearButton.addEventListener('click', async () => {
    if (locked()) return;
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

// Sending what waits: when the browser says the connection is back, when the
// service worker wakes the page after a Background Sync, and once at the start
// (the queue of an earlier visit, shown first on the page it belongs to).
if (root && storage) {
  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => {
      retryDelay = 10_000;
      setOffline(false);
      void sendQueue();
    });
    window.addEventListener('offline', () => setOffline(true));
  }
  navigator.serviceWorker?.addEventListener('message', event => {
    if (event.data?.type === 'hushaut-flush') void sendQueue();
  });
  lockTools();
  void (async () => {
    let entries;
    try {
      entries = await pendingOf(storage, scope, member);
    } catch {
      // The queue cannot be read: nothing is known to wait, so writes are let through (they are kept or fail visibly, as without a storage).
      loaded = true;
      refresh();
      return;
    }
    loaded = true;
    waiting = entries.length;
    for (const entry of entries) showEntry(entry);
    refresh();
    showState();
    if (waiting > 0 && !offline) void sendQueue();
  })();
}

// The day words of the rows the server wrote, and again when the person comes
// back to the page (another tab, the phone unlocked, a page restored from the
// back/forward cache): the day may have changed while it was away.
if (root) {
  showAllMeta();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') showAllMeta();
  });
  if (typeof window !== 'undefined') window.addEventListener('pageshow', showAllMeta);
}
