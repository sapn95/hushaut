// The only module that imports node:sqlite. Everything else asks this one for
// rows, so replacing the built-in driver (still experimental) by another one
// such as better-sqlite3 means changing this file and nothing else.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { MIGRATIONS } from './migrations.mjs';

/** The file name inside DATA_DIR. */
export const DB_FILE = 'hushaut.db';

/** Rows come back with a null prototype; a plain object is easier to compare and spread. */
const plain = row => (row ? { ...row } : undefined);

/** Applies every migration the database has not seen, each in a transaction of its own. */
function migrate(db, migrations) {
  const { user_version: current } = db.prepare('PRAGMA user_version').get();
  const latest = migrations.at(-1)?.version ?? 0;
  if (current > latest) throw new Error(`database is at version ${current}, newer than this program (${latest})`);
  for (const { version, sql, rebuild = false } of migrations) {
    if (version <= current) continue;
    // A rebuild drops tables that others point at, which needs the foreign
    // keys off. The pragma is a no-op inside a transaction, so it comes first.
    if (rebuild) db.exec('PRAGMA foreign_keys = OFF');
    try {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(sql);
        if (rebuild && db.prepare('PRAGMA foreign_key_check').all().length > 0) {
          // No row is named: the message can end up in a log.
          throw new Error('migration left a foreign key broken');
        }
        // user_version is part of the transaction, so a failed migration leaves
        // both the schema and the counter as they were.
        db.exec(`PRAGMA user_version = ${version}`);
        db.exec('COMMIT');
      } catch (err) {
        // Closing the connection, which openDatabase does when this throws,
        // also rolls an open transaction back, so no test can tell the two
        // apart: each covers for the other. Both stay, the first because the
        // transaction should end where it began, the second because the
        // handle must not leak; a test checks that the file is closed.
        db.exec('ROLLBACK');
        throw err;
      }
    } finally {
      // After a rollback too, so the connection never stays with keys off.
      if (rebuild) db.exec('PRAGMA foreign_keys = ON');
    }
  }
}

/**
 * Columns that are added beside the numbered migrations, on every start where
 * they are missing. They leave `user_version` alone, so the previous version of
 * the program still opens the file after a rollback: it names the columns it
 * writes and never learns of these. Only for a nullable column that nothing
 * older depends on. A migration that rebuilds one of these tables has to carry
 * the column over.
 */
const ADDED_COLUMNS = [
  // Which program wrote a history row in the member's name; NULL for the person.
  { table: 'op', column: 'via', type: 'TEXT CHECK (via IS NULL OR length(via) BETWEEN 1 AND 20)' },
];

function addColumns(db) {
  for (const { table, column, type } of ADDED_COLUMNS) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
    if (columns.length && !columns.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

/**
 * Opens (and creates) `dataDir/hushaut.db`, sets the pragmas and migrates.
 * `migrations` is a parameter so a test can feed a broken one.
 */
export function openDatabase(dataDir, migrations = MIGRATIONS) {
  mkdirSync(dataDir, { recursive: true });
  const path = join(dataDir, DB_FILE);
  const db = new DatabaseSync(path);
  // Pragmas through exec rather than constructor options: the options do not
  // exist on every Node version this runs on.
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  try {
    migrate(db, migrations);
    addColumns(db);
  } catch (err) {
    db.close();
    throw err;
  }

  return {
    path,
    /** Runs statements that return nothing and take no parameters. */
    exec: sql => db.exec(sql),
    /** One row or undefined. */
    get: (sql, ...params) => plain(db.prepare(sql).get(...params)),
    /** All rows. */
    all: (sql, ...params) => db.prepare(sql).all(...params).map(plain),
    /** Runs one statement; returns `{ changes, lastInsertRowid }`. */
    run: (sql, ...params) => {
      const { changes, lastInsertRowid } = db.prepare(sql).run(...params);
      return { changes, lastInsertRowid };
    },
    /** Runs `fn` in a transaction: committed when it returns, rolled back when it throws. */
    transaction(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    /** The schema version the database is at. */
    version: () => db.prepare('PRAGMA user_version').get().user_version,
    /** Writes a consistent, compact copy to `file`, which must not exist yet. */
    vacuumInto(file) {
      db.prepare('VACUUM INTO ?').run(file);
    },
    /** Closes the file; the write-ahead log is folded back in. */
    close: () => db.close(),
  };
}
