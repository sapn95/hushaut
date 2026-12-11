// The month close in the store: what closing writes, what it refuses, what
// stays locked afterwards, the way back, and the one thing the feature must
// never change: the balance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConflictError, LockedError, ValidationError } from '../src/store/errors.mjs';
import { statementData } from '../src/web/pages/money.mjs';
import { NOW, clientId, ctxOf, thrown, withLedger as ledger } from './fixtures/ledger.mjs';

/** Luca, Mara and Noah. */
const withLedger = (body, options) => ledger(body, { people: 3, ...options });

const refusal = (fn, Class, key, field) => {
  const err = thrown(fn);
  assert.ok(err instanceof Class, `expected ${Class.name}, got ${err}`);
  if (key !== undefined) assert.equal(err.key, key);
  if (field !== undefined) assert.equal(err.field, field);
  return err;
};
const carryRows = db => db.all('SELECT month, member_id, amount, source FROM carry ORDER BY month, member_id, source');
const at = day => new Date(`${day}T12:00:00Z`);

/** Opens the books in October 2026 with a start balance for three people, 5 December being today. */
function october(env) {
  const { stores, ctx } = env;
  stores.household.setStart({ start_month: '2026-10', balances: { 1: 712, 2: -512, 3: -200 } }, ctx(1));
  const noah = stores.members.get(3);
  // Noah moved in on 1 November: a period that reaches back is weighed by his days.
  stores.members.update(3, { name: noah.name, short: noah.short, language: noah.language, version: noah.version, moved_in: '2026-11-01' }, ctx(1));
}

const equal = [1, 2];
const make = (env, day, over = {}, by = 1) => env.expense({ day, split: { mode: 'equal', members: equal }, ...over }, by);

/** The rows of the fixture of the invariant test: periods, a fixed split, repeating entries and settlements, over October to December. */
function fill(env) {
  const { stores, ctx } = env;
  make(env, '2026-10-05', { amount: 4580, purpose: 'Example_Coop' });
  make(env, '2026-10-20', { amount: 12000, purpose: 'Example_Gas', split: { mode: 'percent', members: [1, 2, 3], percent: { 1: 50, 2: 30, 3: 20 } }, paid_by: 2 }, 2);
  // A period over three months, weighed by stays, booked in October.
  make(env, '2026-10-21', { amount: 90000, purpose: 'Example_Internet', category: 'fixed', period: { from: '2026-10-15', to: '2027-01-14' }, split: { mode: 'equal', members: [1, 2, 3] } });
  // A fixed split with a period: the typed amounts are for the whole period.
  make(env, '2026-11-02', { amount: 60000, purpose: 'Example_Insurance', category: 'fixed', period: { from: '2026-11-01', to: '2027-04-30' }, split: { mode: 'fixed', members: [1, 2, 3], fixed: { 1: 10000, 2: 20000 }, rest: 3 } });
  make(env, '2026-11-17', { amount: 3999, purpose: 'Example_Pharmacy', category: 'household', split: { mode: 'equal', members: [1, 2, 3] } }, 1);
  env.settlement({ amount: 5000, day: '2026-10-28', from_member: 2, to_member: 1 }, 2);
  env.settlement({ amount: 3000, day: '2026-11-25', from_member: 3, to_member: 1 }, 3);
  // The rent and a standing order, from October: booked as of today, which is the 5th of December.
  stores.repeating.create({
    client_id: clientId(), kind: 'expense', purpose: 'Example_Rent', amount: 150000, category: 'fixed', paid_by: 1, split: { mode: 'equal', members: [1, 2, 3] }, first_day: '2026-10-01', period_of: 'next', weekend: 'after',
  }, ctx(1));
  stores.repeating.create({ client_id: clientId(), kind: 'settlement', purpose: 'Example_Order', amount: 40000, from_member: 2, to_member: 1, way: 'bank', first_day: '2026-10-25', day_of_month: 25 }, ctx(1));
  const done = stores.repeating.bookDue(ctxOf(null, NOW));
  assert.equal(done.blocked.length, 0);
  assert.equal(done.booked.length, 5, 'rent and order booked for the months so far');
}

/** The balances worked out from the export alone, the way a person with the JSON would. */
function balancesFromExport(data) {
  const from = `${data.household.open_month}-01`;
  const sums = new Map(data.members.map(m => [m.id, 0]));
  const add = (id, amount) => sums.set(id, sums.get(id) + amount);
  for (const row of data.carry.filter(c => c.month === data.household.open_month)) add(row.member, row.amount);
  for (const e of data.expenses.filter(x => x.day >= from && !x.deleted_at)) {
    add(e.paid_by, e.amount);
    for (const s of e.shares) add(s.member, -s.amount);
  }
  for (const s of data.settlements.filter(x => x.day >= from && !x.deleted_at)) {
    add(s.from_member, s.amount);
    add(s.to_member, -s.amount);
  }
  return [...sums].map(([member, balance]) => ({ member, balance }));
}

/** Everything that says what somebody owes, in one value: the ledger, the statement, the settle-up, the export and the year view. */
function everything({ stores }) {
  const statement = statementData(stores);
  return {
    balances: stores.ledger.balances(),
    transfers: stores.ledger.transfers(),
    statement: statement.rows.map(r => ({ member: r.member, balance: r.balance, sum: r.carry + r.paid - r.share + r.sent - r.received })),
    fromExport: balancesFromExport(stores.exporter.data()),
    year: stores.ledger.yearView(2026, { now: NOW }),
    check: stores.ledger.check(),
  };
}

test('close writes the carry for everybody, adds up to zero, moves the open month and says so in the history', () => withLedger(env => {
  october(env);
  fill(env);
  const { stores, db } = env;
  // The balance at the end of October: what was booked in November and December is not in it.
  const before = stores.ledger.balances({ before: '2026-11-01' });
  assert.notDeepEqual(before, stores.ledger.balances(), 'the fixture has bookings after October');
  const result = stores.close.close({ month: '2026-10' }, env.ctx(2));
  assert.deepEqual(result, { closed: '2026-10', open: '2026-11', carry: before.map(b => ({ member: b.member, amount: b.balance })) });
  assert.equal(stores.household.get().open_month, '2026-11');
  const rows = carryRows(db).filter(r => r.source === 'close');
  assert.deepEqual(rows.map(r => [r.month, r.member_id, r.amount]), before.map(b => ['2026-11', b.member, b.balance]));
  assert.equal(rows.reduce((sum, r) => sum + r.amount, 0), 0);
  assert.equal(carryRows(db).filter(r => r.source === 'start').length, 3, 'the start rows stay');
  const op = stores.ledger.recent(1)[0];
  assert.deepEqual([op.entity, op.action, op.by], ['month', 'close', 2]);
  assert.deepEqual(op.before, { open_month: '2026-10' });
  assert.equal(op.after.open_month, '2026-11');
  assert.deepEqual(stores.household.carry(), { month: '2026-11', source: 'close', balances: before.map(b => ({ member: b.member, amount: b.balance })) });
}));

test('a close writes no row for a zero balance, so a person who never took part can still be removed', () => withLedger(env => {
  const { stores, db } = env;
  stores.household.setStart({ start_month: '2026-10', balances: {} }, env.ctx(1));
  make(env, '2026-10-05');
  assert.equal(stores.members.get(3).id, 3);
  stores.close.close({ month: '2026-10' }, env.ctx(1));
  const rows = carryRows(db).filter(r => r.source === 'close');
  assert.deepEqual(rows.map(r => [r.member_id, r.amount]), [[1, 2290], [2, -2290]], 'Noah has no row');
  assert.deepEqual(stores.household.carry().balances.map(b => b.member), [1, 2]);
  assert.deepEqual(stores.ledger.balances().map(b => [b.member, b.balance]), [[1, 2290], [2, -2290], [3, 0]]);
  assert.deepEqual(stores.members.remove(3, env.ctx(1)), { id: 3 });
  stores.close.reopen({ month: '2026-11' }, env.ctx(1));
  assert.equal(stores.household.get().open_month, '2026-10');
}));

test('close only takes the open month, and only once it has ended', () => withLedger(env => {
  october(env);
  const { stores, db } = env;
  // Today is 5 December: October is over, December is not.
  refusal(() => stores.close.close({ month: '2026-11' }, env.ctx()), ConflictError, 'error.close.stale', 'version');
  refusal(() => stores.close.close({ month: '2026-09' }, env.ctx()), ConflictError, 'error.close.stale');
  for (const bad of [undefined, null, {}, { month: 202610 }, { month: '2026-13' }, { month: '2026-1' }, { month: '1999-12' }]) {
    refusal(() => stores.close.close(bad, env.ctx()), ValidationError, 'error.close.month', 'month');
  }
  stores.close.close({ month: '2026-10' }, env.ctx());
  stores.close.close({ month: '2026-11' }, env.ctx());
  assert.equal(stores.household.get().open_month, '2026-12');
  refusal(() => stores.close.close({ month: '2026-12' }, env.ctx()), ConflictError, 'error.close.not_ended', 'month');
  assert.equal(stores.household.get().open_month, '2026-12', 'nothing moved');
  assert.equal(carryRows(db).filter(r => r.source === 'close').length, 6, 'two closes, three people each');
}));

test('the last day of the month is not over yet, the first day of the next is, in the household zone', async () => {
  // 30 November 23:30 in Zurich is 22:30 UTC; 1 December 00:30 in Zurich is 23:30 UTC the day before.
  await withLedger(env => {
    env.stores.household.setStart({ start_month: '2026-11', balances: {} }, ctxOf(1, new Date('2026-12-05T10:00:00Z')));
    refusal(() => env.stores.close.close({ month: '2026-11' }, ctxOf(1, new Date('2026-11-30T22:30:00Z'))), ConflictError, 'error.close.not_ended');
    assert.equal(env.stores.close.state({ now: new Date('2026-11-30T22:30:00Z') }).ended, false);
    assert.equal(env.stores.close.state({ now: new Date('2026-11-30T23:30:00Z') }).ended, true);
    assert.equal(env.stores.close.close({ month: '2026-11' }, ctxOf(1, new Date('2026-11-30T23:30:00Z'))).open, '2026-12');
  });
});

test('a stale or repeated request is a 409 and writes nothing twice', () => withLedger(env => {
  october(env);
  const { stores, db } = env;
  stores.close.close({ month: '2026-10' }, env.ctx(1));
  const ops = db.get('SELECT COUNT(*) AS n FROM op').n;
  const rows = carryRows(db);
  // The second tab, a double click and a replayed request all quote the month that was open.
  refusal(() => stores.close.close({ month: '2026-10' }, env.ctx(2)), ConflictError, 'error.close.stale', 'version');
  assert.deepEqual(carryRows(db), rows);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM op').n, ops);
  assert.equal(stores.household.get().open_month, '2026-11');
}));

test('a booking in a closed month is refused for every kind of write, and the database agrees', () => withLedger(env => {
  october(env);
  const { stores, db } = env;
  const old = make(env, '2026-10-10');
  const gone = make(env, '2026-10-11');
  stores.expenses.remove(gone.id, { version: 1 }, env.ctx());
  const payment = env.settlement({ day: '2026-10-12' });
  const paymentGone = env.settlement({ day: '2026-10-13' });
  stores.settlements.remove(paymentGone.id, { version: 1 }, env.ctx());
  stores.close.close({ month: '2026-10' }, env.ctx());
  const input = over => ({ client_id: clientId(), amount: 100, purpose: 'Example_Late', day: '2026-10-31', category: 'other', paid_by: 1, split: { mode: 'equal', members: equal }, ...over });
  const pay = over => ({ client_id: clientId(), from_member: 2, to_member: 1, amount: 100, day: '2026-10-31', way: 'cash', ...over });
  refusal(() => stores.expenses.create(input(), env.ctx()), LockedError, 'error.day.closed', 'day');
  refusal(() => stores.expenses.update(old.id, { ...input({ day: '2026-11-02' }), version: 1 }, env.ctx()), LockedError, 'error.expense.locked');
  refusal(() => stores.expenses.remove(old.id, { version: 1 }, env.ctx()), LockedError, 'error.expense.locked');
  refusal(() => stores.expenses.restore(gone.id, { version: 2 }, env.ctx()), LockedError, 'error.expense.locked');
  refusal(() => stores.settlements.update(payment.id, { ...pay({ day: '2026-11-02' }), version: 1 }, env.ctx(2)), LockedError, 'error.settlement.locked');
  refusal(() => stores.settlements.remove(payment.id, { version: 1 }, env.ctx(2)), LockedError, 'error.settlement.locked');
  refusal(() => stores.settlements.restore(paymentGone.id, { version: 2 }, env.ctx(2)), LockedError, 'error.settlement.locked');
  // Moving a booking of the open month into the closed one is the same refusal.
  const young = make(env, '2026-11-03');
  refusal(() => stores.expenses.update(young.id, { ...input({ day: '2026-10-31' }), version: 1 }, env.ctx()), LockedError, 'error.day.closed');
  const youngPayment = env.settlement({ day: '2026-11-03' });
  refusal(() => stores.settlements.update(youngPayment.id, { ...pay({ day: '2026-10-31' }), version: 1 }, env.ctx(2)), LockedError, 'error.day.closed');
  // SQL says the same to anybody who skips the store: rows, shares and the carry of a month before the open one.
  assert.match(thrown(() => db.run('DELETE FROM share WHERE expense_id = ?', old.id)).message, /before the open month/);
  assert.match(thrown(() => db.run('UPDATE share SET amount = amount + 1 WHERE expense_id = ?', old.id)).message, /before the open month/);
  assert.match(thrown(() => db.run("DELETE FROM carry WHERE month = '2026-10'")).message, /before the open month/);
  assert.match(thrown(() => db.run("UPDATE carry SET amount = amount + 1 WHERE month = '2026-10'")).message, /before the open month/);
  assert.match(thrown(() => db.run("INSERT INTO carry (household_id, month, member_id, amount, source) VALUES (1, '2026-09', 1, 0, 'close')")).message, /before the open month/);
  assert.deepEqual(stores.ledger.check(), []);
}));

test('a settlement entered after its month was closed is dated on the first open day, once, and an expense is refused', () => withLedger(env => {
  october(env);
  const { stores } = env;
  stores.close.close({ month: '2026-10' }, env.ctx());
  const before = stores.ledger.balances();
  const body = { client_id: clientId(), from_member: 2, to_member: 1, amount: 100, day: '2026-10-30', way: 'cash' };
  const late = stores.settlements.create(body, env.ctx(2));
  assert.equal(late.created, true);
  assert.equal(late.settlement.day, '2026-11-01');
  assert.equal(stores.ledger.balances().find(b => b.member === 2).balance, before.find(b => b.member === 2).balance + 100, 'the payment counts');
  // The same request again is the same settlement, not a conflict. Another body under the id is one.
  const again = stores.settlements.create(body, env.ctx(2));
  assert.deepEqual([again.created, again.settlement.id], [false, late.settlement.id]);
  refusal(() => stores.settlements.create({ ...body, day: '2026-11-02' }, env.ctx(2)), ConflictError, 'error.booking.saved_before');
  refusal(() => stores.settlements.create({ ...body, client_id: clientId(), day: '2026-10-32' }, env.ctx(2)), ValidationError, 'error.day.invalid', 'day');
  refusal(() => make(env, '2026-10-30'), LockedError, 'error.day.closed', 'day');
  assert.deepEqual(stores.ledger.check(), []);
}));

test('a schedule moved into a closed month books nothing there', () => withLedger(env => {
  october(env);
  const { stores, db } = env;
  // Made on 5 October for 1 March 2027, so nothing is due and nothing is booked.
  const entry = stores.repeating.create({
    client_id: clientId(), kind: 'expense', purpose: 'Example_Fee', amount: 100000, category: 'fixed', paid_by: 1, split: { mode: 'equal', members: equal }, first_day: '2027-03-01',
  }, ctxOf(1, at('2026-10-05'))).entry;
  stores.close.close({ month: '2026-10' }, env.ctx());
  const moved = stores.repeating.update(entry.id, { first_day: '2026-10-20', day_of_month: 20, version: entry.version }, env.ctx(1));
  assert.equal(moved.skip_before, '2026-11-01', 'the new schedule counts from the open month');
  const done = stores.repeating.bookDue(ctxOf(null, NOW));
  assert.deepEqual(done.booked.map(b => b.due_day), ['2026-11-20'], 'October 20 is not booked on 1 November');
  assert.deepEqual(db.all('SELECT day, due_day FROM expense WHERE repeating_id = ?', entry.id), [{ day: '2026-11-20', due_day: '2026-11-20' }]);
  // A change that leaves the schedule alone keeps what was there.
  const renamed = stores.repeating.update(entry.id, { purpose: 'Example_Fee2', version: moved.version }, env.ctx(1));
  assert.equal(renamed.skip_before, '2026-11-01');
}));

test('a due day from before the start month is not booked, even when the entry was made before the start month moved', () => withLedger(env => {
  const { stores, db } = env;
  stores.household.setStart({ start_month: '2026-05', balances: {} }, env.ctx(1));
  const entry = stores.repeating.create({
    client_id: clientId(), kind: 'expense', purpose: 'Example_Fee', amount: 5000, category: 'fixed', paid_by: 1, split: { mode: 'equal', members: equal }, first_day: '2026-05-25',
  }, ctxOf(1, at('2026-05-20'))).entry;
  stores.household.setStart({ start_month: '2026-10', balances: {} }, env.ctx(1));
  const done = stores.repeating.bookDue(ctxOf(null, NOW));
  assert.deepEqual(done.booked.map(b => b.due_day), ['2026-10-25', '2026-11-25']);
  assert.deepEqual(db.all('SELECT day FROM expense WHERE repeating_id = ? ORDER BY day', entry.id).map(r => r.day), ['2026-10-25', '2026-11-25']);
}));

test('a repeating booking due in a closed month is dated on the first open day, once, with its period from the nominal month', () => withLedger(env => {
  october(env);
  const { stores, db } = env;
  // The rent and a standing order of Noah are made on 20 November and fall due on the 28th. Noah is away then, so the run cannot book them.
  const made = ctxOf(1, at('2026-11-20'));
  const rent = stores.repeating.create({
    client_id: clientId(), kind: 'expense', purpose: 'Example_Rent', amount: 90000, category: 'fixed', paid_by: 3, split: { mode: 'equal', members: [1, 3] }, first_day: '2026-11-28', period_of: 'next',
  }, made).entry;
  const order = stores.repeating.create({ client_id: clientId(), kind: 'settlement', purpose: 'Example_Order', amount: 5000, from_member: 3, to_member: 1, way: 'bank', first_day: '2026-11-28' }, made).entry;
  stores.members.setActive(3, { active: false, version: 2 }, ctxOf(1, at('2026-11-25')));
  const sweep = stores.repeating.bookDue(ctxOf(null, at('2026-11-29')));
  assert.deepEqual(sweep.booked, []);
  assert.equal(sweep.blocked.length, 2);
  stores.close.close({ month: '2026-10' }, env.ctx());
  stores.close.close({ month: '2026-11' }, env.ctx());
  stores.members.setActive(3, { active: true, version: 3 }, env.ctx(1));
  const late = stores.repeating.bookDue(ctxOf(null, NOW));
  assert.deepEqual(late.booked.map(b => [b.kind, b.due_day]).sort(), [['expense', '2026-11-28'], ['settlement', '2026-11-28']]);
  const booked = db.get('SELECT day, due_day, period_from, period_to FROM expense WHERE repeating_id = ?', rent.id);
  assert.deepEqual(booked, { day: '2026-12-01', due_day: '2026-11-28', period_from: '2026-12-01', period_to: '2026-12-31' });
  assert.deepEqual(db.get('SELECT day, due_day FROM settlement WHERE repeating_id = ?', order.id), { day: '2026-12-01', due_day: '2026-11-28' });
  // Nothing is booked twice, and a due day from before the entry existed is never booked.
  assert.deepEqual(stores.repeating.bookDue(ctxOf(null, NOW)).booked, []);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM expense WHERE repeating_id = ?', rent.id).n, 1);
  assert.deepEqual(stores.ledger.check(), []);
}));

test('an entry made after a month was closed does not book the due days from before it existed', () => withLedger(env => {
  october(env);
  const { stores, db } = env;
  stores.close.close({ month: '2026-10' }, env.ctx());
  stores.repeating.create({ client_id: clientId(), kind: 'expense', purpose: 'Example_Old', amount: 1000, category: 'fixed', paid_by: 1, split: { mode: 'equal', members: equal }, first_day: '2026-10-01' }, env.ctx());
  stores.repeating.bookDue(ctxOf(null, NOW));
  assert.deepEqual(db.all('SELECT day, due_day FROM expense WHERE repeating_id IS NOT NULL ORDER BY due_day'), [
    { day: '2026-11-01', due_day: '2026-11-01' },
    { day: '2026-12-01', due_day: '2026-12-01' },
  ], 'October was closed before the entry was made on 5 December');
}));

test('reopen takes the carry away and opens the month again, but not once somebody booked in the open month', () => withLedger(env => {
  october(env);
  fill(env);
  const { stores, db } = env;
  stores.close.close({ month: '2026-10' }, env.ctx());
  stores.close.close({ month: '2026-11' }, env.ctx());
  assert.equal(stores.close.state({ now: NOW }).can_reopen, true, 'the rows of December are the rent and the order, which the system booked');
  const result = stores.close.reopen({ month: '2026-12' }, env.ctx(2));
  assert.deepEqual(result, { reopened: '2026-11', open: '2026-11' });
  assert.equal(stores.household.get().open_month, '2026-11');
  assert.deepEqual(carryRows(db).filter(r => r.source === 'close').map(r => r.month), ['2026-11', '2026-11', '2026-11']);
  const op = stores.ledger.recent(1)[0];
  assert.deepEqual([op.entity, op.action, op.by, op.after], ['month', 'reopen', 2, { open_month: '2026-11' }]);
  assert.deepEqual(Object.keys(op.before.carry), ['1', '2', '3']);
  // November is open: somebody books there, so October cannot be reopened.
  make(env, '2026-11-20');
  refusal(() => stores.close.reopen({ month: '2026-11' }, env.ctx()), ConflictError, 'error.reopen.booked', 'month');
  assert.equal(stores.close.state({ now: NOW }).can_reopen, false);
  assert.equal(stores.household.get().open_month, '2026-11');
}));

test('a deleted booking and a booking of the system do not stop a reopen, a settlement of a person does', () => withLedger(env => {
  october(env);
  const { stores } = env;
  stores.close.close({ month: '2026-10' }, env.ctx());
  const gone = make(env, '2026-11-12');
  stores.expenses.remove(gone.id, { version: 1 }, env.ctx());
  assert.equal(stores.close.state({ now: NOW }).can_reopen, true, 'a deleted booking is no booking');
  env.settlement({ day: '2026-11-15' });
  assert.equal(stores.close.state({ now: NOW }).can_reopen, false);
  refusal(() => stores.close.reopen({ month: '2026-11' }, env.ctx()), ConflictError, 'error.reopen.booked');
}));

test('reopen needs a closed month, the month that is open now, and a valid month', () => withLedger(env => {
  october(env);
  const { stores, db } = env;
  refusal(() => stores.close.reopen({ month: '2026-10' }, env.ctx()), ConflictError, 'error.reopen.nothing', 'month');
  assert.equal(stores.close.state({ now: NOW }).closed, null);
  stores.close.close({ month: '2026-10' }, env.ctx());
  assert.equal(stores.close.state({ now: NOW }).closed, '2026-10');
  refusal(() => stores.close.reopen({ month: '2026-10' }, env.ctx()), ConflictError, 'error.close.stale', 'version');
  refusal(() => stores.close.reopen({ month: 'x' }, env.ctx()), ValidationError, 'error.close.month');
  const rows = carryRows(db);
  stores.close.reopen({ month: '2026-11' }, env.ctx());
  // A repeated reopen is stale and writes nothing.
  refusal(() => stores.close.reopen({ month: '2026-11' }, env.ctx()), ConflictError, 'error.close.stale');
  assert.equal(carryRows(db).length, rows.length - 3);
  // The start balance can be changed again, since no month is closed.
  assert.equal(stores.household.setStart({ start_month: '2026-10', balances: {} }, env.ctx()).balances.length, 0);
}));

test('the start balance cannot move while a month is closed, and moving it back after a reopen works', () => withLedger(env => {
  october(env);
  env.stores.close.close({ month: '2026-10' }, env.ctx());
  refusal(() => env.stores.household.setStart({ start_month: '2026-09', balances: {} }, env.ctx()), ConflictError, 'error.start.locked');
  env.stores.close.reopen({ month: '2026-11' }, env.ctx());
  assert.equal(env.stores.household.setStart({ start_month: '2026-09', balances: { 1: 100, 2: -100 } }, env.ctx()).start_month, '2026-09');
  assert.equal(env.stores.household.get().open_month, '2026-09');
}));

test('the balance is the same number before and after a close and after a reopen, on every page and in the export', () => withLedger(env => {
  october(env);
  fill(env);
  const { stores } = env;
  const start = everything(env);
  assert.deepEqual(start.check, []);
  assert.equal(start.balances.reduce((sum, b) => sum + b.balance, 0), 0);
  assert.ok(start.balances.some(b => b.balance !== 0) && start.transfers.length > 0, 'a fixture with something to settle');
  assert.deepEqual(start.fromExport, start.balances, 'the export alone gives the ledger\'s balance');
  assert.deepEqual(start.statement.map(r => [r.member, r.balance]), start.statement.map(r => [r.member, r.sum]));

  stores.close.close({ month: '2026-10' }, env.ctx());
  const october1 = everything(env);
  stores.close.close({ month: '2026-11' }, env.ctx());
  const november = everything(env);
  for (const after of [october1, november]) {
    assert.deepEqual(after.balances, start.balances);
    assert.deepEqual(after.transfers, start.transfers);
    assert.deepEqual(after.fromExport, start.balances, 'the export carries the carry rows and open_month, which is all it needs');
    assert.deepEqual(after.statement.map(r => [r.member, r.balance]), start.statement.map(r => [r.member, r.balance]));
    assert.deepEqual(after.statement.map(r => [r.member, r.sum]), after.statement.map(r => [r.member, r.balance]), 'each statement line adds up');
    assert.deepEqual(after.year, start.year, 'the year view and its forecast do not move');
    assert.deepEqual(after.check, []);
  }
  stores.close.reopen({ month: '2026-12' }, env.ctx());
  assert.equal(stores.household.get().open_month, '2026-11');
  assert.deepEqual(everything(env), october1, 'after the reopen everything is as it was after the first close');
  // November has bookings of people, so October stays closed.
  refusal(() => stores.close.reopen({ month: '2026-11' }, env.ctx()), ConflictError, 'error.reopen.booked');
  assert.deepEqual(everything(env), october1);
}));

test('the statement starts every member with the carry of the closed month', () => withLedger(env => {
  october(env);
  fill(env);
  const { stores } = env;
  assert.equal(statementData(stores).carrySource, 'start');
  stores.close.close({ month: '2026-10' }, env.ctx());
  const data = statementData(stores);
  assert.equal(data.carrySource, 'close');
  assert.deepEqual(data.rows.map(r => r.carry), stores.household.carry().balances.map(b => b.amount));
  assert.ok(data.rows.every(r => r.paid >= 0 && r.carry + r.paid - r.share + r.sent - r.received === r.balance), 'each line adds up to the balance');
}));

test('the export holds the carry rows and the open month', () => withLedger(env => {
  october(env);
  env.stores.close.close({ month: '2026-10' }, env.ctx());
  const data = env.stores.exporter.data();
  assert.deepEqual(data.household, { name: 'Home', start_month: '2026-10', open_month: '2026-11' });
  assert.deepEqual(data.carry.map(r => [r.month, r.member, r.source]), [
    ['2026-10', 1, 'start'], ['2026-10', 2, 'start'], ['2026-10', 3, 'start'],
    ['2026-11', 1, 'close'], ['2026-11', 2, 'close'], ['2026-11', 3, 'close'],
  ]);
  assert.deepEqual(data.start.balances.length, 3);
  assert.equal(JSON.stringify(data).includes('example.com'), false);
}));

test('check finds a close whose carry does not add up', () => withLedger(env => {
  october(env);
  env.stores.close.close({ month: '2026-10' }, env.ctx());
  assert.deepEqual(env.stores.ledger.check(), []);
  env.db.exec("DROP TRIGGER carry_closed_update");
  env.db.run("UPDATE carry SET amount = amount + 5 WHERE source = 'close' AND member_id = 1");
  assert.deepEqual(env.stores.ledger.check().map(p => p.problem), ['close_sum', 'balance_sum']);
}));

test('a write needs a member of the household as its author', () => withLedger(env => {
  october(env);
  assert.throws(() => env.stores.close.close({ month: '2026-10' }, { by: 9, now: NOW }), TypeError);
  assert.throws(() => env.stores.close.reopen({ month: '2026-11' }, { by: 1 }), TypeError);
  assert.equal(env.stores.household.get().open_month, '2026-10');
}));
