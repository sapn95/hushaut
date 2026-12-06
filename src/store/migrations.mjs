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
  {
    version: 2,
    // The ledger. Only what 0.2.0 uses: later releases add columns with
    // ALTER TABLE, so nothing here may forbid them. Lists that will grow
    // (category, way, action, source) are checked in the stores and not with
    // CHECK, which SQLite cannot alter without rebuilding the table. A NULL
    // `created_by` means the system, and an amount may become negative later
    // (a refund, a correction), so the stores say what is allowed today and
    // the table only keeps the bounds that will hold for good.
    sql: `
      ALTER TABLE member ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

      -- One row. It is made by household.init, because the month depends on the
      -- household's time zone, which SQL does not know.
      CREATE TABLE household (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        start_month TEXT NOT NULL CHECK (start_month GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]'),
        open_month TEXT NOT NULL CHECK (open_month GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]' AND open_month >= start_month),
        created_at TEXT NOT NULL
      ) STRICT;

      -- "day IS date(day)" and not "=": for a text that is no date, date() is
      -- NULL, and a CHECK that evaluates to NULL passes.
      CREATE TABLE expense (
        id INTEGER PRIMARY KEY,
        amount INTEGER NOT NULL CHECK (amount <> 0 AND amount BETWEEN -10000000 AND 10000000),
        purpose TEXT NOT NULL,
        day TEXT NOT NULL CHECK (day IS date(day)),
        category TEXT NOT NULL,
        paid_by INTEGER NOT NULL REFERENCES member(id),
        split TEXT NOT NULL CHECK (json_valid(split)),
        version INTEGER NOT NULL DEFAULT 1,
        client_id TEXT,
        created_by INTEGER REFERENCES member(id),
        created_at TEXT NOT NULL,
        deleted_at TEXT
      ) STRICT;
      CREATE UNIQUE INDEX expense_client ON expense(created_by, client_id) WHERE client_id IS NOT NULL;
      CREATE INDEX expense_day ON expense(day);

      CREATE TABLE share (
        expense_id INTEGER NOT NULL REFERENCES expense(id),
        member_id INTEGER NOT NULL REFERENCES member(id),
        amount INTEGER NOT NULL,
        PRIMARY KEY (expense_id, member_id)
      ) STRICT;
      CREATE INDEX share_member ON share(member_id);

      CREATE TABLE settlement (
        id INTEGER PRIMARY KEY,
        from_member INTEGER NOT NULL REFERENCES member(id),
        to_member INTEGER NOT NULL REFERENCES member(id),
        amount INTEGER NOT NULL CHECK (amount > 0 AND amount <= 10000000),
        day TEXT NOT NULL CHECK (day IS date(day)),
        way TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        client_id TEXT,
        created_by INTEGER REFERENCES member(id),
        created_at TEXT NOT NULL,
        deleted_at TEXT,
        CHECK (from_member <> to_member)
      ) STRICT;
      CREATE UNIQUE INDEX settlement_client ON settlement(created_by, client_id) WHERE client_id IS NOT NULL;
      CREATE INDEX settlement_day ON settlement(day);

      CREATE TABLE carry (
        month TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]'),
        member_id INTEGER NOT NULL REFERENCES member(id),
        amount INTEGER NOT NULL,
        source TEXT NOT NULL,
        PRIMARY KEY (month, member_id)
      ) STRICT;

      -- The history. member_id has no foreign key on purpose: a person who
      -- was removed can stay in it.
      CREATE TABLE op (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        member_id INTEGER,
        entity TEXT NOT NULL,
        entity_id INTEGER,
        action TEXT NOT NULL,
        before TEXT CHECK (before IS NULL OR json_valid(before)),
        after TEXT CHECK (after IS NULL OR json_valid(after))
      ) STRICT;
      CREATE INDEX op_entity ON op(entity, entity_id);

      -- Second line behind the write functions. The history is append-only.
      CREATE TRIGGER op_no_update BEFORE UPDATE ON op
      BEGIN SELECT RAISE(ABORT, 'op is append-only'); END;
      CREATE TRIGGER op_no_delete BEFORE DELETE ON op
      BEGIN SELECT RAISE(ABORT, 'op is append-only'); END;

      -- A booking before the first day of the open month would fall outside
      -- every balance. A soft delete is an UPDATE, so it is covered. Without a
      -- household row the subquery is NULL and the comparison never holds.
      CREATE TRIGGER expense_day_insert BEFORE INSERT ON expense
      WHEN NEW.day < (SELECT open_month || '-01' FROM household WHERE id = 1)
      BEGIN SELECT RAISE(ABORT, 'day lies before the open month'); END;
      CREATE TRIGGER expense_day_update BEFORE UPDATE ON expense
      WHEN NEW.day < (SELECT open_month || '-01' FROM household WHERE id = 1)
        OR OLD.day < (SELECT open_month || '-01' FROM household WHERE id = 1)
      BEGIN SELECT RAISE(ABORT, 'day lies before the open month'); END;
      CREATE TRIGGER settlement_day_insert BEFORE INSERT ON settlement
      WHEN NEW.day < (SELECT open_month || '-01' FROM household WHERE id = 1)
      BEGIN SELECT RAISE(ABORT, 'day lies before the open month'); END;
      CREATE TRIGGER settlement_day_update BEFORE UPDATE ON settlement
      WHEN NEW.day < (SELECT open_month || '-01' FROM household WHERE id = 1)
        OR OLD.day < (SELECT open_month || '-01' FROM household WHERE id = 1)
      BEGIN SELECT RAISE(ABORT, 'day lies before the open month'); END;
    `,
  },
];
