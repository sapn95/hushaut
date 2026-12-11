import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConflictError, LockedError, NotFoundError, StaleError, ValidationError } from '../src/store/errors.mjs';
import { WAYS } from '../src/store/settlements.mjs';
import { MAX_AMOUNT } from '../public/lib/money.js';
import { NOW, clientId, ctxOf, thrown, withLedger } from './fixtures/ledger.mjs';

const refusal = (fn, Class, key, field) => {
  const err = thrown(fn);
  assert.ok(err instanceof Class, `expected ${Class.name}, got ${err}`);
  if (key !== undefined) assert.equal(err.key, key);
  if (field !== undefined) assert.equal(err.field, field);
  return err;
};
const input = (over = {}) => ({ client_id: clientId(), from_member: 2, to_member: 1, amount: 1000, day: '2026-12-05', way: 'twint', ...over });
const pay = ({ stores, ctx }, over, by = 2) => stores.settlements.create(input(over), ctx(by));

test('ways are a list in code', () => {
  assert.deepEqual(WAYS, ['twint', 'bank', 'cash']);
});

test('create books a settlement with its direction as given and one history row', () => withLedger(ctx => {
  const { stores, db } = ctx;
  const result = pay(ctx, { amount: 8420, way: 'bank' });
  assert.equal(result.created, true);
  assert.deepEqual(result.settlement, {
    id: 1, from_member: 2, to_member: 1, amount: 8420, day: '2026-12-05', way: 'bank', repeating_id: null, due_day: null, version: 1, created_by: 2, created_at: NOW.toISOString(), deleted_at: null,
  });
  assert.equal('client_id' in result.settlement, false);
  assert.deepEqual(stores.settlements.get(1), result.settlement);
  const [op] = stores.settlements.history(1);
  assert.deepEqual(op, { id: op.id, at: NOW.toISOString(), by: 2, entity: 'settlement', entity_id: 1, action: 'create', before: null, after: result.settlement });
  // The store never turns the direction round, whatever the balance says: here Luca owes nobody and Mara pays him anyway.
  assert.deepEqual(stores.ledger.balances(), [{ member: 1, balance: -8420 }, { member: 2, balance: 8420 }]);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM settlement').n, 1);
}));

test('a repeat of the same client id by the same member books once, another member books again', () => withLedger(ctx => {
  const { stores, db } = ctx;
  const id = clientId();
  const first = stores.settlements.create(input({ client_id: id }), ctx.ctx(2));
  const ops = db.get('SELECT COUNT(*) AS n FROM op').n;
  assert.deepEqual(stores.settlements.create(input({ client_id: id }), ctx.ctx(2)), { settlement: first.settlement, created: false });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM op').n, ops);
  const other = stores.settlements.create(input({ client_id: id }), ctx.ctx(1));
  assert.equal(other.created, true);
  assert.notEqual(other.settlement.id, first.settlement.id);
  const sys1 = stores.settlements.create(input({ client_id: id }), ctx.ctx(null));
  const sys2 = stores.settlements.create(input({ client_id: id }), ctx.ctx(null));
  assert.deepEqual([sys1.created, sys2.created, sys1.settlement.id === sys2.settlement.id], [true, false, true]);
}));

test('a repeat of a client id with another body is a conflict that says the entry was saved, and writes nothing', () => withLedger(ctx => {
  const { stores, db } = ctx;
  const id = clientId();
  const first = stores.settlements.create(input({ client_id: id }), ctx.ctx(2));
  const ops = db.get('SELECT COUNT(*) AS n FROM op').n;
  for (const over of [{ amount: 5000 }, { amount: 1 }, { day: '2026-12-04' }, { day: '2020-01-01' }, { way: 'cash' }, { way: 'x' }, { from_member: 1, to_member: 2 }, { from_member: 9 }, { to_member: 9 }]) {
    refusal(() => stores.settlements.create(input({ client_id: id, ...over }), ctx.ctx(2)), ConflictError, 'error.booking.saved_before', 'client_id');
  }
  assert.equal(db.get('SELECT COUNT(*) AS n FROM op').n, ops);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM settlement').n, 1);
  assert.deepEqual(stores.settlements.get(1), first.settlement);
}));

test('a replay of a payment that was moved to the first open day matches only a valid day in an earlier month', () => withLedger(ctx => {
  const { stores } = ctx;
  const id = 'Example_late_client_01';
  const first = stores.settlements.create(input({ client_id: id, day: '2026-11-30' }), ctx.ctx(2));
  assert.equal(first.settlement.day, '2026-12-01');
  for (const day of ['2026-11-30', '2026-11-01', '2020-01-01', '2026-12-01']) assert.equal(stores.settlements.create(input({ client_id: id, day }), ctx.ctx(2)).created, false, day);
  for (const day of ['', '0', '-', '2026-02-30', '2026-12-5', '2026-12-02', '2026-11', null, undefined, 5]) {
    refusal(() => stores.settlements.create(input({ client_id: id, day }), ctx.ctx(2)), ConflictError, 'error.booking.saved_before', 'client_id');
  }
}));

test('every field is checked, with a key and a field of its own', () => withLedger(ctx => {
  const { stores, db } = ctx;
  const bad = (over, key, field) => refusal(() => pay(ctx, over), ValidationError, key, field);
  for (const client_id of ['short', undefined, 'x'.repeat(65), 'has space has space']) bad({ client_id }, 'error.booking.client_id', 'client_id');
  for (const from_member of [9, 0, '2', null, undefined, 1.5]) bad({ from_member }, 'error.settlement.from_member', 'from_member');
  for (const to_member of [9, 0, '1', null, undefined]) bad({ to_member }, 'error.settlement.to_member', 'to_member');
  bad({ from_member: 1, to_member: 1 }, 'error.settlement.same_member', 'to_member');
  for (const amount of [0, -5, 1.5, '10', null, undefined, NaN, MAX_AMOUNT + 1]) bad({ amount }, 'error.settlement.amount', 'amount');
  assert.equal(pay(ctx, { amount: MAX_AMOUNT }).created, true);
  assert.equal(pay(ctx, { amount: 1 }).created, true);
  for (const way of ['', 'Twint', 'wire', undefined, null, 1, '__proto__']) bad({ way }, 'error.settlement.way', 'way');
  for (const way of WAYS) assert.equal(pay(ctx, { way }).settlement.way, way);
  db.run('UPDATE member SET active = 0 WHERE id = 2');
  bad({ from_member: 2, to_member: 1 }, 'error.settlement.from_member');
  bad({ from_member: 1, to_member: 2 }, 'error.settlement.to_member');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM settlement').n, 2 + WAYS.length);
  assert.throws(() => stores.settlements.create(input(), undefined), TypeError);
  refusal(() => stores.settlements.create(undefined, ctx.ctx()), ValidationError, 'error.booking.client_id');
}));

test('day: the same rules as an expense, at their edges, except that a day before the open month is moved to its first day', () => withLedger(ctx => {
  // 5 December 2026 in Zurich, December open.
  for (const day of ['2026-12-01', '2026-12-05', '2026-12-06']) assert.equal(pay(ctx, { day }).settlement.day, day);
  assert.equal(pay(ctx, { day: '2026-11-30' }).settlement.day, '2026-12-01');
  refusal(() => pay(ctx, { day: '2026-12-07' }), ValidationError, 'error.day.future', 'day');
  for (const day of ['2026-02-30', '2026-12-5', 'x', null, undefined]) refusal(() => pay(ctx, { day }), ValidationError, 'error.day.invalid', 'day');
}));

test('day: tomorrow is read in the household zone', async () => {
  await withLedger(ctx => {
    assert.equal(pay(ctx, { day: '2026-12-06' }).created, true);
    refusal(() => pay(ctx, { day: '2026-12-07' }), ValidationError, 'error.day.future');
  }, { now: new Date('2026-12-06T02:00:00Z'), timeZone: 'America/New_York' });
  await withLedger(ctx => {
    assert.equal(pay(ctx, { day: '2026-12-07' }).created, true);
    refusal(() => pay(ctx, { day: '2026-12-08' }), ValidationError, 'error.day.future');
  }, { now: new Date('2026-12-05T23:30:00Z'), timeZone: 'Europe/Zurich' });
  await withLedger(ctx => {
    refusal(() => pay(ctx, { day: '2028-02-30' }), ValidationError, 'error.day.invalid');
    assert.equal(pay(ctx, { day: '2028-02-29' }).created, true);
  }, { now: new Date('2028-02-28T10:00:00Z') });
});

test('update: a version, a stale version, new fields checked like a create, and both rows in the history', () => withLedger(ctx => {
  const { stores } = ctx;
  const created = pay(ctx, {}).settlement;
  refusal(() => stores.settlements.update(1, input(), ctx.ctx()), ValidationError, 'error.version.missing', 'version');
  const next = stores.settlements.update(1, input({ amount: 2500, way: 'cash', from_member: 1, to_member: 2, version: 1 }), ctx.ctx(1));
  assert.deepEqual([next.version, next.amount, next.way, next.from_member, next.to_member, next.created_by], [2, 2500, 'cash', 1, 2, 2]);
  const stale = refusal(() => stores.settlements.update(1, input({ version: 1 }), ctx.ctx()), StaleError, 'error.version.stale');
  assert.equal(stale.current, 2);
  refusal(() => stores.settlements.update(1, input({ version: 2, amount: 0 }), ctx.ctx()), ValidationError, 'error.settlement.amount');
  refusal(() => stores.settlements.update(1, input({ version: 2, way: 'x' }), ctx.ctx()), ValidationError, 'error.settlement.way');
  refusal(() => stores.settlements.update(99, input({ version: 1 }), ctx.ctx()), NotFoundError);
  refusal(() => stores.settlements.update('1', input({ version: 1 }), ctx.ctx()), NotFoundError);
  const history = stores.settlements.history(1);
  assert.deepEqual(history.map(h => [h.action, h.by]), [['create', 2], ['update', 1]]);
  assert.deepEqual([history[1].before, history[1].after], [created, next]);
}));

test('a member who left stays in an old settlement, and cannot be put into one', () => withLedger(ctx => {
  const { stores, db } = ctx;
  pay(ctx, {});
  db.run('UPDATE member SET active = 0 WHERE id = 2');
  assert.equal(stores.settlements.update(1, input({ amount: 700, version: 1 }), ctx.ctx(1)).amount, 700, 'unchanged parties pass');
  stores.members.add({ name: 'Noah', short: 'NO', language: 'en' }, ctx.ctx());
  db.run('UPDATE member SET active = 0 WHERE id = 3');
  refusal(() => stores.settlements.update(1, input({ from_member: 3, version: 2 }), ctx.ctx(1)), ValidationError, 'error.settlement.from_member');
  refusal(() => stores.settlements.update(1, input({ to_member: 3, from_member: 2, version: 2 }), ctx.ctx(1)), ValidationError, 'error.settlement.to_member');
}));

test('delete is soft and restore brings it back; a deleted one cannot be edited, deleted or restored twice', () => withLedger(ctx => {
  const { stores, db } = ctx;
  pay(ctx, {});
  refusal(() => stores.settlements.restore(1, { version: 1 }, ctx.ctx()), ConflictError, 'error.settlement.not_deleted');
  refusal(() => stores.settlements.remove(1, {}, ctx.ctx()), ValidationError, 'error.version.missing');
  refusal(() => stores.settlements.remove(1, { version: 4 }, ctx.ctx()), StaleError);
  const gone = stores.settlements.remove(1, { version: 1 }, ctxOf(1, new Date('2026-12-05T18:00:00Z')));
  assert.deepEqual([gone.deleted_at, gone.version], ['2026-12-05T18:00:00.000Z', 2]);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM settlement').n, 1);
  assert.deepEqual(stores.ledger.balances().map(b => b.balance), [0, 0], 'a deleted settlement counts for nothing');
  refusal(() => stores.settlements.update(1, input({ version: 2 }), ctx.ctx()), ConflictError, 'error.settlement.deleted');
  refusal(() => stores.settlements.remove(1, { version: 2 }, ctx.ctx()), ConflictError, 'error.settlement.deleted');
  refusal(() => stores.settlements.restore(1, { version: 1 }, ctx.ctx()), StaleError);
  const back = stores.settlements.restore(1, { version: 2 }, ctx.ctx());
  assert.deepEqual([back.deleted_at, back.version], [null, 3]);
  assert.deepEqual(stores.ledger.balances().map(b => b.balance), [-1000, 1000]);
  assert.deepEqual(stores.settlements.history(1).map(h => h.action), ['create', 'remove', 'restore']);
  refusal(() => stores.settlements.remove(99, { version: 1 }, ctx.ctx()), NotFoundError);
  // A person who left cannot be put back into the books by a restore.
  stores.settlements.remove(1, { version: 3 }, ctx.ctx());
  db.run('UPDATE member SET active = 0 WHERE id = 1');
  refusal(() => stores.settlements.restore(1, { version: 4 }, ctx.ctx()), ValidationError, 'error.settlement.to_member');
}));

test('a settlement in a closed month cannot be edited, deleted or restored, and the database agrees', () => withLedger(ctx => {
  const { stores, db } = ctx;
  stores.household.setStart({ start_month: '2026-11', balances: {} }, ctx.ctx());
  const old = pay(ctx, { day: '2026-11-20' }).settlement;
  const dead = pay(ctx, { day: '2026-11-21' }).settlement;
  stores.settlements.remove(dead.id, { version: 1 }, ctx.ctx());
  db.run("UPDATE household SET open_month = '2026-12'");
  refusal(() => stores.settlements.update(old.id, input({ day: '2026-12-02', version: 1 }), ctx.ctx()), LockedError, 'error.settlement.locked', 'day');
  refusal(() => stores.settlements.remove(old.id, { version: 1 }, ctx.ctx()), LockedError, 'error.settlement.locked');
  refusal(() => stores.settlements.restore(dead.id, { version: 2 }, ctx.ctx()), LockedError, 'error.settlement.locked');
  assert.match(thrown(() => db.run("UPDATE settlement SET deleted_at = 't' WHERE id = ?", old.id)).message, /before the open month/);
  assert.match(thrown(() => db.run("INSERT INTO settlement (from_member, to_member, amount, day, way, created_at) VALUES (2, 1, 5, '2026-11-30', 'cash', 't')")).message, /before the open month/);
}));

test('list: the live settlements, newest day first and then newest id; get and history say not found for a stranger', () => withLedger(ctx => {
  const { stores } = ctx;
  const a = pay(ctx, { day: '2026-12-02' }).settlement;
  const b = pay(ctx, { day: '2026-12-05' }).settlement;
  const c = pay(ctx, { day: '2026-12-05' }).settlement;
  const d = pay(ctx, { day: '2026-12-03' }).settlement;
  stores.settlements.remove(d.id, { version: 1 }, ctx.ctx());
  assert.deepEqual(stores.settlements.list(), [c, b, a]);
  for (const id of [99, 0, -1, 1.5, '1', null]) {
    refusal(() => stores.settlements.get(id), NotFoundError);
    refusal(() => stores.settlements.history(id), NotFoundError);
  }
  assert.equal(stores.settlements.get(d.id).deleted_at !== null, true, 'get shows a deleted one');
}));

test('a failing history row takes the settlement with it', () => withLedger(ctx => {
  const { stores, db } = ctx;
  pay(ctx, {});
  db.exec("CREATE TRIGGER no_settlement_history BEFORE INSERT ON op WHEN NEW.entity = 'settlement' BEGIN SELECT RAISE(ABORT, 'boom'); END");
  assert.throws(() => pay(ctx, { amount: 5 }), /boom/);
  assert.throws(() => stores.settlements.update(1, input({ amount: 5, version: 1 }), ctx.ctx()), /boom/);
  assert.throws(() => stores.settlements.remove(1, { version: 1 }, ctx.ctx()), /boom/);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM settlement').n, 1);
  assert.deepEqual([stores.settlements.get(1).amount, stores.settlements.get(1).version, stores.settlements.get(1).deleted_at], [1000, 1, null]);
}));
