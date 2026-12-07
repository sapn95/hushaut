// A household of two for the tests of the money pages: Luca (id 1) and Mara
// (id 2) signed in through the real routes, and the concept's sample ledger.
import { LUCA, MARA, signUp } from './app.mjs';
import { token } from './access.mjs';

export const NOW = new Date('2026-12-05T14:05:09Z');

/** The token of Mara; Luca's is the default of `call`. */
export const maraJwt = () => token({ email: MARA });

// The two addresses of the fixtures, for the tests that search a body for them.
export { LUCA, MARA };

/**
 * Signs Luca and Mara up through the API and returns `asLuca(path, options)`
 * and `asMara(path, options)`. Luca is member 1, Mara member 2.
 */
export async function twoMembers({ call }, { luca = 'de', mara = 'de' } = {}) {
  const first = await call('/api/members', { method: 'POST', body: signUp({ language: luca }) });
  const second = await call('/api/members', { method: 'POST', jwt: maraJwt(), body: signUp({ name: 'Mara', short: 'ma', language: mara }) });
  if (first.status !== 201 || second.status !== 201) throw new Error('the two members could not be made');
  return {
    asLuca: (path, options = {}) => call(path, options),
    asMara: (path, options = {}) => call(path, { ...options, jwt: maraJwt() }),
  };
}

let counter = 0;
/** A client id that is valid and unused in this run. */
export const clientId = () => `Example_money_${String((counter += 1)).padStart(8, '0')}`;

/**
 * The concept's sample ledger: a start balance of 7.12 for Luca, Coop 45.80
 * and the electricity bill 190.50 paid by Luca, Migros 23.15 and the internet
 * 59.00 paid by Mara, all split equally. Luca's balance is 84.20.
 */
export function sampleLedger(stores) {
  const ctx = by => ({ by, now: NOW });
  stores.household.setStart({ start_month: '2026-12', balances: { 1: 712, 2: -712 } }, ctx(1));
  const book = (by, amount, purpose, day, category = 'groceries') => stores.expenses.create({
    client_id: clientId(), amount, purpose, day, category, paid_by: by, split: { mode: 'equal', members: [1, 2] },
  }, ctx(by)).expense;
  return [
    book(2, 5900, 'Example_Internet', '2026-12-01', 'fixed'),
    book(1, 19050, 'Example_Strom', '2026-12-02', 'fixed'),
    book(2, 2315, 'Example_Migros', '2026-12-03'),
    book(1, 4580, 'Example_Coop', '2026-12-04'),
  ];
}

/** A settlement booked straight through the store (the API has its own tests). */
export const settle = (stores, overrides = {}, by = 2) => stores.settlements.create({
  client_id: clientId(), from_member: 2, to_member: 1, amount: 1000, day: '2026-12-05', way: 'twint', ...overrides,
}, { by, now: NOW }).settlement;
