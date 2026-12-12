// Repeating entries: the rent and a standing order, booked by the app itself,
// once per entry and due day, and the year view built on them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOW, clientId, ctxOf, thrown, withLedger } from './fixtures/ledger.mjs';
import { scheduleCard } from '../src/web/pages/repeating-parts.mjs';
import { ConflictError, NotFoundError, StaleError, ValidationError } from '../src/store/errors.mjs';

const at = day => new Date(`${day}T12:00:00Z`);
/** The system books: nobody is acting. */
const system = day => ctxOf(null, at(day));

const RENT = { kind: 'expense', purpose: 'Example_Rent', amount: 200000, category: 'fixed', paid_by: 1, split: { mode: 'equal', members: [1, 2] }, first_day: '2026-12-01' };
const ORDER = { kind: 'settlement', purpose: 'Example_Standing order', amount: 130000, from_member: 2, to_member: 1, way: 'bank', first_day: '2026-12-25', day_of_month: 25 };

const make = (env, input, by = 1) => env.stores.repeating.create({ client_id: clientId(), ...input }, env.ctx(by));
const count = (db, table) => db.get(`SELECT COUNT(*) AS n FROM ${table}`).n;
const days = (db, table) => db.all(`SELECT due_day FROM ${table} WHERE repeating_id IS NOT NULL ORDER BY due_day`).map(r => r.due_day);

test('an entry is made, read back with its counts and its next due day, and the history says so', () => withLedger(env => {
  const { entry, created } = make(env, RENT);
  assert.equal(created, true);
  assert.deepEqual(entry, {
    id: 1, kind: 'expense', purpose: 'Example_Rent', amount: 200000, category: 'fixed', paid_by: 1, split: { mode: 'equal', members: [1, 2] },
    from_member: null, to_member: null, way: null, first_day: '2026-12-01', last_day: null, day_of_month: 1, interval_months: 1,
    paused: 0, skip_before: null, ended_at: null, version: 1, created_by: 1, created_at: NOW.toISOString(), status: 'active', booked: 0, approx: 0, direct: 0, next_due: '2026-12-01',
    period_of: null, weekend: 'on',
  });
  assert.deepEqual(env.stores.repeating.get(1), entry);
  assert.deepEqual(env.stores.repeating.list(), [entry]);
  assert.equal(count(env.db, 'expense'), 0, 'making an entry books nothing: the next run does');
  const order = make(env, ORDER).entry;
  assert.deepEqual([order.kind, order.paid_by, order.from_member, order.to_member, order.way, order.split, order.category], ['settlement', null, 2, 1, 'bank', null, null]);
  assert.deepEqual(env.stores.repeating.history(1).map(op => [op.action, op.by, op.entity_id]), [['create', 1, 1]]);
  assert.equal('client_id' in entry, false, 'the retry key stays inside');
}));

test('next_due is found in the last supported month, where the search window would pass year 9999', () => withLedger(env => {
  assert.equal(make(env, { ...RENT, first_day: '9999-12-28' }).entry.next_due, '9999-12-28');
}));

test('a repeat of the client id by the same member returns the entry and writes nothing', () => withLedger(env => {
  const input = { client_id: clientId(), ...RENT };
  const first = env.stores.repeating.create(input, env.ctx(1));
  const again = env.stores.repeating.create(input, env.ctx(1));
  assert.deepEqual([first.created, again.created, again.entry.id], [true, false, first.entry.id]);
  assert.equal(count(env.db, 'repeating'), 1);
  assert.equal(count(env.db, 'op') - 2, 1, 'one history row (two were the members)');
}));

test('each wrong field is refused with its field and key, and nothing is stored', () => withLedger(env => {
  const refused = (over, input = RENT) => {
    const err = thrown(() => make(env, { ...input, ...over }));
    assert.ok(err instanceof ValidationError, JSON.stringify(over));
    return [err.field, err.key];
  };
  assert.deepEqual(refused({ kind: 'loan' }), ['kind', 'error.repeat.kind']);
  assert.deepEqual(refused({ amount: 0 }), ['amount', 'error.expense.amount']);
  assert.deepEqual(refused({ purpose: '  ' }), ['purpose', 'error.expense.purpose']);
  assert.deepEqual(refused({ category: 'rent' }), ['category', 'error.expense.category']);
  assert.deepEqual(refused({ paid_by: 9 }), ['paid_by', 'error.expense.paid_by']);
  assert.deepEqual(refused({ split: { mode: 'equal', members: [1, 9] } }), ['split', 'error.split.member']);
  assert.deepEqual(refused({ split: { mode: 'equal', members: [] } }), ['split', 'error.split.members']);
  assert.deepEqual(refused({ first_day: '2026-02-30' }), ['first_day', 'error.repeat.first_day']);
  assert.deepEqual(refused({ last_day: '2026-11-30' }), ['last_day', 'error.repeat.last_day']);
  assert.deepEqual(refused({ day_of_month: 32 }), ['day_of_month', 'error.repeat.day_of_month']);
  assert.deepEqual(refused({ interval_months: 5 }), ['interval_months', 'error.repeat.interval']);
  assert.deepEqual(refused({ amount: 0 }, ORDER), ['amount', 'error.settlement.amount']);
  assert.deepEqual(refused({ way: 'cheque' }, ORDER), ['way', 'error.settlement.way']);
  assert.deepEqual(refused({ to_member: 2 }, ORDER), ['to_member', 'error.settlement.same_member']);
  assert.deepEqual(refused({ from_member: 9 }, ORDER), ['from_member', 'error.settlement.from_member']);
  assert.deepEqual(refused({ purpose: '\u0007' }, ORDER), ['purpose', 'error.expense.purpose']);
  assert.deepEqual(refused({ client_id: 'x' }), ['client_id', 'error.booking.client_id']);
  assert.equal(count(env.db, 'repeating'), 0);
  assert.equal(thrown(() => env.stores.repeating.create(undefined, env.ctx(1))).key, 'error.booking.client_id');
  assert.equal(make(env, { ...ORDER, purpose: undefined }).entry.purpose, '', 'the label of a standing order is optional');
}));

test('the rent is booked on its due days as an ordinary expense that links back, by the system, once', () => withLedger(env => {
  make(env, RENT);
  const first = env.stores.repeating.bookDue(system('2026-12-05'));
  assert.deepEqual(first, { booked: [{ entry: 1, kind: 'expense', id: 1, due_day: '2026-12-01' }], blocked: [] });
  const row = env.stores.expenses.get(1);
  assert.deepEqual([row.amount, row.day, row.created_by, row.repeating_id, row.due_day, row.purpose, row.category, row.paid_by], [200000, '2026-12-01', null, 1, '2026-12-01', 'Example_Rent', 'fixed', 1]);
  assert.deepEqual(row.shares, [{ member: 1, amount: 100000 }, { member: 2, amount: 100000 }]);
  const op = env.stores.expenses.history(1);
  assert.deepEqual(op.map(o => [o.action, o.by]), [['create', null]]);
  // Run again, the same day, and a minute later: nothing new, nothing thrown.
  assert.deepEqual(env.stores.repeating.bookDue(system('2026-12-05')), { booked: [], blocked: [] });
  assert.deepEqual(env.stores.repeating.bookDue(ctxOf(null, new Date('2026-12-05T23:59:00Z'))), { booked: [], blocked: [] });
  assert.equal(count(env.db, 'expense'), 1);
  assert.deepEqual(env.stores.ledger.check(), []);
  assert.deepEqual(env.stores.ledger.balances().map(b => b.balance), [100000, -100000]);
  const entry = env.stores.repeating.get(1);
  assert.deepEqual([entry.booked, entry.next_due], [1, '2027-01-01']);
  assert.deepEqual(env.stores.repeating.bookings(1), [{ kind: 'expense', id: 1, due_day: '2026-12-01', deleted: false }]);
}));

test('a due day that is not here yet is not booked, today is', () => withLedger(env => {
  make(env, { ...RENT, first_day: '2026-12-05', day_of_month: 5 });
  assert.deepEqual(env.stores.repeating.bookDue(ctxOf(null, new Date('2026-12-04T10:00:00Z'))).booked, [], 'yesterday of the due day');
  assert.equal(env.stores.repeating.bookDue(ctxOf(null, new Date('2026-12-05T10:00:00Z'))).booked.length, 1, 'the due day itself');
}));

test('a gap of several months is caught up in one run, one row per due day, and a second run books nothing', () => withLedger(env => {
  make(env, RENT);
  make(env, ORDER);
  env.stores.repeating.bookDue(system('2026-12-05'));
  assert.equal(count(env.db, 'expense'), 1);
  const done = env.stores.repeating.bookDue(system('2027-04-10'));
  assert.deepEqual(done.booked.map(b => [b.kind, b.due_day]), [
    ['expense', '2027-01-01'], ['expense', '2027-02-01'], ['expense', '2027-03-01'], ['expense', '2027-04-01'],
    ['settlement', '2026-12-25'], ['settlement', '2027-01-25'], ['settlement', '2027-02-25'], ['settlement', '2027-03-25'],
  ]);
  assert.deepEqual(days(env.db, 'expense'), ['2026-12-01', '2027-01-01', '2027-02-01', '2027-03-01', '2027-04-01']);
  assert.deepEqual(env.stores.repeating.bookDue(system('2027-04-10')), { booked: [], blocked: [] });
  assert.deepEqual(env.stores.repeating.bookDue(system('2027-04-24')).booked, [], 'the 25th is tomorrow');
  assert.equal(env.stores.repeating.bookDue(system('2027-04-25')).booked.length, 1);
  assert.deepEqual(env.stores.ledger.check(), []);
  // Mara's standing order of 1300 a month against half the rent: what is left is one number, from rows alone.
  assert.deepEqual(env.stores.ledger.balances().map(b => b.balance), [5 * 100000 - 5 * 130000, 5 * 130000 - 5 * 100000]);
}));

test('a settlement that is booked has the entry in its row and its history', () => withLedger(env => {
  make(env, ORDER);
  env.stores.repeating.bookDue(system('2026-12-26'));
  const row = env.stores.settlements.get(1);
  assert.deepEqual([row.from_member, row.to_member, row.amount, row.day, row.way, row.created_by, row.repeating_id, row.due_day], [2, 1, 130000, '2026-12-25', 'bank', null, 1, '2026-12-25']);
  assert.deepEqual(env.stores.settlements.history(1).map(o => [o.action, o.by]), [['create', null]]);
}));

test('SQL refuses a second booking of one entry and due day, a half link and a booking of the wrong kind, whoever writes it', () => withLedger(env => {
  make(env, RENT);
  make(env, ORDER);
  env.stores.repeating.bookDue(system('2026-12-26'));
  const insert = (table, extra, params) => thrown(() => env.db.run(`INSERT INTO ${table} (household_id, ${extra}, created_at) VALUES (1, ${params.map(() => '?').join(', ')}, 'now')`, ...params));
  const expense = 'amount, purpose, day, category, paid_by, split, repeating_id, due_day';
  const row = ['x', 'Example_Twin', '2026-12-01', 'fixed', 1, '{"mode":"equal","members":[1,2]}'];
  assert.match(insert('expense', expense, [1000, ...row.slice(1), 1, '2026-12-01']).message, /UNIQUE/);
  assert.match(insert('expense', expense, [1000, ...row.slice(1), 1, null]).message, /do not fit/);
  assert.match(insert('expense', expense, [1000, ...row.slice(1), null, '2026-12-02']).message, /do not fit/);
  assert.match(insert('expense', expense, [1000, ...row.slice(1), 2, '2026-12-02']).message, /do not fit/, 'a settlement entry is no entry for an expense');
  assert.equal(insert('expense', expense, [1000, ...row.slice(1), 1, '2027-01-01']), undefined, 'another due day is fine');
  const settlement = 'from_member, to_member, amount, day, way, repeating_id, due_day';
  assert.match(insert('settlement', settlement, [2, 1, 5, '2026-12-25', 'bank', 2, '2026-12-25']).message, /UNIQUE/);
  assert.match(insert('settlement', settlement, [2, 1, 5, '2026-12-26', 'bank', 1, '2026-12-26']).message, /do not fit/);
  assert.equal(count(env.db, 'expense'), 2);
}));

test('a booking that was deleted keeps its slot and is not booked again, a restore brings it back', () => withLedger(env => {
  make(env, RENT);
  env.stores.repeating.bookDue(system('2026-12-05'));
  env.stores.expenses.remove(1, { version: 1 }, env.ctx(1));
  assert.deepEqual(env.stores.repeating.bookDue(system('2026-12-06')), { booked: [], blocked: [] });
  assert.equal(count(env.db, 'expense'), 1);
  assert.equal(env.stores.repeating.bookings(1)[0].deleted, true);
  assert.equal(env.stores.repeating.get(1).booked, 1, 'a deleted booking still holds the due day');
  const back = env.stores.expenses.restore(1, { version: 2 }, env.ctx(1));
  assert.deepEqual([back.repeating_id, back.due_day], [1, '2026-12-01']);
}));

test('a booked row is an ordinary expense: it can be edited and keeps its link', () => withLedger(env => {
  make(env, RENT);
  env.stores.repeating.bookDue(system('2026-12-05'));
  const edited = env.stores.expenses.update(1, { amount: 195000, purpose: 'Example_Rent', day: '2026-12-01', category: 'fixed', paid_by: 1, split: { mode: 'equal', members: [1, 2] }, version: 1 }, env.ctx(1));
  assert.deepEqual([edited.amount, edited.repeating_id, edited.due_day], [195000, 1, '2026-12-01']);
  assert.deepEqual(env.stores.repeating.bookDue(system('2026-12-06')), { booked: [], blocked: [] });
}));

test('months of 28, 29 and 30 days: an entry on the 31st falls on the last day of each', () => withLedger(env => {
  make(env, { ...RENT, first_day: '2026-12-31', day_of_month: 31 });
  const done = env.stores.repeating.bookDue(system('2028-03-05'));
  const booked = done.booked.map(b => b.due_day);
  assert.equal(booked.length, 15);
  for (const day of ['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-06-30', '2027-11-30', '2028-01-31', '2028-02-29']) assert.ok(booked.includes(day), day);
  assert.ok(!booked.includes('2027-03-01') && !booked.some(day => day.startsWith('2027-02') && day !== '2027-02-28'));
  assert.equal(new Set(booked.map(day => day.slice(0, 7))).size, 15, 'one booking in each month, never two');
  assert.deepEqual(env.stores.repeating.bookDue(system('2028-03-05')).booked, []);
}));

test('an interval books every few months: a quarterly insurance', () => withLedger(env => {
  make(env, { ...RENT, purpose: 'Example_Insurance', amount: 31250, first_day: '2026-12-15', day_of_month: 15, interval_months: 3 });
  const booked = env.stores.repeating.bookDue(system('2027-09-20')).booked.map(b => b.due_day);
  assert.deepEqual(booked, ['2026-12-15', '2027-03-15', '2027-06-15', '2027-09-15']);
}));

test('nothing is booked before the open month: a first day in the past does not rewrite a closed month', () => withLedger(env => {
  make(env, { ...RENT, first_day: '2026-01-01' });
  assert.deepEqual(env.stores.repeating.bookDue(system('2026-12-05')).booked.map(b => b.due_day), ['2026-12-01']);
  assert.equal(env.stores.repeating.get(1).next_due, '2027-01-01');
}));

test('pause books what was due, then stops; resume drops the days that passed; a due day after it books again', () => withLedger(env => {
  make(env, RENT);
  const paused = env.stores.repeating.pause(1, { version: 1 }, env.ctx(1));
  assert.deepEqual([paused.status, paused.paused, paused.booked, paused.next_due, paused.version], ['paused', 1, 1, null, 2], 'December was due and is booked before the pause');
  assert.equal(thrown(() => env.stores.repeating.pause(1, { version: 2 }, env.ctx(1))).key, 'error.repeat.paused');
  assert.deepEqual(env.stores.repeating.bookDue(system('2027-03-10')), { booked: [], blocked: [] });
  assert.equal(count(env.db, 'expense'), 1);
  assert.equal(thrown(() => env.stores.repeating.resume(1, { version: 1 }, env.ctx(1))) instanceof StaleError, true);
  const resumed = env.stores.repeating.resume(1, { version: 2 }, ctxOf(1, at('2027-03-10')));
  assert.deepEqual([resumed.status, resumed.skip_before, resumed.next_due], ['active', '2027-03-10', '2027-04-01']);
  assert.equal(thrown(() => env.stores.repeating.resume(1, { version: 3 }, env.ctx(1))).key, 'error.repeat.not_paused');
  assert.deepEqual(env.stores.repeating.bookDue(system('2027-03-10')).booked, [], 'January, February and 1 March are not booked in a heap');
  assert.deepEqual(env.stores.repeating.bookDue(system('2027-04-02')).booked.map(b => b.due_day), ['2027-04-01']);
  assert.deepEqual(days(env.db, 'expense'), ['2026-12-01', '2027-04-01']);
  assert.deepEqual(env.stores.repeating.history(1).map(o => o.action), ['create', 'pause', 'resume']);
}));

test('end sets the last day, books what was due up to it, and an ended entry cannot be changed', () => withLedger(env => {
  make(env, RENT);
  env.stores.repeating.bookDue(system('2026-12-05'));
  const ended = env.stores.repeating.end(1, { version: 1, day: '2027-02-10' }, ctxOf(1, at('2027-03-10')));
  assert.deepEqual([ended.status, ended.last_day, ended.ended_at !== null, ended.next_due], ['ended', '2027-02-10', true, null]);
  assert.deepEqual(days(env.db, 'expense'), ['2026-12-01', '2027-01-01', '2027-02-01'], 'the days up to the last day were booked at the end');
  assert.deepEqual(env.stores.repeating.bookDue(system('2027-09-01')).booked, [], 'and nothing after');
  for (const change of [
    () => env.stores.repeating.update(1, { version: 2, amount: 5 }, env.ctx(1)),
    () => env.stores.repeating.pause(1, { version: 2 }, env.ctx(1)),
    () => env.stores.repeating.resume(1, { version: 2 }, env.ctx(1)),
    () => env.stores.repeating.end(1, { version: 2 }, env.ctx(1)),
  ]) {
    const err = thrown(change);
    assert.ok(err instanceof ConflictError);
    assert.equal(err.key, 'error.repeat.ended');
  }
  assert.equal(env.stores.repeating.list().length, 1, 'it stays in the list');
}));

test('end without a day ends today; a day before the first day is refused; ending in the future keeps booking until then', () => withLedger(env => {
  make(env, RENT);
  const err = thrown(() => env.stores.repeating.end(1, { version: 1, day: '2026-11-30' }, env.ctx(1)));
  assert.deepEqual([err.field, err.key], ['day', 'error.repeat.last_day']);
  assert.equal(thrown(() => env.stores.repeating.end(1, { version: 1, day: '2026-02-30' }, env.ctx(1))).key, 'error.repeat.last_day');
  const future = env.stores.repeating.end(1, { version: 1, day: '2027-02-20' }, env.ctx(1));
  assert.equal(future.last_day, '2027-02-20');
  assert.equal(env.stores.repeating.get(1).booked, 1, 'December was due and is booked when the entry ends');
  assert.deepEqual(env.stores.repeating.bookDue(system('2027-06-01')).booked.map(b => b.due_day), ['2027-01-01', '2027-02-01'], 'until the last day, and not after');
}));

test('ending today with no day given', () => withLedger(env => {
  make(env, RENT);
  const ended = env.stores.repeating.end(1, { version: 1 }, env.ctx(1));
  assert.equal(ended.last_day, '2026-12-05');
  assert.deepEqual(days(env.db, 'expense'), ['2026-12-01']);
}));

test('a paused entry can be ended, and nothing is booked by it', () => withLedger(env => {
  make(env, { ...RENT, first_day: '2027-01-01' });
  env.stores.repeating.pause(1, { version: 1 }, env.ctx(1));
  const ended = env.stores.repeating.end(1, { version: 2, day: '2027-06-30' }, env.ctx(1));
  assert.equal(ended.status, 'ended');
  assert.equal(count(env.db, 'expense'), 0);
}));

test('update: the amount and the people count from the next due day, the rows already booked stay as they were', () => withLedger(env => {
  make(env, RENT);
  env.stores.repeating.bookDue(system('2026-12-05'));
  const changed = env.stores.repeating.update(1, { version: 1, amount: 205000, purpose: 'Example_Rent new' }, env.ctx(1));
  assert.deepEqual([changed.amount, changed.purpose, changed.version, changed.first_day], [205000, 'Example_Rent new', 2, '2026-12-01']);
  env.stores.repeating.bookDue(system('2027-01-02'));
  assert.deepEqual(env.db.all('SELECT day, amount, purpose FROM expense ORDER BY day'), [
    { day: '2026-12-01', amount: 200000, purpose: 'Example_Rent' }, { day: '2027-01-01', amount: 205000, purpose: 'Example_Rent new' },
  ]);
  const h = env.stores.repeating.history(1);
  assert.deepEqual([h[1].action, h[1].before.amount, h[1].after.amount], ['update', 200000, 205000]);
}));

test('update: the rhythm cannot change once a due day is booked, but before that it can; kind never', () => withLedger(env => {
  make(env, RENT);
  const early = env.stores.repeating.update(1, { version: 1, day_of_month: 5, interval_months: 2, first_day: '2026-12-05' }, env.ctx(1));
  assert.deepEqual([early.day_of_month, early.interval_months, early.first_day], [5, 2, '2026-12-05']);
  env.stores.repeating.bookDue(system('2026-12-06'));
  const err = thrown(() => env.stores.repeating.update(1, { version: 2, day_of_month: 1 }, env.ctx(1)));
  assert.ok(err instanceof ConflictError);
  assert.deepEqual([err.field, err.key], ['first_day', 'error.repeat.booked']);
  assert.equal(thrown(() => env.stores.repeating.update(1, { version: 2, interval_months: 1 }, env.ctx(1))).key, 'error.repeat.booked');
  assert.equal(env.stores.repeating.update(1, { version: 2, last_day: '2028-12-05' }, env.ctx(1)).last_day, '2028-12-05', 'the last day may move');
  assert.equal(thrown(() => env.stores.repeating.update(1, { version: 3, kind: 'settlement' }, env.ctx(1))).key, 'error.repeat.kind');
  assert.equal(thrown(() => env.stores.repeating.update(1, { amount: 5 }, env.ctx(1))).key, 'error.version.missing');
  assert.equal(thrown(() => env.stores.repeating.update(1, { version: 1, amount: 5 }, env.ctx(1))) instanceof StaleError, true);
  assert.equal(thrown(() => env.stores.repeating.update(1, { version: 3, amount: 0 }, env.ctx(1))).key, 'error.expense.amount');
  assert.ok(thrown(() => env.stores.repeating.update(9, { version: 1 }, env.ctx(1))) instanceof NotFoundError);
  assert.ok(thrown(() => env.stores.repeating.get(9)) instanceof NotFoundError);
  assert.ok(thrown(() => env.stores.repeating.get('1')) instanceof NotFoundError);
}));

test('a due day whose people are not active is reported as blocked, and booked when they are back', () => withLedger(env => {
  make(env, RENT);
  make(env, ORDER);
  env.db.run('UPDATE member SET active = 0 WHERE id = 2');
  const blocked = env.stores.repeating.bookDue(system('2026-12-26'));
  assert.deepEqual(blocked, { booked: [], blocked: [
    { entry: 1, due_day: '2026-12-01', key: 'error.split.member' },
    { entry: 2, due_day: '2026-12-25', key: 'error.settlement.from_member' },
  ] });
  env.db.run('UPDATE member SET active = 1 WHERE id = 2');
  assert.equal(env.stores.repeating.bookDue(system('2026-12-26')).booked.length, 2);
  env.db.run('UPDATE member SET active = 0 WHERE id = 1');
  assert.deepEqual(env.stores.repeating.bookDue(system('2027-01-26')).blocked.map(b => b.key), ['error.expense.paid_by', 'error.settlement.from_member']);
}));

test('an ended entry does not book a day later that ending reported as blocked, and pause reports it too', () => withLedger(env => {
  make(env, RENT);
  make(env, RENT);
  env.db.run('UPDATE member SET active = 0 WHERE id = 2');
  const ended = env.stores.repeating.end(1, { version: 1 }, env.ctx(1));
  assert.deepEqual(ended.blocked, [{ entry: 1, due_day: '2026-12-01', key: 'error.split.member' }]);
  const paused = env.stores.repeating.pause(2, { version: 1 }, env.ctx(1));
  assert.deepEqual(paused.blocked, [{ entry: 2, due_day: '2026-12-01', key: 'error.split.member' }]);
  env.db.run('UPDATE member SET active = 1 WHERE id = 2');
  assert.deepEqual(env.stores.repeating.bookDue(system('2026-12-06')), { booked: [], blocked: [] }, 'nothing for the ended entry, nothing for the paused one');
  assert.equal(count(env.db, 'expense'), 0);
}));

test('an entry may keep a person who has left, an edit does not pull anybody in', () => withLedger(env => {
  make(env, RENT);
  env.db.run('UPDATE member SET active = 0 WHERE id = 2');
  assert.equal(env.stores.repeating.update(1, { version: 1, amount: 190000 }, env.ctx(1)).amount, 190000, 'the stored people are accepted');
  const err = thrown(() => env.stores.repeating.update(1, { version: 2, split: { mode: 'equal', members: [1, 2, 3] } }, env.ctx(1)));
  assert.equal(err.key, 'error.split.member');
}));

test('a write needs a context, and the member who writes must be of this household', () => withLedger(env => {
  assert.throws(() => env.stores.repeating.bookDue({ by: null }), TypeError);
  assert.throws(() => env.stores.repeating.bookDue({ by: 99, now: NOW }), TypeError);
  assert.throws(() => make(env, RENT, 99), TypeError);
}));

test('a member who is named by an entry cannot be removed', () => withLedger(env => {
  env.stores.members.add({ name: 'Noah', short: 'NO', language: 'de' }, env.ctx(1));
  make(env, { ...RENT, paid_by: 3, split: { mode: 'equal', members: [1, 3] } });
  const err = thrown(() => env.stores.members.remove(3, env.ctx(1)));
  assert.equal(err.key, 'error.member.has_bookings');
}));

test('a member who is only in the split of an entry cannot be removed either', () => withLedger(env => {
  env.stores.members.add({ name: 'Noah', short: 'NO', language: 'de' }, env.ctx(1));
  make(env, { ...RENT, split: { mode: 'equal', members: [1, 2, 3] } });
  assert.equal(thrown(() => env.stores.members.remove(3, env.ctx(1))).key, 'error.member.has_bookings');
}));

test('catchUp books for every household, as the system, and one that fails does not stop the others', () => withLedger(env => {
  make(env, RENT);
  const first = env.root.catchUp(at('2027-02-05'));
  assert.deepEqual(first, { booked: 3, blocked: 0, failed: 0 });
  assert.deepEqual(env.root.catchUp(at('2027-02-05')), { booked: 0, blocked: 0, failed: 0 });
  // A household whose entry cannot be read is counted, and does not stop the run.
  env.db.run("UPDATE repeating SET split = '{}' WHERE id = 1");
  assert.deepEqual(env.root.catchUp(at('2027-03-05')), { booked: 0, blocked: 0, failed: 1 });
}));

test('the year view: past months from the rows, later ones projected from the entries, and the two look different', () => withLedger(env => {
  make(env, RENT);
  make(env, ORDER);
  env.stores.repeating.bookDue(system('2026-12-05'));
  const now = NOW;
  const y2026 = env.stores.ledger.yearView(2026, { now });
  const december = y2026.months[11];
  assert.equal(december.status, 'current');
  assert.deepEqual(december.members.map(m => [m.member, m.owed, m.paid, m.sent, m.received]), [[1, 100000, 200000, 0, 130000], [2, 100000, 0, 130000, 0]]);
  assert.deepEqual(december.total.planned, { owed: 0, paid: 0, sent: 130000, received: 130000 }, 'the rent is booked, the standing order of the 25th is planned');
  assert.ok(y2026.months.slice(0, 11).every(m => m.status === 'past' && m.total.owed === 0));
  const y2027 = env.stores.ledger.yearView(2027, { now });
  assert.ok(y2027.months.every(m => m.status === 'future'));
  assert.deepEqual(y2027.months.map(m => m.total.planned.paid), Array(12).fill(200000));
  assert.deepEqual(y2027.members.map(m => [m.member, m.owed, m.paid, m.sent, m.received]), [[1, 1200000, 2400000, 0, 1560000], [2, 1200000, 0, 1560000, 0]]);
  // Pause the rent: its months leave the plan. The standing order stays.
  env.stores.repeating.pause(1, { version: 1 }, env.ctx(1));
  const paused = env.stores.ledger.yearView(2027, { now });
  assert.deepEqual(paused.months.map(m => m.total.planned.paid), Array(12).fill(0));
  assert.equal(paused.months[0].total.planned.sent, 130000);
}));

test('the year view: a period expense lies in the months it is for, a booked row is not planned twice, a year is checked', () => withLedger(env => {
  const mara = env.stores.members.get(2);
  env.stores.members.update(2, { name: 'Mara', short: 'MA', language: 'de', version: mara.version, moved_in: '2026-10-01' }, env.ctx(1));
  env.stores.expenses.create({ client_id: clientId(), amount: 77700, purpose: 'Example_Internet', day: '2026-12-04', category: 'fixed', paid_by: 1, split: { mode: 'equal', members: [1, 2] }, period: { from: '2026-04-05', to: '2027-04-04' } }, env.ctx(1));
  const a = env.stores.ledger.yearView(2026, { now: NOW });
  const b = env.stores.ledger.yearView(2027, { now: NOW });
  assert.deepEqual([a.months[3].members[0].owed, a.months[3].members[0].paid], [5534, 0], 'April 2026: owed, not paid');
  assert.deepEqual([a.months[11].members[0].paid, a.months[11].total.planned.paid], [77700, 0], 'December 2026: paid, and not a plan');
  const owed = id => a.members.find(m => m.member === id).owed + b.members.find(m => m.member === id).owed;
  assert.deepEqual([owed(1), owed(2)], [57903, 19797]);
  assert.equal(b.months[4].total.owed, 0, 'May 2027 is after the period');
  for (const year of [1999, 2100, 2026.5, '2026']) assert.equal(thrown(() => env.stores.ledger.yearView(year, { now: NOW })).key, 'error.ledger.year');
  assert.throws(() => env.stores.ledger.yearView(2026), TypeError);
  assert.throws(() => env.stores.ledger.yearView(2026, { now: new Date('x') }), TypeError);
}));

test('the year view lists people who left only when they have something, and nothing is written by reading it', () => withLedger(env => {
  make(env, ORDER);
  env.stores.repeating.bookDue(system('2026-12-26'));
  env.db.run('UPDATE member SET active = 0 WHERE id = 2');
  const before = [count(env.db, 'expense'), count(env.db, 'settlement'), count(env.db, 'op')];
  const view = env.stores.ledger.yearView(2026, { now: NOW });
  assert.deepEqual(view.members.map(m => m.member), [1, 2], 'Mara is not active but sent the standing order');
  assert.deepEqual([count(env.db, 'expense'), count(env.db, 'settlement'), count(env.db, 'op')], before);
  env.db.run("UPDATE settlement SET deleted_at = '2026-12-27T00:00:00Z'");
  assert.deepEqual(env.stores.ledger.yearView(2026, { now: NOW }).members.map(m => m.member), [1]);
  assert.deepEqual(env.stores.ledger.yearView(2027, { now: NOW }).members.map(m => m.member), [1], 'an inactive sender is not projected');
}));

test('the export lists the entries without the retry key, with the split parsed', () => withLedger(env => {
  make(env, RENT);
  make(env, ORDER);
  env.stores.repeating.bookDue(system('2026-12-26'));
  const data = env.stores.exporter.data();
  assert.deepEqual(data.repeating.map(r => [r.id, r.kind, r.amount, r.split?.mode ?? null, r.status]), [[1, 'expense', 200000, 'equal', undefined], [2, 'settlement', 130000, null, undefined]]);
  assert.ok(!JSON.stringify(data.repeating).includes('client_id'));
  assert.deepEqual(data.expenses[0].repeating_id, 1);
  assert.deepEqual([data.settlements[0].repeating_id, data.settlements[0].due_day], [2, '2026-12-25']);
}));

test('ending an entry tells which due days were blocked, because they are not tried again', () => withLedger(env => {
  make(env, RENT);
  make(env, ORDER);
  env.db.run('UPDATE member SET active = 0 WHERE id = 2');
  const ended = env.stores.repeating.end(1, { version: 1, day: '2026-12-20' }, ctxOf(1, at('2026-12-26')));
  assert.deepEqual(ended.blocked, [{ entry: 1, due_day: '2026-12-01', key: 'error.split.member' }]);
  assert.equal(ended.status, 'ended');
  assert.equal(count(env.db, 'expense'), 0);
  assert.deepEqual(env.stores.repeating.end(2, { version: 1, day: '2026-12-26' }, ctxOf(1, at('2026-12-26'))).blocked.map(b => b.key), ['error.settlement.from_member']);
  make(env, { ...RENT, first_day: '2027-03-01', split: { mode: 'equal', members: [1] } });
  assert.deepEqual(env.stores.repeating.end(3, { version: 1, day: '2027-03-05' }, ctxOf(1, at('2026-12-26'))).blocked, [], 'nothing due is an empty list');
}));

test('a rent with its due day on the 31st keeps it when only the amount is changed through a form that sends the day it showed', () => withLedger(env => {
  const { entry } = make(env, { ...RENT, first_day: '2027-01-15', day_of_month: 31 });
  const updated = env.stores.repeating.update(entry.id, { amount: 210000, day_of_month: scheduleFromCard(entry), version: 1 }, env.ctx(1));
  assert.equal(updated.day_of_month, 31);
}));

/** What the day-of-month field of the schedule card shows for an entry: the number a form would send back. */
function scheduleFromCard(entry) {
  const html = scheduleCard({ language: 'en', entry: { ...entry, booked: 0 }, today: '2027-01-01' });
  const shown = /id="day_of_month"[^>]*value="([^"]*)"/.exec(html)?.[1] ?? /value="([^"]*)"[^>]*id="day_of_month"/.exec(html)?.[1];
  return shown === '' ? null : Number(shown);
}
