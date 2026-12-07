// A household on a real SQLite file in a temporary directory, for the tests of
// the ledger. Nothing in here is mocked: the stores run on the real schema.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/store/db.mjs';
import { createStores } from '../../src/store/index.mjs';

/** 5 December 2026, 15:05 in Zurich (UTC+1). */
export const NOW = new Date('2026-12-05T14:05:09Z');

let counter = 0;

/** A client id that is valid and has not been used in this run. */
export const clientId = () => `Example_client_${String((counter += 1)).padStart(8, '0')}`;

/** The context of a write. */
export const ctxOf = (by, now = NOW) => ({ by, now });

/**
 * Runs `body` with stores on a fresh database that holds household 1 (`Home`,
 * set up at `now`) with Luca (id 1, administrator) and Mara (id 2) as active
 * members. `body` gets `{ db, stores, root, luca, mara, ctx, expense,
 * settlement }`: `stores` is the set bound to household 1, `root` the unbound
 * `createStores` result, `ctx(by)` is the context of a write, and
 * `expense(overrides, by)` and `settlement(overrides, by)` book one with
 * sensible defaults (a CHF 45.80 shop paid by Luca, split equally; CHF 10.00
 * from Mara to Luca). Members are written with SQL: the app has no way to make
 * an administrator without a sign-in, but the store tests need one.
 */
export async function withLedger(body, { now = NOW, timeZone = 'Europe/Zurich', people = 2 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-ledger-'));
  const db = openDatabase(dir);
  try {
    const root = createStores(db, { timeZone });
    const month = now.toISOString().slice(0, 7);
    db.run('INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (1, ?, ?, ?, ?)', 'Home', month, month, now.toISOString());
    const names = [['Luca', 'LU'], ['Mara', 'MA'], ['Noah', 'NO'], ['Lea', 'LE'], ['Jan', 'JA']];
    names.slice(0, people).forEach(([name, short], index) => {
      const role = index === 0 ? 'admin' : 'member';
      db.run(
        'INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (?, 1, ?, ?, ?, ?, ?)',
        index + 1, name, short, 'de', role, now.toISOString(),
      );
      // The history of a household that was built by hand starts the way one built by `add` does: one row per person, by the system.
      db.run(
        "INSERT INTO op (household_id, at, member_id, entity, entity_id, action, after) VALUES (1, ?, NULL, 'member', ?, 'add', ?)",
        now.toISOString(), index + 1, JSON.stringify({ name, short, language: 'de', active: 1, role }),
      );
    });
    const stores = root.forHousehold(1);
    const ctx = (by = 1) => ctxOf(by, now);
    const expense = (overrides = {}, by = 1) => stores.expenses.create({
      client_id: clientId(),
      amount: 4580,
      purpose: 'Example_Shop',
      day: '2026-12-04',
      category: 'groceries',
      paid_by: 1,
      split: { mode: 'equal', members: [1, 2] },
      ...overrides,
    }, ctx(by)).expense;
    const settlement = (overrides = {}, by = 2) => stores.settlements.create({
      client_id: clientId(),
      from_member: 2,
      to_member: 1,
      amount: 1000,
      day: '2026-12-05',
      way: 'twint',
      ...overrides,
    }, ctx(by)).settlement;
    await body({ db, stores, root, luca: 1, mara: 2, ctx, expense, settlement });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The error a function throws, or undefined. */
export function thrown(fn) {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return undefined;
}
