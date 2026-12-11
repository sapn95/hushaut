// The shopping list store: what an item is, the order of the list, the retry
// and duplicate rules, versions, soft delete, clearing the cart, suggestions,
// the history, the export and the isolation of two households.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/store/db.mjs';
import { ConflictError, NotFoundError, StaleError, ValidationError } from '../src/store/errors.mjs';
import { createStores } from '../src/store/index.mjs';
import { MAX_ITEMS, MAX_NOTE, MAX_SUGGESTIONS, MAX_TEXT } from '../src/store/list.mjs';
import { NOW, ctxOf, thrown, withLedger } from './fixtures/ledger.mjs';

/** A context some minutes after `NOW`, so that the order by time is visible. */
const later = (by, minutes) => ctxOf(by, new Date(NOW.getTime() + minutes * 60_000));

const add = (stores, text, by = 1, minutes = 0, note) => stores.list.add({ text, note }, later(by, minutes)).item;

test('an item has text, note, who added it and when, and starts open at version 1', () => withLedger(({ stores }) => {
  const { item, created } = stores.list.add({ text: '  Example_Milk ', note: '2 l' }, ctxOf(2));
  assert.equal(created, true);
  assert.deepEqual(item, {
    id: item.id, text: 'Example_Milk', note: '2 l', added_by: 2, created_at: NOW.toISOString(),
    done: false, done_by: null, done_at: null, removed: false, removed_at: null, version: 1,
  });
  assert.equal(stores.list.add({ text: 'Example_Bread' }, ctxOf(1)).item.note, '', 'the note is optional');
  assert.deepEqual(stores.list.get(item.id), item);
}));

test('text and note are checked: required, clean, at most 80 characters', () => withLedger(({ stores }) => {
  const refused = (input, key, field) => {
    const err = thrown(() => stores.list.add(input, ctxOf(1)));
    assert.ok(err instanceof ValidationError, JSON.stringify(input));
    assert.deepEqual([err.field, err.key], [field, key]);
  };
  refused({}, 'error.list.text', 'text');
  refused({ text: '   ' }, 'error.list.text', 'text');
  refused({ text: 5 }, 'error.list.text', 'text');
  refused({ text: 'a'.repeat(MAX_TEXT + 1) }, 'error.list.text', 'text');
  refused({ text: 'Milk\u0007' }, 'error.list.text', 'text');
  refused({ text: '​' }, 'error.list.text', 'text');
  refused({ text: 'Milk', note: 'b'.repeat(MAX_NOTE + 1) }, 'error.list.note', 'note');
  refused({ text: 'Milk', note: 7 }, 'error.list.note', 'note');
  assert.equal(stores.list.add({ text: 'a'.repeat(MAX_TEXT), note: 'b'.repeat(MAX_NOTE) }, ctxOf(1)).created, true, 'the limits themselves are allowed');
  assert.equal(stores.list.add({ text: 'Example_Null_Note', note: null }, ctxOf(1)).item.note, '');
  assert.equal(thrown(() => stores.list.add(undefined, ctxOf(1))).key, 'error.list.text');
  assert.equal(stores.list.list().length, 2, 'a refusal writes nothing');
}));

test('a write needs a context, and a person of this household', () => withLedger(({ stores }) => {
  assert.ok(thrown(() => stores.list.add({ text: 'Example_Milk' }, {})) instanceof TypeError);
  assert.ok(thrown(() => stores.list.add({ text: 'Example_Milk' }, ctxOf(99))) instanceof TypeError, 'a member of nobody');
  assert.ok(thrown(() => stores.list.clearDone({})) instanceof TypeError);
}));

test('a thing is listed once: an open item with the same text comes back unchanged, and a checked one goes back to open', () => withLedger(({ stores, db }) => {
  const milk = add(stores, 'Example_Milk');
  const again = stores.list.add({ text: ' example_MILK ' }, later(2, 5));
  assert.equal(again.created, false);
  assert.deepEqual(again.item, milk, 'nothing was changed');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM list_item').n, 1);
  const checked = stores.list.check(milk.id, { version: 1 }, ctxOf(2));
  assert.equal(checked.done, true);
  const back = stores.list.add({ text: 'Example_Milk' }, ctxOf(1));
  assert.equal(back.created, false);
  assert.equal(back.item.done, false);
  assert.equal(back.item.done_by, null);
  assert.equal(back.item.version, 3);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM list_item').n, 1, 'still one row');
  // A removed item does not count: the same text starts a new row.
  stores.list.remove(milk.id, { version: 3 }, ctxOf(1));
  assert.equal(stores.list.add({ text: 'Example_Milk' }, ctxOf(1)).created, true);
}));

test('the list: open items in the order they were added, then the checked ones, the newest checked first; removed ones are not on it', () => withLedger(({ stores }) => {
  const a = add(stores, 'Example_A', 1, 0);
  const b = add(stores, 'Example_B', 1, 1);
  const c = add(stores, 'Example_C', 2, 2);
  const d = add(stores, 'Example_D', 2, 3);
  stores.list.check(a.id, { version: 1 }, later(1, 10));
  stores.list.check(c.id, { version: 1 }, later(1, 12));
  stores.list.remove(d.id, { version: 1 }, later(1, 13));
  assert.deepEqual(stores.list.list().map(i => [i.text, i.done]), [['Example_B', false], ['Example_C', true], ['Example_A', true]]);
  assert.equal(stores.list.openCount(), 1);
  stores.list.uncheck(c.id, { version: 2 }, later(1, 14));
  assert.deepEqual(stores.list.list().map(i => i.text), ['Example_B', 'Example_C', 'Example_A'], 'an unchecked item is back among the open ones, in its place by time of adding');
  assert.equal(b.version, 1);
}));

test('check and uncheck say who and when, and bump the version', () => withLedger(({ stores }) => {
  const item = add(stores, 'Example_Eggs');
  const done = stores.list.check(item.id, { version: 1 }, later(2, 7));
  assert.deepEqual([done.done, done.done_by, done.done_at, done.version], [true, 2, new Date(NOW.getTime() + 7 * 60_000).toISOString(), 2]);
  const open = stores.list.uncheck(item.id, { version: 2 }, ctxOf(1));
  assert.deepEqual([open.done, open.done_by, open.done_at, open.version], [false, null, null, 3]);
}));

test('update changes text and note, and a wrong or missing version is refused', () => withLedger(({ stores }) => {
  const item = add(stores, 'Example_Cheese', 1, 0, '200 g');
  const changed = stores.list.update(item.id, { text: 'Example_Cheddar', note: '', version: 1 }, ctxOf(2));
  assert.deepEqual([changed.text, changed.note, changed.version], ['Example_Cheddar', '', 2]);
  const stale = thrown(() => stores.list.update(item.id, { text: 'Example_X', note: '', version: 1 }, ctxOf(2)));
  assert.ok(stale instanceof StaleError);
  assert.equal(stale.current, 2);
  assert.equal(thrown(() => stores.list.update(item.id, { text: 'Example_X' }, ctxOf(2))).key, 'error.version.missing');
  assert.equal(thrown(() => stores.list.update(item.id, { text: '', version: 2 }, ctxOf(2))).key, 'error.list.text');
  assert.equal(stores.list.get(item.id).text, 'Example_Cheddar');
  for (const op of ['check', 'uncheck', 'remove']) assert.ok(thrown(() => stores.list[op](item.id, { version: 1 }, ctxOf(1))) instanceof StaleError, op);
  assert.ok(thrown(() => stores.list.restore(item.id, { version: 1 }, ctxOf(1))) instanceof ConflictError, 'a restore of an item that is not removed is a conflict first');
}));

test('remove is soft and restore brings the item back as it was, checked or not; each in the wrong state is a conflict', () => withLedger(({ stores, db }) => {
  const item = add(stores, 'Example_Rice');
  stores.list.check(item.id, { version: 1 }, ctxOf(1));
  const gone = stores.list.remove(item.id, { version: 2 }, later(2, 1));
  assert.deepEqual([gone.removed, gone.removed_at, gone.done, gone.version], [true, new Date(NOW.getTime() + 60_000).toISOString(), true, 3]);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM list_item').n, 1, 'the row stays');
  assert.deepEqual(stores.list.list(), []);
  for (const fn of [
    () => stores.list.update(item.id, { text: 'Example_X', version: 3 }, ctxOf(1)),
    () => stores.list.check(item.id, { version: 3 }, ctxOf(1)),
    () => stores.list.uncheck(item.id, { version: 3 }, ctxOf(1)),
    () => stores.list.remove(item.id, { version: 3 }, ctxOf(1)),
  ]) {
    const err = thrown(fn);
    assert.ok(err instanceof ConflictError);
    assert.equal(err.key, 'error.list.removed');
  }
  const back = stores.list.restore(item.id, { version: 3 }, ctxOf(1));
  assert.deepEqual([back.removed, back.removed_at, back.done, back.version], [false, null, true, 4]);
  const err = thrown(() => stores.list.restore(item.id, { version: 4 }, ctxOf(1)));
  assert.equal(err.key, 'error.list.not_removed');
  assert.ok(thrown(() => stores.list.restore(item.id, { version: 3 }, ctxOf(1))) instanceof ConflictError, 'the state is checked before the version');
}));

test('an id that is no item is NotFoundError, whatever the write', () => withLedger(({ stores }) => {
  for (const id of [999, 0, -1, 1.5, '1', null]) {
    for (const fn of [
      () => stores.list.get(id),
      () => stores.list.update(id, { text: 'Example_X', version: 1 }, ctxOf(1)),
      () => stores.list.check(id, { version: 1 }, ctxOf(1)),
      () => stores.list.uncheck(id, { version: 1 }, ctxOf(1)),
      () => stores.list.remove(id, { version: 1 }, ctxOf(1)),
      () => stores.list.restore(id, { version: 1 }, ctxOf(1)),
    ]) assert.ok(thrown(fn) instanceof NotFoundError, String(id));
  }
}));

test('clear done removes every checked item in one step, with one history row, and leaves the open ones', () => withLedger(({ stores, db }) => {
  const a = add(stores, 'Example_A');
  const b = add(stores, 'Example_B');
  const c = add(stores, 'Example_C');
  stores.list.check(a.id, { version: 1 }, ctxOf(1));
  stores.list.check(c.id, { version: 1 }, ctxOf(2));
  const before = db.get("SELECT COUNT(*) AS n FROM op WHERE entity = 'list'").n;
  assert.deepEqual(stores.list.clearDone(later(1, 5)), { removed: 2 });
  assert.deepEqual(stores.list.list().map(i => i.id), [b.id]);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM op WHERE entity = 'list'").n, before + 1);
  const row = db.get("SELECT action, entity_id, after FROM op WHERE entity = 'list' ORDER BY id DESC LIMIT 1");
  assert.equal(row.action, 'clear_done');
  assert.equal(row.entity_id, null);
  assert.deepEqual(JSON.parse(row.after), { ids: [a.id, c.id] });
  // The cleared items are removed, not gone: they can be restored with the version they now have.
  assert.equal(stores.list.get(a.id).removed, true);
  assert.equal(stores.list.restore(a.id, { version: 3 }, ctxOf(1)).removed, false);
  assert.deepEqual(stores.list.clearDone(ctxOf(1)), { removed: 1 }, 'the restored item is still checked');
  // Nothing checked is no write.
  const ops = db.get('SELECT COUNT(*) AS n FROM op').n;
  assert.deepEqual(stores.list.clearDone(ctxOf(1)), { removed: 0 });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM op').n, ops);
}));

test('suggestions: texts of earlier items, most used first, newest first among equals, removed ones included, capped', () => withLedger(({ stores }) => {
  assert.deepEqual(stores.list.suggestions(), []);
  const buy = (text, minutes) => {
    const { item } = stores.list.add({ text }, later(1, minutes));
    stores.list.check(item.id, { version: item.version }, later(1, minutes));
    stores.list.clearDone(later(1, minutes));
  };
  buy('Example_Milk', 1);
  buy('Example_Bread', 2);
  buy('example_milk', 3);
  buy('Example_Eggs', 4);
  // Open items count as earlier items too.
  add(stores, 'Example_Salt', 1, 5);
  assert.deepEqual(stores.list.suggestions(), ['example_milk', 'Example_Salt', 'Example_Eggs', 'Example_Bread'], 'milk was bought twice, the spelling of the newest wins');
  assert.deepEqual(stores.list.suggestions(2), ['example_milk', 'Example_Salt']);
  assert.deepEqual(stores.list.suggestions(0).length, 4, 'a limit that is no positive integer means the default');
  assert.deepEqual(stores.list.suggestions(-3).length, 4);
  assert.deepEqual(stores.list.suggestions(1.5).length, 4);
  for (let i = 0; i < MAX_SUGGESTIONS + 5; i += 1) add(stores, `Example_Item_${i}`, 1, 10 + i);
  assert.equal(stores.list.suggestions(500).length, MAX_SUGGESTIONS, 'never more than the cap');
}));

test('a household keeps at most MAX_ITEMS on its list, and a restore may not go over it either', () => withLedger(({ stores, db }) => {
  const first = add(stores, 'Example_First');
  stores.list.remove(first.id, { version: 1 }, ctxOf(1));
  const now = NOW.toISOString();
  for (let i = 0; i < MAX_ITEMS; i += 1) db.run('INSERT INTO list_item (household_id, text, created_at) VALUES (1, ?, ?)', `Example_Row_${i}`, now);
  const full = thrown(() => stores.list.add({ text: 'Example_One_More' }, ctxOf(1)));
  assert.deepEqual([full.field, full.key], ['text', 'error.list.full']);
  assert.equal(thrown(() => stores.list.restore(first.id, { version: 2 }, ctxOf(1))).key, 'error.list.full');
  // An item that is listed already is no new row, so a full list still takes it back to open.
  assert.equal(stores.list.add({ text: 'Example_Row_0' }, ctxOf(1)).created, false);
  stores.list.clearDone(ctxOf(1));
  const some = stores.list.list()[0];
  stores.list.remove(some.id, { version: 1 }, ctxOf(1));
  assert.equal(stores.list.add({ text: 'Example_One_More' }, ctxOf(1)).created, true);
}));

test('every write leaves one history row in the household, with the item before and after', () => withLedger(({ stores, db }) => {
  const item = add(stores, 'Example_Tea');
  stores.list.update(item.id, { text: 'Example_Green_Tea', note: '', version: 1 }, ctxOf(2));
  stores.list.check(item.id, { version: 2 }, ctxOf(2));
  stores.list.uncheck(item.id, { version: 3 }, ctxOf(2));
  stores.list.remove(item.id, { version: 4 }, ctxOf(1));
  stores.list.restore(item.id, { version: 5 }, ctxOf(1));
  const rows = db.all("SELECT member_id, action, entity_id, before, after FROM op WHERE entity = 'list' ORDER BY id");
  assert.deepEqual(rows.map(r => [r.action, r.member_id, r.entity_id]), [
    ['create', 1, item.id], ['update', 2, item.id], ['check', 2, item.id], ['uncheck', 2, item.id], ['remove', 1, item.id], ['restore', 1, item.id],
  ]);
  assert.equal(rows[0].before, null);
  assert.equal(JSON.parse(rows[1].before).text, 'Example_Tea');
  assert.equal(JSON.parse(rows[1].after).text, 'Example_Green_Tea');
  assert.equal(JSON.parse(rows[4].after).removed, true);
  // The repeated add and a refused write add none.
  const n = db.get("SELECT COUNT(*) AS n FROM op WHERE entity = 'list'").n;
  stores.list.add({ text: 'Example_Green_Tea' }, ctxOf(1));
  thrown(() => stores.list.check(item.id, { version: 1 }, ctxOf(1)));
  assert.equal(db.get("SELECT COUNT(*) AS n FROM op WHERE entity = 'list'").n, n);
}));

test('the export holds the list with every column, flags as booleans, removed items only when asked', () => withLedger(({ stores }) => {
  const milk = add(stores, 'Example_Milk', 1, 0, '2 l');
  const bread = add(stores, 'Example_Bread', 2, 1);
  stores.list.check(bread.id, { version: 1 }, later(1, 2));
  const gone = add(stores, 'Example_Gone', 1, 3);
  stores.list.remove(gone.id, { version: 1 }, later(1, 4));
  const { list } = stores.exporter.data();
  assert.deepEqual(list.map(i => i.text), ['Example_Milk', 'Example_Bread']);
  assert.deepEqual(Object.keys(list[0]), ['id', 'text', 'note', 'added_by', 'created_at', 'done', 'done_by', 'done_at', 'removed', 'removed_at', 'version']);
  assert.deepEqual([list[0].done, list[1].done, list[1].done_by, list[0].note, milk.id === list[0].id], [false, true, 1, '2 l', true]);
  const all = stores.exporter.data({ includeDeleted: true }).list;
  assert.deepEqual(all.map(i => [i.text, i.removed]), [['Example_Milk', false], ['Example_Bread', false], ['Example_Gone', true]]);
}));

test('a person who put something on the list cannot be removed from the household', () => withLedger(({ stores }) => {
  const noah = stores.members.add({ name: 'Example_Noah', short: 'EN', language: 'de' }, ctxOf(1));
  add(stores, 'Example_Milk', noah.id);
  const err = thrown(() => stores.members.remove(noah.id, ctxOf(1)));
  assert.equal(err.key, 'error.member.has_bookings');
}));

// ---------------------------------------------------------------------------
// Two households

/** Two households with the same people and the same items on purpose: anything that leaks shows as a difference. */
function twoHouseholds(body) {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-list-'));
  const db = openDatabase(dir);
  try {
    const root = createStores(db, { timeZone: 'Europe/Zurich' });
    const found = { email: 'luca@example.com', name: 'Luca', short: 'lu', language: 'de' };
    const one = root.access.createHousehold({ ...found, household: 'Example_One' }, NOW);
    const two = root.access.createHousehold({ ...found, household: 'Example_Two' }, NOW);
    return body({ db, a: { stores: root.forHousehold(one.household), by: one.member }, b: { stores: root.forHousehold(two.household), by: two.member } });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('two households never see each other\'s items, suggestions, counts or export, and cannot write to them', () => twoHouseholds(({ db, a, b }) => {
  const mine = a.stores.list.add({ text: 'Example_Milk' }, ctxOf(a.by)).item;
  const done = a.stores.list.add({ text: 'Example_Bread' }, ctxOf(a.by)).item;
  a.stores.list.check(done.id, { version: 1 }, ctxOf(a.by));
  const theirs = b.stores.list.add({ text: 'Example_Milk' }, ctxOf(b.by)).item;
  assert.equal(theirs.id !== mine.id, true);
  assert.deepEqual(a.stores.list.list().map(i => i.id), [mine.id, done.id]);
  assert.deepEqual(b.stores.list.list().map(i => i.id), [theirs.id]);
  assert.equal(a.stores.list.openCount(), 1);
  assert.equal(b.stores.list.openCount(), 1);
  assert.deepEqual(b.stores.list.suggestions(), ['Example_Milk']);
  assert.deepEqual(b.stores.exporter.data({ includeDeleted: true }).list.map(i => i.id), [theirs.id]);
  // The same text in the other household is its own item, not "already listed".
  assert.equal(b.stores.list.add({ text: 'Example_Bread' }, ctxOf(b.by)).created, true);

  const notFound = (name, fn) => assert.ok(thrown(fn) instanceof NotFoundError, name);
  const asA = ctxOf(a.by);
  notFound('get', () => a.stores.list.get(theirs.id));
  notFound('update', () => a.stores.list.update(theirs.id, { text: 'Example_X', version: 1 }, asA));
  notFound('check', () => a.stores.list.check(theirs.id, { version: 1 }, asA));
  notFound('uncheck', () => a.stores.list.uncheck(theirs.id, { version: 1 }, asA));
  notFound('remove', () => a.stores.list.remove(theirs.id, { version: 1 }, asA));
  notFound('restore', () => a.stores.list.restore(theirs.id, { version: 1 }, asA));
  // Clearing the cart of one household leaves the other one's checked items alone.
  const other = b.stores.list.list().find(i => i.text === 'Example_Bread');
  b.stores.list.check(other.id, { version: 1 }, ctxOf(b.by));
  assert.deepEqual(a.stores.list.clearDone(asA), { removed: 1 });
  assert.equal(b.stores.list.list().find(i => i.id === other.id).done, true);
  assert.equal(b.stores.list.get(theirs.id).version, 1, 'nothing of it happened in household 2');
  // A person of one household cannot write into the other, and SQL itself refuses a row that names one.
  assert.ok(thrown(() => b.stores.list.add({ text: 'Example_Y' }, ctxOf(a.by))) instanceof TypeError, 'an actor of the other household');
  assert.match(thrown(() => db.run('INSERT INTO list_item (household_id, text, added_by, created_at) VALUES (2, ?, ?, ?)', 'Example_Z', a.by, 'now')).message, /crosses households/);
  assert.match(thrown(() => db.run('UPDATE list_item SET household_id = 2 WHERE id = ?', mine.id)).message, /crosses households/);
  assert.match(thrown(() => db.run('UPDATE list_item SET done = 1, done_by = ?, done_at = ? WHERE id = ?', a.by, 'now', theirs.id)).message, /crosses households/);
  assert.match(thrown(() => db.run('INSERT INTO list_item (household_id, text, created_at) VALUES (9, ?, ?)', 'Example_Q', 'now')).message, /crosses households|FOREIGN KEY/);
}));

test('the table refuses what it cannot hold: an empty or long text, flags without their times', () => withLedger(({ db }) => {
  const insert = (text, extra = '') => db.run(`INSERT INTO list_item (household_id, text, created_at${extra ? ', ' + extra.split('=')[0] : ''}) VALUES (1, ?, 'now'${extra ? ', ' + extra.split('=')[1] : ''})`, text);
  assert.match(thrown(() => insert('')).message, /CHECK/);
  assert.match(thrown(() => insert('x'.repeat(201))).message, /CHECK/);
  assert.match(thrown(() => insert('Example_A', 'done=1')).message, /CHECK/, 'done without done_at');
  assert.match(thrown(() => insert('Example_A', 'removed=1')).message, /CHECK/, 'removed without removed_at');
  assert.match(thrown(() => insert('Example_A', 'done=2')).message, /CHECK/);
  assert.doesNotThrow(() => insert('x'.repeat(200)));
}));

test('a thing is listed once on update and restore as well: the same text on another item is a 409, in any case, checked or open', () => withLedger(({ stores, db }) => {
  const milk = add(stores, 'Example_Milk');
  const bread = add(stores, 'Example_Bread');
  const rows = () => db.get('SELECT SUM(version) AS v, COUNT(*) AS n FROM list_item');
  const before = [rows(), db.get('SELECT COUNT(*) AS n FROM op').n];
  for (const text of ['Example_Milk', 'EXAMPLE_milk']) {
    const err = thrown(() => stores.list.update(bread.id, { text, note: '', version: 1 }, ctxOf(1)));
    assert.ok(err instanceof ConflictError, text);
    assert.deepEqual([err.field, err.key], ['text', 'error.list.exists']);
  }
  assert.deepEqual([rows(), db.get('SELECT COUNT(*) AS n FROM op').n], before, 'a refusal writes nothing');
  // Its own text is no clash: only the note changes.
  assert.equal(stores.list.update(milk.id, { text: 'Example_Milk', note: '2 l', version: 1 }, ctxOf(1)).note, '2 l');
  // A checked item with that text counts as well.
  const eggs = add(stores, 'Example_Eggs');
  stores.list.check(eggs.id, { version: 1 }, ctxOf(1));
  assert.equal(thrown(() => stores.list.update(bread.id, { text: 'example_eggs', note: '', version: 1 }, ctxOf(1))).key, 'error.list.exists');
  // A removed item does not count, and bringing it back while its text is listed again is refused.
  const gone = stores.list.remove(milk.id, { version: 2 }, ctxOf(1));
  const second = add(stores, 'Example_Milk');
  const err = thrown(() => stores.list.restore(milk.id, { version: gone.version }, ctxOf(1)));
  assert.ok(err instanceof ConflictError);
  assert.deepEqual([err.field, err.key], ['text', 'error.list.exists']);
  assert.equal(stores.list.get(milk.id).removed, true, 'still removed');
  // Once the other is gone, the restore works; and a removed done item meets an open one the same way.
  stores.list.remove(second.id, { version: 1 }, ctxOf(1));
  assert.equal(stores.list.restore(milk.id, { version: gone.version }, ctxOf(1)).removed, false);
  assert.equal(stores.list.list().filter(item => item.text === 'Example_Milk').length, 1);
}));

test('a restore of a checked item next to an open item with the same text is refused', () => withLedger(({ stores }) => {
  const milk = add(stores, 'Example_Milk');
  stores.list.check(milk.id, { version: 1 }, ctxOf(1));
  const gone = stores.list.remove(milk.id, { version: 2 }, ctxOf(1));
  add(stores, 'example_milk');
  assert.equal(thrown(() => stores.list.restore(milk.id, { version: gone.version }, ctxOf(1))).key, 'error.list.exists');
}));

test('the text is compared by Unicode case folding, not by ASCII only: umlauts are one thing in either case', () => withLedger(({ stores }) => {
  const first = stores.list.add({ text: 'Äpfel' }, ctxOf(1));
  const again = stores.list.add({ text: 'äPFEL' }, ctxOf(1));
  assert.equal(first.created, true);
  assert.deepEqual([again.created, again.item.id], [false, first.item.id]);
  // NFD input is the same text as NFC.
  assert.equal(stores.list.add({ text: 'Äpfel' }, ctxOf(1)).created, false);
  const other = add(stores, 'Birnen');
  assert.equal(thrown(() => stores.list.update(other.id, { text: 'äpfel', note: '', version: 1 }, ctxOf(1))).key, 'error.list.exists');
  // Suggestions join the spellings, the newest one shown.
  stores.list.clearDone(ctxOf(1));
  assert.deepEqual(stores.list.suggestions().sort(), ['Birnen', '\u00c4pfel']);
  assert.equal(stores.list.suggestions().filter(text => text.toLowerCase() === 'äpfel').length, 1, 'one suggestion for both spellings');
}));

test('a note of blanks is no note; a note of an invisible character is still refused', () => withLedger(({ stores }) => {
  assert.equal(stores.list.add({ text: 'Example_Milk', note: '   ' }, ctxOf(1)).item.note, '');
  const item = add(stores, 'Example_Bread', 1, 0, '1 kg');
  assert.equal(stores.list.update(item.id, { text: 'Example_Bread', note: ' \t ', version: 1 }, ctxOf(1)).note, '');
  assert.equal(thrown(() => stores.list.add({ text: 'Example_Salt', note: '​' }, ctxOf(1))).key, 'error.list.note');
}));

test('checking a checked item and opening an open one change nothing: no version, no history row, who and when stay', () => withLedger(({ stores, db }) => {
  const item = add(stores, 'Example_Eggs');
  const ops = () => db.get('SELECT COUNT(*) AS n FROM op').n;
  const opened = stores.list.uncheck(item.id, { version: 1 }, ctxOf(2));
  assert.deepEqual(opened, item);
  const checked = stores.list.check(item.id, { version: 1 }, later(2, 7));
  const count = ops();
  const again = stores.list.check(item.id, { version: 2 }, later(1, 30));
  assert.deepEqual(again, checked, 'who and when are the first ones');
  assert.equal(ops(), count);
  assert.equal(stores.list.get(item.id).version, 2);
  // A stale version is still refused.
  assert.ok(thrown(() => stores.list.check(item.id, { version: 1 }, ctxOf(1))) instanceof StaleError);
  stores.list.uncheck(item.id, { version: 2 }, ctxOf(1));
  const open = ops();
  stores.list.uncheck(item.id, { version: 3 }, ctxOf(1));
  assert.equal(ops(), open);
}));
