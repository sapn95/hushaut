// What leaves the store as a copy of the household's data: the JSON export
// and the two CSV files are built from this. Every column is named here, so
// a column added to a table later does not leave with it by accident. There
// is no address and no client id in it.
import { shownEtagSql } from './pictures.mjs';

export function createExporter(db, { householdId, household, chores, waste, notes, push }) {
  /**
   * `{ household, members, start, carry, expenses, settlements, repeating, budgets, events, list }`, oldest booking first.
   * `household` is `{ name, start_month, open_month }`, `carry` is every carry row, `[{ month, member, amount, source }]` (`start` or `close`): the balance of the open month is its carry plus the bookings from its first day on. `members` is `[{ id, name, short, moved_in, moved_out, has_picture }]`, `start` is what `household.start()`
   * returns, and every expense carries its shares, its parsed split and `receipt`: null, or `{ type, size, digest, width, height }` of its photo, never the bytes.
   * An expense carries `period_from`, `period_to` (null when it has no period),
   * `repeating_id` and `due_day` (null unless a repeating entry booked it), and
   * its shares carry `days` with a period. A settlement carries the last two as
   * well. `repeating` is the entries, without the retry key. `budgets` is every budget change, `[{ category, from_month, amount, set_by, set_at }]`: the budget of a month is the latest row not after it. Deleted bookings are left out unless `includeDeleted` is true; they then
   * carry `deleted_at`. An expense, event or list item that a program made carries `via`. An event is its stored columns without the retry key,
   * plus `members`: the ids it concerns, empty for everybody, and `skips`: the days of a repeating event that are left out, `[{ day, reason }]`. No feed and no
   * token hash leave the store. `chores` is every chore with its rotation rows (`rotation`: `[{ member, position, from_week, to_week }]`, the order of the people and the weeks each one stands in it) and the weeks that have a state (`weeks`: done, handed over or skipped, with who and when); `waste` is the waste collection entries, `[{ id, kind, label, day, every_weeks, until_day, deleted_at, version, created_by, created_at }]`; `notes` is the household notes, `{ body, version, updated_by, updated_at }`, the text in full, because it may hold a password and the export is the one place besides its own page that has it. `default_split` is the standard split, `null` while nobody saved one, else `{ mode, percent, version, updated_by, updated_at }` (`percent` is a table from member id to whole percent, or null for equal); `repeating` entries carry `approx` and `direct` (0 or 1). `push_kinds` is the notification kinds each member has on or off, `[{ member, kind, enabled }]`, the defaults where nothing was chosen; the addresses and keys of the browsers are not in it, because they are credentials of those browsers and no use in another app. `list` is the shopping list: `[{ id, text, note, added_by, created_at, done, done_by, done_at, removed, removed_at, version }]`, the flags as booleans; removed items only with `includeDeleted`.
   */
  function data({ includeDeleted = false } = {}) {
    const live = includeDeleted ? '' : 'AND deleted_at IS NULL';
    // Which program made each entry, read off the history row of its creation; only there when one did.
    const made = new Map(db.all(
      "SELECT entity, entity_id, via FROM op WHERE household_id = ? AND action = 'create' AND via IS NOT NULL", householdId,
    ).map(row => [`${row.entity} ${row.entity_id}`, row.via]));
    const through = (entity, row) => (made.has(`${entity} ${row.id}`) ? { via: made.get(`${entity} ${row.id}`) } : {});
    const shares = db.all(
      `SELECT s.expense_id, s.member_id AS member, s.amount, s.days FROM share s JOIN expense e ON e.id = s.expense_id
        WHERE e.household_id = ? ORDER BY s.expense_id, s.member_id`, householdId,
    );
    const byExpense = new Map();
    for (const { expense_id: id, member, amount, days } of shares) {
      if (!byExpense.has(id)) byExpense.set(id, []);
      byExpense.get(id).push(days === null ? { member, amount } : { member, amount, days });
    }
    const concerned = new Map();
    for (const { event_id: id, member } of db.all(
      `SELECT em.event_id, em.member_id AS member FROM event_member em JOIN event e ON e.id = em.event_id
        WHERE e.household_id = ? ORDER BY em.event_id, em.member_id`, householdId,
    )) {
      if (!concerned.has(id)) concerned.set(id, []);
      concerned.get(id).push(member);
    }
    const skipped = new Map();
    for (const { event_id: id, day, reason } of db.all(
      `SELECT es.event_id, es.day, es.reason FROM event_skip es JOIN event e ON e.id = es.event_id
        WHERE e.household_id = ? AND es.household_id = e.household_id ORDER BY es.event_id, es.day`, householdId,
    )) {
      if (!skipped.has(id)) skipped.set(id, []);
      skipped.get(id).push({ day, reason });
    }
    // Which expenses have a receipt photo, with its type, size and digest, never the bytes: they are bulky and the dump holds them.
    const receipts = new Map(db.all(
      'SELECT expense_id, type, length(bytes) AS size, etag, width, height FROM expense_receipt WHERE household_id = ?', householdId,
    ).map(row => [row.expense_id, { type: row.type, size: row.size, digest: row.etag, width: row.width, height: row.height }]));
    return {
      household: (({ name, start_month, open_month }) => ({ name, start_month, open_month }))(household.get()),
      // Whether a member has a picture, never the picture: it is personal data and bulky. The dump has it, being the database.
      members: db.all(
        `SELECT id, name, short, moved_in, moved_out,
                ${shownEtagSql('member')} IS NOT NULL AS has_picture
           FROM member WHERE household_id = ? ORDER BY id`, householdId,
      ).map(row => ({ ...row, has_picture: row.has_picture === 1 })),
      start: household.start(),
      carry: db.all('SELECT month, member_id AS member, amount, source FROM carry WHERE household_id = ? ORDER BY month, member_id', householdId),
      expenses: db.all(
        `SELECT id, amount, purpose, day, category, paid_by, split, period_from, period_to, repeating_id, due_day, created_by, created_at, deleted_at FROM expense WHERE household_id = ? ${live} ORDER BY day, id`, householdId,
      ).map(row => ({ ...row, split: JSON.parse(row.split), shares: byExpense.get(row.id) ?? [], receipt: receipts.get(row.id) ?? null, ...through('expense', row) })),
      settlements: db.all(
        `SELECT id, from_member, to_member, amount, day, way, repeating_id, due_day, created_by, created_at, deleted_at FROM settlement WHERE household_id = ? ${live} ORDER BY day, id`, householdId,
      ),
      repeating: db.all(
        `SELECT id, kind, purpose, amount, category, paid_by, split, from_member, to_member, way, first_day, last_day, day_of_month, interval_months, weekend, period_of, approx, direct,
                paused, skip_before, ended_at, version, created_by, created_at FROM repeating WHERE household_id = ? ORDER BY id`, householdId,
      ).map(row => ({ ...row, split: row.split === null ? null : JSON.parse(row.split) })),
      budgets: db.all(
        'SELECT category, from_month, amount, set_by, set_at FROM budget WHERE household_id = ? ORDER BY category, from_month', householdId,
      ),
      events: db.all(
        `SELECT id, title, place, note, start_day, start_time, end_day, end_time, recurrence, recur_until, category, version, created_by, created_at, deleted_at
           FROM event WHERE household_id = ? ${live} ORDER BY start_day, id`, householdId,
      ).map(row => ({ ...row, members: concerned.get(row.id) ?? [], skips: skipped.get(row.id) ?? [], ...through('event', row) })),
      list: db.all(
        `SELECT id, text, note, added_by, created_at, done, done_by, done_at, removed, removed_at, version
           FROM list_item WHERE household_id = ? ${includeDeleted ? '' : 'AND removed = 0'} ORDER BY id`, householdId,
      ).map(row => ({ ...row, done: row.done === 1, removed: row.removed === 1, ...through('list', row) })),
      chores: chores.exportRows({ includeDeleted }),
      waste: waste.exportRows({ includeDeleted }),
      notes: notes.get(),
      push_kinds: push.exportKinds(),
      default_split: household.exportSplit(),
    };
  }

  return { data };
}
