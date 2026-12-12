import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DB_FILE, openDatabase } from '../src/store/db.mjs';
import { MIGRATIONS } from '../src/store/migrations.mjs';

/** The version a migration added by a test gets: one above the program's own. */
const NEXT = MIGRATIONS.at(-1).version + 1;

/** A household row, so that a member can be inserted. */
const home = db => db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (1, 'Home', '2026-11', '2026-11', 'now')");

/** Runs `body` with a fresh data directory, removed afterwards. */
async function withDir(body) {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-db-'));
  try {
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a fresh database gets the schema, the version and the pragmas', () => withDir(dir => {
  const db = openDatabase(join(dir, 'nested', 'data'));
  try {
    assert.equal(db.path, join(dir, 'nested', 'data', DB_FILE), 'the data directory is created');
    assert.equal(db.version(), MIGRATIONS.at(-1).version);
    assert.deepEqual(db.all("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map(r => r.name), [
      'budget', 'cal_feed', 'carry', 'chore', 'chore_member', 'chore_week', 'event', 'event_member', 'event_skip', 'expense', 'expense_receipt', 'household', 'household_note', 'household_split_default', 'list_item', 'member', 'member_account', 'member_email', 'member_picture', 'member_signin_picture', 'op', 'push_due', 'push_kind', 'push_subscription', 'repeating', 'settlement', 'share',
      // AUTOINCREMENT on op makes SQLite keep its counter here.
      'sqlite_sequence', 'waste',
    ]);
    assert.equal(db.get('PRAGMA journal_mode').journal_mode, 'wal');
    assert.equal(db.get('PRAGMA foreign_keys').foreign_keys, 1);
    assert.equal(db.get('PRAGMA busy_timeout').timeout, 5000);
  } finally {
    db.close();
  }
}));

test('the member table is as specified, constraints included', () => withDir(dir => {
  const db = openDatabase(dir);
  try {
    assert.deepEqual(db.all('PRAGMA table_info(member)').map(c => [c.name, c.type, c.notnull, c.dflt_value, c.pk]), [
      ['id', 'INTEGER', 0, null, 1],
      ['household_id', 'INTEGER', 1, null, 0],
      ['name', 'TEXT', 1, null, 0],
      ['short', 'TEXT', 1, null, 0],
      ['language', 'TEXT', 1, null, 0],
      ['active', 'INTEGER', 1, '1', 0],
      ['role', 'TEXT', 1, "'member'", 0],
      ['version', 'INTEGER', 1, '1', 0],
      ['created_at', 'TEXT', 1, null, 0],
      ['moved_in', 'TEXT', 0, null, 0],
      ['moved_out', 'TEXT', 0, null, 0],
      ['signin_picture', 'INTEGER', 1, '1', 0],
      ['account_version', 'INTEGER', 1, '0', 0],
    ]);
    assert.deepEqual(db.all('PRAGMA table_info(member_email)').map(c => [c.name, c.type, c.notnull, c.pk]), [
      ['id', 'INTEGER', 0, 1], ['household_id', 'INTEGER', 1, 0], ['email', 'TEXT', 1, 0], ['member_id', 'INTEGER', 1, 0],
    ]);
    home(db);
    const insert = (short, language = 'de', active = 1) => db.run('INSERT INTO member (household_id, name, short, language, active, created_at) VALUES (1, ?, ?, ?, ?, ?)', 'N', short, language, active, 'now');
    insert('AA');
    assert.throws(() => insert('AA'), /UNIQUE/, 'short is unique in a household');
    assert.throws(() => insert('BB', 'fr'), /CHECK/, 'language is de or en');
    assert.throws(() => insert('CC', 'de', 2), /CHECK/, 'active is 0 or 1');
    assert.throws(() => db.run("INSERT INTO member_email (household_id, email, member_id) VALUES (1, 'x@example.com', 999)"), /sign-in is for a member|FOREIGN KEY/, 'a sign-in needs a member');
  } finally {
    db.close();
  }
}));

test('an id of member_email is never handed out again', () => withDir(dir => {
  const db = openDatabase(dir);
  try {
    home(db);
    db.run("INSERT INTO member (household_id, name, short, language, created_at) VALUES (1, 'N', 'AA', 'de', 'now')");
    const first = db.run("INSERT INTO member_email (household_id, email, member_id) VALUES (1, 'a@example.com', 1)").lastInsertRowid;
    db.run('DELETE FROM member_email');
    const second = db.run("INSERT INTO member_email (household_id, email, member_id) VALUES (1, 'a@example.com', 1)").lastInsertRowid;
    assert.ok(second > first, 'a stale button cannot remove a newer address');
  } finally {
    db.close();
  }
}));

test('a migration with `rebuild` runs with the foreign keys off and leaves them on, also when it fails', () => withDir(dir => {
  const probe = { version: NEXT, rebuild: true, sql: 'CREATE TABLE probe (id INTEGER PRIMARY KEY);' };
  const db = openDatabase(dir, [...MIGRATIONS, probe]);
  try {
    assert.equal(db.version(), NEXT);
    assert.equal(db.get('PRAGMA foreign_keys').foreign_keys, 1);
  } finally {
    db.close();
  }
  // With keys off, a row that points nowhere gets in; the check afterwards must catch it and roll back.
  const dirty = { version: NEXT + 1, rebuild: true, sql: 'CREATE TABLE child (id INTEGER PRIMARY KEY, up INTEGER REFERENCES probe(id)); INSERT INTO child (up) VALUES (99);' };
  assert.throws(() => openDatabase(dir, [...MIGRATIONS, probe, dirty]), /migration left a foreign key broken/);
  const again = openDatabase(dir, [...MIGRATIONS, probe]);
  try {
    assert.equal(again.version(), NEXT, 'the counter stayed');
    assert.equal(again.get("SELECT 1 AS found FROM sqlite_master WHERE name = 'child'"), undefined, 'the schema stayed');
  } finally {
    again.close();
  }
  // Without `rebuild` the keys stay on for the whole migration, so the same rows are refused at once.
  const plain = { ...dirty, rebuild: false };
  assert.throws(() => openDatabase(dir, [...MIGRATIONS, probe, plain]), /FOREIGN KEY/);
}));

test('opening again changes nothing, and the rows stay', () => withDir(dir => {
  const first = openDatabase(dir);
  home(first);
  first.run("INSERT INTO member (household_id, name, short, language, created_at) VALUES (1, ?, ?, ?, ?)", 'Luca', 'LU', 'de', 'now');
  first.close();
  const again = openDatabase(dir);
  try {
    assert.equal(again.version(), MIGRATIONS.at(-1).version);
    assert.deepEqual(again.all('SELECT name, short FROM member'), [{ name: 'Luca', short: 'LU' }]);
  } finally {
    again.close();
  }
}));

test('only migrations above user_version run, each in a transaction of its own', () => withDir(dir => {
  const two = { version: NEXT, sql: 'CREATE TABLE extra (id INTEGER PRIMARY KEY);' };
  const old = openDatabase(dir);
  assert.equal(old.version(), NEXT - 1);
  old.close();
  const upgraded = openDatabase(dir, [...MIGRATIONS, two]);
  assert.equal(upgraded.version(), NEXT);
  assert.ok(upgraded.get("SELECT 1 AS found FROM sqlite_master WHERE name = 'extra'"));
  upgraded.close();
  // A migration that fails halfway leaves neither its first statement nor its version behind.
  const broken = { version: NEXT + 1, sql: 'CREATE TABLE half (id INTEGER); CREATE TABLE half (id INTEGER);' };
  assert.throws(() => openDatabase(dir, [...MIGRATIONS, two, broken]), /already exists/);
  const after = openDatabase(dir, [...MIGRATIONS, two]);
  try {
    assert.equal(after.version(), NEXT);
    assert.equal(after.get("SELECT 1 AS found FROM sqlite_master WHERE name = 'half'"), undefined);
  } finally {
    after.close();
  }
}));

test('a migration that fails closes the connection: the log is folded back and the file can be opened again', () => withDir(dir => {
  const broken = { version: NEXT, sql: 'CREATE TABLE half (id INTEGER); CREATE TABLE half (id INTEGER);' };
  assert.throws(() => openDatabase(dir, [...MIGRATIONS, broken]), /already exists/);
  // A connection that was left open keeps its write-ahead log next to the file.
  assert.ok(!existsSync(join(dir, `${DB_FILE}-wal`)), 'closed on failure');
  const again = openDatabase(dir);
  try {
    assert.equal(again.version(), MIGRATIONS.at(-1).version);
  } finally {
    again.close();
  }
}));

test('a database newer than the program is refused, not downgraded', () => withDir(dir => {
  openDatabase(dir, [...MIGRATIONS, { version: NEXT, sql: 'SELECT 1;' }]).close();
  assert.throws(() => openDatabase(dir), new RegExp(`database is at version ${NEXT}, newer than this program \\(${NEXT - 1}\\)`));
}));

test('a transaction commits when it returns and rolls back when it throws', () => withDir(dir => {
  const db = openDatabase(dir);
  try {
    home(db);
    const add = short => db.run('INSERT INTO member (household_id, name, short, language, created_at) VALUES (1, ?, ?, ?, ?)', 'N', short, 'en', 'now');
    assert.equal(db.transaction(() => { add('AA'); return 'done'; }), 'done');
    assert.throws(() => db.transaction(() => { add('BB'); throw new Error('stop'); }), /stop/);
    assert.deepEqual(db.all('SELECT short FROM member').map(r => r.short), ['AA']);
    assert.equal(db.run('UPDATE member SET active = 0').changes, 1);
    assert.equal(typeof db.run('INSERT INTO member (household_id, name, short, language, created_at) VALUES (1, ?, ?, ?, ?)', 'N', 'CC', 'en', 'now').lastInsertRowid, 'number');
  } finally {
    db.close();
  }
}));

test('rows are plain objects', () => withDir(dir => {
  const db = openDatabase(dir);
  try {
    home(db);
    db.exec("INSERT INTO member (household_id, name, short, language, created_at) VALUES (1, 'N', 'AA', 'de', 'now')");
    assert.equal(Object.getPrototypeOf(db.get('SELECT * FROM member')), Object.prototype);
    assert.equal(Object.getPrototypeOf(db.all('SELECT * FROM member')[0]), Object.prototype);
    assert.equal(db.get('SELECT * FROM member WHERE id = 99'), undefined);
  } finally {
    db.close();
  }
}));

test('vacuumInto writes a database that opens and holds the same rows', () => withDir(dir => {
  const db = openDatabase(join(dir, 'live'));
  try {
    home(db);
    for (const [short, name] of [['AA', 'Luca'], ['BB', 'Mara']]) db.run('INSERT INTO member (household_id, name, short, language, created_at) VALUES (1, ?, ?, ?, ?)', name, short, 'de', 'now');
    db.run('INSERT INTO member_email (household_id, email, member_id) VALUES (1, ?, ?)', 'luca@example.com', 1);
    const copy = join(dir, 'copy.db');
    db.vacuumInto(copy);
    assert.equal(readFileSync(copy).subarray(0, 15).toString('latin1'), 'SQLite format 3');
    // Restore the way the README says: the file becomes DATA_DIR/hushaut.db.
    const restoreDir = join(dir, 'restored');
    mkdirSync(restoreDir);
    copyFileSync(copy, join(restoreDir, DB_FILE));
    const restored = openDatabase(restoreDir);
    try {
      assert.equal(restored.version(), db.version());
      assert.deepEqual(restored.all('SELECT * FROM member ORDER BY id'), db.all('SELECT * FROM member ORDER BY id'));
      assert.deepEqual(restored.all('SELECT * FROM member_email'), db.all('SELECT * FROM member_email'));
    } finally {
      restored.close();
    }
    assert.throws(() => db.vacuumInto(copy), /already exists|output file/i, 'it does not overwrite');
  } finally {
    db.close();
  }
}));

test('closing folds the write-ahead log back into the file', () => withDir(dir => {
  const db = openDatabase(dir);
  home(db);
  db.run('INSERT INTO member (household_id, name, short, language, created_at) VALUES (1, ?, ?, ?, ?)', 'N', 'AA', 'de', 'now');
  assert.ok(existsSync(join(dir, `${DB_FILE}-wal`)), 'the log exists while open');
  db.close();
  assert.ok(!existsSync(join(dir, `${DB_FILE}-wal`)), 'and is gone after close');
}));
