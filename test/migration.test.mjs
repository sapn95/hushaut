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
import { jpegOf } from './fixtures/receipt.mjs';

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
  assert.deepEqual(MIGRATIONS.map(m => m.version).slice(0, 3), [1, 2, 3], 'counted up from 1 without gaps');
  assert.equal(MIGRATIONS[2].rebuild, true, 'migration 3 rebuilds tables, so the keys go off around it');
});

test('a database filled at version 1 (0.1.1) comes through migrations 2 and 3 unharmed', () => withDir(dir => {
  version1(dir).close();
  const db = openDatabase(dir);
  try {
    assert.equal(db.version(), 16);
    assert.deepEqual(db.all('SELECT id, household_id, name, short, active, role FROM member ORDER BY id'), [
      { id: 1, household_id: 1, name: 'Luca', short: 'LU', active: 1, role: 'admin' },
      { id: 2, household_id: 1, name: 'Mara', short: 'MA', active: 0, role: 'member' },
    ]);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM member_email').n, 3);
    assert.deepEqual(db.all('SELECT id, name FROM household'), [{ id: 1, name: 'Home' }], 'members without a household row get household 1');
    const stores = createStores(db, { timeZone: 'Europe/Zurich' }).forHousehold(1);
    assert.equal(stores.members.findByEmail('LUCA.private@example.com').name, 'Luca');
    assert.deepEqual(stores.members.list().map(m => [m.id, m.version, m.addresses]), [[1, 1, 2], [2, 1, 1]]);
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
  } finally {
    db.close();
  }
}));

/** The balance of every member worked out in SQL alone, as a check that does not use the stores. */
function rawBalances(db) {
  const open = db.get('SELECT open_month FROM household').open_month;
  const from = `${open}-01`;
  return db.all(
    `SELECT m.id AS member,
            COALESCE((SELECT amount FROM carry WHERE member_id = m.id AND month = ?1), 0)
          + COALESCE((SELECT SUM(amount) FROM expense WHERE paid_by = m.id AND deleted_at IS NULL AND day >= ?2), 0)
          - COALESCE((SELECT SUM(s.amount) FROM share s JOIN expense e ON e.id = s.expense_id WHERE s.member_id = m.id AND e.deleted_at IS NULL AND e.day >= ?2), 0)
          + COALESCE((SELECT SUM(amount) FROM settlement WHERE from_member = m.id AND deleted_at IS NULL AND day >= ?2), 0)
          - COALESCE((SELECT SUM(amount) FROM settlement WHERE to_member = m.id AND deleted_at IS NULL AND day >= ?2), 0) AS balance
       FROM member m ORDER BY m.id`, open, from,
  );
}

/** A row without the columns migrations 5, 7 and 8 add (an event's category, not an expense's), so that a snapshot taken before them compares with the row after. */
const withoutRelease5 = row => Object.fromEntries(Object.entries(row).filter(([name]) => !['moved_in', 'moved_out', 'period_from', 'period_to', 'days', 'stay_in', 'stay_out', 'repeating_id', 'due_day', 'signin_picture', 'repeat_part', 'approx', 'direct', 'account_version'].includes(name) && !(name === 'category' && 'recur_until' in row)));

const TABLES = ['member', 'member_email', 'expense', 'share', 'settlement', 'carry', 'op'];

/**
 * A database as 0.2.1 left it (migrations 1 and 2): Luca, Mara (two
 * addresses) and Noah, a household row, a start balance, two expenses with
 * shares, a settlement, a deleted expense and a history. `lucaAddress` and
 * `lucaActive` build the variants for the choice of the administrator.
 */
function version2(dir, { lucaAddress = true, lucaActive = 1, household = true } = {}) {
  const db = openDatabase(dir, MIGRATIONS.slice(0, 2));
  assert.equal(db.version(), 2);
  const member = (id, name, short, language, active) => db.run('INSERT INTO member (id, name, short, language, active, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, name, short, language, active, '2026-11-01T08:00:00.000Z');
  member(1, 'Luca', 'LU', 'de', lucaActive);
  member(2, 'Mara', 'MA', 'en', 1);
  member(3, 'Noah', 'NO', 'de', 1);
  if (lucaAddress) db.run('INSERT INTO member_email (email, member_id) VALUES (?, ?)', 'luca@example.com', 1);
  db.run('INSERT INTO member_email (email, member_id) VALUES (?, ?)', 'mara@example.com', 2);
  db.run('INSERT INTO member_email (email, member_id) VALUES (?, ?)', 'mara.private@example.com', 2);
  if (household) {
    db.run("INSERT INTO household (id, start_month, open_month, created_at) VALUES (1, '2026-11', '2026-11', '2026-11-01T08:00:00.000Z')");
    db.run("INSERT INTO carry (month, member_id, amount, source) VALUES ('2026-11', 1, 700, 'start'), ('2026-11', 2, -700, 'start')");
    const split = JSON.stringify({ mode: 'equal', members: [1, 2] });
    db.run("INSERT INTO expense (id, amount, purpose, day, category, paid_by, split, client_id, created_by, created_at) VALUES (7, 4580, 'Example_Shop', '2026-11-04', 'groceries', 1, ?, 'Example_client_00000001', 1, 'now')", split);
    db.run("INSERT INTO expense (id, amount, purpose, day, category, paid_by, split, created_by, created_at, deleted_at) VALUES (9, 1000, 'Example_Gone', '2026-11-05', 'other', 2, ?, 2, 'now', 'later')", split);
    db.run('INSERT INTO share (expense_id, member_id, amount) VALUES (7, 1, 2290), (7, 2, 2290), (9, 1, 500), (9, 2, 500)');
    db.run("INSERT INTO settlement (id, from_member, to_member, amount, day, way, created_by, created_at) VALUES (4, 2, 1, 800, '2026-11-06', 'twint', 2, 'now')");
    db.run("INSERT INTO op (at, member_id, entity, entity_id, action, after) VALUES ('t1', 1, 'expense', 7, 'create', '{}'), ('t2', 2, 'settlement', 4, 'create', '{}')");
  }
  return db;
}

test('a 0.2.1 database with data migrates: every row survives with its id, in household 1 called Home', () => withDir(dir => {
  const old = version2(dir);
  const snapshot = Object.fromEntries(TABLES.map(table => [table, old.all(`SELECT * FROM ${table} ORDER BY 1, 2`)]));
  const balances = rawBalances(old);
  // Luca: 700 start + 4580 paid - 2290 share - 800 received; Mara: -700 - 2290 + 800. The deleted expense counts for nobody.
  assert.deepEqual(balances.map(row => row.balance), [2190, -2190, 0]);
  old.close();

  const db = openDatabase(dir);
  try {
    assert.equal(db.version(), 16);
    assert.equal(db.get('PRAGMA foreign_keys').foreign_keys, 1, 'the keys are on again');
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
    assert.deepEqual(db.all('SELECT id, name, start_month, open_month, created_at FROM household'), [
      { id: 1, name: 'Home', start_month: '2026-11', open_month: '2026-11', created_at: '2026-11-01T08:00:00.000Z' },
    ]);
    // Every old column keeps its value, row for row; the new ones are household 1 and the roles.
    for (const table of ['expense', 'share', 'settlement', 'carry', 'op']) {
      const now = db.all(`SELECT * FROM ${table} ORDER BY 1, 2`);
      assert.equal(now.length, snapshot[table].length, table);
      now.forEach((row, i) => {
        const { household_id: household, ...withNew } = row;
        const rest = withoutRelease5(withNew);
        if (table !== 'share') assert.equal(household, 1, `${table} ${i}`);
        assert.deepEqual(rest, snapshot[table][i], `${table} ${i}`);
      });
    }
    assert.deepEqual(db.all('SELECT id, household_id, name, short, language, active, version, created_at FROM member ORDER BY id'),
      snapshot.member.map(({ id, name, short, language, active, version, created_at: created }) => ({ id, household_id: 1, name, short, language, active, version, created_at: created })));
    assert.deepEqual(db.all('SELECT household_id, email, member_id FROM member_email ORDER BY email'), [
      { household_id: 1, email: 'luca@example.com', member_id: 1 },
      { household_id: 1, email: 'mara.private@example.com', member_id: 2 },
      { household_id: 1, email: 'mara@example.com', member_id: 2 },
    ]);
    assert.deepEqual(db.all('SELECT id, role FROM member ORDER BY id'), [{ id: 1, role: 'admin' }, { id: 2, role: 'member' }, { id: 3, role: 'member' }]);
    assert.deepEqual(rawBalances(db), balances, 'balances are as they were');
    const stores = createStores(db, { timeZone: 'Europe/Zurich' }).forHousehold(1);
    assert.deepEqual(stores.ledger.balances().map(row => row.balance), balances.map(row => row.balance));
    assert.deepEqual(stores.ledger.check(), []);
    assert.equal(stores.members.findByEmail('MARA.private@example.com').id, 2);
    assert.equal(stores.expenses.get(7).purpose, 'Example_Shop');
    assert.equal(stores.expenses.get(9).deleted_at, 'later');
    assert.equal(stores.settlements.get(4).amount, 800);
    assert.equal(stores.expenses.history(7).length, 1);
    assert.equal(stores.household.get().name, 'Home');
  } finally {
    db.close();
  }
}));

test('the administrator is the lowest active member with a sign-in', () => {
  const roles = options => withDir(dir => {
    version2(dir, options).close();
    const db = openDatabase(dir);
    try {
      return db.all('SELECT role FROM member ORDER BY id').map(row => row.role);
    } finally {
      db.close();
    }
  });
  assert.deepEqual(roles({}), ['admin', 'member', 'member']);
  assert.deepEqual(roles({ lucaAddress: false }), ['member', 'admin', 'member'], 'the lowest id has no sign-in');
  assert.deepEqual(roles({ lucaActive: 0 }), ['member', 'admin', 'member'], 'the lowest id is inactive');
});

test('a 0.2.1 database in which nobody has a sign-in has no administrator, still opens, and a founder starts a household of their own', () => withDir(dir => {
  const old = version2(dir);
  old.run('DELETE FROM member_email');
  old.close();
  const db = openDatabase(dir);
  try {
    assert.deepEqual(db.all("SELECT id FROM member WHERE role = 'admin'"), [], 'nobody to choose');
    const stores = createStores(db, { timeZone: 'Europe/Zurich' });
    assert.deepEqual(stores.householdIds(), [1]);
    assert.deepEqual(stores.forHousehold(1).ledger.check(), []);
    assert.deepEqual(stores.access.memberships('luca@example.com'), []);
    const made = stores.access.createHousehold({ email: 'luca@example.com', household: 'Example_Flat', name: 'Luca', short: 'LU', language: 'en' }, new Date('2026-12-05T14:05:09Z'));
    assert.deepEqual(stores.access.memberships('luca@example.com').map(row => [row.household, row.role]), [[made.household, 'admin']]);
    assert.equal(stores.access.membership('luca@example.com', made.household).member.id, made.member);
  } finally {
    db.close();
  }
}));

test('a household row without members is dropped, members without a household row get household 1', () => {
  withDir(dir => {
    const old = openDatabase(dir, MIGRATIONS.slice(0, 2));
    old.run("INSERT INTO household (id, start_month, open_month, created_at) VALUES (1, '2026-11', '2026-11', 'now')");
    old.close();
    const db = openDatabase(dir);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM household').n, 0, 'the first founder starts a household');
    db.close();
  });
  withDir(dir => {
    version2(dir, { household: false }).close();
    const db = openDatabase(dir);
    try {
      assert.deepEqual(db.all('SELECT id, name FROM household'), [{ id: 1, name: 'Home' }]);
      assert.equal(db.get('SELECT start_month AS m FROM household').m, db.get('SELECT open_month AS m FROM household').m);
      assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
    } finally {
      db.close();
    }
  });
});

test('a broken migration 3 leaves the database at version 2, as it was', () => withDir(dir => {
  version2(dir).close();
  const broken = [...MIGRATIONS.slice(0, 2), { ...MIGRATIONS[2], sql: `${MIGRATIONS[2].sql}\nTHIS IS NOT SQL;` }];
  assert.throws(() => openDatabase(dir, broken), /syntax/i);
  const db = openDatabase(dir, MIGRATIONS.slice(0, 2));
  try {
    assert.equal(db.version(), 2);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM member').n, 3);
    assert.deepEqual(db.all("SELECT name FROM sqlite_master WHERE name LIKE '%_new'"), [], 'no half-built table stays');
    assert.equal(db.get('PRAGMA foreign_keys').foreign_keys, 1);
  } finally {
    db.close();
  }
}));

test('running the program again on a migrated database changes nothing', () => withDir(dir => {
  version2(dir).close();
  openDatabase(dir).close();
  const again = openDatabase(dir);
  try {
    assert.equal(again.version(), 16);
    assert.equal(again.get('SELECT COUNT(*) AS n FROM member').n, 3);
    assert.equal(again.get('SELECT COUNT(*) AS n FROM expense').n, 2);
  } finally {
    again.close();
  }
}));

/** Two households on a migrated database: Luca and Mara in 1, Noah and Lea in 2. */
function twoHouseholds(dir) {
  const db = openDatabase(dir);
  db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (1, 'Home', '2026-11', '2026-11', 'now'), (2, 'Other', '2026-11', '2026-11', 'now')");
  const member = (id, household, name, short) => db.run("INSERT INTO member (id, household_id, name, short, language, created_at) VALUES (?, ?, ?, ?, 'de', 'now')", id, household, name, short);
  member(1, 1, 'Luca', 'LU');
  member(2, 1, 'Mara', 'MA');
  member(3, 2, 'Noah', 'NO');
  member(4, 2, 'Lea', 'LE');
  return db;
}

test('the household triggers refuse a row that points across households, directly in SQL', () => withDir(dir => {
  const db = twoHouseholds(dir);
  try {
    const split = '{}';
    const expense = (household, paidBy) => db.run(
      "INSERT INTO expense (household_id, amount, purpose, day, category, paid_by, split, created_at) VALUES (?, 5, 'x', '2026-11-03', 'other', ?, ?, 'now')", household, paidBy, split,
    );
    assert.match(thrown(() => expenseRowIn(db, 1, 3)).message, /payer is in another household/, 'a payer of the other household');
    assert.match(thrown(() => expense(2, 1)).message, /payer is in another household/);
    assert.match(thrown(() => expense(1, 99)).message, /payer is in another household/, 'a payer who is nobody');
    const mine = Number(expense(1, 1).lastInsertRowid);
    assert.match(thrown(() => db.run('INSERT INTO share (expense_id, member_id, amount) VALUES (?, 3, 5)', mine)).message, /share is for a member of another household/);
    assert.doesNotThrow(() => db.run('INSERT INTO share (expense_id, member_id, amount) VALUES (?, 2, 5)', mine));
    assert.match(thrown(() => db.run("UPDATE expense SET household_id = 2 WHERE id = ?", mine)).message, /payer is in another household/, 'a row does not move');
    assert.match(thrown(() => db.run('UPDATE expense SET paid_by = 3 WHERE id = ?', mine)).message, /payer is in another household/);

    const settle = (household, from, to) => db.run(
      "INSERT INTO settlement (household_id, from_member, to_member, amount, day, way, created_at) VALUES (?, ?, ?, 5, '2026-11-03', 'cash', 'now')", household, from, to,
    );
    assert.match(thrown(() => settle(1, 1, 3)).message, /settlement crosses households/, 'the receiving side');
    assert.match(thrown(() => settle(1, 3, 1)).message, /settlement crosses households/, 'the paying side');
    assert.match(thrown(() => settle(2, 1, 2)).message, /settlement crosses households/);
    const payment = Number(settle(1, 1, 2).lastInsertRowid);
    assert.match(thrown(() => db.run('UPDATE settlement SET to_member = 3 WHERE id = ?', payment)).message, /settlement crosses households/);
    assert.match(thrown(() => db.run('UPDATE settlement SET household_id = 2 WHERE id = ?', payment)).message, /settlement crosses households/);

    assert.match(thrown(() => db.run("INSERT INTO carry (household_id, month, member_id, amount, source) VALUES (1, '2026-11', 3, 5, 'start')")).message, /carry is for a member of another household/);
    assert.doesNotThrow(() => db.run("INSERT INTO carry (household_id, month, member_id, amount, source) VALUES (1, '2026-11', 1, 5, 'start')"));

    assert.match(thrown(() => db.run("INSERT INTO member_email (household_id, email, member_id) VALUES (1, 'x@example.com', 3)")).message, /sign-in is for a member of another household/);
    assert.doesNotThrow(() => db.run("INSERT INTO member_email (household_id, email, member_id) VALUES (1, 'x@example.com', 1)"));
    assert.match(thrown(() => db.run('UPDATE member_email SET member_id = 3 WHERE email = ?', 'x@example.com')).message, /sign-in is for a member of another household/);
    assert.match(thrown(() => db.run('UPDATE member_email SET household_id = 2 WHERE email = ?', 'x@example.com')).message, /sign-in is for a member of another household/);

    assert.match(thrown(() => db.run("INSERT INTO member (household_id, name, short, language, created_at) VALUES (9, 'Z', 'ZZ', 'de', 'now')")).message, /member needs a household/);
    assert.match(thrown(() => db.run('UPDATE member SET household_id = 2 WHERE id = 1')).message, /a member stays in its household/);
    // The same short code in two households is fine; twice in one is not.
    assert.doesNotThrow(() => db.run("INSERT INTO member (household_id, name, short, language, created_at) VALUES (2, 'Luca', 'LU', 'de', 'now')"));
    assert.match(thrown(() => db.run("INSERT INTO member (household_id, name, short, language, created_at) VALUES (1, 'Z', 'LU', 'de', 'now')")).message, /UNIQUE/);
    // The same address in two households is fine; twice in one is not.
    assert.doesNotThrow(() => db.run("INSERT INTO member_email (household_id, email, member_id) VALUES (2, 'x@example.com', 3)"));
    assert.match(thrown(() => db.run("INSERT INTO member_email (household_id, email, member_id) VALUES (2, 'x@example.com', 4)")).message, /UNIQUE/);
  } finally {
    db.close();
  }
}));

test('the household triggers also hold on an UPDATE, and for the author and the history, directly in SQL', () => withDir(dir => {
  const db = twoHouseholds(dir);
  try {
    const expense = db.run("INSERT INTO expense (household_id, amount, purpose, day, category, paid_by, split, created_at) VALUES (1, 5, 'x', '2026-11-03', 'other', 1, '{}', 'now')").lastInsertRowid;
    db.run('INSERT INTO share (expense_id, member_id, amount) VALUES (?, 1, 5)', expense);
    assert.match(thrown(() => db.run('UPDATE share SET member_id = 3 WHERE expense_id = ?', expense)).message, /share is for a member of another household/, 'a share moved to another household');
    assert.doesNotThrow(() => db.run('UPDATE share SET member_id = 2 WHERE expense_id = ?', expense), 'inside the household it may move');
    assert.doesNotThrow(() => db.run('UPDATE share SET amount = 6 WHERE expense_id = ?', expense));

    db.run("INSERT INTO carry (household_id, month, member_id, amount, source) VALUES (1, '2026-11', 1, 5, 'start')");
    assert.match(thrown(() => db.run("UPDATE carry SET household_id = 2 WHERE member_id = 1")).message, /carry is for a member of another household/, 'a carry moved to another household');
    assert.match(thrown(() => db.run("UPDATE carry SET member_id = 3 WHERE member_id = 1")).message, /carry is for a member of another household/, 'a carry given to another household\'s member');
    assert.doesNotThrow(() => db.run('UPDATE carry SET amount = 9 WHERE member_id = 1'), 'an amount may change');

    const insertExpense = by => db.run("INSERT INTO expense (household_id, amount, purpose, day, category, paid_by, split, created_by, created_at) VALUES (1, 5, 'x', '2026-11-03', 'other', 1, '{}', ?, 'now')", by);
    assert.match(thrown(() => insertExpense(3)).message, /author is in another household/, 'an expense written by another household\'s member');
    assert.doesNotThrow(() => insertExpense(2));
    assert.doesNotThrow(() => insertExpense(null), 'the system has no author');
    assert.match(thrown(() => db.run('UPDATE expense SET created_by = 3 WHERE id = ?', expense)).message, /author is in another household/);

    const insertSettlement = by => db.run("INSERT INTO settlement (household_id, from_member, to_member, amount, day, way, created_by, created_at) VALUES (1, 1, 2, 5, '2026-11-03', 'cash', ?, 'now')", by);
    assert.match(thrown(() => insertSettlement(3)).message, /author is in another household/, 'a settlement written by another household\'s member');
    const payment = insertSettlement(1).lastInsertRowid;
    assert.doesNotThrow(() => insertSettlement(null));
    assert.match(thrown(() => db.run('UPDATE settlement SET created_by = 3 WHERE id = ?', payment)).message, /author is in another household/);

    const history = (household, by) => db.run("INSERT INTO op (household_id, at, member_id, entity, entity_id, action) VALUES (?, 't', ?, 'expense', 1, 'create')", household, by);
    assert.match(thrown(() => history(9, null)).message, /history needs a household/, 'a household that does not exist');
    assert.match(thrown(() => history(1, 3)).message, /history actor is in another household/, 'an actor of another household');
    assert.doesNotThrow(() => history(1, 1));
    assert.doesNotThrow(() => history(1, null), 'the system');
    assert.doesNotThrow(() => history(1, 4242), 'a person who is gone stays valid: no foreign key, on purpose');
  } finally {
    db.close();
  }
}));

/** An expense row in household `household` paid by `paidBy`, for the trigger test. */
function expenseRowIn(db, household, paidBy) {
  return db.run(
    "INSERT INTO expense (household_id, amount, purpose, day, category, paid_by, split, created_at) VALUES (?, 5, 'x', '2026-11-03', 'other', ?, '{}', 'now')", household, paidBy,
  );
}

test('the day lock is per household: closing the month of household 1 does not lock household 2', () => withDir(dir => {
  const db = twoHouseholds(dir);
  try {
    const first = expenseRowIn(db, 1, 1).lastInsertRowid;
    const second = expenseRowIn(db, 2, 3).lastInsertRowid;
    db.run("UPDATE household SET open_month = '2026-12' WHERE id = 1");
    assert.match(thrown(() => db.run("UPDATE expense SET amount = 1 WHERE id = ?", first)).message, /before the open month/);
    assert.match(thrown(() => expenseRowIn(db, 1, 1)).message, /before the open month/, 'a new row dated November in household 1');
    assert.equal(db.run('UPDATE expense SET amount = 1 WHERE id = ?', second).changes, 1);
    assert.doesNotThrow(() => expenseRowIn(db, 2, 3));
  } finally {
    db.close();
  }
}));

/** A database with a household row, for the checks below. */
function ledger(dir) {
  const db = openDatabase(dir);
  db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (1, 'Home', '2026-11', '2026-11', 'now')");
  db.run("INSERT INTO member (household_id, name, short, language, created_at) VALUES (1, 'Luca', 'LU', 'de', 'now')");
  db.run("INSERT INTO member (household_id, name, short, language, created_at) VALUES (1, 'Mara', 'MA', 'de', 'now')");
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
    assert.throws(() => expenseRow(db, { paid_by: 99 }), /payer is in another household/);
    assert.throws(() => settlementRow(db, { from_member: 1, to_member: 1 }), /CHECK/);
    assert.throws(() => settlementRow(db, { amount: 0 }), /CHECK/);
    assert.throws(() => settlementRow(db, { amount: -5 }), /CHECK/);
    assert.throws(() => settlementRow(db, { day: '2026-13-01' }), /CHECK/);
    assert.throws(() => db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (2, '', '2026-11', '2026-11', 'x')"), /CHECK/, 'a household has a name');
    assert.throws(() => db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (2, ?, '2026-11', '2026-11', 'x')", 'x'.repeat(41)), /CHECK/, 'of at most 40 characters');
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

test('migration 10: the shares of a closed expense and the carry of a closed month are locked, and the month close can do its own writes, directly in SQL', () => withDir(dir => {
  const db = ledger(dir);
  try {
    const first = expenseRow(db, { day: '2026-11-05' }).lastInsertRowid;
    db.run('INSERT INTO share (expense_id, member_id, amount) VALUES (?, 1, 2290), (?, 2, 2290)', first, first);
    db.run("INSERT INTO carry (household_id, month, member_id, amount, source) VALUES (1, '2026-11', 1, 5, 'start')");
    // The open month: shares and carry rows are still free to change.
    assert.equal(db.run('UPDATE share SET amount = 2291 WHERE expense_id = ? AND member_id = 1', first).changes, 1);
    // The month closes: the carry of the next month is written while it is still ahead of the open one, then the month moves.
    db.run("INSERT INTO carry (household_id, month, member_id, amount, source) VALUES (1, '2026-12', 1, 7, 'close')");
    db.run("UPDATE household SET open_month = '2026-12'");
    assert.match(thrown(() => db.run('DELETE FROM share WHERE expense_id = ?', first)).message, /before the open month/, 'a share is removed');
    assert.match(thrown(() => db.run('UPDATE share SET amount = 1 WHERE expense_id = ?', first)).message, /before the open month/, 'a share is changed');
    assert.match(thrown(() => db.run('INSERT INTO share (expense_id, member_id, amount) VALUES (?, 1, 1)', first)).message, /before the open month/, 'a share is added');
    assert.match(thrown(() => db.run("UPDATE carry SET amount = 6 WHERE month = '2026-11'")).message, /before the open month/, 'a carry is changed');
    assert.match(thrown(() => db.run("DELETE FROM carry WHERE month = '2026-11'")).message, /before the open month/, 'a carry is removed');
    assert.match(thrown(() => db.run("INSERT INTO carry (household_id, month, member_id, amount, source) VALUES (1, '2026-10', 2, 0, 'close')")).message, /before the open month/, 'a carry is added');
    assert.match(thrown(() => db.run("UPDATE carry SET month = '2026-12' WHERE month = '2026-11'")).message, /before the open month/, 'a carry moves out of a closed month');
    // The carry of the open month can be taken away again, which is what a reopen does, and the shares of an open expense are free.
    const open = expenseRow(db, { day: '2026-12-02' }).lastInsertRowid;
    db.run('INSERT INTO share (expense_id, member_id, amount) VALUES (?, 1, 3)', open);
    assert.equal(db.run('DELETE FROM share WHERE expense_id = ?', open).changes, 1);
    assert.equal(db.run("DELETE FROM carry WHERE month = '2026-12' AND source = 'close'").changes, 1);
    db.run("UPDATE household SET open_month = '2026-11'");
    assert.equal(db.run('DELETE FROM share WHERE expense_id = ?', first).changes, 2, 'reopened, the shares of November are free again');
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

test('a 0.3.0 database (version 3) upgrades to the calendar and keeps every row', () => withDir(dir => {
  const old = openDatabase(dir, MIGRATIONS.slice(0, 3));
  assert.equal(old.version(), 3);
  old.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (1, 'Example_Home', '2026-11', '2026-11', '2026-11-01T08:00:00.000Z'), (2, 'Example_Other', '2026-11', '2026-11', '2026-11-02T08:00:00.000Z')");
  old.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (1, 1, 'Luca', 'LU', 'de', 'admin', 'now'), (2, 1, 'Mara', 'MA', 'en', 'member', 'now'), (3, 2, 'Noah', 'NO', 'de', 'admin', 'now')");
  old.run("INSERT INTO member_email (household_id, email, member_id) VALUES (1, 'luca@example.com', 1), (2, 'noah@example.com', 3)");
  old.run("INSERT INTO expense (id, household_id, amount, purpose, day, category, paid_by, split, created_by, created_at) VALUES (5, 1, 4580, 'Example_Shop', '2026-11-04', 'groceries', 1, '{\"mode\":\"equal\",\"members\":[1,2]}', 1, 'now')");
  old.run('INSERT INTO share (expense_id, member_id, amount) VALUES (5, 1, 2290), (5, 2, 2290)');
  old.run("INSERT INTO settlement (id, household_id, from_member, to_member, amount, day, way, created_by, created_at) VALUES (4, 1, 2, 1, 800, '2026-11-06', 'twint', 2, 'now')");
  old.run("INSERT INTO op (household_id, at, member_id, entity, entity_id, action, after) VALUES (1, 't1', 1, 'expense', 5, 'create', '{}')");
  const tables = ['household', 'member', 'member_email', 'expense', 'share', 'settlement', 'carry', 'op'];
  const snapshot = Object.fromEntries(tables.map(table => [table, old.all(`SELECT * FROM ${table} ORDER BY 1, 2`)]));
  old.close();

  const db = openDatabase(dir);
  try {
    assert.equal(db.version(), 16);
    assert.equal(MIGRATIONS[3].rebuild, undefined, 'the calendar tables are new, so no table is rebuilt');
    for (const table of tables) assert.deepEqual(db.all(`SELECT * FROM ${table} ORDER BY 1, 2`).map(withoutRelease5), snapshot[table], `${table} is unchanged`);
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
    for (const table of ['event', 'event_member', 'cal_feed']) assert.equal(db.get(`SELECT COUNT(*) AS n FROM ${table}`).n, 0, table);
    // The old data and the new tables work together: an event, its people, a link, and the balance of the old rows.
    const stores = createStores(db, { timeZone: 'Europe/Zurich' });
    const home = stores.forHousehold(1);
    const { event } = home.events.create({ client_id: 'Example_client_00000001', title: 'Example_Bins out', start_day: '2026-12-10', end_day: '2026-12-10', recurrence: 'weekly', members: [2] }, { by: 1, now: new Date('2026-12-05T14:00:00Z') });
    assert.deepEqual([event.id, event.members], [1, [2]]);
    assert.equal(home.feeds.issue({ by: 2, now: new Date('2026-12-05T14:00:00Z') }).created, true);
    assert.equal(stores.forHousehold(2).events.listEvents().length, 0, 'household 2 sees nothing of it');
    assert.deepEqual(home.ledger.balances().map(row => row.balance), [1490, -1490], 'the old bookings still count');
  } finally {
    db.close();
  }
}));

test('migration 4 is not edited after release: its tables, triggers and indexes are the ones listed', () => withDir(dir => {
  const db = openDatabase(dir);
  try {
    const names = type => db.all("SELECT name FROM sqlite_master WHERE type = ? AND name GLOB '*event*' OR type = ? AND name GLOB '*cal_feed*' ORDER BY name", type, type).map(r => r.name);
    assert.deepEqual(names('table'), ['cal_feed', 'event', 'event_member', 'event_skip'], 'event_skip is the one table migration 8 adds to these');
    assert.deepEqual(names('trigger'), [
      'cal_feed_household_insert', 'cal_feed_household_update', 'event_author_insert', 'event_author_update', 'event_member_household_insert', 'event_member_household_update', 'event_skip_household_insert', 'event_skip_household_update',
    ]);
    assert.deepEqual(names('index').filter(n => !n.startsWith('sqlite_')), ['event_client', 'event_member_member', 'event_range']);
  } finally {
    db.close();
  }
}));

test('a 0.4.0 database (version 4) upgrades to periods and repeating entries, keeps every row and its balance, and then uses the new columns', () => withDir(dir => {
  const old = openDatabase(dir, MIGRATIONS.slice(0, 4));
  assert.equal(old.version(), 4);
  old.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (1, 'Example_Home', '2026-11', '2026-11', '2026-11-01T08:00:00.000Z'), (2, 'Example_Other', '2026-11', '2026-11', '2026-11-02T08:00:00.000Z')");
  old.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (1, 1, 'Luca', 'LU', 'de', 'admin', 'now'), (2, 1, 'Mara', 'MA', 'en', 'member', 'now'), (3, 2, 'Noah', 'NO', 'de', 'admin', 'now')");
  old.run("INSERT INTO expense (id, household_id, amount, purpose, day, category, paid_by, split, created_by, created_at) VALUES (5, 1, 4580, 'Example_Shop', '2026-11-04', 'groceries', 1, '{\"mode\":\"equal\",\"members\":[1,2]}', 1, 'now')");
  old.run('INSERT INTO share (expense_id, member_id, amount) VALUES (5, 1, 2290), (5, 2, 2290)');
  old.run("INSERT INTO settlement (id, household_id, from_member, to_member, amount, day, way, created_by, created_at) VALUES (4, 1, 2, 1, 800, '2026-11-06', 'twint', 2, 'now')");
  old.run("INSERT INTO event (id, household_id, title, start_day, end_day, created_by, created_at) VALUES (1, 1, 'Example_Bins', '2026-11-10', '2026-11-10', 1, 'now')");
  old.run("INSERT INTO op (household_id, at, member_id, entity, entity_id, action, after) VALUES (1, 't1', 1, 'expense', 5, 'create', '{}')");
  const tables = ['household', 'member', 'expense', 'share', 'settlement', 'carry', 'op', 'event'];
  const snapshot = Object.fromEntries(tables.map(table => [table, old.all(`SELECT * FROM ${table} ORDER BY 1, 2`)]));
  const before = createStores(old, { timeZone: 'Europe/Zurich' }).forHousehold(1).ledger.balances();
  assert.deepEqual(before.map(row => row.balance), [1490, -1490]);
  old.close();

  const db = openDatabase(dir);
  try {
    assert.equal(db.version(), 16);
    assert.equal(MIGRATIONS[4].rebuild, undefined, 'only columns and tables are added, so no table is rebuilt');
    for (const table of tables) assert.deepEqual(db.all(`SELECT * FROM ${table} ORDER BY 1, 2`).map(withoutRelease5), snapshot[table], `${table} is unchanged`);
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
    assert.deepEqual(db.get('SELECT COUNT(*) AS n, COUNT(moved_in) AS a, COUNT(moved_out) AS b FROM member'), { n: 3, a: 0, b: 0 }, 'nobody has a stay: there from the start, still there');
    assert.deepEqual(db.get('SELECT COUNT(period_from) AS a, COUNT(repeating_id) AS b, COUNT(due_day) AS c FROM expense'), { a: 0, b: 0, c: 0 });
    assert.deepEqual(db.get('SELECT COUNT(days) AS n FROM share'), { n: 0 });
    assert.equal(db.get('SELECT COUNT(*) AS n FROM repeating').n, 0);
    const stores = createStores(db, { timeZone: 'Europe/Zurich' });
    const home = stores.forHousehold(1);
    assert.deepEqual(home.ledger.balances(), before, 'the balance is the one from before');
    assert.deepEqual(home.expenses.get(5).shares, [{ member: 1, amount: 2290 }, { member: 2, amount: 2290 }]);
    assert.equal(home.expenses.get(5).period, null);
    assert.deepEqual(home.ledger.check(), []);
    // The old rows and the new features work together.
    const now = new Date('2026-12-05T14:00:00Z');
    home.members.update(2, { name: 'Mara', short: 'MA', language: 'en', version: 1, moved_in: '2026-11-15' }, { by: 1, now });
    const { entry } = home.repeating.create({ client_id: 'Example_client_00000001', kind: 'expense', purpose: 'Example_Rent', amount: 200000, category: 'fixed', paid_by: 1, split: { mode: 'equal', members: [1, 2] }, first_day: '2026-11-01' }, { by: 1, now });
    assert.equal(entry.id, 1);
    assert.deepEqual(home.repeating.bookDue({ by: null, now }).booked.map(b => b.due_day), ['2026-11-01', '2026-12-01']);
    assert.deepEqual(home.ledger.balances().map(row => row.balance), [1490 + 200000, -1490 - 200000]);
    assert.equal(stores.forHousehold(2).repeating.list().length, 0, 'the other household has none');
    assert.deepEqual(home.ledger.check(), []);
  } finally {
    db.close();
  }
}));

test('migration 5 holds the columns, tables, triggers and indexes that are listed, and the versions count up without a gap', () => withDir(dir => {
  assert.deepEqual(MIGRATIONS.map(m => m.version), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  const db = openDatabase(dir);
  try {
    const names = type => db.all("SELECT name FROM sqlite_master WHERE type = ? AND (name GLOB '*repeat*' OR name GLOB '*stay*' OR name GLOB '*period*') ORDER BY name", type).map(r => r.name);
    assert.deepEqual(names('table'), ['repeating']);
    assert.deepEqual(names('trigger'), [
      'expense_period_insert', 'expense_period_update', 'expense_repeat_part_insert', 'expense_repeat_part_update', 'expense_repeating_insert', 'expense_repeating_update', 'member_stay_insert', 'member_stay_update',
      'repeating_household_insert', 'repeating_household_update', 'repeating_period_of_insert', 'repeating_period_of_update', 'settlement_repeating_insert', 'settlement_repeating_update',
    ]);
    assert.deepEqual(names('index').filter(n => !n.startsWith('sqlite_')), ['expense_repeat_due', 'repeating_client', 'repeating_household', 'settlement_repeat_due']);
    assert.deepEqual(db.all('PRAGMA table_info(repeating)').map(c => c.name), [
      'id', 'household_id', 'kind', 'purpose', 'amount', 'category', 'paid_by', 'split', 'from_member', 'to_member', 'way', 'first_day', 'last_day',
      'day_of_month', 'interval_months', 'paused', 'skip_before', 'ended_at', 'version', 'client_id', 'created_by', 'created_at',
      // Added by migration 6.
      'period_of', 'weekend',
      // Added by migration 14.
      'approx', 'direct',
    ]);
  } finally {
    db.close();
  }
}));

/** A database with two households and a person in each, for the tests of the new table. */
function twoHomes(db) {
  db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (1, 'Example_One', '2026-12', '2026-12', 'now'), (2, 'Example_Two', '2026-12', '2026-12', 'now')");
  db.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (1, 1, 'Luca', 'LU', 'de', 'admin', 'now'), (2, 2, 'Mara', 'MA', 'de', 'admin', 'now'), (3, 1, 'Noah', 'NO', 'de', 'member', 'now')");
}

const ENTRY = "INSERT INTO repeating (household_id, kind, purpose, amount, category, paid_by, split, first_day, day_of_month, created_by, created_at) VALUES (?, 'expense', 'Example_Rent', 100, 'fixed', ?, '{}', '2026-12-01', 1, ?, 'now')";

test('the new table is a household table: its checks and its cross-household triggers hold in SQL', () => withDir(dir => {
  const db = openDatabase(dir);
  try {
    twoHomes(db);
    assert.equal(thrown(() => db.run(ENTRY, 1, 1, 1)), undefined);
    assert.match(thrown(() => db.run(ENTRY, 1, 2, 1)).message, /crosses households/, 'the payer is in another household');
    assert.match(thrown(() => db.run(ENTRY, 1, 1, 2)).message, /crosses households/, 'the author is in another household');
    assert.match(thrown(() => db.run(ENTRY, 9, 1, 1)).message, /crosses households/, 'there is no such household');
    assert.match(thrown(() => db.run("INSERT INTO repeating (household_id, kind, amount, from_member, to_member, way, first_day, day_of_month, created_at) VALUES (1, 'settlement', 5, 1, 2, 'bank', '2026-12-01', 1, 'now')")).message, /crosses households/, 'the other side is in another household');
    assert.match(thrown(() => db.run('UPDATE repeating SET household_id = 2 WHERE id = 1')).message, /crosses households/);
    assert.match(thrown(() => db.run("UPDATE repeating SET kind = 'settlement' WHERE id = 1")).message, /crosses households|CHECK/);
    assert.match(thrown(() => db.run('UPDATE repeating SET paid_by = 2 WHERE id = 1')).message, /crosses households/);
    const check = (sql, pattern) => assert.match(thrown(() => db.run(sql)).message, pattern, sql);
    check("UPDATE repeating SET amount = 0 WHERE id = 1", /CHECK/);
    check("UPDATE repeating SET day_of_month = 32 WHERE id = 1", /CHECK/);
    check("UPDATE repeating SET interval_months = 5 WHERE id = 1", /CHECK/);
    check("UPDATE repeating SET first_day = '2026-02-30' WHERE id = 1", /CHECK/);
    check("UPDATE repeating SET last_day = '2026-11-30' WHERE id = 1", /CHECK/);
    check("UPDATE repeating SET paused = 2 WHERE id = 1", /CHECK/);
    check("UPDATE repeating SET split = NULL WHERE id = 1", /CHECK/);
    check("UPDATE repeating SET way = 'bank' WHERE id = 1", /CHECK/);
    check("UPDATE repeating SET split = 'nope' WHERE id = 1", /CHECK/);
    assert.match(thrown(() => db.run("INSERT INTO expense (household_id, amount, purpose, day, category, paid_by, split, repeating_id, due_day, created_at) VALUES (2, 5, 'x', '2026-12-01', 'fixed', 2, '{}', 1, '2026-12-01', 'now')")).message, /do not fit/, 'a booking of household 2 cannot name an entry of household 1');
  } finally {
    db.close();
  }
}));

test('a 0.5.0 database (version 5) upgrades to rent paid ahead, the weekend rule and pictures, with its rows and its balance unchanged', () => withDir(dir => {
  const old = openDatabase(dir, MIGRATIONS.slice(0, 5));
  assert.equal(old.version(), 5);
  old.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (1, 'Example_Home', '2026-11', '2026-11', '2026-11-01T08:00:00.000Z'), (2, 'Example_Other', '2026-11', '2026-11', '2026-11-02T08:00:00.000Z')");
  old.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (1, 1, 'Luca', 'LU', 'de', 'admin', 'now'), (2, 1, 'Mara', 'MA', 'en', 'member', 'now'), (3, 2, 'Noah', 'NO', 'de', 'admin', 'now')");
  old.run("INSERT INTO repeating (id, household_id, kind, purpose, amount, category, paid_by, split, first_day, day_of_month, created_by, created_at) VALUES (1, 1, 'expense', 'Example_Rent', 200000, 'fixed', 1, '{\"mode\":\"equal\",\"members\":[1,2]}', '2026-11-25', 25, 1, 'now')");
  old.run("INSERT INTO expense (id, household_id, amount, purpose, day, category, paid_by, split, repeating_id, due_day, created_by, created_at) VALUES (5, 1, 200000, 'Example_Rent', '2026-11-25', 'fixed', 1, '{\"mode\":\"equal\",\"members\":[1,2]}', 1, '2026-11-25', NULL, 'now')");
  old.run('INSERT INTO share (expense_id, member_id, amount) VALUES (5, 1, 100000), (5, 2, 100000)');
  old.run("INSERT INTO settlement (id, household_id, from_member, to_member, amount, day, way, created_by, created_at) VALUES (4, 1, 2, 1, 800, '2026-11-26', 'twint', 2, 'now')");
  const tables = ['household', 'member', 'expense', 'share', 'settlement', 'repeating', 'op'];
  const snapshot = Object.fromEntries(tables.map(table => [table, old.all(`SELECT * FROM ${table} ORDER BY 1, 2`)]));
  const before = createStores(old, { timeZone: 'Europe/Zurich' }).forHousehold(1).ledger.balances();
  old.close();

  const db = openDatabase(dir);
  try {
    assert.equal(db.version(), 16);
    assert.equal(MIGRATIONS[5].rebuild, undefined, 'only columns and a table are added, so no table is rebuilt');
    // Every old column keeps its value; the two new ones of an old entry say what 0.5.0 did.
    const added = new Set(['period_of', 'weekend', 'signin_picture', 'repeat_part', 'approx', 'direct', 'account_version']);
    for (const table of tables) {
      const now = db.all(`SELECT * FROM ${table} ORDER BY 1, 2`).map(row => Object.fromEntries(Object.entries(row).filter(([name]) => !added.has(name))));
      assert.deepEqual(now, snapshot[table], `${table} is unchanged`);
    }
    assert.deepEqual(db.get('SELECT period_of, weekend FROM repeating'), { period_of: null, weekend: 'on' }, 'no period, and no weekend shift: nothing moves');
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM member_picture').n, 0);
    const home = createStores(db, { timeZone: 'Europe/Zurich' }).forHousehold(1);
    assert.deepEqual(home.ledger.balances(), before, 'the balance is the one from before');
    assert.equal(home.repeating.get(1).weekend, 'on');
    assert.equal(home.members.get(1).picture, null);
    assert.deepEqual(home.ledger.check(), []);
    // The entry has its booking of 25 November and its next due day is the 25th of December, as in 0.5.0.
    assert.deepEqual([home.repeating.get(1).booked, home.repeating.get(1).next_due], [1, '2026-12-25']);
    // Booking after the upgrade adds exactly the next due day, on its own day and without a period, and then nothing more.
    const system = new Date('2026-12-26T12:00:00Z');
    assert.deepEqual(home.repeating.bookDue({ by: null, now: system }).booked.map(b => b.due_day), ['2026-12-25']);
    assert.deepEqual(home.repeating.bookDue({ by: null, now: system }).booked, []);
    assert.deepEqual(db.all('SELECT due_day, day, period_from, period_to FROM expense WHERE repeating_id = 1 ORDER BY due_day'), [
      { due_day: '2026-11-25', day: '2026-11-25', period_from: null, period_to: null },
      { due_day: '2026-12-25', day: '2026-12-25', period_from: null, period_to: null },
    ]);
  } finally {
    db.close();
  }
}));

test('migration 6: the picture table is a household table, and the new columns refuse what they cannot hold', () => withDir(dir => {
  const db = openDatabase(dir);
  try {
    twoHomes(db);
    const bytes = Buffer.alloc(20, 1);
    const insert = (household, member, type = 'image/jpeg', data = bytes) => db.run(
      'INSERT INTO member_picture (household_id, member_id, type, bytes, etag, updated_at) VALUES (?, ?, ?, ?, ?, ?)', household, member, type, data, '0123456789abcdef', 'now',
    );
    assert.equal(thrown(() => insert(1, 1)), undefined);
    assert.match(thrown(() => insert(1, 2)).message, /another household/, 'the member is of household 2');
    assert.match(thrown(() => insert(2, 1)).message, /another household/);
    assert.match(thrown(() => insert(1, 1)).message, /UNIQUE/, 'one picture per member');
    assert.match(thrown(() => insert(1, 3, 'image/svg+xml')).message, /CHECK/, 'only the three types');
    assert.match(thrown(() => insert(1, 3, 'image/png', Buffer.alloc(102401))).message, /CHECK/, 'at most 100 KiB');
    assert.match(thrown(() => insert(1, 3, 'image/png', Buffer.alloc(5))).message, /CHECK/, 'and more than a header');
    assert.match(thrown(() => db.run('UPDATE member_picture SET household_id = 2 WHERE member_id = 1')).message, /another household/);
    assert.match(thrown(() => db.run('UPDATE member_picture SET member_id = 2 WHERE member_id = 1')).message, /another household/);
    // The repeating columns.
    assert.equal(thrown(() => db.run(ENTRY, 1, 1, 1)), undefined);
    assert.match(thrown(() => db.run("UPDATE repeating SET period_of = 'later' WHERE id = 1")).message, /CHECK/);
    assert.match(thrown(() => db.run("UPDATE repeating SET weekend = 'monday' WHERE id = 1")).message, /CHECK/);
    assert.match(thrown(() => db.run("UPDATE repeating SET weekend = NULL WHERE id = 1")).message, /NOT NULL/);
    assert.equal(thrown(() => db.run("UPDATE repeating SET period_of = 'next', weekend = 'after' WHERE id = 1")), undefined);
    assert.match(thrown(() => db.run("INSERT INTO repeating (household_id, kind, amount, from_member, to_member, way, first_day, day_of_month, period_of, created_at) VALUES (1, 'settlement', 5, 1, 3, 'bank', '2026-12-01', 1, 'same', 'now')")).message, /only an expense has a period/);
  } finally {
    db.close();
  }
}));

test('a 0.6.0 database (version 6) upgrades to budgets and the sign-in picture, with its rows, its pictures and its balance unchanged', () => withDir(dir => {
  const old = openDatabase(dir, MIGRATIONS.slice(0, 6));
  assert.equal(old.version(), 6);
  old.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (1, 'Example_Home', '2026-11', '2026-11', '2026-11-01T08:00:00.000Z'), (2, 'Example_Other', '2026-11', '2026-11', '2026-11-02T08:00:00.000Z')");
  old.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (1, 1, 'Luca', 'LU', 'de', 'admin', 'now'), (2, 1, 'Mara', 'MA', 'en', 'member', 'now'), (3, 2, 'Noah', 'NO', 'de', 'admin', 'now')");
  old.run("INSERT INTO member_email (household_id, email, member_id) VALUES (1, 'luca@example.com', 1)");
  old.run("INSERT INTO expense (id, household_id, amount, purpose, day, category, paid_by, split, created_by, created_at) VALUES (5, 1, 4580, 'Example_Shop', '2026-11-04', 'groceries', 1, '{\"mode\":\"equal\",\"members\":[1,2]}', 1, 'now'), (6, 1, 9000, 'Example_Bar', '2026-11-05', 'going_out', 2, '{\"mode\":\"equal\",\"members\":[1,2]}', 2, 'now')");
  old.run('INSERT INTO share (expense_id, member_id, amount) VALUES (5, 1, 2290), (5, 2, 2290), (6, 1, 4500), (6, 2, 4500)');
  old.run("INSERT INTO settlement (id, household_id, from_member, to_member, amount, day, way, created_by, created_at) VALUES (4, 1, 2, 1, 800, '2026-11-06', 'twint', 2, 'now')");
  old.run("INSERT INTO repeating (id, household_id, kind, purpose, amount, category, paid_by, split, first_day, day_of_month, created_by, created_at) VALUES (1, 1, 'expense', 'Example_Rent', 200000, 'fixed', 1, '{\"mode\":\"equal\",\"members\":[1,2]}', '2026-12-25', 25, 1, 'now')");
  old.run("INSERT INTO member_picture (household_id, member_id, type, bytes, etag, updated_at) VALUES (1, 1, 'image/png', ?, '0123456789abcdef', 'now')", Buffer.alloc(30, 3));
  old.run("INSERT INTO op (household_id, at, member_id, entity, entity_id, action, after) VALUES (1, 't1', 1, 'expense', 5, 'create', '{}')");
  const tables = ['household', 'member', 'member_email', 'expense', 'share', 'settlement', 'repeating', 'member_picture', 'op'];
  const snapshot = Object.fromEntries(tables.map(table => [table, old.all(`SELECT * FROM ${table} ORDER BY 1, 2`)]));
  const before = createStores(old, { timeZone: 'Europe/Zurich' }).forHousehold(1).ledger.balances();
  // Luca paid 4580 and owes 2290 + 4500 and received 800 from Mara, who paid 9000 and owes the same shares.
  assert.deepEqual(before.map(row => row.balance), [4580 - 6790 - 800, 9000 - 6790 + 800], 'the balance of the old rows');
  old.close();

  const db = openDatabase(dir);
  try {
    assert.equal(db.version(), 16);
    assert.equal(MIGRATIONS[6].rebuild, undefined, 'only a column and two tables are added, so no table is rebuilt');
    for (const table of tables) {
      const now = db.all(`SELECT * FROM ${table} ORDER BY 1, 2`).map(row => Object.fromEntries(Object.entries(row).filter(([name]) => !['signin_picture', 'repeat_part', 'approx', 'direct', 'account_version'].includes(name))));
      assert.deepEqual(now, snapshot[table], `${table} is unchanged`);
    }
    assert.deepEqual(db.all('SELECT DISTINCT signin_picture FROM member'), [{ signin_picture: 1 }], 'the new switch is on for everybody: it only matters once the operator turns the option on');
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
    for (const table of ['budget', 'member_signin_picture']) assert.equal(db.get(`SELECT COUNT(*) AS n FROM ${table}`).n, 0, table);
    const stores = createStores(db, { timeZone: 'Europe/Zurich' });
    const home = stores.forHousehold(1);
    assert.deepEqual(home.ledger.balances(), before, 'the balance is the one from before');
    assert.deepEqual(home.ledger.check(), []);
    assert.equal(home.members.get(1).picture, '0123456789abcdef', 'the own picture is still shown');
    assert.deepEqual(home.pictures.get(1).bytes, Buffer.alloc(30, 3));
    assert.equal(home.pictures.source(1), 'own');
    assert.equal(home.expenses.get(5).category, 'groceries', 'stored categories read as before');
    assert.deepEqual(home.ledger.monthTotals('2026-11').byCategory, [{ category: 'going_out', amount: 9000 }, { category: 'groceries', amount: 4580 }]);
    // The old rows and the new features work together.
    const now = new Date('2026-12-05T14:00:00Z');
    assert.deepEqual(home.budgets.set({ month: '2026-11', items: [{ category: 'going_out', amount: 8000, version: 0 }] }, { by: 2, now }), { changed: 1 });
    const november = home.budgets.view('2026-11').find(row => row.category === 'going_out');
    assert.deepEqual([november.spent, november.budget], [9000, 8000]);
    assert.deepEqual(home.ledger.balances(), before, 'a budget moves no balance');
    assert.equal(stores.forHousehold(2).budgets.list().length, 0, 'the other household has none');
    home.pictures.setSignIn(2, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 7)]), { by: 2, now });
    assert.equal(home.pictures.source(2), 'sign_in');
    assert.deepEqual(home.ledger.check(), []);
  } finally {
    db.close();
  }
}));

test('a 0.8.0 database (version 7) upgrades to categories and left-out days, and every event is unchanged', () => withDir(dir => {
  const old = openDatabase(dir, MIGRATIONS.slice(0, 7));
  assert.equal(old.version(), 7);
  old.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (1, 'Example_Home', '2026-11', '2026-11', '2026-11-01T08:00:00.000Z'), (2, 'Example_Other', '2026-11', '2026-11', '2026-11-02T08:00:00.000Z')");
  old.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (1, 1, 'Luca', 'LU', 'de', 'admin', 'now'), (2, 1, 'Mara', 'MA', 'en', 'member', 'now'), (3, 2, 'Noah', 'NO', 'de', 'admin', 'now')");
  old.run("INSERT INTO event (id, household_id, title, place, note, start_day, start_time, end_day, end_time, recurrence, recur_until, version, client_id, created_by, created_at) VALUES (1, 1, 'Example_Bins', '', '', '2026-12-04', '06:00', '2026-12-04', '09:00', 'weekly', NULL, 3, 'migration-client-0001', 1, 'now'), (2, 1, 'Example_Party', 'Example_Bar', 'Bring a cake', '2026-12-19', '20:00', '2026-12-20', '02:00', 'none', NULL, 1, NULL, 2, 'now'), (3, 2, 'Example_Other', '', '', '2026-12-24', NULL, '2026-12-26', NULL, 'yearly', NULL, 1, NULL, 3, 'now')");
  old.run('INSERT INTO event_member (household_id, event_id, member_id) VALUES (1, 2, 1), (1, 2, 2)');
  old.run("INSERT INTO op (household_id, at, member_id, entity, entity_id, action, after) VALUES (1, 't1', 1, 'event', 1, 'create', '{}')");
  const tables = ['household', 'member', 'event_member', 'op'];
  const snapshot = Object.fromEntries(tables.map(table => [table, old.all(`SELECT * FROM ${table} ORDER BY 1, 2`)]));
  const events = old.all('SELECT * FROM event ORDER BY id');
  old.close();

  const db = openDatabase(dir);
  try {
    assert.equal(db.version(), 16);
    assert.equal(MIGRATIONS[7].rebuild, undefined, 'a column and a table are added, so no table is rebuilt');
    // Migration 14, which this database meets on the way, adds three columns of its own.
    const afterFourteen = row => Object.fromEntries(Object.entries(row).filter(([name]) => !['repeat_part', 'approx', 'direct', 'account_version'].includes(name)));
    for (const table of tables) assert.deepEqual(db.all(`SELECT * FROM ${table} ORDER BY 1, 2`).map(afterFourteen), snapshot[table], `${table} is unchanged`);
    // Every old column of every event is what it was; the new one says "other".
    assert.deepEqual(db.all('SELECT * FROM event ORDER BY id').map(({ category, ...row }) => [category, row]), events.map(row => ['other', row]));
    assert.equal(db.get('SELECT COUNT(*) AS n FROM event_skip').n, 0);
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
    // The old events read as before, with no left-out day, and the new feature works on them.
    const stores = createStores(db, { timeZone: 'Europe/Zurich' });
    const home = stores.forHousehold(1);
    assert.deepEqual(home.events.get(1).skips, []);
    assert.equal(home.events.get(2).category, 'other');
    const ctx = { by: 1, now: new Date('2026-12-05T14:00:00Z') };
    const left = home.events.skip(1, { version: 3, day: '2026-12-25', reason: 'Example_Christmas' }, ctx);
    assert.deepEqual(left.skips, [{ day: '2026-12-25', reason: 'Example_Christmas' }]);
    assert.equal(left.version, 4);
    // A left-out day never points at an event of another household.
    assert.match(thrown(() => db.run("INSERT INTO event_skip (household_id, event_id, day) VALUES (2, 1, '2026-12-11')")).message, /another household/);
    assert.match(thrown(() => db.run("UPDATE event_skip SET household_id = 2 WHERE event_id = 1")).message, /another household/);
    assert.match(thrown(() => db.run("INSERT INTO event_skip (household_id, event_id, day) VALUES (1, 1, 'not a day')")).message, /CHECK/);
  } finally {
    db.close();
  }
}));

test('a 0.14.0 database (version 12) upgrades to receipt photos: every row is unchanged, no expense has a photo, and the new table keeps its rules', () => withDir(dir => {
  const old = openDatabase(dir, MIGRATIONS.slice(0, 12));
  assert.equal(old.version(), 12);
  old.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (1, 'Example_Home', '2026-12', '2026-12', '2026-12-01T08:00:00.000Z'), (2, 'Example_Other', '2026-12', '2026-12', '2026-12-02T08:00:00.000Z')");
  old.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (1, 1, 'Luca', 'LU', 'de', 'admin', 'now'), (2, 1, 'Mara', 'MA', 'en', 'member', 'now'), (3, 2, 'Noah', 'NO', 'de', 'admin', 'now')");
  old.run("INSERT INTO expense (id, household_id, amount, purpose, day, category, paid_by, split, client_id, created_by, created_at) VALUES (5, 1, 4580, 'Example_Coop', '2026-12-04', 'groceries', 1, '{}', 'migration-client-0005', 1, 'now')");
  old.run('INSERT INTO share (expense_id, member_id, amount) VALUES (5, 1, 2290), (5, 2, 2290)');
  const tables = ['household', 'member', 'expense', 'share'];
  const snapshot = Object.fromEntries(tables.map(table => [table, old.all(`SELECT * FROM ${table} ORDER BY 1, 2`)]));
  old.close();

  const db = openDatabase(dir);
  try {
    assert.equal(db.version(), 16);
    assert.equal(MIGRATIONS[12].rebuild, undefined, 'a table is added, so no table is rebuilt');
    const afterFourteen = row => Object.fromEntries(Object.entries(row).filter(([name]) => !['repeat_part', 'approx', 'direct', 'account_version'].includes(name)));
    for (const table of tables) assert.deepEqual(db.all(`SELECT * FROM ${table} ORDER BY 1, 2`).map(afterFourteen), snapshot[table], `${table} is unchanged`);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM expense_receipt').n, 0);
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
    const home = createStores(db, { timeZone: 'Europe/Zurich' }).forHousehold(1);
    assert.equal(home.receipts.meta(5), undefined);
    const photo = jpegOf(1, 1);
    assert.equal(home.receipts.set(5, { bytes: photo, version: 1 }, { by: 1, now: new Date('2026-12-05T14:00:00Z') }).changed, true);
    // The row rules hold: the type is one of three, the size within bounds, and the expense is of the household.
    const insert = (type, bytes, household = 1) => () => db.run("INSERT INTO expense_receipt (expense_id, household_id, type, bytes, etag, width, height, created_at) VALUES (5, ?, ?, ?, '0123456789abcdef', 10, 10, 'now')", household, type, bytes);
    db.run('DELETE FROM expense_receipt');
    assert.match(thrown(insert('image/svg+xml', Buffer.from([1]))).message, /CHECK/);
    assert.match(thrown(insert('image/jpeg', Buffer.alloc(0))).message, /CHECK/);
    assert.match(thrown(insert('image/jpeg', Buffer.alloc(716801))).message, /CHECK/);
    assert.match(thrown(insert('image/jpeg', Buffer.from([1]), 2)).message, /crosses households/);
  } finally {
    db.close();
  }
}));

test('a 0.16.0 database (version 13) upgrades to the standard split, approximate and direct entries: rows unchanged, the booking key widened, the new rules hold', () => withDir(dir => {
  const old = openDatabase(dir, MIGRATIONS.slice(0, 13));
  assert.equal(old.version(), 13);
  old.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (1, 'Example_Home', '2026-12', '2026-12', '2026-12-01T08:00:00.000Z'), (2, 'Example_Other', '2026-12', '2026-12', '2026-12-02T08:00:00.000Z')");
  old.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (1, 1, 'Luca', 'LU', 'de', 'admin', 'now'), (2, 1, 'Mara', 'MA', 'en', 'member', 'now'), (3, 2, 'Noah', 'NO', 'de', 'admin', 'now')");
  old.run(`INSERT INTO repeating (id, household_id, kind, purpose, amount, category, paid_by, split, first_day, day_of_month, created_by, created_at)
           VALUES (1, 1, 'expense', 'Example_Rent', 200000, 'fixed', 1, '{"mode":"equal","members":[1,2]}', '2026-12-01', 1, 1, 'now')`);
  old.run("INSERT INTO expense (id, household_id, amount, purpose, day, category, paid_by, split, repeating_id, due_day, created_at) VALUES (5, 1, 200000, 'Example_Rent', '2026-12-01', 'fixed', 1, '{}', 1, '2026-12-01', 'now')");
  const tables = ['repeating', 'expense'];
  const snapshot = Object.fromEntries(tables.map(table => [table, old.all(`SELECT * FROM ${table} ORDER BY 1`)]));
  old.close();

  const db = openDatabase(dir);
  try {
    assert.equal(db.version(), 16);
    assert.equal(MIGRATIONS[13].rebuild, undefined, 'only columns, a table and an index are added, so no table is rebuilt');
    const added = new Set(['approx', 'direct', 'repeat_part']);
    for (const table of tables) {
      assert.deepEqual(db.all(`SELECT * FROM ${table} ORDER BY 1`).map(row => Object.fromEntries(Object.entries(row).filter(([name]) => !added.has(name)))), snapshot[table], `${table} is unchanged`);
    }
    assert.deepEqual(db.get('SELECT approx, direct FROM repeating'), { approx: 0, direct: 0 }, 'an old entry is neither approximate nor direct');
    assert.equal(db.get('SELECT repeat_part FROM expense').repeat_part, 0);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM household_split_default').n, 0, 'nobody saved a standard split: equal, as before');
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);

    const booking = (part, paidBy = part) => () => db.run(
      "INSERT INTO expense (household_id, amount, purpose, day, category, paid_by, split, repeating_id, due_day, repeat_part, created_at) VALUES (1, 100, 'x', '2026-12-01', 'fixed', ?, '{}', 1, '2026-12-01', ?, 'now')", paidBy, part,
    );
    // The old key still holds: one ordinary booking per entry and due day.
    assert.match(thrown(booking(0, 1)).message, /UNIQUE/);
    // A part of a person needs a direct entry, and is that person's own.
    assert.match(thrown(booking(2)).message, /only a direct entry/);
    db.run('UPDATE repeating SET direct = 1 WHERE id = 1');
    assert.match(thrown(booking(2, 1)).message, /CHECK/);
    booking(2)();
    booking(1)();
    assert.match(thrown(booking(2)).message, /UNIQUE/, 'a direct entry books one part per person and due day, not two');
    assert.match(thrown(() => db.run('UPDATE expense SET repeat_part = 0 WHERE repeat_part = 2')).message, /keeps its entry and its part/);
    // An estimate and a direct payment belong to an expense entry.
    const order = flags => () => db.run(
      `INSERT INTO repeating (household_id, kind, amount, from_member, to_member, way, first_day, day_of_month, created_at, ${flags}) VALUES (1, 'settlement', 100, 2, 1, 'bank', '2026-12-01', 1, 'now', 1)`,
    );
    assert.match(thrown(order('approx')).message, /CHECK/);
    assert.match(thrown(order('direct')).message, /CHECK/);
    // The standard split: equal has no table, percent has one, and a member of another household cannot save it.
    const save = (mode, percent, by) => () => db.run("INSERT INTO household_split_default (household_id, mode, percent, version, updated_by, updated_at) VALUES (1, ?, ?, 1, ?, 'now')", mode, percent, by);
    assert.match(thrown(save('equal', '{}', 1)).message, /CHECK/);
    assert.match(thrown(save('percent', null, 1)).message, /CHECK/);
    assert.match(thrown(save('fixed', null, 1)).message, /CHECK/);
    assert.match(thrown(save('equal', null, 3)).message, /crosses households/);
    save('percent', '{"1":60,"2":40}', 2)();
  } finally {
    db.close();
  }
}));

test('a 0.18.0 database (version 15) upgrades to the sign-in outcome: a kept picture is "stored", a try without one is unknown, and the column holds the small set only', () => withDir(dir => {
  const old = openDatabase(dir, MIGRATIONS.slice(0, 15));
  assert.equal(old.version(), 15);
  old.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (1, 'Example_Home', '2026-12', '2026-12', '2026-12-01T08:00:00.000Z')");
  old.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (1, 1, 'Luca', 'LU', 'de', 'admin', 'now'), (2, 1, 'Mara', 'MA', 'en', 'member', 'now')");
  old.run("INSERT INTO member_signin_picture (household_id, member_id, type, bytes, etag, checked_at) VALUES (1, 1, 'image/png', ?, '0123456789abcdef', '2026-12-05T08:00:00.000Z')", Buffer.alloc(20, 1));
  old.run("INSERT INTO member_signin_picture (household_id, member_id, checked_at) VALUES (1, 2, '2026-12-06T08:00:00.000Z')");
  const before = old.all('SELECT household_id, member_id, type, etag, checked_at FROM member_signin_picture ORDER BY member_id');
  old.close();

  const db = openDatabase(dir);
  try {
    assert.equal(db.version(), 16);
    assert.equal(MIGRATIONS[15].rebuild, undefined, 'a column is added, so no table is rebuilt');
    assert.deepEqual(db.all('SELECT household_id, member_id, type, etag, checked_at FROM member_signin_picture ORDER BY member_id'), before, 'every row is unchanged');
    assert.deepEqual(db.all('SELECT member_id, outcome FROM member_signin_picture ORDER BY member_id'), [{ member_id: 1, outcome: 'stored' }, { member_id: 2, outcome: null }]);
    for (const word of ['none', 'failed', 'stored']) db.run('UPDATE member_signin_picture SET outcome = ? WHERE member_id = 2', word);
    for (const bad of ['', 'ok', 'https://example.com/a.png', 'NONE']) assert.match(thrown(() => db.run('UPDATE member_signin_picture SET outcome = ? WHERE member_id = 2', bad)).message, /CHECK/, bad);
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
  } finally {
    db.close();
  }
}));
