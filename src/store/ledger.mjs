// Who owes whom. Read only, and a calculation every time: nothing here is
// stored, so no edit, delete or restore can leave a balance behind that
// disagrees with the rows. Only the carry of a closed month will ever be
// stored (from 0.5.0), and that month is locked.
import { computeShares } from '../../public/lib/split.js';
import { ValidationError } from './errors.mjs';
import { isMonth, nextMonthStart, parseOp, requireHousehold } from './shared.mjs';

export function createLedger(db, { householdId }) {
  /**
   * The balance of every member, by id: `[{ member, balance }]`. Positive
   * means the others owe that member. The values add up to zero.
   *
   *   balance = carry of the open month + paid - own shares
   *           + settlements paid - settlements received
   *
   * over live rows with a day on or after the first day of the open month.
   */
  function balances() {
    const { open_month: open } = requireHousehold(db, householdId);
    const from = `${open}-01`;
    const sums = (sql, ...params) => new Map(db.all(sql, householdId, ...params).map(row => [row.member, row.amount]));
    const carry = sums('SELECT member_id AS member, amount FROM carry WHERE household_id = ? AND month = ?', open);
    const paid = sums('SELECT paid_by AS member, SUM(amount) AS amount FROM expense WHERE household_id = ? AND deleted_at IS NULL AND day >= ? GROUP BY paid_by', from);
    const shares = sums(`SELECT s.member_id AS member, SUM(s.amount) AS amount FROM share s JOIN expense e ON e.id = s.expense_id
                          WHERE e.household_id = ? AND e.deleted_at IS NULL AND e.day >= ? GROUP BY s.member_id`, from);
    const sent = sums('SELECT from_member AS member, SUM(amount) AS amount FROM settlement WHERE household_id = ? AND deleted_at IS NULL AND day >= ? GROUP BY from_member', from);
    const received = sums('SELECT to_member AS member, SUM(amount) AS amount FROM settlement WHERE household_id = ? AND deleted_at IS NULL AND day >= ? GROUP BY to_member', from);
    const get = (map, id) => map.get(id) ?? 0;
    return db.all('SELECT id FROM member WHERE household_id = ? ORDER BY id', householdId).map(({ id }) => ({
      member: id,
      balance: get(carry, id) + get(paid, id) - get(shares, id) + get(sent, id) - get(received, id),
    }));
  }

  /**
   * The payments that bring every balance to zero, `[{ from, to, amount }]`:
   * the largest debtor pays the largest creditor, and so on, lowest id first
   * on a tie. Never more than the number of people with a balance, minus one.
   */
  function transfers() {
    const open = balances().filter(row => row.balance !== 0).map(row => ({ ...row }));
    const out = [];
    for (;;) {
      const debtor = open.filter(r => r.balance < 0).sort((a, b) => a.balance - b.balance || a.member - b.member)[0];
      const creditor = open.filter(r => r.balance > 0).sort((a, b) => b.balance - a.balance || a.member - b.member)[0];
      if (!debtor || !creditor) return out;
      const amount = Math.min(-debtor.balance, creditor.balance);
      out.push({ from: debtor.member, to: creditor.member, amount });
      debtor.balance += amount;
      creditor.balance -= amount;
    }
  }

  /**
   * The live expenses of a month: `{ total, byMember, byCategory }`.
   * `byMember` holds every active member and anybody who paid, by id, with
   * what they paid. `byCategory` is largest first.
   */
  function monthTotals(month) {
    if (!isMonth(month)) throw new ValidationError('month', 'error.ledger.month');
    const range = [householdId, `${month}-01`, nextMonthStart(month)];
    const paid = new Map(db.all(
      'SELECT paid_by AS member, SUM(amount) AS paid FROM expense WHERE household_id = ? AND deleted_at IS NULL AND day >= ? AND day < ? GROUP BY paid_by', ...range,
    ).map(row => [row.member, row.paid]));
    const byMember = db.all('SELECT id, active FROM member WHERE household_id = ? ORDER BY id', householdId)
      .filter(row => row.active === 1 || paid.has(row.id))
      .map(row => ({ member: row.id, paid: paid.get(row.id) ?? 0 }));
    const byCategory = db.all(
      `SELECT category, SUM(amount) AS amount FROM expense WHERE household_id = ? AND deleted_at IS NULL AND day >= ? AND day < ?
        GROUP BY category ORDER BY amount DESC, category`, ...range,
    );
    return { total: byMember.reduce((sum, row) => sum + row.paid, 0), byMember, byCategory };
  }

  /** The newest history rows, newest first, parsed. `limit` is 1 to 200 (default 20). */
  function recent(limit = 20) {
    const n = Number.isSafeInteger(limit) ? Math.min(Math.max(limit, 1), 200) : 20;
    return db.all('SELECT * FROM op WHERE household_id = ? ORDER BY id DESC LIMIT ?', householdId, n).map(parseOp);
  }

  /**
   * Looks for rows that do not fit together, and returns `[]` or a list of
   * `{ problem, id }`, with no amount and no name in it, so it can go in a
   * log. `id` is the expense, or null when the problem is about a set.
   * Triggers cannot check a sum over rows, so this is the second line behind
   * the write functions.
   */
  function check() {
    const problems = [];
    if (!db.get('SELECT 1 AS found FROM household WHERE id = ?', householdId)) return [{ problem: 'household_missing', id: null }];
    const unbalanced = new Set();
    for (const { id } of db.all(
      `SELECT e.id FROM expense e WHERE e.household_id = ? AND e.deleted_at IS NULL
          AND e.amount <> COALESCE((SELECT SUM(s.amount) FROM share s WHERE s.expense_id = e.id), 0) ORDER BY e.id`, householdId,
    )) {
      unbalanced.add(id);
      problems.push({ problem: 'shares_sum', id });
    }
    // The shares must also be what the stored split makes of the amount: a
    // row edited by hand could keep the sum and still charge the wrong person.
    for (const row of db.all('SELECT id, amount, paid_by, split FROM expense WHERE household_id = ? AND deleted_at IS NULL ORDER BY id', householdId)) {
      const want = computeShares({ amount: row.amount, paidBy: row.paid_by, split: JSON.parse(row.split) });
      const have = db.all('SELECT member_id AS member, amount FROM share WHERE expense_id = ? ORDER BY member_id', row.id);
      if (!unbalanced.has(row.id) && (!want.ok || JSON.stringify(want.shares) !== JSON.stringify(have))) problems.push({ problem: 'shares_differ_from_split', id: row.id });
    }
    if (db.get("SELECT 1 AS found FROM carry WHERE household_id = ? AND source = 'start' GROUP BY month HAVING SUM(amount) <> 0", householdId)) problems.push({ problem: 'start_sum', id: null });
    if (balances().reduce((sum, row) => sum + row.balance, 0) !== 0) problems.push({ problem: 'balance_sum', id: null });
    return problems;
  }

  return { balances, transfers, monthTotals, recent, check };
}
