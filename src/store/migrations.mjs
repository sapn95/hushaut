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
  {
    version: 3,
    // Households. SQLite cannot drop a UNIQUE or a CHECK (id = 1), so the
    // three tables that carry them are rebuilt, and dropping a parent table
    // needs the foreign keys off: `rebuild` tells migrate() to do that around
    // the transaction. Ids of members, expenses and settlements do not change.
    rebuild: true,
    sql: `
      -- The triggers and indexes of migration 2 name household id 1. Drop them first:
      -- RENAME refuses a schema that holds a trigger on a table that is gone.
      DROP TRIGGER expense_day_insert;
      DROP TRIGGER expense_day_update;
      DROP TRIGGER settlement_day_insert;
      DROP TRIGGER settlement_day_update;
      DROP INDEX expense_day;
      DROP INDEX settlement_day;

      -- household: no CHECK (id = 1), and a name. 'Home' is what the existing
      -- household is called until an admin renames it.
      CREATE TABLE household_new (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
        start_month TEXT NOT NULL CHECK (start_month GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]'),
        open_month TEXT NOT NULL CHECK (open_month GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]' AND open_month >= start_month),
        created_at TEXT NOT NULL
      ) STRICT;
      INSERT INTO household_new (id, name, start_month, open_month, created_at)
        SELECT id, 'Home', start_month, open_month, created_at FROM household;
      -- A database whose members exist but whose household row was never made.
      INSERT INTO household_new (id, name, start_month, open_month, created_at)
        SELECT 1, 'Home', strftime('%Y-%m', 'now'), strftime('%Y-%m', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE NOT EXISTS (SELECT 1 FROM household) AND EXISTS (SELECT 1 FROM member);
      DROP TABLE household;
      ALTER TABLE household_new RENAME TO household;

      -- member: short code unique per household, a household and a role.
      -- The role is checked in code (lists grow), like category and way.
      CREATE TABLE member_new (
        id INTEGER PRIMARY KEY,
        household_id INTEGER NOT NULL REFERENCES household(id),
        name TEXT NOT NULL,
        short TEXT NOT NULL,
        language TEXT NOT NULL CHECK (language IN ('de','en')),
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
        role TEXT NOT NULL DEFAULT 'member',
        version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        UNIQUE (household_id, short)
      ) STRICT;
      INSERT INTO member_new (id, household_id, name, short, language, active, role, version, created_at)
        SELECT id, 1, name, short, language, active, 'member', version, created_at FROM member;
      DROP TABLE member;
      ALTER TABLE member_new RENAME TO member;
      -- An empty household (the row init made on a fresh start) is not kept.
      DELETE FROM household WHERE NOT EXISTS (SELECT 1 FROM member);

      -- member_email: one address once per household; an id that is never handed
      -- out again, so a button on a stale page cannot remove a newer address.
      -- A member may have several addresses (a Google and a GitHub one).
      CREATE TABLE member_email_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        household_id INTEGER NOT NULL REFERENCES household(id),
        email TEXT NOT NULL,
        member_id INTEGER NOT NULL REFERENCES member(id),
        UNIQUE (household_id, email)
      ) STRICT;
      INSERT INTO member_email_new (household_id, email, member_id)
        SELECT 1, email, member_id FROM member_email ORDER BY member_id, email;
      DROP TABLE member_email;
      ALTER TABLE member_email_new RENAME TO member_email;
      CREATE INDEX member_email_address ON member_email(email);
      CREATE INDEX member_email_member ON member_email(member_id);

      -- The bookings. DEFAULT 1 is the migration's; no REFERENCES because SQLite
      -- refuses a NOT NULL default on a new foreign key column. The triggers below
      -- hold the line: a write that forgets the household lands in household 1 with
      -- a member of another one, and is refused.
      ALTER TABLE expense ADD COLUMN household_id INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE settlement ADD COLUMN household_id INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE carry ADD COLUMN household_id INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE op ADD COLUMN household_id INTEGER NOT NULL DEFAULT 1;
      CREATE INDEX expense_household_day ON expense(household_id, day);
      CREATE INDEX settlement_household_day ON settlement(household_id, day);
      CREATE INDEX op_household ON op(household_id, id);

      -- The first household's admin: the member with the lowest id who has a
      -- sign-in and is active. A database where nobody has one gets no admin; the
      -- app cannot make that state, only a hand edit can.
      UPDATE member SET role = 'admin'
       WHERE id = (SELECT MIN(m.id) FROM member m
                    WHERE m.active = 1 AND EXISTS (SELECT 1 FROM member_email e WHERE e.member_id = m.id));

      -- The day lock, now per household.
      CREATE TRIGGER expense_day_insert BEFORE INSERT ON expense
      WHEN NEW.day < (SELECT open_month || '-01' FROM household WHERE id = NEW.household_id)
      BEGIN SELECT RAISE(ABORT, 'day lies before the open month'); END;
      CREATE TRIGGER expense_day_update BEFORE UPDATE ON expense
      WHEN NEW.day < (SELECT open_month || '-01' FROM household WHERE id = NEW.household_id)
        OR OLD.day < (SELECT open_month || '-01' FROM household WHERE id = NEW.household_id)
      BEGIN SELECT RAISE(ABORT, 'day lies before the open month'); END;
      CREATE TRIGGER settlement_day_insert BEFORE INSERT ON settlement
      WHEN NEW.day < (SELECT open_month || '-01' FROM household WHERE id = NEW.household_id)
      BEGIN SELECT RAISE(ABORT, 'day lies before the open month'); END;
      CREATE TRIGGER settlement_day_update BEFORE UPDATE ON settlement
      WHEN NEW.day < (SELECT open_month || '-01' FROM household WHERE id = NEW.household_id)
        OR OLD.day < (SELECT open_month || '-01' FROM household WHERE id = NEW.household_id)
      BEGIN SELECT RAISE(ABORT, 'day lies before the open month'); END;

      -- No row points across households. IS NOT so that a missing member (NULL)
      -- counts as different. A row never changes its household.
      CREATE TRIGGER member_has_household BEFORE INSERT ON member
      WHEN NOT EXISTS (SELECT 1 FROM household WHERE id = NEW.household_id)
      BEGIN SELECT RAISE(ABORT, 'member needs a household'); END;
      CREATE TRIGGER member_household_fixed BEFORE UPDATE OF household_id ON member
      WHEN NEW.household_id <> OLD.household_id
      BEGIN SELECT RAISE(ABORT, 'a member stays in its household'); END;

      CREATE TRIGGER member_email_household_insert BEFORE INSERT ON member_email
      WHEN NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'sign-in is for a member of another household'); END;
      CREATE TRIGGER member_email_household_update BEFORE UPDATE OF household_id, member_id ON member_email
      WHEN NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'sign-in is for a member of another household'); END;

      CREATE TRIGGER expense_household_insert BEFORE INSERT ON expense
      WHEN NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.paid_by)
      BEGIN SELECT RAISE(ABORT, 'payer is in another household'); END;
      CREATE TRIGGER expense_household_update BEFORE UPDATE ON expense
      WHEN NEW.household_id <> OLD.household_id
        OR NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.paid_by)
      BEGIN SELECT RAISE(ABORT, 'payer is in another household'); END;

      CREATE TRIGGER share_household BEFORE INSERT ON share
      WHEN (SELECT household_id FROM member WHERE id = NEW.member_id)
           IS NOT (SELECT household_id FROM expense WHERE id = NEW.expense_id)
      BEGIN SELECT RAISE(ABORT, 'share is for a member of another household'); END;

      -- A share is moved to another member or expense by an UPDATE as well.
      CREATE TRIGGER share_household_update BEFORE UPDATE OF member_id, expense_id ON share
      WHEN (SELECT household_id FROM member WHERE id = NEW.member_id)
           IS NOT (SELECT household_id FROM expense WHERE id = NEW.expense_id)
      BEGIN SELECT RAISE(ABORT, 'share is for a member of another household'); END;

      -- The author of a booking is a member of its household. NULL is the
      -- system and stays valid.
      CREATE TRIGGER expense_author_insert BEFORE INSERT ON expense
      WHEN NEW.created_by IS NOT NULL
        AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.created_by)
      BEGIN SELECT RAISE(ABORT, 'author is in another household'); END;
      CREATE TRIGGER expense_author_update BEFORE UPDATE OF created_by, household_id ON expense
      WHEN NEW.created_by IS NOT NULL
        AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.created_by)
      BEGIN SELECT RAISE(ABORT, 'author is in another household'); END;
      CREATE TRIGGER settlement_author_insert BEFORE INSERT ON settlement
      WHEN NEW.created_by IS NOT NULL
        AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.created_by)
      BEGIN SELECT RAISE(ABORT, 'author is in another household'); END;
      CREATE TRIGGER settlement_author_update BEFORE UPDATE OF created_by, household_id ON settlement
      WHEN NEW.created_by IS NOT NULL
        AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.created_by)
      BEGIN SELECT RAISE(ABORT, 'author is in another household'); END;

      CREATE TRIGGER settlement_household_insert BEFORE INSERT ON settlement
      WHEN NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.from_member)
        OR NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.to_member)
      BEGIN SELECT RAISE(ABORT, 'settlement crosses households'); END;
      CREATE TRIGGER settlement_household_update BEFORE UPDATE ON settlement
      WHEN NEW.household_id <> OLD.household_id
        OR NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.from_member)
        OR NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.to_member)
      BEGIN SELECT RAISE(ABORT, 'settlement crosses households'); END;

      CREATE TRIGGER carry_household_insert BEFORE INSERT ON carry
      WHEN NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'carry is for a member of another household'); END;
      CREATE TRIGGER carry_household_update BEFORE UPDATE OF household_id, member_id ON carry
      WHEN NEW.household_id IS NOT OLD.household_id
        OR NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'carry is for a member of another household'); END;

      -- A history row belongs to a household that exists, and its actor is not
      -- a member of another one. The system (NULL) and a person who is gone
      -- (no foreign key, on purpose) stay valid.
      CREATE TRIGGER op_has_household BEFORE INSERT ON op
      WHEN NOT EXISTS (SELECT 1 FROM household WHERE id = NEW.household_id)
      BEGIN SELECT RAISE(ABORT, 'history needs a household'); END;
      CREATE TRIGGER op_actor_household BEFORE INSERT ON op
      WHEN NEW.member_id IN (SELECT id FROM member WHERE household_id <> NEW.household_id)
      BEGIN SELECT RAISE(ABORT, 'history actor is in another household'); END;
    `,
  },
  {
    version: 4,
    // The calendar (0.4.0). The tables are new, so no row is migrated. Every
    // table names its household and carries triggers that refuse a row which
    // points at a member of another one, as the bookings do. The repetition
    // list is checked in code: it will grow, and SQLite cannot alter a CHECK.
    // "day IS date(day)" and not "=": for a text that is no date, date() is
    // NULL, and a CHECK that evaluates to NULL passes. The end day is
    // inclusive, because a person says "Monday to Wednesday". Times are
    // wall-clock values in the household's zone, so a weekly 07:00 stays at
    // 07:00 over a clock change.
    sql: `
      CREATE TABLE event (
        id INTEGER PRIMARY KEY,
        household_id INTEGER NOT NULL REFERENCES household(id),
        title TEXT NOT NULL,
        place TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        start_day TEXT NOT NULL CHECK (start_day IS date(start_day)),
        start_time TEXT CHECK (start_time IS NULL OR start_time GLOB '[0-2][0-9]:[0-5][0-9]'),
        end_day TEXT NOT NULL CHECK (end_day IS date(end_day) AND end_day >= start_day),
        end_time TEXT CHECK (end_time IS NULL OR end_time GLOB '[0-2][0-9]:[0-5][0-9]'),
        recurrence TEXT NOT NULL DEFAULT 'none',
        recur_until TEXT CHECK (recur_until IS NULL OR recur_until IS date(recur_until)),
        version INTEGER NOT NULL DEFAULT 1,
        client_id TEXT,
        created_by INTEGER REFERENCES member(id),
        created_at TEXT NOT NULL,
        deleted_at TEXT,
        CHECK ((start_time IS NULL) = (end_time IS NULL))
      ) STRICT;
      CREATE UNIQUE INDEX event_client ON event(created_by, client_id) WHERE client_id IS NOT NULL;
      CREATE INDEX event_range ON event(household_id, start_day);

      -- Who an event concerns. No row at all means everybody, so a member who
      -- joins later sees the event too.
      CREATE TABLE event_member (
        household_id INTEGER NOT NULL REFERENCES household(id),
        event_id INTEGER NOT NULL REFERENCES event(id),
        member_id INTEGER NOT NULL REFERENCES member(id),
        PRIMARY KEY (event_id, member_id)
      ) STRICT;
      CREATE INDEX event_member_member ON event_member(member_id);

      -- One subscription link per member. Only the SHA-256 of the secret is
      -- kept, so the database cannot show a link again.
      CREATE TABLE cal_feed (
        household_id INTEGER NOT NULL REFERENCES household(id),
        member_id INTEGER NOT NULL REFERENCES member(id),
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        PRIMARY KEY (household_id, member_id)
      ) STRICT;

      -- No row points across households. IS NOT so that a missing member
      -- (NULL) counts as different. NULL in created_by is the system.
      CREATE TRIGGER event_author_insert BEFORE INSERT ON event
      WHEN NEW.created_by IS NOT NULL
        AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.created_by)
      BEGIN SELECT RAISE(ABORT, 'event author is in another household'); END;
      CREATE TRIGGER event_author_update BEFORE UPDATE ON event
      WHEN NEW.household_id IS NOT OLD.household_id
        OR (NEW.created_by IS NOT NULL
            AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.created_by))
      BEGIN SELECT RAISE(ABORT, 'event author is in another household'); END;

      CREATE TRIGGER event_member_household_insert BEFORE INSERT ON event_member
      WHEN NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
        OR NEW.household_id IS NOT (SELECT household_id FROM event WHERE id = NEW.event_id)
      BEGIN SELECT RAISE(ABORT, 'event concerns a member of another household'); END;
      CREATE TRIGGER event_member_household_update BEFORE UPDATE OF household_id, event_id, member_id ON event_member
      WHEN NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
        OR NEW.household_id IS NOT (SELECT household_id FROM event WHERE id = NEW.event_id)
      BEGIN SELECT RAISE(ABORT, 'event concerns a member of another household'); END;

      CREATE TRIGGER cal_feed_household_insert BEFORE INSERT ON cal_feed
      WHEN NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'feed is for a member of another household'); END;
      CREATE TRIGGER cal_feed_household_update BEFORE UPDATE OF household_id, member_id ON cal_feed
      WHEN NEW.household_id IS NOT OLD.household_id
        OR NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'feed is for a member of another household'); END;
    `,
  },
];
