// The settlement API and the three downloads, against a real server with
// Luca (member 1) and Mara (member 2) signed in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import de from '../src/i18n/de.mjs';
import en from '../src/i18n/en.mjs';
import { parseCsv } from '../src/export/csv.mjs';
import { withHome } from './fixtures/app.mjs';
import { LUCA, MARA, NOW, clientId, sampleLedger, settle, twoMembers } from './fixtures/money.mjs';

const body = (overrides = {}) => ({ client_id: clientId(), from_member: 2, to_member: 1, amount: 1000, day: '2026-12-05', way: 'twint', ...overrides });
const json = res => JSON.parse(res.body);
const post = (call, path, payload, options = {}) => call(path, { method: 'POST', body: payload, ...options });

test('a settlement is made with 201 and the row, a repeat of the client id answers 200 with the same row and books nothing twice', () =>
  withHome(async app => {
    const { asMara } = await twoMembers(app);
    const sent = body();
    const first = await post(asMara, '/api/settlements', sent);
    assert.equal(first.status, 201);
    assert.match(first.headers['content-type'], /^application\/json/);
    const row = json(first);
    assert.deepEqual(Object.keys(row), ['id', 'from_member', 'to_member', 'amount', 'day', 'way', 'repeating_id', 'due_day', 'version', 'created_by', 'created_at', 'deleted_at']);
    assert.deepEqual({ ...row, id: 0 }, { id: 0, from_member: 2, to_member: 1, amount: 1000, day: '2026-12-05', way: 'twint', repeating_id: null, due_day: null, version: 1, created_by: 2, created_at: NOW.toISOString(), deleted_at: null });
    const again = await post(asMara, '/api/settlements', sent);
    assert.equal(again.status, 200);
    assert.deepEqual(json(again), row);
    assert.equal(app.stores.settlements.list().length, 1);
    assert.equal(app.db.get('SELECT COUNT(*) AS n FROM op WHERE entity = ?', 'settlement').n, 1, 'one history row');
    assert.deepEqual(app.stores.ledger.check(), []);
  }));

test('the same client id from another member is another settlement', () =>
  withHome(async app => {
    const { asLuca, asMara } = await twoMembers(app);
    const sent = body();
    assert.equal((await post(asMara, '/api/settlements', sent)).status, 201);
    assert.equal((await post(asLuca, '/api/settlements', sent)).status, 201);
    assert.equal(app.stores.settlements.list().length, 2);
  }));

test('a settlement can go the other way round, and a repeated booking moves the balance by what was paid', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    sampleLedger(app.stores);
    assert.deepEqual(app.stores.ledger.balances(), [{ member: 1, balance: 8420 }, { member: 2, balance: -8420 }]);
    assert.equal((await post(asLuca, '/api/settlements', body({ from_member: 2, to_member: 1, amount: 5000 }))).status, 201);
    assert.deepEqual(app.stores.ledger.balances(), [{ member: 1, balance: 3420 }, { member: 2, balance: -3420 }]);
    assert.equal((await post(asLuca, '/api/settlements', body({ from_member: 1, to_member: 2, amount: 4000 }))).status, 201);
    assert.deepEqual(app.stores.ledger.balances(), [{ member: 1, balance: 7420 }, { member: 2, balance: -7420 }], 'the other direction moves it back up');
  }));

test('an update changes the row and its version, and the history keeps what it was', () =>
  withHome(async app => {
    const { asLuca, asMara } = await twoMembers(app);
    const made = json(await post(asMara, '/api/settlements', body()));
    const put = await asLuca(`/api/settlements/${made.id}`, { method: 'PUT', body: { from_member: 1, to_member: 2, amount: 2550, day: '2026-12-04', way: 'cash', version: made.version } });
    assert.equal(put.status, 200);
    assert.deepEqual(json(put), { ...made, from_member: 1, to_member: 2, amount: 2550, day: '2026-12-04', way: 'cash', version: 2 });
    const history = app.stores.settlements.history(made.id);
    assert.deepEqual(history.map(op => [op.action, op.by]), [['create', 2], ['update', 1]]);
    assert.equal(history[1].before.amount, 1000);
    assert.equal(history[1].after.amount, 2550);
  }));

test('a delete and a restore each answer the row with its new version, and the balance follows', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    sampleLedger(app.stores);
    const made = json(await post(asLuca, '/api/settlements', body({ amount: 8420 })));
    assert.deepEqual(app.stores.ledger.balances().map(b => b.balance), [0, 0]);
    const removed = await post(asLuca, `/api/settlements/${made.id}/remove`, { version: 1 });
    assert.equal(removed.status, 200);
    assert.equal(json(removed).version, 2);
    assert.notEqual(json(removed).deleted_at, null);
    assert.deepEqual(app.stores.ledger.balances().map(b => b.balance), [8420, -8420], 'a deleted settlement counts for nothing');
    const restored = await post(asLuca, `/api/settlements/${made.id}/restore`, { version: 2 });
    assert.equal(restored.status, 200);
    assert.deepEqual(json(restored), { ...made, version: 3 });
    assert.deepEqual(app.stores.ledger.balances().map(b => b.balance), [0, 0]);
    assert.deepEqual(app.stores.ledger.check(), []);
  }));

/** What a wrong field answers: the status, the field and the key of the text. */
const REFUSALS = [
  ['an amount of zero', { amount: 0 }, 'amount', 'error.settlement.amount'],
  ['a negative amount', { amount: -100 }, 'amount', 'error.settlement.amount'],
  ['an amount above the limit', { amount: 10_000_001 }, 'amount', 'error.settlement.amount'],
  ['an amount with a fraction', { amount: 10.5 }, 'amount', 'error.settlement.amount'],
  ['an amount as text', { amount: '10.00' }, 'amount', 'error.settlement.amount'],
  ['a missing amount', { amount: undefined }, 'amount', 'error.settlement.amount'],
  ['no payer', { from_member: null }, 'from_member', 'error.settlement.from_member'],
  ['a payer that does not exist', { from_member: 99 }, 'from_member', 'error.settlement.from_member'],
  ['a payer as text', { from_member: '2' }, 'from_member', 'error.settlement.from_member'],
  ['no receiver', { to_member: null }, 'to_member', 'error.settlement.to_member'],
  ['a receiver that does not exist', { to_member: 99 }, 'to_member', 'error.settlement.to_member'],
  ['the same person on both sides', { from_member: 1, to_member: 1 }, 'to_member', 'error.settlement.same_member'],
  ['an unknown way', { way: 'cheque' }, 'way', 'error.settlement.way'],
  ['no way', { way: undefined }, 'way', 'error.settlement.way'],
  ['a day that does not exist', { day: '2026-02-30' }, 'day', 'error.day.invalid'],
  ['a day as another format', { day: '5.12.2026' }, 'day', 'error.day.invalid'],
  ['a day before the open month', { day: '2026-11-30' }, 'day', 'error.day.closed'],
  ['a day far ahead', { day: '2026-12-20' }, 'day', 'error.day.future'],
  ['a client id that is too short', { client_id: 'short' }, 'client_id', 'error.booking.client_id'],
  ['no client id', { client_id: undefined }, 'client_id', 'error.booking.client_id'],
];

test('every wrong field is a 400 that names the field and says what to do, in the person\'s language', () =>
  withHome(async app => {
    const { asLuca, asMara } = await twoMembers(app, { luca: 'de', mara: 'en' });
    for (const [what, change, field, key] of REFUSALS) {
      const sent = { ...body(), ...change };
      const german = await post(asLuca, '/api/settlements', sent);
      assert.equal(german.status, 400, what);
      assert.deepEqual(json(german), { error: de[key], field }, what);
      const english = await post(asMara, '/api/settlements', sent);
      assert.equal(english.status, 400, what);
      assert.deepEqual(json(english), { error: en[key], field }, what);
    }
    assert.equal(app.stores.settlements.list().length, 0, 'nothing was booked');
  }));

test('an update is refused for a missing or a wrong version, a deleted row, a row in a closed month and an id that is not there', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    const made = json(await post(asLuca, '/api/settlements', body()));
    const put = (id, change) => asLuca(`/api/settlements/${id}`, { method: 'PUT', body: { from_member: 2, to_member: 1, amount: 1200, day: '2026-12-05', way: 'bank', version: 1, ...change } });

    const missing = await put(made.id, { version: undefined });
    assert.equal(missing.status, 400);
    assert.deepEqual(json(missing), { error: de['error.version.missing'], field: 'version' });
    assert.equal((await put(made.id, { version: 0 })).status, 400);
    assert.equal((await put(made.id, { version: '1' })).status, 400);

    assert.equal((await put(made.id, {})).status, 200);
    const stale = await put(made.id, { version: 1 });
    assert.equal(stale.status, 409);
    assert.deepEqual(json(stale), { error: de['error.stale'], field: 'version', current: 2 });
    assert.equal((await put(made.id, { version: 2, amount: 0 })).status, 400, 'a bad field is refused before any change');

    assert.equal((await post(asLuca, `/api/settlements/${made.id}/remove`, { version: 2 })).status, 200);
    const deleted = await put(made.id, { version: 3 });
    assert.equal(deleted.status, 409);
    assert.deepEqual(json(deleted), { error: de['error.settlement.deleted'], field: 'id' });

    assert.equal((await put(4711, {})).status, 404);
    assert.deepEqual(json(await put(4711, {})), { error: de['error.not_found'] });

    const second = json(await post(asLuca, '/api/settlements', body()));
    app.db.run('UPDATE household SET open_month = ?', '2027-01');
    const locked = await put(second.id, {});
    assert.equal(locked.status, 409);
    assert.deepEqual(json(locked), { error: de['error.settlement.locked'], field: 'day' });
    const late = await post(asLuca, '/api/settlements', body());
    assert.deepEqual(json(late), { error: de['error.day.closed'], field: 'day' });
  }));

test('a delete and a restore are refused for a missing or stale version, the wrong state, a closed month and an id that is not there', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    const made = json(await post(asLuca, '/api/settlements', body()));
    const remove = (id, payload) => post(asLuca, `/api/settlements/${id}/remove`, payload);
    const restore = (id, payload) => post(asLuca, `/api/settlements/${id}/restore`, payload);

    assert.equal((await remove(made.id, {})).status, 400);
    assert.deepEqual(json(await restore(made.id, {})), { error: de['error.version.missing'], field: 'version' });
    assert.deepEqual(json(await remove(made.id, { version: 7 })), { error: de['error.stale'], field: 'version', current: 1 });
    assert.deepEqual(json(await restore(made.id, { version: 1 })), { error: de['error.settlement.not_deleted'], field: 'id' });

    assert.equal((await remove(made.id, { version: 1 })).status, 200);
    assert.deepEqual(json(await remove(made.id, { version: 2 })), { error: de['error.settlement.deleted'], field: 'id' });
    assert.deepEqual(json(await restore(made.id, { version: 1 })), { error: de['error.stale'], field: 'version', current: 2 });
    assert.equal((await remove(4711, { version: 1 })).status, 404);
    assert.equal((await restore(4711, { version: 1 })).status, 404);

    app.db.run('UPDATE household SET open_month = ?', '2027-01');
    assert.deepEqual(json(await restore(made.id, { version: 2 })), { error: de['error.settlement.locked'], field: 'day' });
  }));

test('a restore meets the rules of a create: a person who is not a member any more cannot be a side of it', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    const third = app.stores.members.add({ name: 'Noah', short: 'no', language: 'de' }, { by: 1, now: NOW });
    const made = json(await post(asLuca, '/api/settlements', body({ from_member: third.id, to_member: 1 })));
    assert.equal((await post(asLuca, `/api/settlements/${made.id}/remove`, { version: 1 })).status, 200);
    app.db.run('UPDATE member SET active = 0 WHERE id = ?', third.id);
    const res = await post(asLuca, `/api/settlements/${made.id}/restore`, { version: 2 });
    assert.equal(res.status, 400);
    assert.deepEqual(json(res), { error: de['error.settlement.from_member'], field: 'from_member' });
  }));

test('an id that is not a plain number is no route, and a write needs a member', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    for (const path of ['/api/settlements/01', '/api/settlements/1e3', '/api/settlements/-1', '/api/settlements/%31/remove']) {
      const res = await asLuca(path, { method: 'PUT', body: {} });
      assert.equal(res.status, 404, path);
    }
    assert.equal((await asLuca('/api/settlements', { method: 'PUT', body: {} })).status, 405);
    assert.equal((await asLuca('/api/settlements/1', { method: 'GET' })).status, 405);
    assert.equal((await asLuca('/api/settlements/1/remove', { method: 'PUT', body: {} })).status, 405);
  }));

test('the three downloads: type, file name, no caching, and the same day in every name', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    sampleLedger(app.stores);
    settle(app.stores);
    const expenses = await asLuca('/export/expenses.csv');
    const settlements = await asLuca('/export/settlements.csv');
    const all = await asLuca('/export/hushaut.json');
    for (const [res, type, name] of [
      [expenses, 'text/csv; charset=utf-8', 'hushaut-expenses-2026-12-05.csv'],
      [settlements, 'text/csv; charset=utf-8', 'hushaut-settlements-2026-12-05.csv'],
      [all, 'application/json; charset=utf-8', 'hushaut-export-2026-12-05.json'],
    ]) {
      assert.equal(res.status, 200, name);
      assert.equal(res.headers['content-type'], type, name);
      assert.equal(res.headers['content-disposition'], `attachment; filename="${name}"`, name);
      assert.equal(res.headers['cache-control'], 'no-store', name);
      assert.equal(res.headers['x-content-type-options'], 'nosniff', name);
    }
    assert.deepEqual([...expenses.raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'a byte order mark');
    assert.ok(expenses.body.endsWith('\r\n'));
    const rows = parseCsv(expenses.body);
    assert.equal(rows.length, 5);
    assert.deepEqual(rows[0], ['Nr.', 'Datum', 'Zweck', 'Kategorie', 'Bezahlt von', 'Betrag CHF', 'Aufteilung', 'Anteil Luca CHF', 'Anteil Mara CHF', 'Zeitraum von', 'Zeitraum bis']);
    assert.deepEqual(rows.slice(1).map(r => r[2]), ['Example_Internet', 'Example_Strom', 'Example_Migros', 'Example_Coop']);
    assert.deepEqual(rows[4], ['4', '2026-12-04', 'Example_Coop', 'Lebensmittel', 'Luca', '45.80', 'Gleich', '22.90', '22.90', '', '']);
    assert.deepEqual(parseCsv(settlements.body), [['Nr.', 'Datum', 'Von', 'An', 'Betrag CHF', 'Weg'], ['1', '2026-12-05', 'Mara', 'Luca', '10.00', 'TWINT']]);
    assert.deepEqual(json(all), JSON.parse(JSON.stringify(app.stores.exporter.data())));
    assert.equal(json(all).expenses[0].amount, 5900, 'the JSON holds whole Rappen');
  }));

test('the export is English for a person who chose English, and a purpose with a semicolon, a quote and an equals sign comes back as written, guarded', () =>
  withHome(async app => {
    const { asMara } = await twoMembers(app, { luca: 'de', mara: 'en' });
    const purpose = '=Example;"q" end';
    app.stores.expenses.create({ client_id: clientId(), amount: 1000, purpose, day: '2026-12-04', category: 'other', paid_by: 1, split: { mode: 'equal', members: [1, 2] } }, { by: 1, now: NOW });
    const res = await asMara('/export/expenses.csv');
    const rows = parseCsv(res.body);
    assert.deepEqual(rows[0], ['No.', 'Date', 'Purpose', 'Category', 'Paid by', 'Amount CHF', 'Split', 'Share Luca CHF', 'Share Mara CHF', 'Period from', 'Period to']);
    assert.equal(rows[1][2], `'${purpose}`);
    assert.ok(res.body.includes(`"'=Example;""q"" end"`), 'quoted, doubled and guarded in the raw file');
  }));

test('CHF 1\'234.56 is written as 1234.56 in both files and parses back as a number, with the category, split and way in the words of the language', () =>
  withHome(async app => {
    const { asLuca, asMara } = await twoMembers(app, { luca: 'de', mara: 'en' });
    app.stores.expenses.create({ client_id: clientId(), amount: 123456, purpose: 'Example_Rent', day: '2026-12-04', category: 'going_out', paid_by: 1, split: { mode: 'percent', members: [1, 2], percent: { 1: 50, 2: 50 } } }, { by: 1, now: NOW });
    settle(app.stores, { amount: 123456, way: 'cash' });
    for (const [get, words, name] of [[asLuca, ['Ausgang', 'Prozent', 'Bar'], 'de'], [asMara, ['Going out', 'Percent', 'Cash'], 'en']]) {
      const expenses = await get('/export/expenses.csv');
      assert.ok(!expenses.body.includes("'"), `${name}: no thousands mark in the expenses`);
      const [row] = parseCsv(expenses.body).slice(1);
      assert.deepEqual([row[5], row[7], row[8]].map(Number), [1234.56, 617.28, 617.28], `${name}: amount and shares are numbers`);
      assert.deepEqual([row[3], row[6]], words.slice(0, 2), `${name}: category and split as the pages say them`);
      const paid = await get('/export/settlements.csv');
      assert.ok(!paid.body.includes("'"), `${name}: no thousands mark in the settlements`);
      const [line] = parseCsv(paid.body).slice(1);
      assert.equal(Number(line[4]), 1234.56, `${name}: the settlement amount is a number`);
      assert.equal(line[5], words[2], `${name}: the way as the pages say it`);
    }
  }));

test('a founder with no household gets no download and no API: the household is not there, 404 page and 404 JSON', () =>
  withHome(async ({ call }) => {
    for (const path of ['/settle', '/more/export', '/export/expenses.csv', '/export/settlements.csv', '/export/hushaut.json']) {
      assert.equal((await call(path)).status, 404, path);
    }
    assert.equal((await post(call, '/api/settlements', body())).status, 404);
  }));

test('no page, download or API answer holds an address, and no log line holds an address or what a person typed', () =>
  withHome(async app => {
    const { asLuca, asMara } = await twoMembers(app);
    const secret = 'Example_Secret_Purpose';
    app.stores.expenses.create({ client_id: clientId(), amount: 1000, purpose: secret, day: '2026-12-04', category: 'other', paid_by: 1, split: { mode: 'equal', members: [1, 2] } }, { by: 1, now: NOW });
    const made = json(await post(asMara, '/api/settlements', body()));
    const answers = [made, json(await post(asLuca, '/api/settlements', body({ amount: 0 })))];
    const texts = [];
    for (const path of ['/', '/settle', `/settle?undo=${made.id}`, '/more/export', '/export/expenses.csv', '/export/settlements.csv', '/export/hushaut.json']) {
      for (const who of [asLuca, asMara]) texts.push((await who(path)).body);
    }
    texts.push(...answers.map(a => JSON.stringify(a)));
    texts.push((await asLuca(`/api/settlements/${made.id}`, { method: 'PUT', body: { version: 'x' } })).body);
    for (const text of texts) {
      for (const fragment of [LUCA, MARA, 'example.com', '@']) assert.ok(!text.includes(fragment), `${fragment} in an answer`);
    }
    for (const line of app.lines) for (const fragment of [LUCA, MARA, secret, 'example.com']) assert.ok(!line.includes(fragment), `${fragment} in the log`);
  }));
