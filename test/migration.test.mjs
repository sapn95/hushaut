import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/store/db.mjs';
import { MIGRATIONS } from '../src/store/migrations.mjs';
import { createStores } from '../src/store/index.mjs';
import { thrown } from './fixtures/ledger.mjs';

function withDir(body) {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-migration-'));
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A database as 0.1.1 left it: version 1, two members with addresses. */
function version1(dir) {
  const db = openDatabase(dir, MIGRATIONS.slice(0, 1));
  assert.equal(db.version(), 1);
  db.run('INSERT INTO member (name, short, language, active, created_at) VALUES (?, ?, ?, ?, ?)', 'Luca', 'LU', 'de', 1, '2026-12-01T08:00:00.000Z');
  db.run('INSERT INTO member (name, short, language, active, created_at) VALUES (?, ?, ?, ?, ?)', 'Mara', 'MA', 'en', 0, '2026-12-02T08:00:00.000Z');
  db.run('INSERT INTO member_email (email, member_id) VALUES (?, ?)', 'luca@example.com', 1);
  db.run('INSERT INTO member_email (email, member_id) VALUES (?, ?)', 'luca.private@example.com', 1);
  db.run('INSERT INTO member_email (email, member_id) VALUES (?, ?)', 'mara@example.com', 2);
  return db;
}

test('migration 1 is frozen: its text is the one that was released', () => {
  assert.equal(createHash('sha256').update(MIGRATIONS[0].sql).digest('hex'), '12f3cb176b44e1fd9cfd8027b2ad44e270b7e612cce2f63e6517b24e92557177');
  assert.deepEqual(MIGRATIONS.map(m => m.version), [1, 2], 'counted up from 1 without gaps');
});

test('a database filled at version 1 comes through migration 2 unharmed', () => withDir(dir => {
  version1(dir).close();
  const db = openDatabase(dir);
  try {
    assert.equal(db.version(), 2);
    assert.deepEqual(db.all('SELECT id, name, short, language, active, created_at, version FROM member ORDER BY id'), [
      { id: 1, name: 'Luca', short: 'LU', language: 'de', active: 1, created_at: '2026-12-01T08:00:00.000Z', version: 1 },
      { id: 2, name: 'Mara', short: 'MA', language: 'en', active: 0, created_at: '2026-12-02T08:00:00.000Z', version: 1 },
    ]);
    assert.deepEqual(db.all('SELECT email, member_id FROM member_email ORDER BY email'), [
      { email: 'luca.private@example.com', member_id: 1 },
      { email: 'luca@example.com', member_id: 1 },
      { email: 'mara@example.com', member_id: 2 },
    ]);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM household').n, 0, 'the row is made by household.init, not by SQL');
    for (const table of ['expense', 'share', 'settlement', 'carry', 'op']) assert.equal(db.get(`SELECT COUNT(*) AS n FROM ${table}`).n, 0, table);
    // The old members work with the new stores at once.
    const stores = createStores(db, { timeZone: 'Europe/Zurich' });
    assert.equal(stores.members.findByEmail('LUCA.private@example.com').name, 'Luca');
    assert.deepEqual(stores.members.list().map(m => [m.id, m.version, m.addresses]), [[1, 1, 2], [2, 1, 1]]);
    assert.equal(db.get('PRAGMA foreign_key_check'), undefined, 'no foreign key is broken');
  } finally {
    db.close();
  }
}));

test('running the program again on a migrated database changes nothing', () => withDir(dir => {
  version1(dir).close();
  openDatabase(dir).close();
  const again = openDatabase(dir);
  try {
    assert.equal(again.version(), 2);
    assert.equal(again.get('SELECT COUNT(*) AS n FROM member').n, 2);
  } finally {
    again.close();
  }
}));

/** A database with a household row, for the checks below. */
function ledger(dir) {
  const db = openDatabase(dir);
  db.run('INSERT INTO member (name, short, language, created_at) VALUES (?, ?, ?, ?)', 'Luca', 'LU', 'de', 'now');
  db.run('INSERT INTO member (name, short, language, created_at) VALUES (?, ?, ?, ?)', 'Mara', 'MA', 'de', 'now');
  db.run("INSERT INTO household (id, start_month, open_month, created_at) VALUES (1, '2026-11', '2026-11', 'now')");
  return db;
}
const expenseRow = (db, over = {}) => {
  const row = { amount: 4580, purpose: 'x', day: '2026-12-04', category: 'groceries', paid_by: 1, split: '{}', created_at: 'now', ...over };
  return db.run(
    'INSERT INTO expense (amount, purpose, day, category, paid_by, split, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    row.amount, row.purpose, row.day, row.category, row.paid_by, row.split, row.created_at,
  );
};
const settlementRow = (db, over = {}) => {
  const row = { from_member: 2, to_member: 1, amount: 1000, day: '2026-12-04', way: 'twint', ...over };
  return db.run(
    'INSERT INTO settlement (from_member, to_member, amount, day, way, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    row.from_member, row.to_member, row.amount, row.day, row.way, 'now',
  );
};

test('the tables are STRICT and refuse what they cannot hold', () => withDir(dir => {
  const db = ledger(dir);
  try {
    for (const table of ['household', 'expense', 'share', 'settlement', 'carry', 'op']) {
      assert.equal(db.get(`SELECT strict FROM pragma_table_list('${table}')`).strict, 1, table);
    }
    assert.throws(() => expenseRow(db, { amount: 84.2 }), /cannot store REAL|datatype/i, 'a float is not an amount');
    assert.throws(() => expenseRow(db, { amount: 0 }), /CHECK/);
    assert.throws(() => expenseRow(db, { amount: 10_000_001 }), /CHECK/);
    assert.throws(() => expenseRow(db, { amount: -10_000_001 }), /CHECK/);
    assert.throws(() => expenseRow(db, { day: '2026-11-31' }), /CHECK/, 'a day that is not a date');
    assert.throws(() => expenseRow(db, { day: 'tomorrow' }), /CHECK/);
    assert.throws(() => expenseRow(db, { day: '2026-12-4' }), /CHECK/);
    assert.throws(() => expenseRow(db, { split: 'not json' }), /CHECK/);
    assert.throws(() => expenseRow(db, { paid_by: 99 }), /FOREIGN KEY/);
    assert.throws(() => settlementRow(db, { from_member: 1, to_member: 1 }), /CHECK/);
    assert.throws(() => settlementRow(db, { amount: 0 }), /CHECK/);
    assert.throws(() => settlementRow(db, { amount: -5 }), /CHECK/);
    assert.throws(() => settlementRow(db, { day: '2026-13-01' }), /CHECK/);
    assert.throws(() => db.run("INSERT INTO household (id, start_month, open_month, created_at) VALUES (2, '2026-11', '2026-11', 'x')"), /CHECK/, 'one row only');
    assert.throws(() => db.run("UPDATE household SET open_month = '2026-10'"), /CHECK/, 'the open month is not before the start');
    assert.throws(() => db.run("UPDATE household SET start_month = 'November'"), /CHECK/);
    assert.throws(() => db.run("INSERT INTO carry (month, member_id, amount, source) VALUES ('Nov', 1, 5, 'start')"), /CHECK/);
    assert.throws(() => db.run("INSERT INTO op (at, entity, action, before) VALUES ('t', 'expense', 'create', 'nope')"), /CHECK/);
  } finally {
    db.close();
  }
}));

test('nothing in the schema forbids what later releases add', () => withDir(dir => {
  const db = ledger(dir);
  try {
    // A category, a way, an action and a source that no list in SQL knows.
    assert.doesNotThrow(() => expenseRow(db, { category: 'holiday' }));
    assert.doesNotThrow(() => settlementRow(db, { way: 'wire' }));
    assert.doesNotThrow(() => db.run("INSERT INTO op (at, entity, action) VALUES ('t', 'chore', 'tick')"));
    assert.doesNotThrow(() => db.run("INSERT INTO carry (month, member_id, amount, source) VALUES ('2026-12', 1, 5, 'close')"));
    // The system as author, and a negative amount for a refund.
    assert.doesNotThrow(() => expenseRow(db, { amount: -500 }));
    assert.equal(db.get('SELECT created_by FROM expense LIMIT 1').created_by, null);
    assert.equal(db.get('SELECT member_id FROM op LIMIT 1').member_id, null);
    // A column can be added to each table.
    for (const table of ['member', 'household', 'expense', 'share', 'settlement', 'carry', 'op']) {
      assert.doesNotThrow(() => db.exec(`ALTER TABLE ${table} ADD COLUMN later TEXT`), table);
    }
    // The history may name a person who is gone: no foreign key.
    assert.doesNotThrow(() => db.run("INSERT INTO op (at, member_id, entity, action) VALUES ('t', 4242, 'member', 'update')"));
  } finally {
    db.close();
  }
}));

test('the history is append-only: an UPDATE or a DELETE is refused by the database', () => withDir(dir => {
  const db = ledger(dir);
  try {
    db.run("INSERT INTO op (at, member_id, entity, entity_id, action) VALUES ('t', 1, 'expense', 1, 'create')");
    assert.match(thrown(() => db.run("UPDATE op SET action = 'remove'")).message, /append-only/);
    assert.match(thrown(() => db.run('DELETE FROM op')).message, /append-only/);
    assert.match(thrown(() => db.run('DELETE FROM op WHERE id = 1')).message, /append-only/);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM op').n, 1);
  } finally {
    db.close();
  }
}));

test('the day triggers: a booking before the open month cannot be inserted, edited, moved out of it or deleted, directly in SQL', () => withDir(dir => {
  const db = ledger(dir);
  try {
    // November is open. 31 October is the day before it.
    assert.match(thrown(() => expenseRow(db, { day: '2026-10-31' })).message, /before the open month/);
    assert.match(thrown(() => settlementRow(db, { day: '2026-10-31' })).message, /before the open month/);
    const first = expenseRow(db, { day: '2026-11-01' }).lastInsertRowid;
    const payment = settlementRow(db, { day: '2026-11-01' }).lastInsertRowid;
    // Moving a row out of the open month is refused, as is moving one in from outside.
    assert.match(thrown(() => db.run("UPDATE expense SET day = '2026-10-31' WHERE id = ?", first)).message, /before the open month/);
    assert.match(thrown(() => db.run("UPDATE settlement SET day = '2026-10-31' WHERE id = ?", payment)).message, /before the open month/);
    // The month closes: November is now before the open month, and its rows are frozen, a soft delete included.
    db.run("UPDATE household SET open_month = '2026-12'");
    assert.match(thrown(() => db.run("UPDATE expense SET deleted_at = 'now' WHERE id = ?", first)).message, /before the open month/);
    assert.match(thrown(() => db.run("UPDATE expense SET amount = 1 WHERE id = ?", first)).message, /before the open month/);
    assert.match(thrown(() => db.run("UPDATE settlement SET deleted_at = 'now' WHERE id = ?", payment)).message, /before the open month/);
    assert.match(thrown(() => db.run("UPDATE expense SET day = '2026-12-02' WHERE id = ?", first)).message, /before the open month/, 'moving it forward changes a row of the closed month');
    // The same for a settlement: only the OLD.day half of its trigger sees a day moved from a closed month into the open one.
    assert.match(thrown(() => db.run("UPDATE settlement SET day = '2026-12-02' WHERE id = ?", payment)).message, /before the open month/, 'a settlement cannot leave a closed month either');
    // The first day of the open month is fine, and a row there can be edited.
    const open = expenseRow(db, { day: '2026-12-01' }).lastInsertRowid;
    assert.equal(db.run("UPDATE expense SET amount = 5 WHERE id = ?", open).changes, 1);
    assert.equal(db.run("UPDATE expense SET deleted_at = 'now' WHERE id = ?", open).changes, 1);
  } finally {
    db.close();
  }
}));

test('without a household row the day triggers have nothing to compare with and let a booking through', () => withDir(dir => {
  const db = openDatabase(dir);
  try {
    db.run('INSERT INTO member (name, short, language, created_at) VALUES (?, ?, ?, ?)', 'Luca', 'LU', 'de', 'now');
    assert.doesNotThrow(() => expenseRow(db, { day: '2001-01-01' }));
  } finally {
    db.close();
  }
}));

test('a settlement client id is unique per author too, and a NULL author is never a repeat', () => withDir(dir => {
  const db = ledger(dir);
  try {
    const insert = (by, client) => db.run(
      "INSERT INTO settlement (from_member, to_member, amount, day, way, client_id, created_by, created_at) VALUES (2, 1, 5, '2026-11-02', 'cash', ?, ?, 'now')", client, by,
    );
    insert(1, 'Example_client_00000001');
    assert.match(thrown(() => insert(1, 'Example_client_00000001')).message, /UNIQUE/);
    assert.doesNotThrow(() => insert(2, 'Example_client_00000001'));
    assert.doesNotThrow(() => insert(null, 'Example_client_00000001'));
    assert.doesNotThrow(() => insert(null, 'Example_client_00000001'));
    assert.doesNotThrow(() => insert(1, null));
    assert.doesNotThrow(() => insert(1, null));
  } finally {
    db.close();
  }
}));

test('a client id is unique per author, and a NULL author is never a repeat', () => withDir(dir => {
  const db = ledger(dir);
  try {
    const insert = (by, client) => db.run(
      "INSERT INTO expense (amount, purpose, day, category, paid_by, split, client_id, created_by, created_at) VALUES (5, 'x', '2026-11-02', 'other', 1, '{}', ?, ?, 'now')", client, by,
    );
    insert(1, 'Example_client_00000001');
    assert.match(thrown(() => insert(1, 'Example_client_00000001')).message, /UNIQUE/);
    assert.doesNotThrow(() => insert(2, 'Example_client_00000001'));
    assert.doesNotThrow(() => insert(null, 'Example_client_00000001'));
    assert.doesNotThrow(() => insert(null, 'Example_client_00000001'));
    assert.doesNotThrow(() => insert(1, null));
    assert.doesNotThrow(() => insert(1, null));
  } finally {
    db.close();
  }
}));
