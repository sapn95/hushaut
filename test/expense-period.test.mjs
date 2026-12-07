// An expense for a period, through the store: shares by the days each person
// was in the household, the months it counts in, history and export.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clientId, thrown, withLedger } from './fixtures/ledger.mjs';
import { ValidationError } from '../src/store/errors.mjs';

const INTERNET = { amount: 77700, purpose: 'Example_Internet', day: '2026-12-04', category: 'fixed', period: { from: '2026-04-05', to: '2027-04-04' } };

/** Mara moved in on 2026-10-01, as the owner's example has it. */
const marasStay = ({ stores, ctx }, moved_in = '2026-10-01', extra = {}) => {
  const mara = stores.members.get(2);
  return stores.members.update(2, { name: mara.name, short: mara.short, language: mara.language, version: mara.version, moved_in, ...extra }, ctx(1));
};

const create = ({ stores, ctx }, over = {}, by = 1) => stores.expenses.create({ client_id: clientId(), paid_by: 1, split: { mode: 'equal', members: [1, 2] }, ...INTERNET, ...over }, ctx(by));

test('the internet example: the shares are by days, Mara 19797 and Luca 57903, the days are stored and the expense says its period', () => withLedger(env => {
  marasStay(env);
  const { expense, created } = create(env);
  assert.equal(created, true);
  assert.deepEqual(expense.period, { from: '2026-04-05', to: '2027-04-04' });
  assert.deepEqual(expense.shares, [{ member: 1, amount: 57903, days: 365 }, { member: 2, amount: 19797, days: 186 }]);
  assert.equal('period_from' in expense, false, 'the two columns are folded into `period`');
  assert.deepEqual(env.stores.expenses.get(expense.id), expense);
  assert.deepEqual(env.stores.expenses.list({ month: '2026-12' })[0], expense, 'the list says the same');
  assert.deepEqual(env.stores.ledger.check(), []);
  assert.deepEqual(env.stores.ledger.balances().map(b => b.balance), [77700 - 57903, -19797], 'the balance counts the stored shares on the booking day');
}));

test('an expense without a period has no days in its shares and no period', () => withLedger(env => {
  const { expense } = create(env, { period: undefined, amount: 1000 });
  assert.equal(expense.period, null);
  assert.deepEqual(expense.shares, [{ member: 1, amount: 500 }, { member: 2, amount: 500 }]);
  assert.deepEqual(create(env, { period: null, amount: 1000 }).expense.period, null);
  assert.deepEqual(create(env, { period: { from: '', to: '' }, amount: 1000 }).expense.period, null, 'two empty days are no period');
}));

test('percent splits weigh the days too, and a payer outside the split carries the days nobody was home', () => withLedger(env => {
  const { expense } = create(env, { amount: 1000, period: { from: '2027-01-01', to: '2027-01-10' }, split: { mode: 'percent', members: [1, 2], percent: { 1: 70, 2: 30 } } });
  assert.deepEqual(expense.shares.map(s => [s.amount, s.days]), [[700, 10], [300, 10]]);
  marasStay(env, '2027-01-06');
  const half = create(env, { amount: 1000, period: { from: '2027-01-01', to: '2027-01-10' }, split: { mode: 'percent', members: [1, 2], percent: { 1: 70, 2: 30 } } }).expense;
  // Five days alone (all Luca's), five days 70:30: Luca 500 + 350, Mara 150.
  assert.deepEqual(half.shares.map(s => [s.amount, s.days]), [[850, 10], [150, 5]]);
}));

test('each period refusal names the field `period` and its key, a fixed split has no period, and nothing is stored', () => withLedger(env => {
  const refused = period => {
    const err = thrown(() => create(env, { period }));
    assert.ok(err instanceof ValidationError);
    return [err.field, err.key];
  };
  assert.deepEqual(refused({ from: '2026-04-05' }), ['period', 'error.period.incomplete']);
  assert.deepEqual(refused({ from: '2026-04-05', to: '2026-02-30' }), ['period', 'error.period.day']);
  assert.deepEqual(refused({ from: '2026-04-05', to: '2026-04-04' }), ['period', 'error.period.order']);
  assert.deepEqual(refused({ from: '2000-01-01', to: '2040-01-01' }), ['period', 'error.period.long']);
  assert.deepEqual(refused('2026'), ['period', 'error.period.day']);
  const fixed = thrown(() => create(env, { split: { mode: 'fixed', members: [1, 2], fixed: { 1: 100 }, rest: 2 } }));
  assert.deepEqual([fixed.field, fixed.key], ['period', 'error.period.fixed']);
  assert.equal(env.db.get('SELECT COUNT(*) AS n FROM expense').n, 0);
}));

test('a period may lie in a closed month or in the future: only the booking day is locked', () => withLedger(env => {
  assert.equal(create(env, { period: { from: '2020-01-01', to: '2020-12-31' } }).created, true);
  assert.equal(create(env, { period: { from: '2030-01-01', to: '2030-12-31' } }).created, true);
}));

test('a repeat of the client id with the same period books once, with another period it is a conflict', () => withLedger(env => {
  const id = clientId();
  const input = { client_id: id, paid_by: 1, split: { mode: 'equal', members: [1, 2] }, ...INTERNET };
  assert.equal(env.stores.expenses.create(input, env.ctx(1)).created, true);
  assert.equal(env.stores.expenses.create(input, env.ctx(1)).created, false);
  const err = thrown(() => env.stores.expenses.create({ ...input, period: { from: '2026-04-05', to: '2027-04-05' } }, env.ctx(1)));
  assert.equal(err.key, 'error.booking.saved_before');
  assert.equal(thrown(() => env.stores.expenses.create({ ...input, period: null }, env.ctx(1))).key, 'error.booking.saved_before');
  assert.equal(env.db.get('SELECT COUNT(*) AS n FROM expense').n, 1);
}));

test('update recalculates with the stays as they are now, and the history keeps both periods', () => withLedger(env => {
  const { expense } = create(env);
  assert.deepEqual(expense.shares.map(s => s.amount), [38850, 38850], 'Mara was there all the time');
  marasStay(env);
  assert.deepEqual(env.stores.expenses.get(expense.id).shares.map(s => s.amount), [38850, 38850], 'a booked expense does not change by itself');
  const input = { ...INTERNET, paid_by: 1, split: expense.split, version: 1 };
  const again = env.stores.expenses.update(expense.id, input, env.ctx(1));
  assert.deepEqual(again.shares, [{ member: 1, amount: 57903, days: 365 }, { member: 2, amount: 19797, days: 186 }]);
  const moved = env.stores.expenses.update(expense.id, { ...input, version: 2, period: { from: '2026-04-05', to: '2026-12-31' } }, env.ctx(1));
  assert.deepEqual(moved.period, { from: '2026-04-05', to: '2026-12-31' });
  const none = env.stores.expenses.update(expense.id, { ...input, version: 3, period: null }, env.ctx(1));
  assert.equal(none.period, null);
  assert.ok(none.shares.every(s => !('days' in s)), 'the days go with the period');
  const history = env.stores.expenses.history(expense.id);
  assert.deepEqual(history.map(op => op.action), ['create', 'update', 'update', 'update']);
  assert.deepEqual(history[0].after.period, { from: '2026-04-05', to: '2027-04-04' });
  assert.deepEqual(history[2].before.period, { from: '2026-04-05', to: '2027-04-04' });
  assert.equal(history[3].after.period, null);
}));

test('a deleted period expense comes back with its period and its days', () => withLedger(env => {
  const { expense } = create(env, { period: { from: '2027-01-01', to: '2027-01-31' } });
  env.stores.expenses.remove(expense.id, { version: 1 }, env.ctx(1));
  const back = env.stores.expenses.restore(expense.id, { version: 2 }, env.ctx(1));
  assert.deepEqual(back.period, { from: '2027-01-01', to: '2027-01-31' });
  assert.deepEqual(back.shares.map(s => s.days), [31, 31]);
}));

test('the month views count only the days of the month: the whole bill is spread over its thirteen months and adds up', () => withLedger(env => {
  marasStay(env);
  create(env);
  create(env, { period: undefined, amount: 1000, day: '2026-12-02', purpose: 'Example_Shop', category: 'groceries' });
  const months = ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03', '2027-04'];
  const totals = months.map(month => env.stores.ledger.monthTotals(month).total);
  assert.equal(totals.reduce((sum, t) => sum + t, 0), 77700 + 1000, 'nothing lost, nothing counted twice');
  assert.equal(env.stores.ledger.monthTotals('2026-04').total, 5534, 'April 2026: Luca alone for 26 days, none of it is booked there');
  assert.equal(env.stores.ledger.monthTotals('2027-05').total, 0, 'after the period nothing');
  const december = env.stores.ledger.monthTotals('2026-12');
  assert.deepEqual(december.byMember, [{ member: 1, paid: 78700 }, { member: 2, paid: 0 }], 'paid is the money that left, on the booking day');
  assert.deepEqual(december.byCategory.map(c => c.category).sort(), ['fixed', 'groceries']);
  for (const month of months) {
    const owed = env.stores.ledger.monthOwed(month);
    assert.equal(owed.reduce((sum, row) => sum + row.amount, 0), env.stores.ledger.monthTotals(month).total, month);
  }
  const mara = months.map(month => env.stores.ledger.monthOwed(month).find(row => row.member === 2).amount);
  assert.equal(mara.reduce((s, a) => s + a, 0), 19797 + 500);
  assert.deepEqual(mara.slice(0, 6), [0, 0, 0, 0, 0, 0], 'Mara was not there yet');
  assert.throws(() => env.stores.ledger.monthOwed('2026-13'), ValidationError);
}));

test('check flags a period expense whose shares lost their days, and a plain one that has days', () => withLedger(env => {
  const { expense } = create(env);
  const plain = create(env, { period: undefined, amount: 1000 }).expense;
  assert.deepEqual(env.stores.ledger.check(), []);
  env.db.run('UPDATE share SET days = NULL WHERE expense_id = ? AND member_id = 1', expense.id);
  env.db.run('UPDATE share SET days = 3 WHERE expense_id = ? AND member_id = 1', plain.id);
  assert.deepEqual(env.stores.ledger.check(), [{ problem: 'period_days', id: expense.id }, { problem: 'period_days', id: plain.id }]);
}));

test('SQL is a second line: half a period, a reversed period, a reversed stay and a day that is none are refused', () => withLedger(env => {
  const { expense } = create(env);
  const bad = sql => thrown(() => env.db.run(sql, expense.id))?.message;
  assert.match(bad('UPDATE expense SET period_to = NULL WHERE id = ?'), /expense period is wrong/);
  assert.match(bad("UPDATE expense SET period_from = '2028-01-01' WHERE id = ?"), /expense period is wrong/);
  assert.match(bad("UPDATE expense SET period_to = '2027-02-30' WHERE id = ?"), /CHECK/);
  assert.match(thrown(() => env.db.run("UPDATE member SET moved_in = '2027-01-02', moved_out = '2027-01-01' WHERE id = 2"))?.message, /member stay is wrong/);
  assert.match(thrown(() => env.db.run("UPDATE member SET moved_out = '2027-13-01' WHERE id = 2"))?.message, /CHECK/);
  assert.equal(thrown(() => env.db.run("UPDATE member SET moved_in = '2027-01-01', moved_out = '2027-01-01' WHERE id = 2")), undefined, 'a one-day stay is fine');
  assert.match(thrown(() => env.db.run('UPDATE share SET days = -1 WHERE expense_id = ?', expense.id))?.message, /CHECK/);
}));

test('stays on members: stored, listed, kept when a form leaves them out, cleared by an empty string, and refused when wrong', () => withLedger(env => {
  const { stores, ctx } = env;
  assert.deepEqual(stores.members.get(2), { ...stores.members.get(2), moved_in: null, moved_out: null });
  const set = marasStay(env, '2026-10-01', { moved_out: '2027-06-30' });
  assert.deepEqual([set.moved_in, set.moved_out], ['2026-10-01', '2027-06-30']);
  assert.deepEqual(stores.members.list().map(m => [m.id, m.moved_in, m.moved_out]), [[1, null, null], [2, '2026-10-01', '2027-06-30']]);
  const kept = stores.members.update(2, { name: 'Mara', short: 'MA', language: 'de', version: set.version }, ctx(1));
  assert.deepEqual([kept.moved_in, kept.moved_out], ['2026-10-01', '2027-06-30'], 'an old form that knows no stay does not wipe it');
  const cleared = stores.members.update(2, { name: 'Mara', short: 'MA', language: 'de', version: kept.version, moved_in: '', moved_out: null }, ctx(1));
  assert.deepEqual([cleared.moved_in, cleared.moved_out], [null, null]);
  const fail = input => thrown(() => stores.members.update(2, { name: 'Mara', short: 'MA', language: 'de', version: cleared.version, ...input }, ctx(1)));
  assert.deepEqual([fail({ moved_in: '2026-02-30' }).field, fail({ moved_in: '2026-02-30' }).key], ['moved_in', 'error.member.stay_day']);
  assert.deepEqual([fail({ moved_out: 5 }).field, fail({ moved_out: 5 }).key], ['moved_out', 'error.member.stay_day']);
  assert.deepEqual([fail({ moved_in: '2027-02-01', moved_out: '2027-01-31' }).field, fail({ moved_in: '2027-02-01', moved_out: '2027-01-31' }).key], ['moved_out', 'error.member.stay_order']);
  const added = stores.members.add({ name: 'Noah', short: 'NO', language: 'en', moved_in: '2027-01-01' }, ctx(1));
  assert.deepEqual([added.moved_in, added.moved_out], ['2027-01-01', null]);
  const op = env.db.get("SELECT after FROM op WHERE entity = 'member' AND entity_id = ? AND action = 'add'", added.id);
  assert.equal(JSON.parse(op.after).moved_in, '2027-01-01', 'the history holds the stay');
  assert.ok(!JSON.stringify(op).includes('@'), 'never an address');
}));

test('a stay that ended before the period counts for no days, and a person who left is still charged for the days they were there', () => withLedger(env => {
  marasStay(env, '2026-01-01', { moved_out: '2026-06-30' });
  const { expense } = create(env, { amount: 36500, period: { from: '2026-01-01', to: '2026-12-31' } });
  // A hundred Rappen a day: half each for the 181 days together, then Luca alone for 184.
  assert.deepEqual(expense.shares.map(s => [s.amount, s.days]), [[27450, 365], [9050, 181]]);
}));

test('the export carries the period, the days, the stays and the link fields', () => withLedger(env => {
  marasStay(env);
  create(env);
  const data = env.stores.exporter.data();
  assert.deepEqual([data.expenses[0].period_from, data.expenses[0].period_to], ['2026-04-05', '2027-04-04']);
  assert.deepEqual(data.expenses[0].shares, [{ member: 1, amount: 57903, days: 365 }, { member: 2, amount: 19797, days: 186 }]);
  assert.deepEqual(data.members.map(m => [m.moved_in, m.moved_out]), [[null, null], ['2026-10-01', null]]);
  assert.deepEqual([data.expenses[0].repeating_id, data.expenses[0].due_day], [null, null]);
}));

test('correcting a stay later does not move the old months of a period expense: they are cut from the stay the shares were weighed with', () => withLedger(env => {
  create(env, { amount: 120000, period: { from: '2026-12-01', to: '2027-02-28' }, day: '2026-12-04' });
  const months = ['2026-12', '2027-01', '2027-02'];
  const before = months.map(m => [env.stores.ledger.monthOwed(m), env.stores.ledger.monthTotals(m).byCategory]);
  const year = env.stores.ledger.yearView(2027, { now: new Date('2027-03-01T12:00:00Z') });
  const mara = env.stores.members.get(2);
  env.stores.members.update(2, { name: mara.name, short: mara.short, language: mara.language, version: mara.version, moved_out: '2026-12-31' }, env.ctx(1));
  assert.deepEqual(months.map(m => [env.stores.ledger.monthOwed(m), env.stores.ledger.monthTotals(m).byCategory]), before);
  assert.deepEqual(env.stores.ledger.yearView(2027, { now: new Date('2027-03-01T12:00:00Z') }), year);
  assert.equal(before[0][0].find(r => r.member === 2).amount > 0, true);
}));
