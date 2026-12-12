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
import { createBudgets } from './budgets.mjs';
import { createChores } from './chores.mjs';
import { createAccounts } from './accounts.mjs';
import { createClose } from './close.mjs';
import { createEvents } from './events.mjs';
import { createExporter } from './export.mjs';
import { createFeedLookup, createFeeds } from './feeds.mjs';
import { createHousehold } from './household.mjs';
import { createList } from './list.mjs';
import { createLedger } from './ledger.mjs';
import { createMembers } from './members.mjs';
import { createNotes } from './notes.mjs';
import { createPictures } from './pictures.mjs';
import { createPush } from './push.mjs';
import { createReceipts } from './receipts.mjs';
import { createRepeating } from './repeating.mjs';
import { createSettlements } from './settlements.mjs';
import { createWaste } from './waste.mjs';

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
    const ledger = createLedger(db, { householdId: id, timeZone });
    const chores = createChores(db, { householdId: id, timeZone });
    const waste = createWaste(db, { householdId: id });
    const notes = createNotes(db, { householdId: id });
    const push = createPush(db, { householdId: id, timeZone, chores });
    const set = {
      id,
      members: createMembers(db, { householdId: id, timeZone }),
      pictures: createPictures(db, { householdId: id }),
      accounts: createAccounts(db, { householdId: id, timeZone, ledger }),
      household,
      expenses: createExpenses(db, { householdId: id, timeZone }),
      receipts: createReceipts(db, { householdId: id }),
      settlements: createSettlements(db, { householdId: id, timeZone }),
      repeating: createRepeating(db, { householdId: id, timeZone }),
      ledger,
      close: createClose(db, { householdId: id, timeZone, ledger }),
      budgets: createBudgets(db, { householdId: id, timeZone, ledger }),
      events: createEvents(db, { householdId: id }),
      list: createList(db, { householdId: id }),
      chores,
      waste,
      notes,
      push,
      feeds: createFeeds(db, { householdId: id, ...(randomBytes ? { randomBytes } : {}) }),
      exporter: createExporter(db, { householdId: id, household, chores, waste, notes, push }),
    };
    bound.set(id, set);
    return set;
  }

  /**
   * Books what is due, for every household: the catch-up that runs on start
   * and by a timer. It writes as the system (`by` is null). Returns the number
   * of bookings made and the number of due days that were blocked. A household
   * that fails is left out and counted in `failed`, so one bad household does
   * not keep the others from their bookings.
   */
  function catchUp(now) {
    const sum = { booked: 0, blocked: 0, failed: 0 };
    for (const id of householdIds()) {
      try {
        const done = forHousehold(id).repeating.bookDue({ by: null, now });
        sum.booked += done.booked.length;
        sum.blocked += done.blocked.length;
      } catch {
        sum.failed += 1;
      }
    }
    return sum;
  }

  // `feeds` here is the one unbound call: a calendar app that fetches a link
  // sends no sign-in, so the token alone says which household and member.
  return { access: createAccess(db, { timeZone }), feeds: createFeedLookup(db), householdIds, forHousehold, catchUp };
}
