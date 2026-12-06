// What leaves the store as a copy of the household's data: the JSON export
// and the two CSV files are built from this. Every column is named here, so
// a column added to a table later does not leave with it by accident. There
// is no address and no client id in it.

export function createExporter(db, { household }) {
  /**
   * `{ members, start, expenses, settlements }`, oldest booking first.
   * `members` is `[{ id, name, short }]`, `start` is what `household.start()`
   * returns, and every expense carries its shares and its parsed split.
   * Deleted bookings are left out unless `includeDeleted` is true; they then
   * carry `deleted_at`.
   */
  function data({ includeDeleted = false } = {}) {
    const live = includeDeleted ? '' : 'WHERE deleted_at IS NULL';
    const shares = db.all('SELECT expense_id, member_id AS member, amount FROM share ORDER BY expense_id, member_id');
    const byExpense = new Map();
    for (const { expense_id: id, member, amount } of shares) {
      if (!byExpense.has(id)) byExpense.set(id, []);
      byExpense.get(id).push({ member, amount });
    }
    return {
      members: db.all('SELECT id, name, short FROM member ORDER BY id'),
      start: household.start(),
      expenses: db.all(
        `SELECT id, amount, purpose, day, category, paid_by, split, created_by, created_at, deleted_at FROM expense ${live} ORDER BY day, id`,
      ).map(row => ({ ...row, split: JSON.parse(row.split), shares: byExpense.get(row.id) ?? [] })),
      settlements: db.all(
        `SELECT id, from_member, to_member, amount, day, way, created_by, created_at, deleted_at FROM settlement ${live} ORDER BY day, id`,
      ),
    };
  }

  return { data };
}
