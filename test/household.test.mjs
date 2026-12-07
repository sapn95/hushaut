import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/store/db.mjs';
import { ConflictError, ForbiddenError, ValidationError } from '../src/store/errors.mjs';
import { createStores } from '../src/store/index.mjs';
import { NOW, ctxOf, thrown, withLedger } from './fixtures/ledger.mjs';

const refusal = (fn, Class, key) => {
  const err = thrown(fn);
  assert.ok(err instanceof Class, `expected ${Class.name}, got ${err}`);
  assert.equal(err.key, key);
  return err;
};

const founder = (name = 'Example_Home') => ({ email: 'luca@example.com', household: name, name: 'Luca', short: 'lu', language: 'de' });

test('a household is made by createHousehold, with both months set to the month of now in the household zone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-household-'));
  const db = openDatabase(dir);
  try {
    const stores = createStores(db, { timeZone: 'Europe/Zurich' });
    assert.deepEqual(stores.householdIds(), []);
    const { household: id } = stores.access.createHousehold(founder(), NOW);
    assert.deepEqual(stores.forHousehold(id).household.get(), { id, name: 'Example_Home', start_month: '2026-12', open_month: '2026-12' });
    assert.equal(db.get('SELECT created_at FROM household').created_at, NOW.toISOString());
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the month is the one of the zone, not the one of UTC, on both sides of midnight', () => {
  const cases = [
    // 23:30 UTC on 31 December is already January in Zurich, still December in New York.
    ['Europe/Zurich', '2026-12-31T23:30:00Z', '2027-01'],
    ['America/New_York', '2026-12-31T23:30:00Z', '2026-12'],
    // 01:30 UTC on 1 January is still December in New York.
    ['America/New_York', '2027-01-01T01:30:00Z', '2026-12'],
    ['Pacific/Auckland', '2026-12-31T12:30:00Z', '2027-01'],
  ];
  for (const [timeZone, instant, month] of cases) {
    const dir = mkdtempSync(join(tmpdir(), 'hushaut-household-'));
    const db = openDatabase(dir);
    try {
      const stores = createStores(db, { timeZone });
      const { household } = stores.access.createHousehold(founder(), new Date(instant));
      assert.equal(stores.forHousehold(household).household.get().start_month, month, `${timeZone} ${instant}`);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('rename: administrators only, 1 to 40 characters, one history row with the names and nothing else', () => withLedger(({ stores, db, ctx }) => {
  assert.equal(stores.household.rename('  Example_Flat ', ctx(1)).name, 'Example_Flat');
  assert.equal(stores.household.get().name, 'Example_Flat');
  const op = stores.ledger.recent(1)[0];
  assert.deepEqual([op.entity, op.entity_id, op.action, op.before, op.after], ['household', 1, 'rename', { name: 'Home' }, { name: 'Example_Flat' }]);
  assert.throws(() => stores.household.rename('Example_Other', ctx(2)), ForbiddenError, 'a member is no administrator');
  for (const name of ['', '   ', 'x'.repeat(41), 5, null, undefined, 'bad\u0000name', '\u200b']) refusal(() => stores.household.rename(name, ctx(1)), ValidationError, 'error.household.name');
  assert.equal(refusal(() => stores.household.rename('', ctx(1)), ValidationError, 'error.household.name').field, 'household');
  assert.equal(stores.household.rename('x'.repeat(40), ctx(1)).name.length, 40);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM op WHERE action = 'rename'").n, 2, 'the refusals wrote nothing');
}));

test('a household is bound by its id: the other household neither sees nor changes this name or start balance', () => withLedger(({ stores, root }) => {
  const { household: otherId, member } = root.access.createHousehold({ email: 'noah@example.com', household: 'Example_Other', name: 'Noah', short: 'no', language: 'en' }, NOW);
  const other = root.forHousehold(otherId);
  other.household.rename('Example_Renamed', ctxOf(member));
  other.household.setStart({ start_month: '2026-11', balances: { [member]: 0 } }, ctxOf(member));
  assert.equal(stores.household.get().name, 'Home');
  assert.deepEqual(stores.household.get(), { id: 1, name: 'Home', start_month: '2026-12', open_month: '2026-12' });
  assert.equal(other.household.get().start_month, '2026-11');
  // A member of household 1 cannot act in household 2: that is a caller bug.
  assert.throws(() => other.household.rename('Example_X', ctxOf(1)), /member of this household/);
}));

test('setStart sets the month and the balances, replaces earlier ones, drops zeros and writes one history row', () => withLedger(({ stores, db, ctx }) => {
  const { household } = stores;
  assert.deepEqual(household.start(), { start_month: '2026-12', balances: [] });
  const first = household.setStart({ start_month: '2026-11', balances: { 2: -712, 1: 712 } }, ctx(1));
  assert.deepEqual(first, { start_month: '2026-11', balances: [{ member: 1, amount: 712 }, { member: 2, amount: -712 }] });
  assert.deepEqual(household.get(), { id: 1, name: 'Home', start_month: '2026-11', open_month: '2026-11' }, 'both months move');
  // A second call replaces the rows. A zero is not stored.
  const second = household.setStart({ start_month: '2026-10', balances: { 1: 0, 2: 0 } }, ctx(2));
  assert.deepEqual(second, { start_month: '2026-10', balances: [] });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM carry').n, 0);
  const third = household.setStart({ start_month: '2026-10', balances: { 1: -5000, 2: 5000 } }, ctx(1));
  assert.deepEqual(third.balances, [{ member: 1, amount: -5000 }, { member: 2, amount: 5000 }]);
  const ops = stores.ledger.recent(10).filter(op => op.entity === 'start').reverse();
  assert.equal(ops.length, 3);
  assert.deepEqual(ops[0], { id: ops[0].id, at: NOW.toISOString(), by: 1, entity: 'start', entity_id: null, action: 'set',
    before: { start_month: '2026-12', balances: {} }, after: { start_month: '2026-11', balances: { 1: 712, 2: -712 } } });
  assert.deepEqual(ops[1].before, ops[0].after, 'each row starts where the last ended');
  assert.deepEqual(ops[2].after, { start_month: '2026-10', balances: { 1: -5000, 2: 5000 } });
  assert.equal(ops[1].by, 2);
}));

test('setStart takes a balance for an inactive member and refuses a person who does not exist', () => withLedger(({ stores, db, ctx }) => {
  db.run('UPDATE member SET active = 0 WHERE id = 2');
  assert.equal(stores.household.setStart({ start_month: '2026-12', balances: { 1: 100, 2: -100 } }, ctx()).balances.length, 2);
  refusal(() => stores.household.setStart({ start_month: '2026-12', balances: { 1: 100, 9: -100 } }, ctx()), ValidationError, 'error.start.balances');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM carry').n, 2, 'the refusal changed nothing');
}));

test('setStart: balances that do not add up to zero are refused, and nothing is written', () => withLedger(({ stores, db, ctx }) => {
  stores.household.setStart({ start_month: '2026-12', balances: { 1: 300, 2: -300 } }, ctx());
  const before = db.get('SELECT COUNT(*) AS n FROM op').n;
  for (const balances of [{ 1: 100 }, { 1: 100, 2: -99 }, { 1: 100, 2: 100 }, { 1: -1 }]) {
    refusal(() => stores.household.setStart({ start_month: '2026-12', balances }, ctx()), ValidationError, 'error.start.sum');
  }
  assert.deepEqual(stores.household.start().balances, [{ member: 1, amount: 300 }, { member: 2, amount: -300 }]);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM op').n, before);
  // An empty set adds up to zero and clears the start balance.
  assert.deepEqual(stores.household.setStart({ start_month: '2026-12', balances: {} }, ctx()).balances, []);
}));

test('setStart: the month and the balances must be well formed', () => withLedger(({ stores, ctx }) => {
  for (const start_month of [undefined, null, '', '2026-1', '2026-13', '2026-00', '26-12', '1999-12', '2026-12-01', 202612, 'December']) {
    refusal(() => stores.household.setStart({ start_month, balances: {} }, ctx()), ValidationError, 'error.start.month');
  }
  refusal(() => stores.household.setStart(undefined, ctx()), ValidationError, 'error.start.month');
  // A JSON body of `null` is a refusal as well, not a TypeError that would end as a 500.
  refusal(() => stores.household.setStart(null, ctx()), ValidationError, 'error.start.month');
  const evil = JSON.parse('{"__proto__": 5, "1": -5}');
  const bad = [undefined, null, [], 'x', 5, evil, { constructor: 0 }, { 0: 0 }, { '01': 0 }, { 1: 1.5, 2: -1.5 }, { 1: '5', 2: -5 }, { 1: 10_000_001, 2: -10_000_001 }, { 1: NaN }];
  for (const balances of bad) refusal(() => stores.household.setStart({ start_month: '2026-12', balances }, ctx()), ValidationError, 'error.start.balances');
  assert.equal(stores.household.setStart({ start_month: '2026-12', balances: { 1: 10_000_000, 2: -10_000_000 } }, ctx()).balances[0].amount, 10_000_000);
  assert.throws(() => stores.household.setStart({ start_month: '2026-12', balances: {} }), /context/);
}));

test('setStart: not after the current month, which is the one of the zone', () => withLedger(({ stores, ctx }) => {
  refusal(() => stores.household.setStart({ start_month: '2027-01', balances: {} }, ctx()), ValidationError, 'error.start.future');
  assert.equal(stores.household.setStart({ start_month: '2026-12', balances: {} }, ctx()).start_month, '2026-12', 'the current month is the latest allowed');
  // 23:30 UTC on 31 December is January in Zurich and still December in New York.
  const late = new Date('2026-12-31T23:30:00Z');
  stores.household.setStart({ start_month: '2027-01', balances: {} }, ctxOf(1, late));
  assert.equal(stores.household.get().start_month, '2027-01');
}, { now: new Date('2026-12-05T14:05:09Z') }));

test('setStart: at most 24 months before the current month', () => withLedger(({ stores, db, ctx }) => {
  const past = start_month => refusal(() => stores.household.setStart({ start_month, balances: {} }, ctx()), ValidationError, 'error.start.past');
  // The current month is 2026-12: 24 months back is 2024-12.
  past('2024-11');
  past('2000-01');
  past('2023-12');
  assert.equal(stores.household.get().start_month, '2026-12', 'a refusal changes nothing');
  assert.equal(stores.household.setStart({ start_month: '2024-12', balances: {} }, ctx()).start_month, '2024-12', 'exactly 24 months is allowed');
  assert.equal(db.get("SELECT COUNT(*) AS n FROM op WHERE entity = 'start'").n, 1);
}, { now: new Date('2026-12-05T14:05:09Z') }));

test('setStart: the 24 months are counted across the turn of the year', () => withLedger(({ stores, ctx }) => {
  refusal(() => stores.household.setStart({ start_month: '2024-12', balances: {} }, ctx()), ValidationError, 'error.start.past');
  assert.equal(stores.household.setStart({ start_month: '2025-01', balances: {} }, ctx()).start_month, '2025-01');
}, { now: new Date('2027-01-05T14:05:09Z') }));

test('setStart: not after the current month in a zone behind UTC', () => withLedger(({ stores }) => {
  const late = new Date('2026-12-31T23:30:00Z');
  refusal(() => stores.household.setStart({ start_month: '2027-01', balances: {} }, ctxOf(1, late)), ValidationError, 'error.start.future');
}, { timeZone: 'America/New_York' }));

test('setStart: not after the earliest live booking, which can be an expense or a settlement, but a deleted one does not count', () => withLedger(({ stores, ctx, expense, settlement }) => {
  stores.household.setStart({ start_month: '2026-09', balances: {} }, ctx());
  const old = expense({ day: '2026-10-15' });
  refusal(() => stores.household.setStart({ start_month: '2026-11', balances: {} }, ctx()), ConflictError, 'error.start.after_booking');
  assert.equal(stores.household.setStart({ start_month: '2026-10', balances: {} }, ctx()).start_month, '2026-10', 'the month of the booking is fine');
  stores.expenses.remove(old.id, { version: old.version }, ctx());
  const payment = settlement({ day: '2026-10-20' });
  refusal(() => stores.household.setStart({ start_month: '2026-11', balances: {} }, ctx()), ConflictError, 'error.start.after_booking');
  stores.settlements.remove(payment.id, { version: payment.version }, ctx());
  assert.equal(stores.household.setStart({ start_month: '2026-11', balances: {} }, ctx()).start_month, '2026-11', 'only deleted bookings lie earlier');
}));

test('setStart: only while the open month is the start month', () => withLedger(({ stores, db, ctx }) => {
  stores.household.setStart({ start_month: '2026-11', balances: { 1: 5, 2: -5 } }, ctx());
  // From 0.5.0 a month close moves the open month. Here it is done by hand.
  db.run("UPDATE household SET open_month = '2026-12'");
  refusal(() => stores.household.setStart({ start_month: '2026-11', balances: {} }, ctx()), ConflictError, 'error.start.locked');
  assert.deepEqual(stores.household.start().balances, [{ member: 1, amount: 5 }, { member: 2, amount: -5 }]);
}));

test('the history row of a start names the actor, and is the only trace: no address', () => withLedger(({ stores, db, ctx }) => {
  stores.household.setStart({ start_month: '2026-12', balances: { 1: 1, 2: -1 } }, ctx(2));
  const row = db.get("SELECT * FROM op WHERE entity = 'start'");
  assert.equal(row.member_id, 2);
  assert.equal(row.entity_id, null);
  assert.doesNotMatch(JSON.stringify(row), /@/);
}));
