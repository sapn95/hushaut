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
  {
    version: 5,
    // Periods, stays and repeating entries (0.5.0). Existing rows are not
    // rewritten: a member gets no stay (there from the start, still there), an
    // expense no period, a share no `days`, and no booking a link to an entry.
    // A 0.4.0 database keeps its rows and its balance. The pair rules are
    // triggers, because the CHECK of an added column cannot see the other one.
    sql: `
      ALTER TABLE member ADD COLUMN moved_in TEXT CHECK (moved_in IS NULL OR moved_in IS date(moved_in));
      ALTER TABLE member ADD COLUMN moved_out TEXT CHECK (moved_out IS NULL OR moved_out IS date(moved_out));
      ALTER TABLE expense ADD COLUMN period_from TEXT CHECK (period_from IS NULL OR period_from IS date(period_from));
      ALTER TABLE expense ADD COLUMN period_to TEXT CHECK (period_to IS NULL OR period_to IS date(period_to));
      ALTER TABLE share ADD COLUMN days INTEGER CHECK (days IS NULL OR days >= 0);
      -- The stay of the member as it was when a period expense was booked. The
      -- months of a period are cut from these two, never from the member's
      -- stay as it is now, so correcting a stay cannot move old costs.
      ALTER TABLE share ADD COLUMN stay_in TEXT CHECK (stay_in IS NULL OR stay_in IS date(stay_in));
      ALTER TABLE share ADD COLUMN stay_out TEXT CHECK (stay_out IS NULL OR stay_out IS date(stay_out));

      CREATE TRIGGER member_stay_insert BEFORE INSERT ON member
      WHEN NEW.moved_in > NEW.moved_out
      BEGIN SELECT RAISE(ABORT, 'member stay is wrong'); END;
      CREATE TRIGGER member_stay_update BEFORE UPDATE OF moved_in, moved_out ON member
      WHEN NEW.moved_in > NEW.moved_out
      BEGIN SELECT RAISE(ABORT, 'member stay is wrong'); END;
      CREATE TRIGGER expense_period_insert BEFORE INSERT ON expense
      WHEN (NEW.period_from IS NULL) <> (NEW.period_to IS NULL) OR NEW.period_from > NEW.period_to
      BEGIN SELECT RAISE(ABORT, 'expense period is wrong'); END;
      CREATE TRIGGER expense_period_update BEFORE UPDATE OF period_from, period_to ON expense
      WHEN (NEW.period_from IS NULL) <> (NEW.period_to IS NULL) OR NEW.period_from > NEW.period_to
      BEGIN SELECT RAISE(ABORT, 'expense period is wrong'); END;

      -- A repeating entry: the rent, or a flatmate's standing order. One table
      -- for both kinds, the columns of the other kind empty. The lists (category,
      -- way) are checked in code, as for the bookings. NULL in created_by is the system.
      CREATE TABLE repeating (
        id INTEGER PRIMARY KEY,
        household_id INTEGER NOT NULL REFERENCES household(id),
        kind TEXT NOT NULL CHECK (kind IN ('expense', 'settlement')),
        purpose TEXT NOT NULL DEFAULT '',
        amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 10000000),
        category TEXT,
        paid_by INTEGER REFERENCES member(id),
        split TEXT CHECK (split IS NULL OR json_valid(split)),
        from_member INTEGER REFERENCES member(id),
        to_member INTEGER REFERENCES member(id),
        way TEXT,
        first_day TEXT NOT NULL CHECK (first_day IS date(first_day)),
        last_day TEXT CHECK (last_day IS NULL OR (last_day IS date(last_day) AND last_day >= first_day)),
        day_of_month INTEGER NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
        interval_months INTEGER NOT NULL DEFAULT 1 CHECK (interval_months IN (1, 2, 3, 4, 6, 12)),
        paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
        skip_before TEXT CHECK (skip_before IS NULL OR skip_before IS date(skip_before)),
        ended_at TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        client_id TEXT,
        created_by INTEGER REFERENCES member(id),
        created_at TEXT NOT NULL,
        CHECK (
          (kind = 'expense' AND category IS NOT NULL AND paid_by IS NOT NULL AND split IS NOT NULL
            AND from_member IS NULL AND to_member IS NULL AND way IS NULL)
          OR (kind = 'settlement' AND from_member IS NOT NULL AND to_member IS NOT NULL AND way IS NOT NULL
            AND from_member <> to_member AND category IS NULL AND paid_by IS NULL AND split IS NULL)
        )
      ) STRICT;
      CREATE UNIQUE INDEX repeating_client ON repeating(created_by, client_id) WHERE client_id IS NOT NULL;
      CREATE INDEX repeating_household ON repeating(household_id, id);

      -- The link from a booking to its entry. One booking per entry and due
      -- day, in SQL: the unique index below refuses a second one, whoever
      -- writes it. A deleted booking keeps its slot, so it is not booked again.
      ALTER TABLE expense ADD COLUMN repeating_id INTEGER REFERENCES repeating(id);
      ALTER TABLE expense ADD COLUMN due_day TEXT CHECK (due_day IS NULL OR due_day IS date(due_day));
      ALTER TABLE settlement ADD COLUMN repeating_id INTEGER REFERENCES repeating(id);
      ALTER TABLE settlement ADD COLUMN due_day TEXT CHECK (due_day IS NULL OR due_day IS date(due_day));
      CREATE UNIQUE INDEX expense_repeat_due ON expense(repeating_id, due_day) WHERE repeating_id IS NOT NULL;
      CREATE UNIQUE INDEX settlement_repeat_due ON settlement(repeating_id, due_day) WHERE repeating_id IS NOT NULL;

      -- No row points across households. IS NOT so that a missing row (NULL)
      -- counts as different.
      CREATE TRIGGER repeating_household_insert BEFORE INSERT ON repeating
      WHEN NOT EXISTS (SELECT 1 FROM household WHERE id = NEW.household_id)
        OR (NEW.paid_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.paid_by))
        OR (NEW.from_member IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.from_member))
        OR (NEW.to_member IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.to_member))
        OR (NEW.created_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.created_by))
      BEGIN SELECT RAISE(ABORT, 'repeating entry crosses households'); END;
      CREATE TRIGGER repeating_household_update BEFORE UPDATE ON repeating
      WHEN NEW.household_id IS NOT OLD.household_id OR NEW.kind IS NOT OLD.kind
        OR (NEW.paid_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.paid_by))
        OR (NEW.from_member IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.from_member))
        OR (NEW.to_member IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.to_member))
        OR (NEW.created_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.created_by))
      BEGIN SELECT RAISE(ABORT, 'repeating entry crosses households'); END;

      CREATE TRIGGER expense_repeating_insert BEFORE INSERT ON expense
      WHEN (NEW.repeating_id IS NULL) <> (NEW.due_day IS NULL)
        OR (NEW.repeating_id IS NOT NULL
            AND NEW.household_id IS NOT (SELECT household_id FROM repeating WHERE id = NEW.repeating_id AND kind = 'expense'))
      BEGIN SELECT RAISE(ABORT, 'booking and repeating entry do not fit'); END;
      CREATE TRIGGER expense_repeating_update BEFORE UPDATE OF repeating_id, due_day, household_id ON expense
      WHEN (NEW.repeating_id IS NULL) <> (NEW.due_day IS NULL)
        OR (NEW.repeating_id IS NOT NULL
            AND NEW.household_id IS NOT (SELECT household_id FROM repeating WHERE id = NEW.repeating_id AND kind = 'expense'))
      BEGIN SELECT RAISE(ABORT, 'booking and repeating entry do not fit'); END;
      CREATE TRIGGER settlement_repeating_insert BEFORE INSERT ON settlement
      WHEN (NEW.repeating_id IS NULL) <> (NEW.due_day IS NULL)
        OR (NEW.repeating_id IS NOT NULL
            AND NEW.household_id IS NOT (SELECT household_id FROM repeating WHERE id = NEW.repeating_id AND kind = 'settlement'))
      BEGIN SELECT RAISE(ABORT, 'booking and repeating entry do not fit'); END;
      CREATE TRIGGER settlement_repeating_update BEFORE UPDATE OF repeating_id, due_day, household_id ON settlement
      WHEN (NEW.repeating_id IS NULL) <> (NEW.due_day IS NULL)
        OR (NEW.repeating_id IS NOT NULL
            AND NEW.household_id IS NOT (SELECT household_id FROM repeating WHERE id = NEW.repeating_id AND kind = 'settlement'))
      BEGIN SELECT RAISE(ABORT, 'booking and repeating entry do not fit'); END;
    `,
  },
  {
    version: 6,
    // Rent paid in advance, a weekend rule and pictures (0.6.0). A repeating expense may say
    // which time each booking is for: its own calendar month ('same') or the
    // one after ('next'). NULL is what 0.5.0 did, a booking without a period,
    // so no existing row changes and the balance stays. The column holds
    // expenses only, which a CHECK of an added column cannot see, so a trigger
    // says it.
    //
    // A weekend rule: what an entry does when its due day is a Saturday or a
    // Sunday. 'on' is what every entry did, so the default moves nothing. The
    // booking is still keyed by the nominal due day (due_day), whatever the
    // rule says, so a rule changed later cannot book a due day twice.
    //
    // A member's picture is a table of its own, so that the member rows that
    // every page reads stay small. The bytes are what the browser sent after
    // it scaled them to 256 pixels, at most 100 KiB: the store refuses more.
    // The type is one of the three the program sniffs from the magic bytes,
    // never what the browser declared. `etag` is a digest of the bytes, which
    // a page puts in the picture's address so that a new picture shows at once.
    sql: `
      ALTER TABLE repeating ADD COLUMN period_of TEXT CHECK (period_of IS NULL OR period_of IN ('same', 'next'));
      ALTER TABLE repeating ADD COLUMN weekend TEXT NOT NULL DEFAULT 'on' CHECK (weekend IN ('on', 'before', 'after'));
      CREATE TRIGGER repeating_period_of_insert BEFORE INSERT ON repeating
      WHEN NEW.period_of IS NOT NULL AND NEW.kind <> 'expense'
      BEGIN SELECT RAISE(ABORT, 'only an expense has a period'); END;
      CREATE TRIGGER repeating_period_of_update BEFORE UPDATE OF period_of, kind ON repeating
      WHEN NEW.period_of IS NOT NULL AND NEW.kind <> 'expense'
      BEGIN SELECT RAISE(ABORT, 'only an expense has a period'); END;

      CREATE TABLE member_picture (
        household_id INTEGER NOT NULL REFERENCES household(id),
        member_id INTEGER NOT NULL REFERENCES member(id),
        type TEXT NOT NULL CHECK (type IN ('image/jpeg', 'image/png', 'image/webp')),
        bytes BLOB NOT NULL CHECK (length(bytes) BETWEEN 12 AND 102400),
        etag TEXT NOT NULL CHECK (length(etag) = 16),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (household_id, member_id)
      ) STRICT;
      -- A member has one picture, whichever household the row claims.
      CREATE UNIQUE INDEX member_picture_member ON member_picture(member_id);

      -- No row points across households. IS NOT so that a missing member
      -- (NULL) counts as different.
      CREATE TRIGGER member_picture_household_insert BEFORE INSERT ON member_picture
      WHEN NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'picture is for a member of another household'); END;
      CREATE TRIGGER member_picture_household_update BEFORE UPDATE OF household_id, member_id ON member_picture
      WHEN NEW.household_id IS NOT OLD.household_id
        OR NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'picture is for a member of another household'); END;
    `,
  },  {
    version: 7,
    // Budgets and the sign-in picture (0.7.0).
    //
    // A budget is a monthly amount for one category, from a month on. One row
    // per category and month it starts in; the budget of a month is the row
    // with the latest start month not after it, so a raise in March does not
    // rewrite January and nothing existing is touched. An amount of 0 says
    // "no budget from this month on", which is how a category loses its
    // budget again without deleting the history of it. `version` is one
    // counter per category: every write sets the written row to the highest
    // version of the category plus one, and the writer must have seen that
    // highest version, which is the optimistic check. The category list is
    // checked in code, as for the bookings.
    //
    // The sign-in picture is kept apart from the member's own upload, so the
    // upload wins when it exists and removing it falls back to this one. The
    // row also remembers when the sign-in was last asked (`checked_at`), so a
    // restart does not ask again within the day. `bytes` is empty while the
    // identity provider has no picture to offer. A member can switch the
    // sign-in picture off for themselves (`member.signin_picture`).
    sql: `
      CREATE TABLE budget (
        household_id INTEGER NOT NULL REFERENCES household(id),
        category TEXT NOT NULL,
        from_month TEXT NOT NULL CHECK (from_month GLOB '[2-9][0-9][0-9][0-9]-[01][0-9]' AND substr(from_month, 6, 2) BETWEEN '01' AND '12'),
        amount INTEGER NOT NULL CHECK (amount BETWEEN 0 AND 10000000),
        version INTEGER NOT NULL CHECK (version >= 1),
        set_by INTEGER REFERENCES member(id),
        set_at TEXT NOT NULL,
        PRIMARY KEY (household_id, category, from_month)
      ) STRICT;

      CREATE TRIGGER budget_household_insert BEFORE INSERT ON budget
      WHEN NOT EXISTS (SELECT 1 FROM household WHERE id = NEW.household_id)
        OR (NEW.set_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.set_by))
      BEGIN SELECT RAISE(ABORT, 'budget crosses households'); END;
      CREATE TRIGGER budget_household_update BEFORE UPDATE ON budget
      WHEN NEW.household_id IS NOT OLD.household_id
        OR (NEW.set_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.set_by))
      BEGIN SELECT RAISE(ABORT, 'budget crosses households'); END;

      ALTER TABLE member ADD COLUMN signin_picture INTEGER NOT NULL DEFAULT 1 CHECK (signin_picture IN (0, 1));

      CREATE TABLE member_signin_picture (
        household_id INTEGER NOT NULL REFERENCES household(id),
        member_id INTEGER NOT NULL REFERENCES member(id),
        type TEXT CHECK (type IS NULL OR type IN ('image/jpeg', 'image/png', 'image/webp')),
        bytes BLOB CHECK (bytes IS NULL OR length(bytes) BETWEEN 12 AND 102400),
        etag TEXT CHECK (etag IS NULL OR length(etag) = 16),
        checked_at TEXT NOT NULL,
        PRIMARY KEY (household_id, member_id),
        CHECK ((type IS NULL) = (bytes IS NULL) AND (bytes IS NULL) = (etag IS NULL))
      ) STRICT;
      CREATE UNIQUE INDEX member_signin_picture_member ON member_signin_picture(member_id);

      CREATE TRIGGER member_signin_picture_household_insert BEFORE INSERT ON member_signin_picture
      WHEN NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'picture is for a member of another household'); END;
      CREATE TRIGGER member_signin_picture_household_update BEFORE UPDATE OF household_id, member_id ON member_signin_picture
      WHEN NEW.household_id IS NOT OLD.household_id
        OR NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'picture is for a member of another household'); END;
    `,
  },
  {
    version: 8,
    // Calendar categories and left-out days (0.9.0).
    //
    // `category` is one of a fixed list that is checked in code, as the
    // repetition is; every event that exists keeps its columns and gets
    // 'other'. `event_skip` holds the days of a repeating event on which it does not
    // take place: one row per event and occurrence start day, with an optional
    // short reason. The day is the start day of the occurrence it leaves out,
    // so it is a wall-clock day like every day the calendar stores. A row
    // never points at an event of another household.
    sql: `
      ALTER TABLE event ADD COLUMN category TEXT NOT NULL DEFAULT 'other';

      CREATE TABLE event_skip (
        household_id INTEGER NOT NULL REFERENCES household(id),
        event_id INTEGER NOT NULL REFERENCES event(id),
        day TEXT NOT NULL CHECK (day IS date(day)),
        reason TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (event_id, day)
      ) STRICT;

      CREATE TRIGGER event_skip_household_insert BEFORE INSERT ON event_skip
      WHEN NEW.household_id IS NOT (SELECT household_id FROM event WHERE id = NEW.event_id)
      BEGIN SELECT RAISE(ABORT, 'a left-out day is for an event of another household'); END;
      CREATE TRIGGER event_skip_household_update BEFORE UPDATE OF household_id, event_id ON event_skip
      WHEN NEW.household_id IS NOT (SELECT household_id FROM event WHERE id = NEW.event_id)
      BEGIN SELECT RAISE(ABORT, 'a left-out day is for an event of another household'); END;
    `,
  },
  {
    version: 9,
    // The shopping list (0.10.0).
    //
    // One row per thing to buy. `text` is what is on the list, `note` a
    // quantity or a remark. An item is open until somebody checks it (`done`,
    // with who and when) and is taken off the list by `removed`, a soft
    // delete: the row stays, so that an undo and the history have something
    // to point at. `version` is the optimistic counter, raised by every
    // write. The limits of the text are checked in code as well; the CHECKs
    // are the bounds that will hold for good. A row never names a member of
    // another household.
    sql: `
      CREATE TABLE list_item (
        id INTEGER PRIMARY KEY,
        household_id INTEGER NOT NULL REFERENCES household(id),
        text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 200),
        note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 200),
        added_by INTEGER REFERENCES member(id),
        created_at TEXT NOT NULL,
        done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
        done_by INTEGER REFERENCES member(id),
        done_at TEXT,
        removed INTEGER NOT NULL DEFAULT 0 CHECK (removed IN (0, 1)),
        removed_at TEXT,
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        CHECK ((done = 1) = (done_at IS NOT NULL)),
        CHECK ((removed = 1) = (removed_at IS NOT NULL))
      ) STRICT;
      CREATE INDEX list_item_household ON list_item(household_id, removed, done);

      CREATE TRIGGER list_item_household_insert BEFORE INSERT ON list_item
      WHEN NOT EXISTS (SELECT 1 FROM household WHERE id = NEW.household_id)
        OR (NEW.added_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.added_by))
        OR (NEW.done_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.done_by))
      BEGIN SELECT RAISE(ABORT, 'list item crosses households'); END;
      CREATE TRIGGER list_item_household_update BEFORE UPDATE ON list_item
      WHEN NEW.household_id IS NOT OLD.household_id
        OR (NEW.added_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.added_by))
        OR (NEW.done_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.done_by))
      BEGIN SELECT RAISE(ABORT, 'list item crosses households'); END;
    `,
  },
  {
    version: 10,
    // The month close (0.12.0). The lock of a closed month reaches what the
    // day triggers of migration 2 did not: a share of an expense that lies
    // before the open month cannot be added, changed or removed, and a carry
    // row for a month before the open one is part of the closed books too.
    // Closing writes the carry of the next month, which lies after the open
    // one at that moment, and reopening removes the carry of the open month.
    sql: `
      CREATE TRIGGER share_closed_insert BEFORE INSERT ON share
      WHEN (SELECT e.day FROM expense e WHERE e.id = NEW.expense_id)
         < (SELECT h.open_month || '-01' FROM expense e JOIN household h ON h.id = e.household_id WHERE e.id = NEW.expense_id)
      BEGIN SELECT RAISE(ABORT, 'a share of an expense before the open month cannot be added'); END;
      CREATE TRIGGER share_closed_update BEFORE UPDATE ON share
      WHEN (SELECT e.day FROM expense e WHERE e.id = NEW.expense_id)
         < (SELECT h.open_month || '-01' FROM expense e JOIN household h ON h.id = e.household_id WHERE e.id = NEW.expense_id)
        OR (SELECT e.day FROM expense e WHERE e.id = OLD.expense_id)
         < (SELECT h.open_month || '-01' FROM expense e JOIN household h ON h.id = e.household_id WHERE e.id = OLD.expense_id)
      BEGIN SELECT RAISE(ABORT, 'a share of an expense before the open month cannot be changed'); END;
      CREATE TRIGGER share_closed_delete BEFORE DELETE ON share
      WHEN (SELECT e.day FROM expense e WHERE e.id = OLD.expense_id)
         < (SELECT h.open_month || '-01' FROM expense e JOIN household h ON h.id = e.household_id WHERE e.id = OLD.expense_id)
      BEGIN SELECT RAISE(ABORT, 'a share of an expense before the open month cannot be removed'); END;

      CREATE TRIGGER carry_closed_insert BEFORE INSERT ON carry
      WHEN NEW.month < (SELECT open_month FROM household WHERE id = NEW.household_id)
      BEGIN SELECT RAISE(ABORT, 'a carry for a month before the open month cannot be added'); END;
      CREATE TRIGGER carry_closed_update BEFORE UPDATE ON carry
      WHEN NEW.month < (SELECT open_month FROM household WHERE id = NEW.household_id)
        OR OLD.month < (SELECT open_month FROM household WHERE id = OLD.household_id)
      BEGIN SELECT RAISE(ABORT, 'a carry for a month before the open month cannot be changed'); END;
      CREATE TRIGGER carry_closed_delete BEFORE DELETE ON carry
      WHEN OLD.month < (SELECT open_month FROM household WHERE id = OLD.household_id)
      BEGIN SELECT RAISE(ABORT, 'a carry for a month before the open month cannot be removed'); END;
    `,
  },
  {
    version: 11,
    // Chores, waste collection days and the household notes (0.13.0).
    //
    // A chore is a name and a rotation. The rotation is never stored per week:
    // `chore_member` holds the order of the people and the weeks they are in it
    // (`from_week` up to, not including, `to_week`; `to_week` empty means still
    // in), and who has a week is worked out from that and `start_week` (ADR 11).
    // A change of the order or of the people closes the old rows and opens new
    // ones from the next week, so no week that has passed is worked out
    // differently afterwards. A week is its Monday, so every week column must
    // be one. `chore_week` is the one row a week may have: ticked, handed over
    // or skipped, each with who and when; a skipped week has neither of the
    // other two. `chore.deleted_at` is the soft delete, as for an event.
    //
    // `waste` is a collection day entered by hand: a kind from a fixed list
    // (checked in code, so it can grow), a free label for the kind "other", the
    // first day, and for a repeating one the number of weeks between two days
    // and the last day. `household_note` is one text per household with the
    // version and who changed it last. Every row names a household, and a
    // trigger refuses a member of another household in any column.
    sql: `
      CREATE TABLE chore (
        id INTEGER PRIMARY KEY,
        household_id INTEGER NOT NULL REFERENCES household(id),
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
        note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 400),
        start_week TEXT NOT NULL CHECK (start_week IS date(start_week) AND strftime('%w', start_week) = '1'),
        paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
        deleted_at TEXT,
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        created_by INTEGER REFERENCES member(id),
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX chore_household ON chore(household_id, deleted_at);

      CREATE TRIGGER chore_household_insert BEFORE INSERT ON chore
      WHEN NOT EXISTS (SELECT 1 FROM household WHERE id = NEW.household_id)
        OR (NEW.created_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.created_by))
      BEGIN SELECT RAISE(ABORT, 'chore crosses households'); END;
      CREATE TRIGGER chore_household_update BEFORE UPDATE ON chore
      WHEN NEW.household_id IS NOT OLD.household_id
        OR (NEW.created_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.created_by))
      BEGIN SELECT RAISE(ABORT, 'chore crosses households'); END;

      CREATE TABLE chore_member (
        id INTEGER PRIMARY KEY,
        household_id INTEGER NOT NULL REFERENCES household(id),
        chore_id INTEGER NOT NULL REFERENCES chore(id),
        member_id INTEGER NOT NULL REFERENCES member(id),
        position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 99),
        from_week TEXT NOT NULL CHECK (from_week IS date(from_week) AND strftime('%w', from_week) = '1'),
        to_week TEXT CHECK (to_week IS NULL OR (to_week IS date(to_week) AND strftime('%w', to_week) = '1')),
        UNIQUE (chore_id, member_id, from_week),
        CHECK (to_week IS NULL OR to_week > from_week)
      ) STRICT;
      CREATE INDEX chore_member_chore ON chore_member(chore_id);
      CREATE INDEX chore_member_member ON chore_member(member_id);

      CREATE TRIGGER chore_member_household_insert BEFORE INSERT ON chore_member
      WHEN NEW.household_id IS NOT (SELECT household_id FROM chore WHERE id = NEW.chore_id)
        OR NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'chore member crosses households'); END;
      CREATE TRIGGER chore_member_household_update BEFORE UPDATE OF household_id, chore_id, member_id ON chore_member
      WHEN NEW.household_id IS NOT OLD.household_id
        OR NEW.household_id IS NOT (SELECT household_id FROM chore WHERE id = NEW.chore_id)
        OR NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'chore member crosses households'); END;

      CREATE TABLE chore_week (
        household_id INTEGER NOT NULL REFERENCES household(id),
        chore_id INTEGER NOT NULL REFERENCES chore(id),
        week TEXT NOT NULL CHECK (week IS date(week) AND strftime('%w', week) = '1'),
        done_by INTEGER REFERENCES member(id),
        done_at TEXT,
        handed_to INTEGER REFERENCES member(id),
        handed_by INTEGER REFERENCES member(id),
        handed_at TEXT,
        skipped_by INTEGER REFERENCES member(id),
        skipped_at TEXT,
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        PRIMARY KEY (chore_id, week),
        CHECK ((done_by IS NULL) = (done_at IS NULL)),
        CHECK ((handed_to IS NULL) = (handed_at IS NULL) AND (handed_by IS NULL) = (handed_at IS NULL)),
        CHECK ((skipped_by IS NULL) = (skipped_at IS NULL)),
        CHECK (skipped_at IS NULL OR (done_at IS NULL AND handed_at IS NULL))
      ) STRICT;

      CREATE TRIGGER chore_week_household_insert BEFORE INSERT ON chore_week
      WHEN NEW.household_id IS NOT (SELECT household_id FROM chore WHERE id = NEW.chore_id)
        OR (NEW.done_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.done_by))
        OR (NEW.handed_to IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.handed_to))
        OR (NEW.handed_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.handed_by))
        OR (NEW.skipped_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.skipped_by))
      BEGIN SELECT RAISE(ABORT, 'chore week crosses households'); END;
      CREATE TRIGGER chore_week_household_update BEFORE UPDATE ON chore_week
      WHEN NEW.household_id IS NOT OLD.household_id
        OR NEW.chore_id IS NOT OLD.chore_id
        OR (NEW.done_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.done_by))
        OR (NEW.handed_to IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.handed_to))
        OR (NEW.handed_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.handed_by))
        OR (NEW.skipped_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.skipped_by))
      BEGIN SELECT RAISE(ABORT, 'chore week crosses households'); END;

      CREATE TABLE waste (
        id INTEGER PRIMARY KEY,
        household_id INTEGER NOT NULL REFERENCES household(id),
        kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 20),
        label TEXT NOT NULL DEFAULT '' CHECK (length(label) <= 160),
        day TEXT NOT NULL CHECK (day IS date(day)),
        every_weeks INTEGER CHECK (every_weeks IS NULL OR every_weeks BETWEEN 1 AND 52),
        until_day TEXT CHECK (until_day IS NULL OR until_day IS date(until_day)),
        deleted_at TEXT,
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        created_by INTEGER REFERENCES member(id),
        created_at TEXT NOT NULL,
        CHECK (until_day IS NULL OR (every_weeks IS NOT NULL AND until_day >= day))
      ) STRICT;
      CREATE INDEX waste_household ON waste(household_id, deleted_at);

      CREATE TRIGGER waste_household_insert BEFORE INSERT ON waste
      WHEN NOT EXISTS (SELECT 1 FROM household WHERE id = NEW.household_id)
        OR (NEW.created_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.created_by))
      BEGIN SELECT RAISE(ABORT, 'waste day crosses households'); END;
      CREATE TRIGGER waste_household_update BEFORE UPDATE ON waste
      WHEN NEW.household_id IS NOT OLD.household_id
        OR (NEW.created_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.created_by))
      BEGIN SELECT RAISE(ABORT, 'waste day crosses households'); END;

      CREATE TABLE household_note (
        household_id INTEGER PRIMARY KEY REFERENCES household(id),
        body TEXT NOT NULL CHECK (length(body) <= 8000),
        version INTEGER NOT NULL CHECK (version >= 1),
        updated_by INTEGER REFERENCES member(id),
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TRIGGER household_note_household_insert BEFORE INSERT ON household_note
      WHEN NEW.updated_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.updated_by)
      BEGIN SELECT RAISE(ABORT, 'note crosses households'); END;
      CREATE TRIGGER household_note_household_update BEFORE UPDATE ON household_note
      WHEN NEW.household_id IS NOT OLD.household_id
        OR (NEW.updated_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.updated_by))
      BEGIN SELECT RAISE(ABORT, 'note crosses households'); END;
    `,
  },
  {
    version: 12,
    // Web Push (0.14.0).
    //
    // `push_subscription` is one browser of one member: the address of its push
    // service (`endpoint`, unique over the whole installation, because it names
    // one browser) and the two keys the browser made for it. An endpoint that
    // another member subscribes with is taken over by that member in the same
    // transaction, never shared (src/store/push.mjs). `failures` counts the
    // sends that failed since the last good one, `first_failure_at` is when
    // that run began; both are empty or zero together. The keys are secrets of
    // the browser: they are in the dump, which is the database, and in no
    // export.
    //
    // `push_kind` holds the kinds a member has switched on or off. A kind
    // without a row has its default (src/store/push.mjs), so the table stays
    // empty until somebody chooses. `push_due` is the claim on a chore
    // notification: one row per chore, week and stage, written before the
    // message is sent, so that the tick and a restart never send one twice (a
    // crash between the claim and the send loses a message, never repeats one).
    // `member_id` is who the claim was made for, so that a hand-over after it
    // gives the new holder their own message; it has no foreign key, because a
    // claim must never stop a member from being removed. Every row names a household, and a trigger refuses a member
    // or a chore of another household.
    sql: `
      CREATE TABLE push_subscription (
        id INTEGER PRIMARY KEY,
        household_id INTEGER NOT NULL REFERENCES household(id),
        member_id INTEGER NOT NULL REFERENCES member(id),
        endpoint TEXT NOT NULL UNIQUE CHECK (length(endpoint) BETWEEN 12 AND 1024),
        p256dh TEXT NOT NULL CHECK (length(p256dh) = 87),
        auth TEXT NOT NULL CHECK (length(auth) = 22),
        created_at TEXT NOT NULL,
        last_ok_at TEXT,
        failures INTEGER NOT NULL DEFAULT 0 CHECK (failures >= 0),
        first_failure_at TEXT,
        CHECK ((failures = 0) = (first_failure_at IS NULL))
      ) STRICT;
      CREATE INDEX push_subscription_member ON push_subscription(household_id, member_id);

      CREATE TRIGGER push_subscription_household_insert BEFORE INSERT ON push_subscription
      WHEN NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'push subscription crosses households'); END;
      CREATE TRIGGER push_subscription_household_update BEFORE UPDATE ON push_subscription
      WHEN NEW.household_id IS NOT OLD.household_id
        OR NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'push subscription crosses households'); END;

      CREATE TABLE push_kind (
        household_id INTEGER NOT NULL REFERENCES household(id),
        member_id INTEGER NOT NULL REFERENCES member(id),
        kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 20),
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        PRIMARY KEY (member_id, kind)
      ) STRICT;

      CREATE TRIGGER push_kind_household_insert BEFORE INSERT ON push_kind
      WHEN NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'push kind crosses households'); END;
      CREATE TRIGGER push_kind_household_update BEFORE UPDATE ON push_kind
      WHEN NEW.household_id IS NOT OLD.household_id
        OR NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'push kind crosses households'); END;

      CREATE TABLE push_due (
        household_id INTEGER NOT NULL REFERENCES household(id),
        chore_id INTEGER NOT NULL REFERENCES chore(id),
        week TEXT NOT NULL CHECK (week IS date(week) AND strftime('%w', week) = '1'),
        stage TEXT NOT NULL CHECK (stage IN ('start', 'reminder')),
        member_id INTEGER NOT NULL,
        sent_at TEXT NOT NULL,
        PRIMARY KEY (chore_id, week, stage)
      ) STRICT;

      CREATE TRIGGER push_due_household_insert BEFORE INSERT ON push_due
      WHEN NEW.household_id IS NOT (SELECT household_id FROM chore WHERE id = NEW.chore_id)
      BEGIN SELECT RAISE(ABORT, 'push due crosses households'); END;
    `,
  },
  {
    version: 13,
    // The receipt photo of an expense (0.15.0, docs/adr/0013-receipt-photo.md).
    //
    // One row per expense at most: the expense id is the key. The bytes are in
    // the database so that the dump, which is the database, holds them and no
    // second place has to be backed up. `type` is what the first bytes said
    // (src/store/pictures.mjs `sniffImage`), never what a client claimed. The
    // size limit here is the one of src/store/receipts.mjs (700 KiB) written a
    // second time on purpose: a row that bypasses the store still cannot be
    // bigger. `etag` is the first 16 hex characters of the SHA-256 and goes
    // into the address of the picture. There is no `created_by`: the history
    // row says who, and a member must stay removable. A trigger refuses a row
    // whose household is not the household of its expense.
    sql: `
      CREATE TABLE expense_receipt (
        expense_id INTEGER PRIMARY KEY REFERENCES expense(id),
        household_id INTEGER NOT NULL REFERENCES household(id),
        type TEXT NOT NULL CHECK (type IN ('image/jpeg', 'image/png', 'image/webp')),
        bytes BLOB NOT NULL CHECK (length(bytes) BETWEEN 1 AND 716800),
        etag TEXT NOT NULL CHECK (length(etag) = 16),
        width INTEGER NOT NULL CHECK (width BETWEEN 1 AND 2400),
        height INTEGER NOT NULL CHECK (height BETWEEN 1 AND 2400),
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX expense_receipt_household ON expense_receipt(household_id);

      CREATE TRIGGER expense_receipt_household_insert BEFORE INSERT ON expense_receipt
      WHEN NEW.household_id IS NOT (SELECT household_id FROM expense WHERE id = NEW.expense_id)
      BEGIN SELECT RAISE(ABORT, 'receipt crosses households'); END;
      CREATE TRIGGER expense_receipt_household_update BEFORE UPDATE ON expense_receipt
      WHEN NEW.household_id IS NOT OLD.household_id OR NEW.expense_id IS NOT OLD.expense_id
        OR NEW.household_id IS NOT (SELECT household_id FROM expense WHERE id = NEW.expense_id)
      BEGIN SELECT RAISE(ABORT, 'receipt crosses households'); END;
    `,
  },
  {
    version: 14,
    // The gaps between the concept and 0.16.0 (0.17.0, docs/adr/0015-fixed-costs-approximate-and-direct.md).
    //
    // `household_split_default` is the standard split of a household: one row
    // at most, absent meaning "equal among everybody". Only `equal` and
    // `percent` are stored. A percent default keeps the whole table of the
    // members it was saved for (`percent`, a JSON object from member id to a
    // whole percentage); whether it still fits the active members is decided
    // when it is read (src/store/household.mjs), so a member who returns makes
    // the saved table fit again. `version` counts the saves.
    //
    // The column `approx` of `repeating` marks a template whose amount is an estimate: it does
    // not book itself, a person enters the amount (the entry waits, nothing is
    // stored for the waiting). The column `direct` marks a template whose due
    // day books each named person's own part as paid by that person for that
    // person (the rent): the month view counts it, the balance does not move.
    // Both belong to an expense entry only.
    //
    // A direct entry books one expense per person and due day, so the unique
    // index of a booking gets a third column: `repeat_part` of `expense` is 0 for an
    // ordinary booking and the person's id for a direct one (a CHECK keeps it
    // equal to `paid_by` then, a trigger lets only a direct entry have one).
    sql: `
      CREATE TABLE household_split_default (
        household_id INTEGER PRIMARY KEY REFERENCES household(id),
        mode TEXT NOT NULL CHECK (mode IN ('equal', 'percent')),
        percent TEXT CHECK (percent IS NULL OR json_valid(percent)),
        version INTEGER NOT NULL CHECK (version >= 1),
        updated_by INTEGER REFERENCES member(id),
        updated_at TEXT NOT NULL,
        CHECK ((mode = 'percent') = (percent IS NOT NULL))
      ) STRICT;

      CREATE TRIGGER household_split_default_household_insert BEFORE INSERT ON household_split_default
      WHEN NEW.updated_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.updated_by)
      BEGIN SELECT RAISE(ABORT, 'standard split crosses households'); END;
      CREATE TRIGGER household_split_default_household_update BEFORE UPDATE ON household_split_default
      WHEN NEW.household_id IS NOT OLD.household_id
        OR (NEW.updated_by IS NOT NULL AND NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.updated_by))
      BEGIN SELECT RAISE(ABORT, 'standard split crosses households'); END;

      ALTER TABLE repeating ADD COLUMN approx INTEGER NOT NULL DEFAULT 0 CHECK (approx IN (0, 1) AND (approx = 0 OR kind = 'expense'));
      ALTER TABLE repeating ADD COLUMN direct INTEGER NOT NULL DEFAULT 0 CHECK (direct IN (0, 1) AND (direct = 0 OR kind = 'expense'));

      ALTER TABLE expense ADD COLUMN repeat_part INTEGER NOT NULL DEFAULT 0 CHECK (repeat_part = 0 OR repeat_part = paid_by);
      DROP INDEX expense_repeat_due;
      CREATE UNIQUE INDEX expense_repeat_due ON expense(repeating_id, due_day, repeat_part) WHERE repeating_id IS NOT NULL;
      CREATE TRIGGER expense_repeat_part_insert BEFORE INSERT ON expense
      WHEN NEW.repeat_part <> 0 AND NOT EXISTS (SELECT 1 FROM repeating WHERE id = NEW.repeating_id AND direct = 1)
      BEGIN SELECT RAISE(ABORT, 'only a direct entry books a part'); END;
      CREATE TRIGGER expense_repeat_part_update BEFORE UPDATE OF repeat_part, repeating_id ON expense
      WHEN NEW.repeat_part IS NOT OLD.repeat_part OR NEW.repeating_id IS NOT OLD.repeating_id
      BEGIN SELECT RAISE(ABORT, 'a booking keeps its entry and its part'); END;
    `,
  },
  {
    version: 15,
    // The payee account for the QR bill (0.18.0, docs/adr/0016-payee-account-for-the-qr-bill.md).
    //
    // `member_account` holds one account per member: the IBAN of a CH or LI
    // bank and the holder with a structured address. It is stored in the
    // clear, because the bill has to be written from it, and so the dump holds
    // it. The CHECKs repeat the limits of the Swiss payload (the store checks
    // the characters). A QR-IBAN is refused by the store, not here: SQL would
    // have to repeat the institution range.
    //
    // `member.account_version` counts the writes of a member's account and
    // survives its removal, so that a page that was open before a removal
    // cannot overwrite an account entered after it with a version that matches
    // by accident. The column is the version a form quotes (0 for none yet).
    sql: `
      ALTER TABLE member ADD COLUMN account_version INTEGER NOT NULL DEFAULT 0 CHECK (account_version >= 0);

      CREATE TABLE member_account (
        household_id INTEGER NOT NULL REFERENCES household(id),
        member_id INTEGER NOT NULL REFERENCES member(id),
        iban TEXT NOT NULL CHECK (length(iban) = 21 AND substr(iban, 1, 2) IN ('CH', 'LI')),
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 70),
        street TEXT NOT NULL CHECK (length(street) BETWEEN 1 AND 70),
        house_number TEXT NOT NULL CHECK (length(house_number) <= 16),
        postal_code TEXT NOT NULL CHECK (length(postal_code) BETWEEN 1 AND 16),
        town TEXT NOT NULL CHECK (length(town) BETWEEN 1 AND 35),
        country TEXT NOT NULL CHECK (country IN ('CH', 'LI')),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (household_id, member_id)
      ) STRICT;
      -- A member has one account, whichever household the row claims.
      CREATE UNIQUE INDEX member_account_member ON member_account(member_id);

      CREATE TRIGGER member_account_household_insert BEFORE INSERT ON member_account
      WHEN NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'account is for a member of another household'); END;
      CREATE TRIGGER member_account_household_update BEFORE UPDATE OF household_id, member_id ON member_account
      WHEN NEW.household_id IS NOT OLD.household_id
        OR NEW.household_id IS NOT (SELECT household_id FROM member WHERE id = NEW.member_id)
      BEGIN SELECT RAISE(ABORT, 'account is for a member of another household'); END;
    `,
  },
  {
    version: 16,
    // What the last try to fetch a sign-in picture ended in (0.19.0).
    //
    // `outcome` is one of a small fixed set: `stored` (a picture was kept),
    // `none` (the sign-in answered and named no picture to fetch) and `failed`
    // (the identity request, the picture request or the checks went wrong). It
    // is NULL while no try has finished, and after the switch was turned on
    // again. It holds no address and nothing the provider sent, so the profile
    // page can say in plain words why no picture shows. Rows that already hold
    // a picture are `stored`; the others stay NULL until the next try.
    sql: `
      ALTER TABLE member_signin_picture ADD COLUMN outcome TEXT CHECK (outcome IS NULL OR outcome IN ('stored', 'none', 'failed'));
      UPDATE member_signin_picture SET outcome = 'stored' WHERE bytes IS NOT NULL;
    `,
  },
];
