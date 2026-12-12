// Release 0.17.0: the standard split, finishing the shopping, fixed costs that wait for an amount or are paid by each person directly, and their days in the calendar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOW, clientId, ctxOf, thrown, withLedger } from './fixtures/ledger.mjs';
import { ConflictError, StaleError, ValidationError } from '../src/store/errors.mjs';
import { monthlyTotals } from '../public/lib/repeat.js';

const at = day => new Date(`${day}T12:00:00Z`);
const system = day => ctxOf(null, at(day));
const RENT = { kind: 'expense', purpose: 'Example_Rent', amount: 200000, category: 'fixed', paid_by: 1, split: { mode: 'equal', members: [1, 2] }, first_day: '2026-12-01' };
const make = (env, input, by = 1) => env.stores.repeating.create({ client_id: clientId(), ...input }, env.ctx(by));

test('standard split: equal until saved, a percent split needs a sum of 100, a stale version is refused, and the history says who', () => withLedger(env => {
  const { household } = env.stores;
  assert.deepEqual(household.defaultSplit(), { mode: 'equal', members: [1, 2], percent: null, version: 0, fell_back: false, saved: null });
  const saved = household.setDefaultSplit({ version: 0, mode: 'percent', percent: { 1: 70, 2: 30 } }, env.ctx(2));
  assert.deepEqual([saved.mode, saved.percent, saved.version], ['percent', { 1: 70, 2: 30 }, 1]);
  assert.ok(thrown(() => household.setDefaultSplit({ version: 0, mode: 'equal' }, env.ctx(2))) instanceof StaleError);
  assert.equal(thrown(() => household.setDefaultSplit({ version: 1, mode: 'percent', percent: { 1: 70, 2: 20 } }, env.ctx(1))).field, 'percent');
  assert.equal(thrown(() => household.setDefaultSplit({ version: 1, mode: 'half' }, env.ctx(1))).field, 'mode');
  assert.equal(thrown(() => household.setDefaultSplit({ mode: 'equal' }, env.ctx(1))).field, 'version');
  const op = env.db.get("SELECT member_id, action FROM op WHERE entity = 'split_default'");
  assert.deepEqual(op, { member_id: 2, action: 'set' });
  assert.deepEqual(household.exportSplit(), { mode: 'percent', percent: { 1: 70, 2: 30 }, version: 1, updated_by: 2, updated_at: NOW.toISOString() });
  // Existing expenses never change.
  const before = env.expense({ split: { mode: 'equal', members: [1, 2] } });
  const stored = () => env.db.get('SELECT split FROM expense WHERE id = ?', before.id).split;
  const was = stored();
  household.setDefaultSplit({ version: 1, mode: 'equal' }, env.ctx(1));
  assert.equal(stored(), was);
}));

test('standard split: a percent default that no longer fits the active members falls back to equal and says so', () => withLedger(env => {
  const { household, members } = env.stores;
  household.setDefaultSplit({ version: 0, mode: 'percent', percent: { 1: 60, 2: 40 } }, env.ctx(1));
  members.setActive(2, { version: 1, active: false }, env.ctx(1));
  const now = household.defaultSplit();
  assert.deepEqual([now.mode, now.fell_back, now.saved, now.members], ['equal', true, { 1: 60, 2: 40 }, [1]]);
  members.setActive(2, { version: 2, active: true }, env.ctx(1));
  assert.equal(household.defaultSplit().mode, 'percent', 'the saved row waits: the same people fit again');
}));

test('standard split: percent needs two active members', () => withLedger(env => {
  assert.equal(thrown(() => env.stores.household.setDefaultSplit({ version: 0, mode: 'percent', percent: { 1: 100 } }, env.ctx(1))).key, 'error.split_default.members');
}, { people: 1 }));

test('finish shopping: the checked items go in the transaction of the expense, a repeat takes nothing more, and a failed save keeps the cart', () => withLedger(env => {
  const { list, expenses } = env.stores;
  const milk = list.add({ text: 'Example_Milk' }, env.ctx(1)).item;
  const bread = list.add({ text: 'Example_Bread' }, env.ctx(1)).item;
  const open = list.add({ text: 'Example_Open' }, env.ctx(1)).item;
  list.check(milk.id, { version: milk.version }, env.ctx(1));
  list.check(bread.id, { version: bread.version }, env.ctx(1));
  const input = { client_id: clientId(), amount: 900, purpose: 'Example_Milk, Example_Bread', day: '2026-12-04', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] } };
  // A refused expense leaves the cart as it was.
  assert.ok(thrown(() => expenses.create({ ...input, amount: 0, finish_list: [milk.id, bread.id] }, env.ctx(1))) instanceof ValidationError);
  assert.equal(list.list().filter(i => i.done).length, 2);
  assert.equal(thrown(() => expenses.create({ ...input, finish_list: [milk.id, milk.id] }, env.ctx(1))).field, 'finish_list');
  assert.equal(thrown(() => expenses.create({ ...input, finish_list: 'x' }, env.ctx(1))).key, 'error.list.finish');
  const done = expenses.create({ ...input, finish_list: [milk.id, bread.id, open.id] }, env.ctx(1));
  assert.deepEqual(done.finished, [milk.id, bread.id], 'an item that is not checked stays');
  assert.deepEqual(list.list().map(i => i.text), ['Example_Open']);
  assert.equal(env.db.get("SELECT COUNT(*) AS n FROM op WHERE entity = 'list' AND action = 'finish'").n, 1);
  const again = expenses.create({ ...input, finish_list: [milk.id, bread.id, open.id] }, env.ctx(1));
  assert.deepEqual([again.created, again.finished], [false, []]);
}));

test('approximate entry: its due day waits, shows once with the last amount, is not booked by the clock, and a confirmation books it and sets the next estimate', () => withLedger(env => {
  const { repeating } = env.stores;
  const { entry } = make(env, { ...RENT, purpose: 'Example_Power', amount: 12000, approx: true });
  assert.equal(entry.approx, 1);
  assert.deepEqual(repeating.waiting({ now: at('2026-11-30') }), []);
  assert.deepEqual(repeating.bookDue(system('2026-12-05')).booked, [], 'the clock never books an estimate');
  const [row] = repeating.waiting({ now: at('2027-02-10') });
  assert.deepEqual([row.id, row.amount, row.due_day, row.later], [entry.id, 12000, '2026-12-01', 2], 'the oldest waits first, the others are counted');
  assert.equal(thrown(() => repeating.confirm(entry.id, { version: 1, due_day: '2027-01-01', amount: 100 }, ctxOf(1, at('2027-02-10')))) instanceof ConflictError, true, 'only the oldest day is asked');
  const done = repeating.confirm(entry.id, { version: 1, due_day: '2026-12-01', amount: 13450 }, ctxOf(1, at('2027-02-10')));
  assert.equal(done.created, true);
  assert.deepEqual([done.booked[0].amount, done.booked[0].day, done.booked[0].repeating_id], [13450, '2026-12-01', entry.id]);
  assert.equal(done.entry.amount, 13450, 'the confirmed amount is the next estimate');
  assert.equal(repeating.waiting({ now: at('2027-02-10') })[0].due_day, '2027-01-01');
  const repeat = repeating.confirm(entry.id, { version: 1, due_day: '2026-12-01', amount: 99999 }, ctxOf(2, at('2027-02-10')));
  assert.deepEqual([repeat.created, repeat.booked[0].amount], [false, 13450], 'an answer that came second changes nothing');
  assert.equal(env.db.get('SELECT COUNT(*) AS n FROM expense WHERE repeating_id = ?', entry.id).n, 1);
}));

test('approximate entry: no pause, no end, no new schedule and no switching off while a due day waits; a fixed split cannot be an estimate; a settlement cannot be one', () => withLedger(env => {
  const { repeating } = env.stores;
  const { entry } = make(env, { ...RENT, approx: true });
  const now = ctxOf(1, at('2026-12-05'));
  assert.equal(repeating.waiting({ now: now.now }).length, 1);
  for (const act of [() => repeating.pause(entry.id, { version: 1 }, now), () => repeating.end(entry.id, { version: 1 }, now)]) assert.ok(thrown(act) instanceof ConflictError);
  assert.equal(thrown(() => repeating.update(entry.id, { ...RENT, approx: false, version: 1 }, now)).key, 'error.repeat.waiting');
  assert.equal(thrown(() => make(env, { ...RENT, approx: true, split: { mode: 'fixed', members: [1, 2], fixed: { 1: 100000 }, rest: 2 } })).key, 'error.repeat.approx_fixed');
  assert.equal(thrown(() => make(env, { kind: 'settlement', amount: 100, from_member: 2, to_member: 1, way: 'bank', first_day: '2026-12-01', approx: true })).field, 'approx');
  assert.equal(thrown(() => make(env, { ...RENT, approx: 'yes' })).key, 'error.repeat.flag');
}));

test('each person pays directly: one booking per person, paid by themselves for themselves, the balance does not move and the month counts it', () => withLedger(env => {
  const { repeating, ledger } = env.stores;
  const { entry } = make(env, { ...RENT, purpose: 'Example_Own rent', amount: 100000, split: { mode: 'percent', members: [1, 2], percent: { 1: 60, 2: 40 } }, direct: true });
  assert.equal(entry.direct, 1);
  repeating.bookDue(system('2026-12-05'));
  const rows = env.db.all('SELECT amount, paid_by, repeat_part FROM expense WHERE repeating_id = ? ORDER BY repeat_part', entry.id);
  assert.deepEqual(rows, [{ amount: 60000, paid_by: 1, repeat_part: 1 }, { amount: 40000, paid_by: 2, repeat_part: 2 }]);
  assert.deepEqual(env.db.all('SELECT member_id, amount FROM share WHERE expense_id IN (SELECT id FROM expense WHERE repeating_id = ?) ORDER BY member_id', entry.id), [{ member_id: 1, amount: 60000 }, { member_id: 2, amount: 40000 }]);
  assert.deepEqual(ledger.balances().map(b => b.balance), [0, 0], 'nobody owes anybody');
  assert.equal(repeating.bookDue(system('2026-12-06')).booked.length, 0, 'a second run books nothing');
  assert.deepEqual(repeating.bookings(entry.id).map(b => b.member), [1, 2]);
  assert.equal(thrown(() => make(env, { kind: 'settlement', amount: 100, from_member: 2, to_member: 1, way: 'bank', first_day: '2026-12-01', direct: true })).field, 'direct');
}));

test('monthly sums: yearly is a twelfth, quarterly a third, estimates and direct entries are marked', () => {
  const entries = [
    { kind: 'expense', amount: 120000, interval_months: 12, status: 'active', approx: 0, direct: 0, paid_by: 1, split: { mode: 'equal', members: [1, 2] } },
    { kind: 'expense', amount: 9000, interval_months: 3, status: 'active', approx: 1, direct: 0, paid_by: 1, split: { mode: 'equal', members: [1, 2] } },
    { kind: 'expense', amount: 100000, interval_months: 1, status: 'active', approx: 0, direct: 1, paid_by: 1, split: { mode: 'percent', members: [1, 2], percent: { 1: 60, 2: 40 } } },
    { kind: 'settlement', status: 'active', amount: 5000, interval_months: 1 },
    { kind: 'expense', amount: 7000, interval_months: 1, approx: 0, direct: 0, paid_by: 1, split: { mode: 'equal', members: [1, 2] }, status: 'paused' },
  ];
  const out = monthlyTotals(entries, 2);
  assert.equal(out.household, 10000 + 3000 + 100000);
  assert.equal(out.mine, 5000 + 1500 + 40000, 'Mara (2) carries 40 percent of the direct one');
  assert.equal(out.estimate, true);
  assert.deepEqual(out.entries.map(e => [e.approx, e.direct]), [[false, false], [true, false], [false, true]]);
});

test('the calendar days of fixed costs: booked, waiting and due, only the days inside the window, a paused entry has none', () => withLedger(env => {
  const { repeating } = env.stores;
  const rent = make(env, RENT).entry;
  const power = make(env, { ...RENT, purpose: 'Example_Power', amount: 9000, approx: true, first_day: '2026-12-10' }).entry;
  make(env, { ...RENT, purpose: 'Example_Paused', first_day: '2026-12-12' });
  repeating.pause(3, { version: 1 }, env.ctx(1));
  repeating.bookDue(system('2026-12-05'));
  const days = repeating.dueOn({ from: '2026-12-01', to: '2026-12-31', now: at('2026-12-15') });
  assert.deepEqual(days.map(d => [d.day, d.id, d.state]), [['2026-12-01', rent.id, 'booked'], ['2026-12-10', power.id, 'waiting']]);
  assert.equal(thrown(() => repeating.dueOn({ from: '2026-12-01', to: '2027-12-31', now: at('2026-12-15') })).key, 'error.ledger.month');
}));
