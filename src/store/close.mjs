// The month close. Closing moves `open_month` one month forward and writes
// the balance every member has at the end of the closed month as the carry of
// the next one (source `close`). Reopening takes that back. The balance itself
// is never stored: the ledger works it out as the carry of the open month plus
// the bookings from its first day on, so the same number comes out before a
// close, after it and after a reopen.
//
// Both writes quote the open month the page showed (`month`). That is their
// version: a second click, a second tab or a request that was replayed names
// a month that is not the open one any more and gets a 409 with nothing
// written.
import { addMonths, daysInMonth } from '../../public/lib/period.js';
import { ConflictError, ValidationError } from './errors.mjs';
import { checkContext, isMonth, nextMonthStart, requireHousehold, todayIn, writeOp } from './shared.mjs';

/** The last day of a month, `YYYY-MM-DD`. */
const lastDayOf = month => `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;

export function createClose(db, { householdId, timeZone, ledger }) {
  /**
   * Bookings that somebody entered in the open month or later and that are
   * live: what stops a reopen. A booking a repeating entry made on its own
   * does not count (nobody entered it, and the next close and reopen leave it
   * where it is), and a deleted one does not either.
   */
  function enteredSince(month) {
    const from = `${month}-01`;
    return db.get(
      `SELECT (SELECT COUNT(*) FROM expense WHERE household_id = ?1 AND deleted_at IS NULL AND repeating_id IS NULL AND day >= ?2)
            + (SELECT COUNT(*) FROM settlement WHERE household_id = ?1 AND deleted_at IS NULL AND repeating_id IS NULL AND day >= ?2) AS n`,
      householdId, from,
    ).n;
  }

  /**
   * What the close page shows. `open` is the open month, `last_day` its last
   * day and `ended` whether today (in the household's zone) is past it, which
   * is what a close needs. `balances` is what each member has from the open month's rows, which
   * is the balance at the end of the month once it has ended. `closed` is the
   * latest closed month, or null when none was, and `can_reopen` whether
   * nothing was entered since.
   */
  function state({ now }) {
    const { open_month: open, start_month: first } = requireHousehold(db, householdId);
    const last = lastDayOf(open);
    const closed = open > first ? addMonths(open, -1) : null;
    return {
      open,
      next: addMonths(open, 1),
      last_day: last,
      ended: todayIn(now, timeZone) > last,
      balances: ledger.balances({ before: nextMonthStart(open) }),
      closed,
      can_reopen: closed !== null && enteredSince(open) === 0,
    };
  }

  /** The `month` of a request, or a ValidationError. */
  function monthOf(input) {
    const month = input?.month;
    if (!isMonth(month)) throw new ValidationError('month', 'error.close.month');
    return month;
  }

  /**
   * Closes the open month, which `input.month` names. Only once the month has
   * ended. Writes the carry of the next month for every member with a balance (the balances
   * add up to zero; a zero balance is not stored) and moves the open month, in one transaction. Returns
   * `{ closed, open, carry: [{ member, amount }] }`.
   */
  function close(input, ctx) {
    checkContext(ctx, db, householdId);
    const month = monthOf(input);
    return db.transaction(() => {
      const row = requireHousehold(db, householdId);
      if (row.open_month !== month) throw new ConflictError('version', 'error.close.stale');
      if (todayIn(ctx.now, timeZone) <= lastDayOf(month)) throw new ConflictError('month', 'error.close.not_ended');
      const next = addMonths(month, 1);
      // The balance at the end of the month: a booking dated after it (up to tomorrow may be booked) is not part of it.
      const carry = ledger.balances({ before: nextMonthStart(month) }).map(({ member, balance }) => ({ member, amount: balance }));
      if (carry.reduce((sum, { amount }) => sum + amount, 0) !== 0) throw new Error('the balances do not add up to zero');
      // A zero balance is no row (the ledger reads a missing row as 0), so a member who never took part stays removable.
      const rows = carry.filter(({ amount }) => amount !== 0);
      for (const { member, amount } of rows) {
        db.run("INSERT INTO carry (household_id, month, member_id, amount, source) VALUES (?, ?, ?, ?, 'close')", householdId, next, member, amount);
      }
      db.run('UPDATE household SET open_month = ? WHERE id = ?', next, householdId);
      writeOp(db, householdId, ctx, {
        entity: 'month',
        action: 'close',
        before: { open_month: month },
        after: { open_month: next, carry: Object.fromEntries(rows.map(({ member, amount }) => [String(member), amount])) },
      });
      return { closed: month, open: next, carry };
    });
  }

  /**
   * Reopens the latest closed month. `input.month` names the month that is
   * open now, the one whose carry goes. Refused when no month was closed, and
   * when somebody entered a booking in the open month or after it. Removes the
   * carry rows with source `close` of the open month and moves the open month
   * back, in one transaction. Returns `{ reopened, open }`.
   */
  function reopen(input, ctx) {
    checkContext(ctx, db, householdId);
    const month = monthOf(input);
    return db.transaction(() => {
      const row = requireHousehold(db, householdId);
      if (row.open_month !== month) throw new ConflictError('version', 'error.close.stale');
      if (row.open_month <= row.start_month) throw new ConflictError('month', 'error.reopen.nothing');
      if (enteredSince(month) > 0) throw new ConflictError('month', 'error.reopen.booked');
      const previous = addMonths(month, -1);
      const gone = db.all("SELECT member_id AS member, amount FROM carry WHERE household_id = ? AND month = ? AND source = 'close' ORDER BY member_id", householdId, month);
      db.run("DELETE FROM carry WHERE household_id = ? AND month = ? AND source = 'close'", householdId, month);
      db.run('UPDATE household SET open_month = ? WHERE id = ?', previous, householdId);
      writeOp(db, householdId, ctx, {
        entity: 'month',
        action: 'reopen',
        before: { open_month: month, carry: Object.fromEntries(gone.map(({ member, amount }) => [String(member), amount])) },
        after: { open_month: previous },
      });
      return { reopened: previous, open: previous };
    });
  }

  return { state, close, reopen };
}
