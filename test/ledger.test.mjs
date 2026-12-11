import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ValidationError } from '../src/store/errors.mjs';
import { thrown, withLedger } from './fixtures/ledger.mjs';

const balanceOf = (stores, id) => stores.ledger.balances().find(row => row.member === id).balance;
const total = rows => rows.reduce((sum, row) => sum + row.balance, 0);

/** The concept's example: carry 7.12 for Luca, and four expenses, all split equally. */
function conceptExample({ stores, ctx, expense }) {
  stores.household.setStart({ start_month: '2026-12', balances: { 1: 712, 2: -712 } }, ctx(1));
  expense({ amount: 4580, day: '2026-12-04', purpose: 'Example_Coop', paid_by: 1 });
  expense({ amount: 2315, day: '2026-12-03', purpose: 'Example_Migros', paid_by: 2 }, 2);
  expense({ amount: 19050, day: '2026-12-02', purpose: 'Example_Strom', paid_by: 1 });
  expense({ amount: 5900, day: '2026-12-01', purpose: 'Example_Internet', paid_by: 2 }, 2);
}

test('the concept: carry 7.12, Coop, Migros, electricity and internet give Luca 84.20 and Mara minus 84.20', () => withLedger(ctx => {
  conceptExample(ctx);
  assert.deepEqual(ctx.stores.ledger.balances(), [{ member: 1, balance: 8420 }, { member: 2, balance: -8420 }]);
  assert.deepEqual(ctx.stores.ledger.check(), []);
  assert.deepEqual(ctx.stores.ledger.transfers(), [{ from: 2, to: 1, amount: 8420 }]);
}));

test('an empty household has balances of zero for everybody, and no transfer', () => withLedger(({ stores }) => {
  assert.deepEqual(stores.ledger.balances(), [{ member: 1, balance: 0 }, { member: 2, balance: 0 }]);
  assert.deepEqual(stores.ledger.transfers(), []);
  assert.deepEqual(stores.ledger.check(), []);
}));

test('the balance is a calculation: an edit, a delete and a restore move it with the rows, and nothing is stored', () => withLedger(({ stores, db, ctx, expense }) => {
  const stored = () => JSON.stringify(['household', 'expense', 'share', 'settlement', 'carry'].map(t => db.all(`SELECT * FROM ${t}`)));
  const coop = expense({ amount: 4580 });
  assert.equal(balanceOf(stores, 1), 2290);
  const edit = { client_id: 'unused', amount: 1000, purpose: 'Example_Shop', day: '2026-12-04', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] } };
  stores.expenses.update(coop.id, { ...edit, version: 1 }, ctx(1));
  assert.equal(balanceOf(stores, 1), 500);
  stores.expenses.remove(coop.id, { version: 2 }, ctx(1));
  assert.deepEqual(stores.ledger.balances().map(b => b.balance), [0, 0]);
  stores.expenses.restore(coop.id, { version: 3 }, ctx(1));
  assert.equal(balanceOf(stores, 1), 500);
  // No table holds a balance: only the carry of a start balance is stored, and it was never written here.
  assert.equal(db.get('SELECT COUNT(*) AS n FROM carry').n, 0);
  const snapshot = stored();
  stores.ledger.balances(); stores.ledger.transfers(); stores.ledger.check(); stores.ledger.monthTotals('2026-12'); stores.ledger.recent(5);
  assert.equal(stored(), snapshot, 'reading changes nothing');
}));

test('a payer who does not take part is owed the whole amount, and a share of 0 costs nothing', () => withLedger(({ stores, expense }) => {
  expense({ amount: 1000, paid_by: 1, split: { mode: 'equal', members: [2] } });
  assert.deepEqual(stores.ledger.balances(), [{ member: 1, balance: 1000 }, { member: 2, balance: -1000 }]);
  expense({ amount: 600, paid_by: 2, split: { mode: 'percent', members: [1, 2], percent: { 1: 0, 2: 100 } } }, 2);
  assert.deepEqual(stores.ledger.balances(), [{ member: 1, balance: 1000 }, { member: 2, balance: -1000 }]);
}));

test('a settlement moves the balance by its amount, in the direction it was entered', () => withLedger(({ stores, expense, settlement }) => {
  expense({ amount: 10000 });
  assert.deepEqual(stores.ledger.balances().map(b => b.balance), [5000, -5000]);
  settlement({ from_member: 2, to_member: 1, amount: 2000 });
  assert.deepEqual(stores.ledger.balances().map(b => b.balance), [3000, -3000]);
  // Paid back too much: the balance tips, and the store did not stop it.
  settlement({ from_member: 2, to_member: 1, amount: 4000 });
  assert.deepEqual(stores.ledger.balances().map(b => b.balance), [-1000, 1000]);
  assert.deepEqual(stores.ledger.transfers(), [{ from: 1, to: 2, amount: 1000 }]);
  settlement({ from_member: 1, to_member: 2, amount: 1000 }, 1);
  assert.deepEqual(stores.ledger.balances().map(b => b.balance), [0, 0]);
  assert.deepEqual(stores.ledger.transfers(), [], 'no transfer at zero');
}));

test('only the carry of the open month and bookings from its first day on count', () => withLedger(({ stores, db, ctx, expense, settlement }) => {
  stores.household.setStart({ start_month: '2026-11', balances: { 1: 700, 2: -700 } }, ctx(1));
  expense({ amount: 1000, day: '2026-11-30' });
  settlement({ day: '2026-11-30', amount: 100 });
  assert.deepEqual(stores.ledger.balances().map(b => b.balance), [700 + 500 - 100, -700 - 500 + 100]);
  // November closes by hand. Its rows and its carry no longer count, which is what a closed month with a carry of its own will mean.
  db.run("UPDATE household SET open_month = '2026-12'");
  assert.deepEqual(stores.ledger.balances().map(b => b.balance), [0, 0]);
  db.run("INSERT INTO carry (month, member_id, amount, source) VALUES ('2026-12', 1, 50, 'close'), ('2026-12', 2, -50, 'close')");
  assert.deepEqual(stores.ledger.balances().map(b => b.balance), [50, -50]);
  expense({ amount: 200, day: '2026-12-01' });
  assert.deepEqual(stores.ledger.balances().map(b => b.balance), [150, -150]);
  assert.deepEqual(stores.ledger.check(), []);
}));

test('every member has a balance, active or not, in the order of their ids', () => withLedger(({ stores, db, ctx, expense }) => {
  expense({ amount: 300, split: { mode: 'equal', members: [1, 2] } });
  stores.members.add({ name: 'Noah', short: 'NO', language: 'en' }, ctx(1));
  db.run('UPDATE member SET active = 0 WHERE id = 2');
  assert.deepEqual(stores.ledger.balances(), [{ member: 1, balance: 150 }, { member: 2, balance: -150 }, { member: 3, balance: 0 }]);
}));

/** A small deterministic generator, so a failing case can be run again. */
function lcg(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

for (const people of [2, 3, 5]) {
  test(`transfers for ${people} members bring every balance to zero and are never more than members minus one`, () => withLedger(ctx => {
    const { stores, expense, settlement } = ctx;
    const random = lcg(people * 31);
    for (let round = 0; round < 40; round += 1) {
      const payer = 1 + Math.floor(random() * people);
      const members = Array.from({ length: people }, (_, i) => i + 1).filter(() => random() > 0.3);
      expense({ amount: 1 + Math.floor(random() * 50_000), paid_by: payer, split: { mode: 'equal', members: members.length ? members : [payer] } }, payer);
      assert.equal(total(stores.ledger.balances()), 0);
      const transfers = stores.ledger.transfers();
      assert.ok(transfers.length <= people - 1, `${transfers.length} transfers for ${people}`);
      assert.ok(transfers.every(t => t.amount > 0 && t.from !== t.to));
      if (round % 8 === 7) {
        for (const t of transfers) settlement({ from_member: t.from, to_member: t.to, amount: t.amount }, t.from);
        assert.ok(stores.ledger.balances().every(b => b.balance === 0), 'after paying the transfers nobody owes anything');
        assert.deepEqual(stores.ledger.transfers(), []);
      }
    }
    assert.deepEqual(stores.ledger.check(), []);
  }, { people }));
}

test('transfers: the largest debtor pays the largest creditor, then the next, lowest id first on a tie', () => withLedger(({ stores, expense }) => {
  // Luca paid 90.00 for all three: Luca +60.00, Mara -30.00, Noah -30.00.
  expense({ amount: 9000, paid_by: 1, split: { mode: 'equal', members: [1, 2, 3] } });
  assert.deepEqual(stores.ledger.transfers(), [{ from: 2, to: 1, amount: 3000 }, { from: 3, to: 1, amount: 3000 }]);
}, { people: 3 }));

test('transfers: one creditor and two debtors of different size, and two creditors for one debtor', () => withLedger(({ stores, expense }) => {
  // Mara paid 100.00 for Luca (25%), Mara (0%) and Noah (75%): Mara is owed 100.00, Luca owes 25.00 and Noah 75.00.
  expense({ amount: 10000, paid_by: 2, split: { mode: 'percent', members: [1, 2, 3], percent: { 1: 25, 2: 0, 3: 75 } } }, 2);
  assert.deepEqual(stores.ledger.balances().map(b => b.balance), [-2500, 10000, -7500]);
  // The largest debtor (Noah) pays the largest creditor (Mara) as much as Mara is owed, and then Luca pays what is left of it.
  assert.deepEqual(stores.ledger.transfers(), [{ from: 3, to: 2, amount: 7500 }, { from: 1, to: 2, amount: 2500 }]);
  expense({ amount: 9000, paid_by: 3, split: { mode: 'equal', members: [1, 2] } }, 3);
  assert.deepEqual(stores.ledger.balances().map(b => b.balance), [-7000, 5500, 1500]);
  // One debtor, two creditors: the debt goes to the larger credit first, and the rest to the other.
  assert.deepEqual(stores.ledger.transfers(), [{ from: 1, to: 2, amount: 5500 }, { from: 1, to: 3, amount: 1500 }]);
}, { people: 3 }));

test('transfers: a tie in size goes to the lower member id on both sides', () => withLedger(({ stores, expense }) => {
  expense({ amount: 3000, paid_by: 3, split: { mode: 'equal', members: [1, 2, 3, 4] } }, 3);
  // Noah paid 30.00 for four and is owed 22.50. The other three owe 7.50 each.
  assert.deepEqual(stores.ledger.balances().map(b => b.balance), [-750, -750, 2250, -750]);
  assert.deepEqual(stores.ledger.transfers().map(t => [t.from, t.to, t.amount]), [[1, 3, 750], [2, 3, 750], [4, 3, 750]]);
}, { people: 4 }));

test('transfers: two creditors of the same size are paid lowest id first', () => withLedger(({ stores, expense }) => {
  // The test above has one creditor, so it pins only the debtor side of the sort.
  expense({ amount: 1000, paid_by: 2, split: { mode: 'equal', members: [1] } }, 2);
  expense({ amount: 1000, paid_by: 3, split: { mode: 'equal', members: [1] } }, 3);
  assert.deepEqual(stores.ledger.balances().map(b => b.balance), [-2000, 1000, 1000]);
  assert.deepEqual(stores.ledger.transfers().map(t => [t.from, t.to, t.amount]), [[1, 2, 1000], [1, 3, 1000]]);
}, { people: 3 }));

test('monthTotals: total, who paid, and by category, live expenses of that month only', () => withLedger(({ stores, ctx, expense }) => {
  stores.household.setStart({ start_month: '2026-11', balances: {} }, ctx(1));
  expense({ amount: 4580, day: '2026-12-04', category: 'groceries' });
  expense({ amount: 19050, day: '2026-12-02', category: 'fixed' });
  expense({ amount: 2315, day: '2026-12-03', category: 'groceries', paid_by: 2 }, 2);
  const gone = expense({ amount: 99999, day: '2026-12-03', category: 'going_out' });
  stores.expenses.remove(gone.id, { version: 1 }, ctx(1));
  expense({ amount: 777, day: '2026-11-30', category: 'other' });
  expense({ amount: 888, day: '2026-12-06', category: 'other' });
  assert.deepEqual(stores.ledger.monthTotals('2026-12'), {
    total: 4580 + 19050 + 2315 + 888,
    byMember: [{ member: 1, paid: 4580 + 19050 + 888 }, { member: 2, paid: 2315 }],
    byCategory: [{ category: 'fixed', amount: 19050 }, { category: 'groceries', amount: 6895 }, { category: 'other', amount: 888 }],
  });
  assert.deepEqual(stores.ledger.monthTotals('2026-11'), { total: 777, byMember: [{ member: 1, paid: 777 }, { member: 2, paid: 0 }], byCategory: [{ category: 'other', amount: 777 }] });
  assert.deepEqual(stores.ledger.monthTotals('2026-10'), { total: 0, byMember: [{ member: 1, paid: 0 }, { member: 2, paid: 0 }], byCategory: [] });
  for (const month of ['2026-13', '2026-1', '', null, undefined, 202612, '2026-12-01']) {
    const err = thrown(() => stores.ledger.monthTotals(month));
    assert.ok(err instanceof ValidationError && err.key === 'error.ledger.month' && err.field === 'month', String(month));
  }
}));

test('monthTotals: a period that reaches the last supported month is counted there', () => withLedger(({ stores, expense }) => {
  expense({ amount: 3100, day: '2026-12-04', category: 'other', period: { from: '9999-12-01', to: '9999-12-31' } });
  assert.equal(stores.ledger.monthTotals('9999-12').total, 3100);
}));

test('monthTotals: categories of the same amount are ordered by name, and a member who left is listed only if they paid', () => withLedger(({ stores, db, ctx, expense }) => {
  expense({ amount: 100, category: 'other' });
  expense({ amount: 100, category: 'household' });
  expense({ amount: 100, category: 'fixed' }, 1);
  expense({ amount: 400, paid_by: 2 }, 2);
  stores.members.add({ name: 'Noah', short: 'NO', language: 'en' }, ctx(1));
  db.run('UPDATE member SET active = 0 WHERE id IN (2, 3)');
  const totals = stores.ledger.monthTotals('2026-12');
  assert.deepEqual(totals.byCategory.map(c => c.category), ['groceries', 'fixed', 'household', 'other']);
  assert.deepEqual(totals.byMember, [{ member: 1, paid: 300 }, { member: 2, paid: 400 }], 'Mara left but paid; Noah left and did not');
}));

test('recent: the newest history rows first, parsed, at most the limit asked for, and the limit is held in bounds', () => withLedger(({ stores, ctx, expense }) => {
  const first = expense({ amount: 100 });
  expense({ amount: 200 });
  stores.expenses.update(first.id, { amount: 300, purpose: 'Example_Shop', day: '2026-12-04', category: 'groceries', paid_by: 1, split: first.split, version: 1 }, ctx(2));
  const [newest, second] = stores.ledger.recent(2);
  assert.deepEqual([newest.entity, newest.action, newest.by, newest.entity_id], ['expense', 'update', 2, 1]);
  assert.equal(newest.after.amount, 300);
  assert.equal(newest.before.amount, 100);
  assert.deepEqual([second.action, second.entity_id], ['create', 2]);
  assert.equal(stores.ledger.recent(1).length, 1);
  assert.equal(stores.ledger.recent().length, 5, 'two members added, then three expense rows');
  assert.equal(stores.ledger.recent(0).length, 1, 'at least one');
  assert.equal(stores.ledger.recent(-5).length, 1);
  assert.equal(stores.ledger.recent(1000).length, 5);
  assert.equal(stores.ledger.recent(1.5).length, 5, 'a limit that is no whole number is the default');
  assert.equal(stores.ledger.recent('x').length, 5);
  assert.deepEqual(stores.ledger.recent(100).map(r => r.id), stores.ledger.recent(100).map(r => r.id).sort((a, b) => b - a));
}));

test('recent: the default is twenty and the most is two hundred', () => withLedger(({ stores, expense }) => {
  for (let i = 0; i < 230; i += 1) expense({ amount: 1 + i, day: '2026-12-01' });
  assert.equal(stores.ledger.recent().length, 20);
  assert.equal(stores.ledger.recent(50).length, 50);
  assert.equal(stores.ledger.recent(500).length, 200);
}));

test('check finds a share that was changed by SQL, whichever side was changed, and names the expense and nothing else', () => withLedger(({ stores, db, expense }) => {
  const a = expense({ amount: 1000 });
  const b = expense({ amount: 2000 });
  assert.deepEqual(stores.ledger.check(), []);
  db.run('UPDATE share SET amount = amount + 1 WHERE expense_id = ? AND member_id = 1', a.id);
  assert.deepEqual(stores.ledger.check(), [{ problem: 'shares_sum', id: a.id }, { problem: 'balance_sum', id: null }]);
  db.run('UPDATE share SET amount = amount - 1 WHERE expense_id = ? AND member_id = 1', a.id);
  db.run('DELETE FROM share WHERE expense_id = ?', b.id);
  assert.deepEqual(stores.ledger.check(), [{ problem: 'shares_sum', id: b.id }, { problem: 'balance_sum', id: null }], 'an expense with no shares at all');
  const text = JSON.stringify(stores.ledger.check());
  assert.doesNotMatch(text, /Luca|Mara|Example|\d{4}/, 'no name, purpose or amount');
}));

test('check finds shares that add up but are not what the split makes of the amount', () => withLedger(({ stores, db, expense }) => {
  const a = expense({ amount: 1000 });
  db.run('UPDATE share SET amount = 600 WHERE expense_id = ? AND member_id = 1', a.id);
  db.run('UPDATE share SET amount = 400 WHERE expense_id = ? AND member_id = 2', a.id);
  assert.deepEqual(stores.ledger.check(), [{ problem: 'shares_differ_from_split', id: a.id }]);
  // A split that no longer parses is a problem as well.
  db.run("UPDATE expense SET split = '{}' WHERE id = ?", a.id);
  assert.deepEqual(stores.ledger.check(), [{ problem: 'shares_differ_from_split', id: a.id }]);
}));

test('check ignores a deleted expense, and finds start rows that do not add up to zero', () => withLedger(({ stores, db, ctx, expense }) => {
  const a = expense({ amount: 1000 });
  stores.expenses.remove(a.id, { version: 1 }, ctx(1));
  db.run('DELETE FROM share');
  assert.deepEqual(stores.ledger.check(), [], 'a deleted expense is not part of the books');
  db.run("INSERT INTO carry (month, member_id, amount, source) VALUES ('2026-12', 1, 500, 'start'), ('2026-12', 2, -499, 'start')");
  assert.deepEqual(stores.ledger.check(), [{ problem: 'start_sum', id: null }, { problem: 'balance_sum', id: null }]);
}));

test('check finds balances that do not add up, even when the start rows are fine', () => withLedger(({ stores, db }) => {
  // A carry row of another kind for the open month: it is no start row and no close row, so only the balance sum can tell.
  db.run("INSERT INTO carry (month, member_id, amount, source) VALUES ('2026-12', 1, 500, 'adjust')");
  assert.deepEqual(stores.ledger.check(), [{ problem: 'balance_sum', id: null }]);
  // A start row that does not add up is found as well.
  db.run("INSERT INTO carry (month, member_id, amount, source) VALUES ('2026-12', 2, 5, 'start')");
  assert.deepEqual(stores.ledger.check().map(p => p.problem), ['start_sum', 'balance_sum']);
}));

test('check says so when the household was never set up', () => withLedger(({ stores, db }) => {
  // Only a hand edit can do this, and it needs the keys off.
  db.exec('PRAGMA foreign_keys = OFF');
  db.run('DELETE FROM household');
  assert.deepEqual(stores.ledger.check(), [{ problem: 'household_missing', id: null }]);
}));
