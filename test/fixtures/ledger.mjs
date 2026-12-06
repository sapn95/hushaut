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
 * Runs `body` with stores on a fresh database whose household was set up at
 * `now`, with Luca (id 1) and Mara (id 2) as active members. `body` gets
 * `{ db, stores, luca, mara, ctx, expense, settlement }`: `ctx(by)` is the
 * context of a write, and `expense(overrides, by)` and `settlement(overrides,
 * by)` book one with sensible defaults (a CHF 45.80 shop paid by Luca, split
 * equally; CHF 10.00 from Mara to Luca).
 */
export async function withLedger(body, { now = NOW, timeZone = 'Europe/Zurich', people = 2 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-ledger-'));
  const db = openDatabase(dir);
  try {
    const stores = createStores(db, { timeZone });
    stores.household.init(now);
    const names = [['Luca', 'LU'], ['Mara', 'MA'], ['Noah', 'NO'], ['Lea', 'LE'], ['Jan', 'JA']];
    for (const [name, short] of names.slice(0, people)) stores.members.add({ name, short, language: 'de' }, ctxOf(null, now));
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
    await body({ db, stores, luca: 1, mara: 2, ctx, expense, settlement });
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
