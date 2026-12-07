// The stores of one database, built together. A write takes a context
// `{ by, now }`: `by` is the acting member's id (null for the system) and
// `now` a Date. `db.transaction` does not nest, so no write function calls
// another one; they share the helpers in `shared.mjs` instead.
//
// A handler never gets the unbound set. `forHousehold(id)` returns stores that
// carry the household in every query, so a query without the household filter
// cannot be written in a handler. `access` is the one store that looks across
// households.
import { createAccess } from './access.mjs';
import { NotFoundError } from './errors.mjs';
import { createExpenses } from './expenses.mjs';
import { createEvents } from './events.mjs';
import { createExporter } from './export.mjs';
import { createFeedLookup, createFeeds } from './feeds.mjs';
import { createHousehold } from './household.mjs';
import { createLedger } from './ledger.mjs';
import { createMembers } from './members.mjs';
import { createSettlements } from './settlements.mjs';

/** The zone the household lives in, when the caller names none (the default of `DISPLAY_TIME_ZONE`). */
export const DEFAULT_TIME_ZONE = 'Europe/Zurich';

/**
 * Builds the stores on `db`. `timeZone` decides what "today" is for the day
 * rules and which month a new household starts in. `randomBytes` replaces the
 * source of feed tokens, for a test.
 */
export function createStores(db, { timeZone = DEFAULT_TIME_ZONE, randomBytes } = {}) {
  const bound = new Map();

  /** The household ids, ascending. */
  const householdIds = () => db.all('SELECT id FROM household ORDER BY id').map(row => row.id);

  /**
   * The stores of household `id`, cached per id. NotFoundError for an id that
   * is no household, the same error whether it never existed or is not yours.
   */
  function forHousehold(id) {
    if (!Number.isSafeInteger(id) || id < 1) throw new NotFoundError();
    const cached = bound.get(id);
    if (cached) return cached;
    if (!db.get('SELECT 1 AS found FROM household WHERE id = ?', id)) throw new NotFoundError();
    const household = createHousehold(db, { householdId: id, timeZone });
    const set = {
      id,
      members: createMembers(db, { householdId: id }),
      household,
      expenses: createExpenses(db, { householdId: id, timeZone }),
      settlements: createSettlements(db, { householdId: id, timeZone }),
      ledger: createLedger(db, { householdId: id }),
      events: createEvents(db, { householdId: id }),
      feeds: createFeeds(db, { householdId: id, ...(randomBytes ? { randomBytes } : {}) }),
      exporter: createExporter(db, { householdId: id, household }),
    };
    bound.set(id, set);
    return set;
  }

  // `feeds` here is the one unbound call: a calendar app that fetches a link
  // sends no sign-in, so the token alone says which household and member.
  return { access: createAccess(db, { timeZone }), feeds: createFeedLookup(db), householdIds, forHousehold };
}
