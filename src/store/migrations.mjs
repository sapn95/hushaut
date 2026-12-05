// The schema, as an ordered list. A database remembers how far it got in
// PRAGMA user_version, so a migration runs once and never again. To change the
// schema, add an entry at the end; never edit one that has been released.

/** `version` counts up from 1 without gaps; `sql` may hold several statements. */
export const MIGRATIONS = [
  {
    version: 1,
    sql: `
      CREATE TABLE member (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        short TEXT NOT NULL UNIQUE,
        language TEXT NOT NULL CHECK (language IN ('de','en')),
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
        created_at TEXT NOT NULL
      );
      CREATE TABLE member_email (
        -- NOT NULL on purpose: SQLite lets a TEXT primary key be NULL unless told otherwise.
        email TEXT NOT NULL PRIMARY KEY,
        member_id INTEGER NOT NULL REFERENCES member(id)
      );
    `,
  },
];
