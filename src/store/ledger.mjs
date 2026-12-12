// Who owes whom. Read only, and a calculation every time: nothing here is
// stored, so no edit, delete or restore can leave a balance behind that
// disagrees with the rows. What is stored is the carry of the open month: the
// start balance, or after a close the balances at the end of the month before
// (src/store/close.mjs).
import { buildYear } from '../../public/lib/repeat.js';
import { computeShares, spreadShares } from '../../public/lib/split.js';
import { ValidationError } from './errors.mjs';
import { isMonth, nextMonthStart, parseOp, periodOf, requireHousehold, shareOut, todayIn } from './shared.mjs';

export function createLedger(db, { householdId, timeZone }) {
  /**
   * The balance of every member, by id: `[{ member, balance }]`. Positive
   * means the others owe that member. The values add up to zero.
   *
   *   balance = carry of the open month + paid - own shares
   *           + settlements paid - settlements received
   *
   * over live rows with a day on or after the first day of the open month.
   * With `before` (a day) only the rows dated before it count: the balance as
   * it stands at the end of a month, which is what a close carries over.
   */
  function balances({ before } = {}) {
    const { open_month: open } = requireHousehold(db, householdId);
    const from = `${open}-01`;
    // Without a bound every day counts: a text that sorts after any real day.
    const until = before ?? '9999-99-99';
    const sums = (sql, ...params) => new Map(db.all(sql, householdId, ...params).map(row => [row.member, row.amount]));
    const carry = sums('SELECT member_id AS member, amount FROM carry WHERE household_id = ? AND month = ?', open);
    const paid = sums('SELECT paid_by AS member, SUM(amount) AS amount FROM expense WHERE household_id = ? AND deleted_at IS NULL AND day >= ? AND day < ? GROUP BY paid_by', from, until);
    const shares = sums(`SELECT s.member_id AS member, SUM(s.amount) AS amount FROM share s JOIN expense e ON e.id = s.expense_id
                          WHERE e.household_id = ? AND e.deleted_at IS NULL AND e.day >= ? AND e.day < ? GROUP BY s.member_id`, from, until);
    const sent = sums('SELECT from_member AS member, SUM(amount) AS amount FROM settlement WHERE household_id = ? AND deleted_at IS NULL AND day >= ? AND day < ? GROUP BY from_member', from, until);
    const received = sums('SELECT to_member AS member, SUM(amount) AS amount FROM settlement WHERE household_id = ? AND deleted_at IS NULL AND day >= ? AND day < ? GROUP BY to_member', from, until);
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

  /** The live expenses with their shares that have a part in `[from, to)`, as a row sees them: the period folded, the split parsed. */
  function expensesTouching(from, to) {
    const touching = `e.deleted_at IS NULL AND (
      (e.day >= ? AND e.day < ?) OR (e.period_from IS NOT NULL AND e.period_from < ? AND e.period_to >= ?))`;
    const params = [householdId, from, to, to, from];
    const rows = db.all(
      `SELECT e.id, e.amount, e.day, e.category, e.paid_by, e.split, e.period_from, e.period_to FROM expense e WHERE e.household_id = ? AND ${touching} ORDER BY e.id`, ...params,
    ).map(row => ({ id: row.id, amount: row.amount, day: row.day, category: row.category, paid_by: row.paid_by, split: JSON.parse(row.split), period: periodOf(row), shares: [], stays: {} }));
    const byId = new Map(rows.map(row => [row.id, row]));
    for (const share of db.all(
      `SELECT s.expense_id, s.member_id AS member, s.amount, s.days, s.stay_in, s.stay_out FROM share s JOIN expense e ON e.id = s.expense_id WHERE e.household_id = ? AND ${touching} ORDER BY s.member_id`, ...params,
    )) {
      const row = byId.get(share.expense_id);
      row.shares.push(shareOut(share));
      // The stay the share was weighed with, not the member's stay today.
      if (share.days !== null) row.stays[String(share.member)] = { moved_in: share.stay_in, moved_out: share.stay_out };
    }
    return rows;
  }

  /**
   * What the expenses cost in a month, by the days of the month: a plain
   * expense counts in the month of its day, a period expense in each month its
   * days fall in (its stored shares cut along the days, see `spreadShares`).
   * Returns `{ byCategory: Map, owed: Map, paid: Map }`: `paid` is by the day
   * of booking, which is when the money left the payer.
   */
  function monthCosts(month) {
    const from = `${month}-01`;
    const to = nextMonthStart(month);
    const costs = { byCategory: new Map(), owed: new Map(), paid: new Map() };
    const add = (map, key, amount) => map.set(key, (map.get(key) ?? 0) + amount);
    for (const expense of expensesTouching(from, to)) {
      if (expense.day >= from && expense.day < to) add(costs.paid, expense.paid_by, expense.amount);
      const cut = expense.period ? spreadShares({ paidBy: expense.paid_by, split: expense.split, period: expense.period, stays: expense.stays, shares: expense.shares }) : null;
      if (cut?.ok) {
        for (const { member, months } of cut.spread) {
          const part = months.find(m => m.month === month)?.amount ?? 0;
          if (part > 0) add(costs.owed, member, part);
          if (part > 0) add(costs.byCategory, expense.category, part);
        }
      } else if (expense.day >= from && expense.day < to) {
        // A plain expense, or a period whose split no longer reads: the month of its day.
        for (const share of expense.shares) add(costs.owed, share.member, share.amount);
        add(costs.byCategory, expense.category, expense.amount);
      }
    }
    return costs;
  }

  /**
   * The live expenses of a month: `{ total, byMember, byCategory }`. `total`
   * and `byCategory` are the cost of the month: a period expense counts only
   * the days that lie in this month (so it can show in a month other than the
   * one it was booked in), `byCategory` is largest first. `byMember` holds
   * every active member and anybody who paid, by id, with what they paid in
   * the month (by booking day).
   */
  function monthTotals(month) {
    if (!isMonth(month)) throw new ValidationError('month', 'error.ledger.month');
    const costs = monthCosts(month);
    const byMember = db.all('SELECT id, active FROM member WHERE household_id = ? ORDER BY id', householdId)
      .filter(row => row.active === 1 || costs.paid.has(row.id))
      .map(row => ({ member: row.id, paid: costs.paid.get(row.id) ?? 0 }));
    const byCategory = [...costs.byCategory].map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount || (a.category < b.category ? -1 : 1));
    return { total: byCategory.reduce((sum, row) => sum + row.amount, 0), byMember, byCategory };
  }

  /**
   * What each member carries of the cost of a month, `[{ member, amount }]`,
   * for every active member and everybody who carries something. The same
   * days-of-the-month rule as `monthTotals`. The amounts add up to its `total`.
   */
  function monthOwed(month) {
    if (!isMonth(month)) throw new ValidationError('month', 'error.ledger.month');
    const { owed } = monthCosts(month);
    return db.all('SELECT id, active FROM member WHERE household_id = ? ORDER BY id', householdId)
      .filter(row => row.active === 1 || owed.has(row.id))
      .map(row => ({ member: row.id, amount: owed.get(row.id) ?? 0 }));
  }

  /**
   * The year view of `year` (2000 to 2099): per month and member what is owed,
   * paid, sent and received, past months from the rows and later months
   * projected from the repeating entries and the period expenses. `now` is
   * the clock; it decides which months are `past`, `current` and `future`.
   * See `buildYear` in `public/lib/repeat.js` for the shape and the rules.
   */
  function yearView(year, { now } = {}) {
    if (!Number.isInteger(year) || year < 2000 || year > 2099) throw new ValidationError('year', 'error.ledger.year');
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new TypeError('yearView needs the clock: { now }');
    const from = `${year}-01-01`;
    const to = `${year + 1}-01-01`;
    const members = db.all('SELECT id, active, moved_in, moved_out FROM member WHERE household_id = ? ORDER BY id', householdId)
      .map(row => ({ id: row.id, active: row.active, moved_in: row.moved_in, moved_out: row.moved_out }));
    const entries = db.all(
      `SELECT id, kind, amount, paid_by, split, from_member, to_member, first_day, last_day, day_of_month, interval_months, paused, skip_before, period_of, weekend, direct
         FROM repeating WHERE household_id = ? ORDER BY id`, householdId,
    ).map(row => ({ ...row, split: row.split === null ? null : JSON.parse(row.split), booked: [] }));
    const byId = new Map(entries.map(entry => [entry.id, entry]));
    for (const table of ['expense', 'settlement']) {
      for (const row of db.all(`SELECT repeating_id, due_day FROM ${table} WHERE household_id = ? AND repeating_id IS NOT NULL`, householdId)) byId.get(row.repeating_id)?.booked.push(row.due_day);
    }
    const settlements = db.all(
      'SELECT from_member, to_member, amount, day FROM settlement WHERE household_id = ? AND deleted_at IS NULL AND day >= ? AND day < ?', householdId, from, to,
    );
    const open = requireHousehold(db, householdId).open_month;
    const view = buildYear({
      year,
      today: todayIn(now, timeZone),
      members,
      shown: members.filter(m => m.active === 1).map(m => m.id),
      expenses: expensesTouching(from, to),
      settlements,
      entries,
      from: `${open}-01`,
    });
    return view;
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
    for (const row of db.all('SELECT id, amount, paid_by, split, period_from FROM expense WHERE household_id = ? AND deleted_at IS NULL ORDER BY id', householdId)) {
      const have = db.all('SELECT member_id AS member, amount, days FROM share WHERE expense_id = ? ORDER BY member_id', row.id);
      // A period expense is not recomputed: a member's stay may have been
      // corrected since, and saving the expense again is what recalculates it.
      // What must hold is that its shares say their days, and a plain one's do not.
      // A fixed split with a period is the exception: its amounts are typed for the whole period, so its shares have no days, and its amounts are checked like a plain one's.
      const split = JSON.parse(row.split);
      const weighed = row.period_from !== null && split.mode !== 'fixed';
      if (weighed || have.some(share => share.days !== null)) {
        if (have.some(share => (share.days !== null) !== weighed)) problems.push({ problem: 'period_days', id: row.id });
        continue;
      }
      const want = computeShares({ amount: row.amount, paidBy: row.paid_by, split });
      const plain = have.map(share => ({ member: share.member, amount: share.amount }));
      if (!unbalanced.has(row.id) && (!want.ok || JSON.stringify(want.shares) !== JSON.stringify(plain))) problems.push({ problem: 'shares_differ_from_split', id: row.id });
    }
    if (db.get("SELECT 1 AS found FROM carry WHERE household_id = ? AND source = 'start' GROUP BY month HAVING SUM(amount) <> 0", householdId)) problems.push({ problem: 'start_sum', id: null });
    // What a close carries over is the balances of the closed month, which add up to zero.
    if (db.get("SELECT 1 AS found FROM carry WHERE household_id = ? AND source = 'close' GROUP BY month HAVING SUM(amount) <> 0", householdId)) problems.push({ problem: 'close_sum', id: null });
    if (balances().reduce((sum, row) => sum + row.balance, 0) !== 0) problems.push({ problem: 'balance_sum', id: null });
    return problems;
  }

  return { balances, transfers, monthTotals, monthOwed, yearView, recent, check };
}
