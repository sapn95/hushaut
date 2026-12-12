// The payee account of a member: who writes it, who may read it (and only through the bill rule), the versions, the history, the removal, and that it is in nothing else the store gives out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_AMOUNT } from '../public/lib/money.js';
import { openDatabase } from '../src/store/db.mjs';
import { MIGRATIONS } from '../src/store/migrations.mjs';
import { createStores } from '../src/store/index.mjs';
import { ForbiddenError, NotFoundError, StaleError, ValidationError } from '../src/store/errors.mjs';
import { NOW, ctxOf, thrown, withLedger } from './fixtures/ledger.mjs';
import { makeIban, makeQrIban } from './fixtures/iban.mjs';

const IBAN = makeIban('CH', '00762', '4711');
const input = (over = {}) => ({ version: 0, iban: IBAN, name: 'Luca Example', street: 'Example_Street', number: '1', postal_code: '3000', town: 'Example_Town', country: 'CH', ...over });
const refusedWith = (fn, Class, key) => {
  const err = thrown(fn);
  assert.ok(err instanceof Class, `${Class.name} expected, got ${err}`);
  if (key) assert.equal(err.key, key);
  return err;
};

test('a person sets their own account, reads it back, and the version counts the writes', () => withLedger(({ stores, ctx }) => {
  assert.deepEqual(stores.accounts.own(ctx(1)), { account: null, version: 0 });
  assert.deepEqual(stores.accounts.set(input(), ctx(1)), { version: 1, changed: true });
  assert.deepEqual(stores.accounts.own(ctx(1)), {
    account: { iban: IBAN, name: 'Luca Example', street: 'Example_Street', number: '1', postalCode: '3000', town: 'Example_Town', country: 'CH' },
    version: 1,
  });
  // Mara has none, and Luca's is not hers.
  assert.deepEqual(stores.accounts.own(ctx(2)), { account: null, version: 0 });
  assert.deepEqual(stores.accounts.set(input({ version: 1, town: 'Example_Other' }), ctx(1)), { version: 2, changed: true });
  assert.equal(stores.accounts.own(ctx(1)).account.town, 'Example_Other');
  // The same again writes nothing, and the version stays.
  assert.deepEqual(stores.accounts.set(input({ version: 2, town: 'Example_Other' }), ctx(1)), { version: 2, changed: false });
  assert.equal(stores.accounts.own(ctx(1)).version, 2);
}));

test('the stored account is the cleaned one: the IBAN without spaces, and the version has to be the one that was read', () => withLedger(({ stores, db, ctx }) => {
  stores.accounts.set(input({ iban: IBAN.replace(/(.{4})/g, '$1 ').toLowerCase() }), ctx(1));
  assert.equal(db.get('SELECT iban FROM member_account WHERE member_id = 1').iban, IBAN);
  refusedWith(() => stores.accounts.set(input({ version: 0 }), ctx(1)), StaleError);
  refusedWith(() => stores.accounts.set(input({ version: 5 }), ctx(1)), StaleError);
  for (const version of [undefined, -1, 1.5, '1', null]) refusedWith(() => stores.accounts.set(input({ version }), ctx(1)), ValidationError, 'error.version.missing');
  refusedWith(() => stores.accounts.set(null, ctx(1)), ValidationError, 'error.version.missing');
}));

test('every fault of the account is a ValidationError on the field, with the key of its text, and nothing is stored', () => withLedger(({ stores, db, ctx }) => {
  for (const [over, field, key] of [
    [{ iban: 'nope' }, 'iban', 'error.account.iban'],
    [{ iban: 'DE89370400440532013000' }, 'iban', 'error.account.iban_country'],
    [{ iban: makeQrIban() }, 'iban', 'error.account.iban_qr'],
    [{ name: '' }, 'name', 'error.account.name'],
    [{ street: 'x'.repeat(71) }, 'street', 'error.account.street'],
    [{ number: 'x'.repeat(17) }, 'number', 'error.account.number'],
    [{ postal_code: '' }, 'postal_code', 'error.account.postal_code'],
    [{ town: 'Иван' }, 'town', 'error.account.town'],
    [{ country: 'FR' }, 'country', 'error.account.country'],
  ]) {
    const err = refusedWith(() => stores.accounts.set(input(over), ctx(1)), ValidationError, key);
    assert.equal(err.field, field);
  }
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_account').n, 0);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM op WHERE action LIKE 'account%'").n, 0);
}));

test('only the owner writes or removes: the system and a person of another household are refused, and no call names another member', () => withLedger(({ stores, db, ctx }) => {
  refusedWith(() => stores.accounts.set(input(), { by: null, now: NOW }), ForbiddenError);
  refusedWith(() => stores.accounts.remove({ version: 0 }, { by: null, now: NOW }), ForbiddenError);
  refusedWith(() => stores.accounts.own({ by: null, now: NOW }), ForbiddenError);
  assert.ok(thrown(() => stores.accounts.set(input(), ctx(99))) instanceof TypeError, 'somebody who is no member is a caller bug');
  assert.ok(thrown(() => stores.accounts.set(input(), { now: NOW })) instanceof TypeError);
  // An administrator is the person who writes, for themselves: Luca (the administrator) writes his own, and Mara's stays empty.
  stores.accounts.set(input(), ctx(1));
  assert.equal(stores.accounts.own(ctx(2)).account, null);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_account WHERE member_id = 2').n, 0);
  // The calls have the shapes `set(input, ctx)`, `remove(input, ctx)`, `own(ctx)`: there is no member id to pass.
  assert.equal(stores.accounts.set.length, 2);
  assert.equal(stores.accounts.remove.length, 2);
  assert.equal(stores.accounts.own.length, 1);
}));

test('removing an account takes it away for good, bumps the version, and stale or empty removals write nothing', () => withLedger(({ stores, db, ctx }) => {
  assert.deepEqual(stores.accounts.remove({ version: 0 }, ctx(1)), { removed: false, version: 0 });
  assert.equal(db.get("SELECT COUNT(*) AS n FROM op WHERE action = 'account_remove'").n, 0);
  stores.accounts.set(input(), ctx(1));
  refusedWith(() => stores.accounts.remove({ version: 0 }, ctx(1)), StaleError);
  refusedWith(() => stores.accounts.remove({}, ctx(1)), ValidationError, 'error.version.missing');
  assert.deepEqual(stores.accounts.remove({ version: 1 }, ctx(1)), { removed: true, version: 2 });
  assert.deepEqual(stores.accounts.own(ctx(1)), { account: null, version: 2 });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_account').n, 0, 'the row is deleted, not blanked');
  // A page opened before the removal (version 1) cannot put an account back over a newer state by accident.
  refusedWith(() => stores.accounts.set(input({ version: 1 }), ctx(1)), StaleError);
  assert.deepEqual(stores.accounts.set(input({ version: 2 }), ctx(1)), { version: 3, changed: true });
}));

test('the history says that an account was set, changed or removed and nothing else', () => withLedger(({ stores, db, ctx }) => {
  stores.accounts.set(input(), ctx(1));
  stores.accounts.set(input({ version: 1, name: 'Luca Changed' }), ctx(1));
  stores.accounts.remove({ version: 2 }, ctx(1));
  const rows = db.all("SELECT member_id, entity, entity_id, action, before, after FROM op WHERE action LIKE 'account%' ORDER BY id");
  assert.deepEqual(rows, [
    { member_id: 1, entity: 'member', entity_id: 1, action: 'account_set', before: null, after: null },
    { member_id: 1, entity: 'member', entity_id: 1, action: 'account_change', before: null, after: null },
    { member_id: 1, entity: 'member', entity_id: 1, action: 'account_remove', before: null, after: null },
  ]);
  const everything = JSON.stringify(db.all('SELECT * FROM op'));
  for (const secret of [IBAN, IBAN.slice(4), 'Example_Street', 'Luca Changed', '3000']) assert.ok(!everything.includes(secret), `the history has no ${secret}`);
  assert.equal(JSON.stringify(stores.ledger.recent(50)).includes(IBAN), false);
}));

/** Luca paid 45.80 for the two of them: Mara owes him 22.90. */
const owing = ({ stores, expense, ctx }) => {
  expense();
  stores.accounts.set(input(), ctx(1));
};

test('the access rule: a member who owes the owner money gets the account, with what is owed', () => withLedger(env => {
  const { stores } = env;
  owing(env);
  const bill = stores.accounts.open(1, 2);
  assert.equal(bill.owed, 2290);
  assert.equal(bill.account.iban, IBAN);
  assert.deepEqual(Object.keys(bill.account).sort(), ['country', 'iban', 'name', 'number', 'postalCode', 'street', 'town']);
  assert.deepEqual(stores.accounts.bill({ creditor: 1, debtor: 2 }), { owed: 2290, amount: 2290, account: bill.account });
  assert.deepEqual(stores.accounts.payableBy(2), [1]);
}));

test('the access rule: nobody else gets it, and every reason is the same NotFoundError', () => withLedger(env => {
  const { stores, ctx, settlement } = env;
  owing(env);
  // The creditor does not owe the debtor anything, so the other direction is closed.
  refusedWith(() => stores.accounts.open(2, 1), NotFoundError);
  stores.accounts.set(input({ iban: makeIban('CH', '00762', '99'), name: 'Mara Example' }), ctx(2));
  refusedWith(() => stores.accounts.open(2, 1), NotFoundError);
  // Nobody opens their own.
  refusedWith(() => stores.accounts.open(1, 1), NotFoundError);
  // Not a member, not an id, not a household member.
  for (const [creditor, debtor] of [[99, 2], [1, 99], [0, 2], [1, 0], [-1, 2], [1.5, 2], ['1', 2], [null, 2]]) assert.ok(thrown(() => stores.accounts.open(creditor, debtor)) instanceof NotFoundError, `${creditor}, ${debtor}`);
  // Paying it off closes the bill: a debtor who owes nothing gets none.
  settlement({ amount: 2290 });
  refusedWith(() => stores.accounts.open(1, 2), NotFoundError);
  assert.deepEqual(stores.accounts.payableBy(2), []);
}));

test('the access rule: a person without an account is not offered, and removing it takes the bill away at once', () => withLedger(env => {
  const { stores, ctx } = env;
  env.expense();
  refusedWith(() => stores.accounts.open(1, 2), NotFoundError);
  assert.deepEqual(stores.accounts.payableBy(2), []);
  stores.accounts.set(input(), ctx(1));
  assert.equal(stores.accounts.open(1, 2).owed, 2290);
  stores.accounts.remove({ version: 1 }, ctx(1));
  refusedWith(() => stores.accounts.open(1, 2), NotFoundError);
  assert.deepEqual(stores.accounts.payableBy(2), []);
}));

test('the access rule: an inactive debtor gets none, and a reactivated one is back', () => withLedger(env => {
  const { stores, ctx } = env;
  owing(env);
  const mara = stores.members.get(2);
  stores.members.setActive(2, { active: false, version: mara.version }, ctx(1));
  refusedWith(() => stores.accounts.open(1, 2), NotFoundError);
  stores.members.setActive(2, { active: true, version: stores.members.get(2).version }, ctx(1));
  assert.equal(stores.accounts.open(1, 2).owed, 2290);
}));

test('the access rule: an inactive creditor is not offered, though the debtor still owes them', () => withLedger(env => {
  const { stores, ctx } = env;
  env.expense({ paid_by: 2, amount: 6000 }, 2);
  stores.accounts.set(input({ iban: makeIban('CH', '00762', '77'), name: 'Mara Example' }), ctx(2));
  // Mara paid 60.00 for both: Luca owes her 30.00.
  assert.equal(stores.accounts.open(2, 1).owed, 3000);
  stores.members.setActive(2, { active: false, version: stores.members.get(2).version }, ctx(1));
  refusedWith(() => stores.accounts.open(2, 1), NotFoundError);
  assert.deepEqual(stores.accounts.payableBy(1), []);
  stores.members.setActive(2, { active: true, version: stores.members.get(2).version }, ctx(1));
  assert.deepEqual(stores.accounts.payableBy(1), [2]);
}));

test('a closed month does not matter: the balance is as of now, and the carry counts', () => withLedger(env => {
  const { stores, ctx } = env;
  owing(env);
  stores.close.close({ month: '2026-12' }, ctxOf(1, new Date('2027-01-02T10:00:00Z')));
  assert.equal(stores.household.get().open_month, '2027-01');
  assert.equal(stores.accounts.open(1, 2).owed, 2290, 'what was owed at the end of the month is owed now');
  stores.accounts.remove({ version: 1 }, ctx(1));
  refusedWith(() => stores.accounts.open(1, 2), NotFoundError);
}));

test('the amount of a bill is everything owed, or a part of it, and never more or less than one Rappen', () => withLedger(env => {
  const { stores, settlement } = env;
  owing(env);
  const pay = amount => stores.accounts.bill({ creditor: 1, debtor: 2, amount });
  assert.equal(pay(null).amount, 2290);
  assert.equal(stores.accounts.bill({ creditor: 1, debtor: 2 }).amount, 2290);
  assert.equal(pay(1).amount, 1);
  assert.equal(pay(2289).amount, 2289);
  assert.equal(pay(2290).amount, 2290);
  assert.equal(refusedWith(() => pay(2291), ValidationError, 'error.account.amount_over').field, 'amount');
  for (const amount of [0, -5, 1.5, '1000', NaN, Infinity]) refusedWith(() => pay(amount), ValidationError, 'error.account.amount');
  // After a part is paid, what is owed shrinks, and so does the most the bill may ask.
  settlement({ amount: 1000 });
  assert.equal(pay(null).amount, 1290);
  refusedWith(() => pay(1291), ValidationError, 'error.account.amount_over');
  // A person who owes nothing gets the same NotFoundError for any amount, and learns nothing about the amount rule.
  settlement({ amount: 1290 });
  refusedWith(() => pay(1), NotFoundError);
  refusedWith(() => pay(0), NotFoundError);
}));

test('one bill is never for more than one settlement holds: what is owed above CHF 100\'000 is asked in the next bill, and the default and the limit are the same sum', () => withLedger(env => {
  const { stores, ctx, expense } = env;
  // Luca pays 100'000 twice for Mara alone, so that she owes him 200'000.
  for (const id of ['Example_client_00000001', 'Example_client_00000002']) expense({ client_id: id, amount: MAX_AMOUNT, split: { mode: 'equal', members: [2] } });
  stores.accounts.set(input(), ctx(1));
  const pay = amount => stores.accounts.bill({ creditor: 1, debtor: 2, amount });
  assert.equal(pay(null).owed, 2 * MAX_AMOUNT);
  assert.equal(pay(null).amount, MAX_AMOUNT, 'the default is what one settlement can record');
  assert.equal(pay(MAX_AMOUNT).amount, MAX_AMOUNT);
  assert.equal(refusedWith(() => pay(MAX_AMOUNT + 1), ValidationError, 'error.account.amount_cap').field, 'amount');
  refusedWith(() => pay(2 * MAX_AMOUNT + 1), ValidationError, 'error.account.amount_over');
}));

test('in a household of three, each debtor can pay their own creditor and nobody else', () => withLedger(env => {
  const { stores, ctx } = env;
  env.expense({ amount: 9000, split: { mode: 'equal', members: [1, 2, 3] } });
  stores.accounts.set(input(), ctx(1));
  stores.accounts.set(input({ iban: makeIban('CH', '00762', '3') }), ctx(3));
  assert.deepEqual(stores.accounts.payableBy(2), [1]);
  assert.deepEqual(stores.accounts.payableBy(3), [1]);
  assert.deepEqual(stores.accounts.payableBy(1), []);
  assert.equal(stores.accounts.open(1, 3).owed, 3000);
  refusedWith(() => stores.accounts.open(3, 2), NotFoundError);
  refusedWith(() => stores.accounts.open(2, 3), NotFoundError);
}, { people: 3 }));

test('a household cannot read the account of another: ids of the other household are NotFoundError, and SQL refuses the row', () => withLedger(env => {
  const { root, db, ctx } = env;
  owing(env);
  db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (2, 'Other', '2026-12', '2026-12', 'now')");
  db.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (3, 2, 'Noah', 'NO', 'de', 'admin', 'now')");
  const other = root.forHousehold(2);
  refusedWith(() => other.accounts.open(1, 3), NotFoundError);
  refusedWith(() => other.accounts.open(3, 1), NotFoundError);
  assert.deepEqual(other.accounts.payableBy(3), []);
  assert.ok(thrown(() => other.accounts.own(ctx(1))) instanceof TypeError, 'Luca is no member of household 2');
  assert.ok(thrown(() => other.accounts.set(input(), ctx(1))) instanceof TypeError);
  const insert = (household, member) => () => db.run("INSERT INTO member_account (household_id, member_id, iban, name, street, house_number, postal_code, town, country, updated_at) VALUES (?, ?, ?, 'x', 'x', '', '1', 'x', 'CH', 'now')", household, member, IBAN);
  assert.match(thrown(insert(2, 1)).message, /another household/);
  assert.match(thrown(insert(1, 3)).message, /another household/);
  assert.match(thrown(() => db.run('UPDATE member_account SET household_id = 2 WHERE member_id = 1')).message, /another household/);
}));

test('the table keeps the limits of the payload and one account per member', () => withLedger(({ db }) => {
  const row = (over = {}) => ({ household_id: 1, member_id: 1, iban: IBAN, name: 'x', street: 'x', house_number: '', postal_code: '1', town: 'x', country: 'CH', updated_at: 'now', ...over });
  const put = r => () => db.run('INSERT INTO member_account (household_id, member_id, iban, name, street, house_number, postal_code, town, country, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', ...Object.values(r));
  for (const [over, why] of [[{ iban: IBAN.slice(1) }, 'a short IBAN'], [{ iban: `DE${IBAN.slice(2)}` }, 'another country'], [{ name: '' }, 'no name'], [{ name: 'x'.repeat(71) }, 'a long name'], [{ street: 'x'.repeat(71) }, 'a long street'],
    [{ house_number: 'x'.repeat(17) }, 'a long number'], [{ postal_code: '' }, 'no postal code'], [{ town: 'x'.repeat(36) }, 'a long town'], [{ country: 'DE' }, 'a country that is not accepted']]) {
    assert.match(thrown(put(row(over))).message, /CHECK/, why);
  }
  put(row())();
  assert.match(thrown(put(row())).message, /UNIQUE|PRIMARY/, 'one account per member');
}));

test('the account is in nothing the store lists or exports, not in a member, the household, the export or a log of changes', () => withLedger(env => {
  const { stores, db, ctx } = env;
  owing(env);
  env.settlement();
  stores.accounts.set(input({ version: 1, name: 'Luca Account Holder' }), ctx(1));
  const reads = JSON.stringify([
    stores.members.list(), stores.members.get(1), stores.members.get(2), stores.members.adminList(ctx(1)), stores.household.get(), stores.household.start(), stores.household.carry(),
    stores.exporter.data({ includeDeleted: true }), stores.ledger.recent(200), stores.ledger.balances(), stores.ledger.transfers(), stores.expenses.list({ month: '2026-12' }), stores.settlements.list(), stores.feeds, stores.pictures.source(1),
  ]);
  for (const secret of [IBAN, IBAN.slice(4), 'Example_Street', 'Luca Account Holder']) assert.ok(!reads.includes(secret), `no read holds ${secret}`);
  // It is stored as typed, so the dump (a copy of the database) holds it.
  assert.equal(db.get('SELECT iban, name FROM member_account WHERE member_id = 1').iban, IBAN);
}));

test('removing a member takes their account with them', () => withLedger(({ stores, db, ctx }) => {
  stores.accounts.set(input(), ctx(3));
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_account').n, 1);
  stores.members.remove(3, ctx(1));
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_account').n, 0);
}, { people: 3 }));

function withDir(body) {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-accounts-'));
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a 0.17.0 database (version 14) upgrades to the payee account: rows unchanged, nobody has one, the version starts at 0', () => withDir(dir => {
  const old = openDatabase(dir, MIGRATIONS.slice(0, 14));
  assert.equal(old.version(), 14);
  old.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (1, 'Example_Home', '2026-12', '2026-12', 'now')");
  old.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (1, 1, 'Luca', 'LU', 'de', 'admin', 'now'), (2, 1, 'Mara', 'MA', 'en', 'member', 'now')");
  const before = old.all('SELECT * FROM member ORDER BY id');
  old.close();
  const db = openDatabase(dir);
  try {
    assert.equal(db.version(), 15);
    assert.deepEqual(db.all('SELECT * FROM member ORDER BY id').map(({ account_version: v, ...rest }) => { assert.equal(v, 0); return rest; }), before);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM member_account').n, 0);
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
    const home = createStores(db, { timeZone: 'Europe/Zurich' }).forHousehold(1);
    assert.deepEqual(home.accounts.own(ctxOf(1)), { account: null, version: 0 });
    assert.deepEqual(home.accounts.set(input(), ctxOf(2)), { version: 1, changed: true });
    assert.equal(db.get('SELECT account_version AS v FROM member WHERE id = 2').v, 1);
    assert.match(thrown(() => db.run("UPDATE member SET account_version = -1 WHERE id = 1")).message, /CHECK/);
  } finally {
    db.close();
  }
}));
