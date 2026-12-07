import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConflictError, NotFoundError, StaleError, ValidationError } from '../src/store/errors.mjs';
import { CATEGORIES } from '../src/store/expenses.mjs';
import { MAX_AMOUNT } from '../public/lib/money.js';
import { NOW, clientId, ctxOf, thrown, withLedger } from './fixtures/ledger.mjs';

const refusal = (fn, Class, key, field) => {
  const err = thrown(fn);
  assert.ok(err instanceof Class, `expected ${Class.name}, got ${err}`);
  if (key !== undefined) assert.equal(err.key, key);
  if (field !== undefined) assert.equal(err.field, field);
  return err;
};
const input = (over = {}) => ({
  client_id: clientId(), amount: 4580, purpose: 'Example_Shop', day: '2026-12-04', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] }, ...over,
});
const create = ({ stores, ctx }, over, by = 1) => stores.expenses.create(input(over), ctx(by));
const counts = db => ({
  expense: db.get('SELECT COUNT(*) AS n FROM expense').n,
  share: db.get('SELECT COUNT(*) AS n FROM share').n,
  op: db.get('SELECT COUNT(*) AS n FROM op').n,
});

test('categories are a list in code', () => {
  assert.deepEqual(CATEGORIES, ['groceries', 'drinks', 'household', 'fixed', 'going_out', 'other']);
});

test('create books an expense with its shares, the split as stored, and one history row', () => withLedger(ctx => {
  const { stores, db } = ctx;
  const result = create(ctx, { amount: 2315, paid_by: 2, purpose: 'Example_Migros', day: '2026-12-03', split: { mode: 'equal', members: [2, 1] } }, 2);
  assert.equal(result.created, true);
  assert.deepEqual(result.expense, {
    id: 1, amount: 2315, purpose: 'Example_Migros', day: '2026-12-03', category: 'groceries', paid_by: 2,
    split: { mode: 'equal', members: [1, 2] }, period: null, repeating_id: null, due_day: null, version: 1, created_by: 2, created_at: NOW.toISOString(), deleted_at: null,
    shares: [{ member: 1, amount: 1157 }, { member: 2, amount: 1158 }],
  });
  assert.equal(db.get('SELECT split FROM expense').split, '{"mode":"equal","members":[1,2]}', 'stored in its clean form');
  assert.equal('client_id' in result.expense, false, 'the retry key stays inside');
  assert.deepEqual(stores.expenses.get(1), result.expense);
  const [op] = stores.expenses.history(1);
  assert.deepEqual(op, { id: op.id, at: NOW.toISOString(), by: 2, entity: 'expense', entity_id: 1, action: 'create', before: null, after: result.expense });
  assert.deepEqual(counts(db), { expense: 1, share: 2, op: 3 }, 'two members were added first');
}));

test('the shares come from the server: a payer outside the split, percent with a leftover and a fixed rest', () => withLedger(ctx => {
  const outside = create(ctx, { amount: 1001, paid_by: 1, split: { mode: 'equal', members: [2] } });
  assert.deepEqual(outside.expense.shares, [{ member: 2, amount: 1001 }]);
  const percent = create(ctx, { amount: 1001, paid_by: 2, split: { mode: 'percent', members: [1, 2], percent: { 1: 33, 2: 67 } } });
  assert.deepEqual(percent.expense.shares, [{ member: 1, amount: 330 }, { member: 2, amount: 671 }]);
  const fixed = create(ctx, { amount: 1000, split: { mode: 'fixed', members: [1, 2], fixed: { 1: 300 }, rest: 2 } });
  assert.deepEqual(fixed.expense.shares, [{ member: 1, amount: 300 }, { member: 2, amount: 700 }]);
  // A client cannot hand in shares of its own.
  const sneaky = create(ctx, { amount: 1000, shares: [{ member: 1, amount: 1000 }] });
  assert.deepEqual(sneaky.expense.shares, [{ member: 1, amount: 500 }, { member: 2, amount: 500 }]);
}));

test('a repeat of the same client id by the same member books once and writes nothing', () => withLedger(ctx => {
  const { stores, db } = ctx;
  const id = clientId();
  const first = stores.expenses.create(input({ client_id: id }), ctx.ctx(1));
  const before = counts(db);
  // The same values, written another way (padded text, the members in another order), are a repeat.
  for (const over of [{}, { purpose: '  Example_Shop ' }, { split: { mode: 'equal', members: [2, 1] } }]) {
    const again = stores.expenses.create(input({ client_id: id, ...over }), ctx.ctx(1));
    assert.deepEqual(again, { expense: first.expense, created: false });
  }
  assert.deepEqual(counts(db), before);
  // After an edit and a delete the repeat of the same body still answers with the stored row.
  const edited = stores.expenses.update(1, input({ amount: 5000, version: 1 }), ctx.ctx(1));
  assert.deepEqual(stores.expenses.create(input({ client_id: id, amount: 5000 }), ctx.ctx(1)), { expense: edited, created: false });
  const gone = stores.expenses.remove(1, { version: 2 }, ctx.ctx(1));
  assert.deepEqual(stores.expenses.create(input({ client_id: id, amount: 5000 }), ctx.ctx(1)), { expense: gone, created: false });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM expense').n, 1);
}));

test('a repeat of a client id with another body is a conflict that says the entry was saved, and writes nothing', () => withLedger(ctx => {
  const { stores, db } = ctx;
  const id = clientId();
  const first = stores.expenses.create(input({ client_id: id }), ctx.ctx(1));
  const before = counts(db);
  const differing = [
    { amount: 8140 }, { purpose: 'Example_Other' }, { purpose: '' }, { day: '2026-12-03' }, { day: '2020-01-01' }, { category: 'fixed' }, { category: 'nope' },
    { paid_by: 2 }, { paid_by: 99 }, { split: { mode: 'equal', members: [1] } },
    { split: { mode: 'percent', members: [1, 2], percent: { 1: 60, 2: 40 } } }, { split: null },
  ];
  for (const over of differing) {
    refusal(() => stores.expenses.create(input({ client_id: id, ...over }), ctx.ctx(1)), ConflictError, 'error.booking.saved_before', 'client_id');
  }
  assert.deepEqual(counts(db), before);
  assert.deepEqual(stores.expenses.get(1), first.expense, 'the stored row is as it was');
}));

test('the same client id from another member is another booking', () => withLedger(ctx => {
  const id = clientId();
  const a = ctx.stores.expenses.create(input({ client_id: id }), ctx.ctx(1));
  const b = ctx.stores.expenses.create(input({ client_id: id }), ctx.ctx(2));
  assert.equal(a.created && b.created, true);
  assert.notEqual(a.expense.id, b.expense.id);
  assert.deepEqual([a.expense.created_by, b.expense.created_by], [1, 2]);
  // The system (no author) has no unique index to fall back on, so the lookup is the guard.
  const first = ctx.stores.expenses.create(input({ client_id: id }), ctx.ctx(null));
  const second = ctx.stores.expenses.create(input({ client_id: id }), ctx.ctx(null));
  assert.deepEqual([first.created, second.created, first.expense.id === second.expense.id, first.expense.created_by], [true, false, true, null]);
}));

test('the client id has a shape: 16 to 64 letters, digits, underscore and hyphen', () => withLedger(ctx => {
  const ok = ['a'.repeat(16), 'A1_-'.repeat(16), 'Example_client_0001'];
  for (const client_id of ok) assert.equal(ctx.stores.expenses.create(input({ client_id }), ctx.ctx()).created, true, client_id);
  const bad = ['a'.repeat(15), 'a'.repeat(65), `${'a'.repeat(15)} `, `${'a'.repeat(15)}.`, `${'a'.repeat(15)}\n`, `${'a'.repeat(15)}ä`, '', undefined, null, 1234567890123456, ['aaaaaaaaaaaaaaaa']];
  for (const client_id of bad) refusal(() => ctx.stores.expenses.create(input({ client_id }), ctx.ctx()), ValidationError, 'error.booking.client_id', 'client_id');
  refusal(() => ctx.stores.expenses.create(undefined, ctx.ctx()), ValidationError, 'error.booking.client_id');
}));

test('amount: a whole number of Rappen from 1 to the limit', () => withLedger(ctx => {
  for (const amount of [1, 4580, MAX_AMOUNT]) assert.equal(create(ctx, { amount }).created, true, String(amount));
  for (const amount of [0, -1, 1.5, '100', null, undefined, NaN, Infinity, MAX_AMOUNT + 1, 2 ** 53, [100], {}]) {
    refusal(() => create(ctx, { amount }), ValidationError, 'error.expense.amount', 'amount');
  }
}));

test('purpose: normalised, trimmed, 1 to 80 characters, no control characters, no bidi overrides, and something that can be seen', () => withLedger(ctx => {
  assert.equal(create(ctx, { purpose: '  Example_Shop  ' }).expense.purpose, 'Example_Shop');
  assert.equal(create(ctx, { purpose: 'Café' }).expense.purpose, 'Café', 'NFC');
  assert.equal(create(ctx, { purpose: 'x'.repeat(80) }).created, true);
  assert.equal(create(ctx, { purpose: '\u{1F600}'.repeat(80) }).created, true, '80 characters of 4 bytes');
  assert.equal(create(ctx, { purpose: '<b>Example</b> & "quotes"' }).expense.purpose, '<b>Example</b> & "quotes"', 'markup is kept; it is escaped where shown');
  const bad = ['', '   ', 'x'.repeat(81), '\u{1F600}'.repeat(81), 'a\tb', 'a\nb', 'a\u0000b', 'a‮b', 'a⁦b', 'a⁩b', '\u200b', ' \u200b\u200d ', '\u0301', undefined, null, 5, ['x']];
  for (const purpose of bad) refusal(() => create(ctx, { purpose }), ValidationError, 'error.expense.purpose', 'purpose');
}));

test('category must be one of the list', () => withLedger(ctx => {
  for (const category of CATEGORIES) assert.equal(create(ctx, { category }).expense.category, category);
  for (const category of ['', 'Groceries', 'holiday', undefined, null, 1, '__proto__', 'constructor']) refusal(() => create(ctx, { category }), ValidationError, 'error.expense.category', 'category');
}));

test('paid_by must be an active member', () => withLedger(ctx => {
  ctx.db.run('UPDATE member SET active = 0 WHERE id = 2');
  for (const paid_by of [99, 0, -1, 1.5, '1', null, undefined, 2]) refusal(() => create(ctx, { paid_by, split: { mode: 'equal', members: [1] } }), ValidationError, 'error.expense.paid_by', 'paid_by');
  assert.equal(create(ctx, { paid_by: 1, split: { mode: 'equal', members: [1] } }).created, true);
}));

test('the split must pass the split rules, and every participant must be an active member', () => withLedger(ctx => {
  const bad = [
    [undefined, 'error.split.mode'], [{ mode: 'x', members: [1] }, 'error.split.mode'], [{ mode: 'equal', members: [] }, 'error.split.members'],
    [{ mode: 'equal', members: [2, 2] }, 'error.split.members'], [{ mode: 'percent', members: [1, 2], percent: { 1: 50, 2: 49 } }, 'error.split.percent_sum'],
    [{ mode: 'fixed', members: [1, 2], fixed: { 1: 5000 }, rest: 2 }, 'error.split.fixed_over'],
    [{ mode: 'fixed', members: [1, 2], fixed: {}, rest: 2 }, 'error.split.fixed'],
    [{ mode: 'fixed', members: [1, 2], fixed: { 1: 1 } }, 'error.split.rest'],
  ];
  for (const [split, key] of bad) refusal(() => create(ctx, { split }), ValidationError, key, 'split');
  // A person who does not exist, and one who left.
  refusal(() => create(ctx, { split: { mode: 'equal', members: [1, 9] } }), ValidationError, 'error.split.member', 'split');
  ctx.db.run('UPDATE member SET active = 0 WHERE id = 2');
  refusal(() => create(ctx, { split: { mode: 'equal', members: [1, 2] } }), ValidationError, 'error.split.member', 'split');
  assert.deepEqual(counts(ctx.db).expense, 0, 'no refusal left a row');
}));

test('a refused write is all or nothing: a failing history row takes the expense and its shares with it', () => withLedger(ctx => {
  const { stores, db } = ctx;
  const created = create(ctx, {}).expense;
  db.exec("CREATE TRIGGER no_expense_history BEFORE INSERT ON op WHEN NEW.entity = 'expense' BEGIN SELECT RAISE(ABORT, 'boom'); END");
  const before = counts(db);
  assert.throws(() => create(ctx, { amount: 100 }), /boom/);
  assert.throws(() => stores.expenses.update(1, input({ amount: 100, version: 1 }), ctx.ctx()), /boom/);
  assert.throws(() => stores.expenses.remove(1, { version: 1 }, ctx.ctx()), /boom/);
  assert.deepEqual(counts(db), before);
  assert.deepEqual(stores.expenses.get(1), created, 'neither the row, nor its shares, nor its version moved');
}));

test('a write needs a context: the actor and the time', () => withLedger(ctx => {
  const { stores } = ctx;
  for (const bad of [undefined, null, {}, { by: 1 }, { by: 1, now: 'now' }, { by: 1, now: new Date('nope') }, { by: 'x', now: NOW }, { by: 0, now: NOW }, { by: 1.5, now: NOW }, { by: undefined, now: NOW }]) {
    assert.throws(() => stores.expenses.create(input(), bad), TypeError);
    assert.throws(() => stores.expenses.update(1, input({ version: 1 }), bad), TypeError);
    assert.throws(() => stores.expenses.remove(1, { version: 1 }, bad), TypeError);
    assert.throws(() => stores.expenses.restore(1, { version: 1 }, bad), TypeError);
  }
  assert.equal(stores.expenses.create(input(), { by: null, now: NOW }).expense.created_by, null, 'null is the system');
}));

// The day rules. The household is set up at `now` unless a test says otherwise.

test('day: a real calendar day, not before the open month, not after tomorrow', () => withLedger(ctx => {
  // 5 December 2026 in Zurich. The open month is December.
  const ok = ['2026-12-01', '2026-12-04', '2026-12-05', '2026-12-06'];
  for (const day of ok) assert.equal(create(ctx, { day }).expense.day, day, day);
  refusal(() => create(ctx, { day: '2026-11-30' }), ValidationError, 'error.day.closed', 'day');
  refusal(() => create(ctx, { day: '2026-12-07' }), ValidationError, 'error.day.future', 'day');
  refusal(() => create(ctx, { day: '2027-01-01' }), ValidationError, 'error.day.future');
  refusal(() => create(ctx, { day: '2026-01-01' }), ValidationError, 'error.day.closed');
}));

test('day: what is no calendar day is refused as such', () => withLedger(ctx => {
  const bad = ['2026-02-30', '2026-04-31', '2026-13-01', '2026-00-10', '2026-12-00', '2026-12-5', '26-12-05', '2026-12-05T10:00', ' 2026-12-05', '2026-12-05 ', '2026/12/05', '05.12.2026', 'today', '', 20261205, null, undefined, '2026-1-05', '+2026-12-05', '2026-12-050'];
  for (const day of bad) refusal(() => create(ctx, { day }), ValidationError, 'error.day.invalid', 'day');
}));

test('day: 29 February is a day in a leap year and no day in another year', () => {
  const leap = new Date('2028-02-28T10:00:00Z');
  return withLedger(async ctx => {
    assert.equal(create(ctx, { day: '2028-02-29' }).expense.day, '2028-02-29', 'tomorrow, in a leap year');
    refusal(() => create(ctx, { day: '2028-03-01' }), ValidationError, 'error.day.future');
  }, { now: leap }).then(() => withLedger(ctx => {
    refusal(() => create(ctx, { day: '2027-02-29' }), ValidationError, 'error.day.invalid');
    assert.equal(create(ctx, { day: '2027-02-28' }).expense.day, '2027-02-28', 'tomorrow');
    refusal(() => create(ctx, { day: '2027-03-01' }), ValidationError, 'error.day.future');
  }, { now: new Date('2027-02-27T10:00:00Z') }));
});

test('day: the century rule for 29 February: 2000 and 2400 are leap years, 2100 and 2200 are not', async () => {
  // The day must lie in the open month, so the household is moved to the month in question by SQL.
  for (const [year, expected] of [[2000, 'booked'], [2100, 'error.day.invalid'], [2200, 'error.day.invalid'], [2400, 'error.day.future']]) {
    await withLedger(ctx => {
      ctx.db.run('UPDATE household SET start_month = ?, open_month = ?', `${year}-02`, `${year}-02`);
      const err = thrown(() => ctx.stores.expenses.create(input({ day: `${year}-02-29` }), ctx.ctx()));
      assert.equal(err?.key ?? 'booked', expected, String(year));
    });
  }
});

test('day: tomorrow is tomorrow in the household zone, not in UTC, where UTC is already the next day', () =>
  // 02:00 UTC on 6 December is 21:00 on 5 December in New York. Tomorrow is the 6th. A server that
  // counted in UTC would call the 7th tomorrow.
  withLedger(ctx => {
    assert.equal(create(ctx, { day: '2026-12-05' }).created, true, 'today there');
    assert.equal(create(ctx, { day: '2026-12-06' }).created, true, 'tomorrow there, today in UTC');
    refusal(() => create(ctx, { day: '2026-12-07' }), ValidationError, 'error.day.future');
    // The same clock in Zurich is 03:00 on the 6th, where the 7th is tomorrow.
  }, { now: new Date('2026-12-06T02:00:00Z'), timeZone: 'America/New_York' }).then(() =>
    withLedger(ctx => {
      assert.equal(create(ctx, { day: '2026-12-07' }).created, true, 'tomorrow in Zurich');
      refusal(() => create(ctx, { day: '2026-12-08' }), ValidationError, 'error.day.future');
    }, { now: new Date('2026-12-06T02:00:00Z'), timeZone: 'Europe/Zurich' })));

test('day: a moment at which the zone is a day ahead of UTC reads the zone', () => withLedger(ctx => {
  // 23:30 UTC on 5 December is 00:30 on the 6th in Zurich. Tomorrow is the 7th.
  assert.equal(create(ctx, { day: '2026-12-07' }).created, true);
  refusal(() => create(ctx, { day: '2026-12-08' }), ValidationError, 'error.day.future');
}, { now: new Date('2026-12-05T23:30:00Z') }));

test('day: the lock follows the open month, whichever way it moves', () => withLedger(ctx => {
  ctx.stores.household.setStart({ start_month: '2026-10', balances: {} }, ctx.ctx());
  assert.equal(create(ctx, { day: '2026-10-01' }).created, true, 'the first day of the open month');
  refusal(() => create(ctx, { day: '2026-09-30' }), ValidationError, 'error.day.closed');
}));

test('update: needs the version, refuses a stale one, bumps it, rewrites the shares and keeps both rows in the history', () => withLedger(ctx => {
  const { stores, db } = ctx;
  const created = create(ctx, {}).expense;
  refusal(() => stores.expenses.update(1, input(), ctx.ctx()), ValidationError, 'error.version.missing', 'version');
  for (const version of [null, '1', 0, -1, 1.5]) refusal(() => stores.expenses.update(1, input({ version }), ctx.ctx()), ValidationError, 'error.version.missing');
  const next = stores.expenses.update(1, input({ amount: 1001, split: { mode: 'percent', members: [1, 2], percent: { 1: 70, 2: 30 } }, purpose: 'Example_Changed', category: 'other', version: 1 }), ctx.ctx(2));
  assert.equal(next.version, 2);
  assert.deepEqual(next.shares, [{ member: 1, amount: 701 }, { member: 2, amount: 300 }]);
  assert.deepEqual([next.amount, next.purpose, next.category, next.created_by, next.created_at], [1001, 'Example_Changed', 'other', 1, NOW.toISOString()]);
  const stale = refusal(() => stores.expenses.update(1, input({ version: 1 }), ctx.ctx()), StaleError, 'error.version.stale');
  assert.deepEqual([stale.current, stale.field], [2, 'version']);
  refusal(() => stores.expenses.update(1, input({ version: 3 }), ctx.ctx()), StaleError);
  assert.equal(stores.expenses.get(1).version, 2);
  const history = stores.expenses.history(1);
  assert.deepEqual(history.map(h => [h.action, h.by]), [['create', 1], ['update', 2]]);
  assert.deepEqual([history[1].before, history[1].after], [created, next]);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM share').n, 2, 'the old shares are gone, not added to');
  refusal(() => stores.expenses.update(99, input({ version: 1 }), ctx.ctx()), NotFoundError);
  refusal(() => stores.expenses.update('1', input({ version: 1 }), ctx.ctx()), NotFoundError);
  refusal(() => stores.expenses.update(1.5, input({ version: 1 }), ctx.ctx()), NotFoundError);
}));

test('update validates the fields like a create, and the client id is not one of them', () => withLedger(ctx => {
  const { stores } = ctx;
  create(ctx, {});
  const edit = over => stores.expenses.update(1, input({ version: 1, ...over }), ctx.ctx());
  refusal(() => edit({ amount: 0 }), ValidationError, 'error.expense.amount');
  refusal(() => edit({ purpose: '' }), ValidationError, 'error.expense.purpose');
  refusal(() => edit({ day: '2026-12-09' }), ValidationError, 'error.day.future');
  refusal(() => edit({ category: 'x' }), ValidationError, 'error.expense.category');
  refusal(() => edit({ paid_by: 9 }), ValidationError, 'error.expense.paid_by');
  refusal(() => edit({ split: { mode: 'equal', members: [] } }), ValidationError, 'error.split.members');
  assert.equal(edit({ client_id: 'garbage' }).version, 2, 'a client id on an update is ignored');
  assert.equal(stores.expenses.get(1).version, 2);
}));

test('an edit does not pull anybody in, and does not push anybody out: a member who left stays where the stored row had them', () => withLedger(ctx => {
  const { stores, db } = ctx;
  create(ctx, { paid_by: 2 });
  db.run('UPDATE member SET active = 0 WHERE id = 2');
  // Luca fixes the purpose. Mara paid and takes part, and has left: both are unchanged, so both pass.
  const fixed = stores.expenses.update(1, input({ paid_by: 2, purpose: 'Example_Fixed', version: 1 }), ctx.ctx());
  assert.deepEqual(fixed.shares, [{ member: 1, amount: 2290 }, { member: 2, amount: 2290 }]);
  // Changing the payer to somebody who left is not unchanged.
  stores.members.add({ name: 'Noah', short: 'NO', language: 'en' }, ctx.ctx());
  db.run('UPDATE member SET active = 0 WHERE id = 3');
  refusal(() => stores.expenses.update(1, input({ paid_by: 3, version: 2 }), ctx.ctx()), ValidationError, 'error.expense.paid_by');
  // Neither can somebody who left be added to the split.
  refusal(() => stores.expenses.update(1, input({ paid_by: 2, split: { mode: 'equal', members: [1, 2, 3] }, version: 2 }), ctx.ctx()), ValidationError, 'error.split.member');
  // Dropping the member who left is a choice the edit may make.
  assert.deepEqual(stores.expenses.update(1, input({ paid_by: 1, split: { mode: 'equal', members: [1] }, version: 2 }), ctx.ctx()).shares, [{ member: 1, amount: 4580 }]);
}));

test('a new person who joined later is not charged by an edit of an old expense', () => withLedger(ctx => {
  const { stores } = ctx;
  create(ctx, { day: '2026-12-01' });
  stores.members.add({ name: 'Noah', short: 'NO', language: 'en' }, ctx.ctx());
  // The form sends back the stored participants, not the active members.
  const edited = stores.expenses.update(1, input({ day: '2026-12-02', version: 1, split: stores.expenses.get(1).split }), ctx.ctx());
  assert.deepEqual(edited.shares.map(s => s.member), [1, 2]);
}));

test('delete is soft, and a deleted expense cannot be edited or deleted again', () => withLedger(ctx => {
  const { stores, db } = ctx;
  create(ctx, {});
  refusal(() => stores.expenses.remove(1, {}, ctx.ctx()), ValidationError, 'error.version.missing');
  refusal(() => stores.expenses.remove(1, undefined, ctx.ctx()), ValidationError, 'error.version.missing');
  refusal(() => stores.expenses.remove(1, { version: 5 }, ctx.ctx()), StaleError, 'error.version.stale');
  const later = ctxOf(2, new Date('2026-12-05T16:00:00Z'));
  const gone = stores.expenses.remove(1, { version: 1 }, later);
  assert.deepEqual([gone.deleted_at, gone.version], ['2026-12-05T16:00:00.000Z', 2]);
  assert.deepEqual(gone.shares.length, 2, 'the shares stay with the row');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM expense').n, 1, 'the row is still there');
  assert.deepEqual(stores.expenses.get(1), gone, 'get shows a deleted one, with deleted_at set');
  refusal(() => stores.expenses.update(1, input({ version: 2 }), ctx.ctx()), ConflictError, 'error.expense.deleted');
  refusal(() => stores.expenses.remove(1, { version: 2 }, ctx.ctx()), ConflictError, 'error.expense.deleted');
  refusal(() => stores.expenses.remove(99, { version: 1 }, ctx.ctx()), NotFoundError);
  assert.deepEqual(stores.expenses.history(1).map(h => [h.action, h.by]), [['create', 1], ['remove', 2]]);
  assert.equal(stores.expenses.history(1)[1].after.deleted_at, '2026-12-05T16:00:00.000Z');
}));

test('restore brings a deleted expense back with its shares, under the checks of a create', () => withLedger(ctx => {
  const { stores, db } = ctx;
  create(ctx, {});
  refusal(() => stores.expenses.restore(1, { version: 1 }, ctx.ctx()), ConflictError, 'error.expense.not_deleted');
  stores.expenses.remove(1, { version: 1 }, ctx.ctx());
  refusal(() => stores.expenses.restore(1, {}, ctx.ctx()), ValidationError, 'error.version.missing');
  refusal(() => stores.expenses.restore(1, { version: 1 }, ctx.ctx()), StaleError, 'error.version.stale');
  const back = stores.expenses.restore(1, { version: 2 }, ctx.ctx(2));
  assert.deepEqual([back.deleted_at, back.version, back.shares.length], [null, 3, 2]);
  assert.equal(stores.ledger.balances()[0].balance, 2290);
  assert.deepEqual(stores.expenses.history(1).map(h => h.action), ['create', 'remove', 'restore']);
  assert.equal(stores.expenses.update(1, input({ version: 3 }), ctx.ctx()).version, 4, 'editable again');
  // A person who left cannot be put back into the books by a restore.
  stores.expenses.remove(1, { version: 4 }, ctx.ctx());
  db.run('UPDATE member SET active = 0 WHERE id = 2');
  refusal(() => stores.expenses.restore(1, { version: 5 }, ctx.ctx()), ValidationError, 'error.split.member');
}));

test('restore refuses what a create would refuse', () => withLedger(ctx => {
  const { stores, db } = ctx;
  stores.members.add({ name: 'Noah', short: 'NO', language: 'en' }, ctx.ctx());
  create(ctx, { split: { mode: 'equal', members: [1, 3] } });
  stores.expenses.remove(1, { version: 1 }, ctx.ctx());
  db.run('UPDATE member SET active = 0 WHERE id = 3');
  refusal(() => stores.expenses.restore(1, { version: 2 }, ctx.ctx()), ValidationError, 'error.split.member', 'split');
  db.run('UPDATE member SET active = 1 WHERE id = 3');
  assert.equal(stores.expenses.restore(1, { version: 2 }, ctx.ctx()).deleted_at, null);
}));

test('a booking in a closed month cannot be edited, deleted or restored, and a new day cannot be put there', () => withLedger(ctx => {
  const { stores, db } = ctx;
  stores.household.setStart({ start_month: '2026-11', balances: {} }, ctx.ctx());
  const old = create(ctx, { day: '2026-11-20' }).expense;
  const young = create(ctx, { day: '2026-12-02' }).expense;
  const dead = create(ctx, { day: '2026-11-21' }).expense;
  stores.expenses.remove(dead.id, { version: 1 }, ctx.ctx());
  // November closes (0.5.0 will do this; here it is set by hand).
  db.run("UPDATE household SET open_month = '2026-12'");
  refusal(() => stores.expenses.update(old.id, input({ day: '2026-12-02', version: 1 }), ctx.ctx()), ConflictError, 'error.expense.locked', 'day');
  refusal(() => stores.expenses.remove(old.id, { version: 1 }, ctx.ctx()), ConflictError, 'error.expense.locked');
  refusal(() => stores.expenses.restore(dead.id, { version: 2 }, ctx.ctx()), ConflictError, 'error.expense.locked');
  // Moving a booking into the closed month is the other way to leave the books.
  refusal(() => stores.expenses.update(young.id, input({ day: '2026-11-30', version: 1 }), ctx.ctx()), ValidationError, 'error.day.closed');
  assert.equal(stores.expenses.update(young.id, input({ day: '2026-12-03', version: 1 }), ctx.ctx()).day, '2026-12-03');
  assert.equal(stores.expenses.get(old.id).version, 1, 'nothing moved');
}));

test('the triggers are a second line: a write the store would have refused is refused by SQL too', () => withLedger(ctx => {
  const { stores, db } = ctx;
  stores.household.setStart({ start_month: '2026-11', balances: {} }, ctx.ctx());
  const old = create(ctx, { day: '2026-11-20' }).expense;
  db.run("UPDATE household SET open_month = '2026-12'");
  const row = (day) => db.run("INSERT INTO expense (amount, purpose, day, category, paid_by, split, created_at) VALUES (5, 'x', ?, 'other', 1, '{}', 't')", day);
  assert.match(thrown(() => row('2026-11-30')).message, /before the open month/);
  assert.match(thrown(() => db.run("UPDATE expense SET deleted_at = 't' WHERE id = ?", old.id)).message, /before the open month/);
  assert.match(thrown(() => db.run("UPDATE expense SET amount = 6 WHERE id = ?", old.id)).message, /before the open month/);
  assert.match(thrown(() => db.run("UPDATE op SET action = 'x'")).message, /append-only/);
  assert.equal(stores.expenses.get(old.id).deleted_at, null);
  assert.equal(row('2026-12-01').changes, 1);
}));

test('list: the live expenses of a month, newest day first and then newest id, with shares', () => withLedger(ctx => {
  const { stores } = ctx;
  ctx.stores.household.setStart({ start_month: '2026-11', balances: {} }, ctx.ctx());
  const a = create(ctx, { day: '2026-11-03', amount: 100 }).expense;
  const b = create(ctx, { day: '2026-12-02', amount: 200, category: 'fixed' }).expense;
  const c = create(ctx, { day: '2026-12-04', amount: 300 }).expense;
  const d = create(ctx, { day: '2026-12-04', amount: 400, category: 'fixed' }).expense;
  const e = create(ctx, { day: '2026-12-01', amount: 500 }).expense;
  stores.expenses.remove(e.id, { version: 1 }, ctx.ctx());
  assert.deepEqual(stores.expenses.list({ month: '2026-12' }).map(x => x.id), [d.id, c.id, b.id]);
  assert.deepEqual(stores.expenses.list({ month: '2026-12' })[0], d);
  assert.deepEqual(stores.expenses.list({ month: '2026-12', category: 'fixed' }).map(x => x.id), [d.id, b.id]);
  assert.deepEqual(stores.expenses.list({ month: '2026-11' }).map(x => x.id), [a.id]);
  assert.deepEqual(stores.expenses.list({ month: '2026-10' }), []);
  assert.deepEqual(stores.expenses.list().map(x => x.id), [a.id], 'the default month is the open one, November');
  assert.deepEqual(stores.expenses.list({}).length, 1);
  // The open month, not the start month: 0.5.0 moves the one and not the other.
  ctx.db.run("UPDATE household SET open_month = '2026-12'");
  assert.deepEqual(stores.expenses.list().map(x => x.id), [d.id, c.id, b.id], 'the default month follows the open month');
  ctx.db.run("UPDATE household SET open_month = '2026-11'");
  for (const month of ['2026-13', '2026-1', 'x', 202612, '2026-12-01']) refusal(() => stores.expenses.list({ month }), ValidationError, 'error.ledger.month', 'month');
  refusal(() => stores.expenses.list({ month: '2026-12', category: 'nope' }), ValidationError, 'error.expense.category');
  assert.deepEqual(stores.expenses.list({ month: '2026-12' })[2].shares, b.shares);
}));

test('list: month edges, a 31-day month, December into January, and a month the household never had', () => withLedger(ctx => {
  const { stores } = ctx;
  stores.household.setStart({ start_month: '2026-11', balances: {} }, ctx.ctx());
  const first = create(ctx, { day: '2026-12-01' }).expense;
  const last = create(ctx, { day: '2026-11-30' }).expense;
  assert.deepEqual(stores.expenses.list({ month: '2026-12' }).map(x => x.id), [first.id]);
  assert.deepEqual(stores.expenses.list({ month: '2026-11' }).map(x => x.id), [last.id]);
}));

test('months: the months that have live expenses, newest first', () => withLedger(ctx => {
  const { stores } = ctx;
  stores.household.setStart({ start_month: '2026-09', balances: {} }, ctx.ctx());
  assert.deepEqual(stores.expenses.months(), []);
  create(ctx, { day: '2026-09-30' });
  create(ctx, { day: '2026-12-01' });
  create(ctx, { day: '2026-12-04' });
  const lone = create(ctx, { day: '2026-11-15' }).expense;
  assert.deepEqual(stores.expenses.months(), ['2026-12', '2026-11', '2026-09']);
  stores.expenses.remove(lone.id, { version: 1 }, ctx.ctx());
  assert.deepEqual(stores.expenses.months(), ['2026-12', '2026-09']);
}));

test('get and history: not found for no such expense, and the history is oldest first', () => withLedger(ctx => {
  const { stores } = ctx;
  for (const id of [1, 0, -1, 1.5, '1', null, undefined]) {
    refusal(() => stores.expenses.get(id), NotFoundError);
    refusal(() => stores.expenses.history(id), NotFoundError);
  }
  create(ctx, {});
  stores.expenses.update(1, input({ version: 1, amount: 9 }), ctx.ctx());
  stores.expenses.update(1, input({ version: 2, amount: 8 }), ctx.ctx());
  const history = stores.expenses.history(1);
  assert.deepEqual(history.map(h => h.action), ['create', 'update', 'update']);
  assert.ok(history[0].id < history[1].id && history[1].id < history[2].id);
  assert.deepEqual(history.map(h => h.entity_id), [1, 1, 1]);
  assert.equal(create(ctx, {}).expense.id, 2);
  assert.deepEqual(stores.expenses.history(2).map(h => h.action), ['create'], 'only its own rows');
}));
