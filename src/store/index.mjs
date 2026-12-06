// The stores of one database, built together. A write takes a context
// `{ by, now }`: `by` is the acting member's id (null for the system) and
// `now` a Date. `db.transaction` does not nest, so no write function calls
// another one; they share the helpers in `shared.mjs` instead.
import { createExpenses } from './expenses.mjs';
import { createExporter } from './export.mjs';
import { createHousehold } from './household.mjs';
import { createLedger } from './ledger.mjs';
import { createMembers } from './members.mjs';
import { createSettlements } from './settlements.mjs';

/** The zone the household lives in, when the caller names none (the default of `DISPLAY_TIME_ZONE`). */
export const DEFAULT_TIME_ZONE = 'Europe/Zurich';

/**
 * Builds every store on `db`. `timeZone` decides what "today" is for the day
 * rules and which month the household starts in.
 */
export function createStores(db, { timeZone = DEFAULT_TIME_ZONE } = {}) {
  const household = createHousehold(db, { timeZone });
  return {
    members: createMembers(db),
    household,
    expenses: createExpenses(db, { timeZone }),
    settlements: createSettlements(db, { timeZone }),
    ledger: createLedger(db),
    exporter: createExporter(db, { household }),
  };
}
