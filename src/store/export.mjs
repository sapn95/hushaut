// What leaves the store as a copy of the household's data: the JSON export
// and the two CSV files are built from this. Every column is named here, so
// a column added to a table later does not leave with it by accident. There
// is no address and no client id in it.

export function createExporter(db, { householdId, household }) {
  /**
   * `{ household, members, start, expenses, settlements }`, oldest booking first.
   * `household` is `{ name }`, `members` is `[{ id, name, short }]`, `start` is what `household.start()`
   * returns, and every expense carries its shares and its parsed split.
   * Deleted bookings are left out unless `includeDeleted` is true; they then
   * carry `deleted_at`.
   */
  function data({ includeDeleted = false } = {}) {
    const live = includeDeleted ? '' : 'AND deleted_at IS NULL';
    const shares = db.all(
      `SELECT s.expense_id, s.member_id AS member, s.amount FROM share s JOIN expense e ON e.id = s.expense_id
        WHERE e.household_id = ? ORDER BY s.expense_id, s.member_id`, householdId,
    );
    const byExpense = new Map();
    for (const { expense_id: id, member, amount } of shares) {
      if (!byExpense.has(id)) byExpense.set(id, []);
      byExpense.get(id).push({ member, amount });
    }
    return {
      household: { name: household.get().name },
      members: db.all('SELECT id, name, short FROM member WHERE household_id = ? ORDER BY id', householdId),
      start: household.start(),
      expenses: db.all(
        `SELECT id, amount, purpose, day, category, paid_by, split, created_by, created_at, deleted_at FROM expense WHERE household_id = ? ${live} ORDER BY day, id`, householdId,
      ).map(row => ({ ...row, split: JSON.parse(row.split), shares: byExpense.get(row.id) ?? [] })),
      settlements: db.all(
        `SELECT id, from_member, to_member, amount, day, way, created_by, created_at, deleted_at FROM settlement WHERE household_id = ? ${live} ORDER BY day, id`, householdId,
      ),
    };
  }

  return { data };
}
