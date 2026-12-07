// Budgets: a monthly amount in Rappen for a category, from a month on. A row
// holds one change (category, the month it starts in, the amount), and the
// budget of a month is the row with the latest start month not after it. So a
// raise in March is a new row, and January still reads the old one: nothing is
// rewritten. An amount of 0 means "no budget from this month on".
//
// What counts against a budget is not worked out here. `view` asks the ledger
// for the cost of the month (`monthTotals`), which is the arithmetic the month
// view and the year view already share, so the two can never disagree.
import { MAX_AMOUNT } from '../../public/lib/money.js';
import { CATEGORIES } from './expenses.mjs';
import { StaleError, ValidationError } from './errors.mjs';
import { checkContext, isMonth, requireHousehold, todayIn, writeOp } from './shared.mjs';

/** How far ahead of today a budget may start, in months. A typo in the year would otherwise plant a budget nobody sees for years. */
const MONTHS_AHEAD = 12;

/** How many full months before the shown one the average of the hint is taken over. */
const AVERAGE_OVER = 3;

/** The percent of the budget at which a bar changes state. */
const WARN_AT = 80;

/** The number of months from year 0 to `month`. */
const monthIndex = month => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;

/** `YYYY-MM` for a month index. */
const monthAt = index => `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;

/** `month` moved by `by` months, as `YYYY-MM`. */
export const shiftMonth = (month, by) => monthAt(monthIndex(month) + by);

/**
 * How spending stands against a budget, in whole Rappen and integer
 * arithmetic: `{ state, left, over }`. `state` is `none` without a budget,
 * `ok`, `warn` from 80 percent of the budget (also exactly at 100) and `over`
 * once the spending is more than the budget. `left` is what remains, never
 * below 0, and `over` is what exceeds it, never below 0.
 */
export function standing(spent, budget) {
  if (!Number.isSafeInteger(budget) || budget <= 0) return { state: 'none', left: 0, over: 0 };
  const state = spent > budget ? 'over' : spent * 100 >= budget * WARN_AT ? 'warn' : 'ok';
  return { state, left: Math.max(budget - spent, 0), over: Math.max(spent - budget, 0) };
}

export function createBudgets(db, { householdId, timeZone, ledger }) {
  /** Every row of the household: `[{ category, from_month, amount, version }]`, by category and month. */
  function list() {
    return db.all('SELECT category, from_month, amount, version FROM budget WHERE household_id = ? ORDER BY category, from_month', householdId);
  }

  /** The highest version of each category's rows, as a Map. A category that was never set has none, and counts as 0. */
  function versions() {
    return new Map(db.all('SELECT category, MAX(version) AS version FROM budget WHERE household_id = ? GROUP BY category', householdId).map(row => [row.category, row.version]));
  }

  /** The row in force for a category in `month`, or undefined. */
  function rowFor(category, month) {
    return db.get(
      'SELECT from_month, amount FROM budget WHERE household_id = ? AND category = ? AND from_month <= ? ORDER BY from_month DESC LIMIT 1',
      householdId, category, month,
    );
  }

  /**
   * The budgets in force in `month`, as a Map from category to `{ amount,
   * from_month }`. A category whose latest change set 0 has no entry.
   */
  function inForce(month) {
    if (!isMonth(month)) throw new ValidationError('month', 'error.ledger.month');
    const found = new Map();
    for (const category of CATEGORIES) {
      const row = rowFor(category, month);
      if (row && row.amount > 0) found.set(category, { amount: row.amount, from_month: row.from_month });
    }
    return found;
  }

  /**
   * What the budget page and the overview show for `month`: one entry per
   * category in the order of the list, `{ category, spent, budget, from_month,
   * version, average }`. `spent` is the cost of the month by the ledger's own
   * rule. `budget` is null without one. `version` is the counter a write must
   * quote. `average` is the mean cost of the last three months before `month`
   * (only months from the household's start on, rounded to whole Rappen), or
   * null while there is no such month. A category that is not in the list but
   * has spending (a booking of an older release) is not shown here.
   */
  function view(month) {
    if (!isMonth(month)) throw new ValidationError('month', 'error.ledger.month');
    const { start_month: start } = requireHousehold(db, householdId);
    const spentIn = m => new Map(ledger.monthTotals(m).byCategory.map(row => [row.category, row.amount]));
    const spent = spentIn(month);
    const earlier = [];
    for (let back = 1; back <= AVERAGE_OVER; back += 1) {
      const m = shiftMonth(month, -back);
      if (m >= start) earlier.push(spentIn(m));
    }
    const forced = inForce(month);
    const counters = versions();
    return CATEGORIES.map(category => ({
      category,
      spent: spent.get(category) ?? 0,
      budget: forced.get(category)?.amount ?? null,
      from_month: forced.get(category)?.from_month ?? null,
      version: counters.get(category) ?? 0,
      average: earlier.length ? Math.round(earlier.reduce((sum, m) => sum + (m.get(category) ?? 0), 0) / earlier.length) : null,
    }));
  }

  /** The `{ month, items }` of a write, checked: a ValidationError names the first wrong field. */
  function checkInput(input, ctx) {
    const { month, items } = input && typeof input === 'object' ? input : {};
    const { start_month: start } = requireHousehold(db, householdId);
    const last = shiftMonth(todayIn(ctx.now, timeZone).slice(0, 7), MONTHS_AHEAD);
    if (!isMonth(month) || month < start || month > last) throw new ValidationError('month', 'error.budget.month');
    if (!Array.isArray(items) || items.length === 0 || items.length > CATEGORIES.length) throw new ValidationError('items', 'error.budget.items');
    const seen = new Set();
    for (const item of items) {
      if (!item || typeof item !== 'object' || !CATEGORIES.includes(item.category) || seen.has(item.category)) throw new ValidationError('items', 'error.budget.category');
      seen.add(item.category);
      const field = `amount_${item.category}`;
      if (!Number.isSafeInteger(item.amount) || item.amount < 0 || item.amount > MAX_AMOUNT) throw new ValidationError(field, 'error.budget.amount');
      if (!Number.isSafeInteger(item.version) || item.version < 0) throw new ValidationError('version', 'error.version.missing');
    }
    return { month, items };
  }

  /**
   * Sets budgets from `month` on. `input` is `{ month, items }`, `items` a list
   * of `{ category, amount, version }` with the amount in Rappen (0 for none)
   * and the version the writer read: the highest of that category's rows, 0 for
   * a category that never had one. Any member may. All items are checked
   * before anything is written, and a wrong version (somebody else changed that
   * category meanwhile) is a StaleError that names nothing written. An item
   * that does not change the budget in force that month is left out and writes
   * no history row. Returns `{ changed }`, the number of categories written.
   */
  function set(input, ctx) {
    checkContext(ctx, db, householdId);
    const { month, items } = checkInput(input, ctx);
    return db.transaction(() => {
      const counters = versions();
      for (const item of items) {
        const current = counters.get(item.category) ?? 0;
        if (item.version !== current) throw new StaleError(current);
      }
      let changed = 0;
      for (const { category, amount } of items) {
        const before = rowFor(category, month);
        if (amount === (before?.amount ?? 0)) continue;
        const next = (counters.get(category) ?? 0) + 1;
        db.run(
          `INSERT INTO budget (household_id, category, from_month, amount, version, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (household_id, category, from_month) DO UPDATE SET amount = excluded.amount, version = excluded.version, set_by = excluded.set_by, set_at = excluded.set_at`,
          householdId, category, month, amount, next, ctx.by, ctx.now.toISOString(),
        );
        writeOp(db, householdId, ctx, {
          entity: 'budget',
          action: amount > 0 ? 'set' : 'clear',
          before: { category, from_month: before?.from_month ?? null, amount: before?.amount ?? 0 },
          after: { category, from_month: month, amount },
        });
        changed += 1;
      }
      return { changed };
    });
  }

  return { list, inForce, view, set };
}
