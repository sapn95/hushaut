// The Web Push store: kinds, browsers, who a notification reaches, what a
// failed send does to a subscription, the claims on the chore notifications
// (around clock changes and week boundaries), and the walls between households.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { toBase64Url } from '../src/push/crypto.mjs';
import { ValidationError } from '../src/store/errors.mjs';
import { FAIL_DAYS, FAIL_LIMIT, KINDS, KIND_DEFAULTS, MAX_SUBSCRIPTIONS } from '../src/store/push.mjs';
import { NOW, ctxOf, thrown, withLedger } from './fixtures/ledger.mjs';

/** A subscription as `PushSubscription.toJSON()` gives it, for a browser made now. */
function sub(name = 'one', host = 'fcm.googleapis.com') {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { endpoint: `https://${host}/fcm/send/Example_${name}`, keys: { p256dh: toBase64Url(ecdh.getPublicKey()), auth: toBase64Url(randomBytes(16)) } };
}

const rowsOf = db => db.all('SELECT id, household_id, member_id, member_id AS member, endpoint, p256dh, auth, failures FROM push_subscription ORDER BY id');
const at = iso => new Date(iso);

test('the kinds start at their defaults, and the shopping list starts off', () => withLedger(({ stores }) => {
  assert.deepEqual([...KINDS], ['expense', 'settlement', 'list', 'chore']);
  assert.deepEqual(stores.push.kinds(1), { expense: true, settlement: true, list: false, chore: true });
  assert.deepEqual(stores.push.kinds(1), KIND_DEFAULTS);
}));

test('a member sets their kinds; the others of the member and every other member are untouched', () => withLedger(({ stores, db }) => {
  assert.deepEqual(stores.push.setKinds({ kinds: { list: true, expense: false } }, ctxOf(1)), { expense: false, settlement: true, list: true, chore: true });
  assert.deepEqual(stores.push.kinds(2), KIND_DEFAULTS, 'Mara has her own');
  assert.deepEqual(stores.push.setKinds({ kinds: { expense: true } }, ctxOf(1)), { expense: true, settlement: true, list: true, chore: true }, 'a kind that is set again is updated, not added');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM push_kind').n, 2);
  assert.equal(db.all('SELECT * FROM op').filter(row => row.entity === 'push').length, 0, 'device settings are no history of the household');
}));

test('kinds that are not an object of known kinds with true or false are refused, and nothing is written', () => withLedger(({ stores, db }) => {
  for (const kinds of [undefined, null, [], 'expense', {}, { unknown: true }, { expense: 1 }, { expense: 'yes' }, { expense: true, bogus: false }, { __proto__: null, toString: true }]) {
    const err = thrown(() => stores.push.setKinds({ kinds }, ctxOf(1)));
    assert.ok(err instanceof ValidationError, JSON.stringify(kinds));
    assert.equal(err.key, 'error.push.kinds');
  }
  assert.ok(thrown(() => stores.push.setKinds(undefined, ctxOf(1))) instanceof ValidationError);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM push_kind').n, 0);
  assert.throws(() => stores.push.setKinds({ kinds: { expense: true } }, ctxOf(null)), TypeError, 'the system has no kinds');
  assert.throws(() => stores.push.setKinds({ kinds: { expense: true } }, ctxOf(99)), TypeError, 'nor a person of another household');
}));

test('a browser is saved with its keys, and the same address again updates it instead of adding one', () => withLedger(({ stores, db }) => {
  const first = sub('one');
  assert.deepEqual(stores.push.subscribe(first, ctxOf(1)), { devices: 1, took_over: false });
  const again = { ...first, keys: sub('other').keys };
  assert.deepEqual(stores.push.subscribe(again, ctxOf(1, at('2026-12-06T09:00:00Z'))), { devices: 1, took_over: false });
  const [row, ...rest] = db.all('SELECT * FROM push_subscription');
  assert.equal(rest.length, 0);
  assert.equal(row.endpoint, first.endpoint);
  assert.equal(row.p256dh, again.keys.p256dh, 'the new keys');
  assert.equal(row.created_at, NOW.toISOString(), 'created when first seen');
  assert.equal(stores.push.count(1), 1);
  assert.equal(stores.push.count(2), 0);
}));

test('a subscription that is not usable is refused with the field that is wrong', () => withLedger(({ stores, db }) => {
  const good = sub('one');
  const refused = (input, field, key) => {
    const err = thrown(() => stores.push.subscribe(input, ctxOf(1)));
    assert.ok(err instanceof ValidationError, JSON.stringify(input));
    assert.deepEqual([err.field, err.key], [field, key]);
  };
  refused(undefined, 'endpoint', 'error.push.endpoint');
  refused({ ...good, endpoint: 'https://evil.example.com/x' }, 'endpoint', 'error.push.endpoint');
  refused({ ...good, endpoint: 'http://fcm.googleapis.com/x' }, 'endpoint', 'error.push.endpoint');
  refused({ endpoint: good.endpoint }, 'keys', 'error.push.keys');
  refused({ ...good, keys: { ...good.keys, auth: toBase64Url(randomBytes(15)) } }, 'keys', 'error.push.keys');
  refused({ ...good, keys: { ...good.keys, p256dh: toBase64Url(randomBytes(65)) } }, 'keys', 'error.push.keys');
  refused({ ...good, keys: { ...good.keys, p256dh: good.keys.p256dh.slice(1) } }, 'keys', 'error.push.keys');
  refused({ ...good, keys: { ...good.keys, p256dh: `${good.keys.p256dh}=` } }, 'keys', 'error.push.keys');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM push_subscription').n, 0);
}));

test('an address that moves to another member is taken over, never shared', () => withLedger(({ stores, db }) => {
  const shared = sub('shared');
  stores.push.subscribe(shared, ctxOf(1));
  assert.deepEqual(stores.push.subscribe(shared, ctxOf(2)), { devices: 1, took_over: true });
  assert.deepEqual(rowsOf(db).map(row => [row.member_id, row.endpoint]), [[2, shared.endpoint]], 'one row, Mara\'s');
  assert.equal(stores.push.count(1), 0);
  assert.deepEqual(stores.push.has(shared, ctxOf(1)), { subscribed: false, elsewhere: true }, 'Luca is told the address is held by somebody else');
  assert.deepEqual(stores.push.has(shared, ctxOf(2)), { subscribed: true, elsewhere: false });
  assert.deepEqual(stores.push.has(sub('unknown'), ctxOf(1)), { subscribed: false, elsewhere: false });
  assert.deepEqual(stores.push.recipients('expense').map(r => r.member), [2]);
}));

test('an address that moves to a member of another household leaves the first household at once', () => withLedger(({ stores, root, db }) => {
  db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (2, 'Example_Other', '2026-12', '2026-12', 'now')");
  db.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (10, 2, 'Noah', 'NO', 'en', 'admin', 'now')");
  const device = sub('phone');
  stores.push.subscribe(device, ctxOf(1));
  assert.deepEqual(stores.push.recipients('expense').map(r => r.member), [1]);
  // The one statement of a bound store that reaches into another household is the takeover: an address names one browser for the whole installation.
  assert.deepEqual(root.forHousehold(2).push.subscribe(device, ctxOf(10)), { devices: 1, took_over: true });
  assert.deepEqual(rowsOf(db).map(row => [row.household_id, row.member_id]), [[2, 10]]);
  assert.deepEqual(stores.push.recipients('expense'), [], 'household 1 no longer sends to it');
  assert.deepEqual(root.forHousehold(2).push.recipients('expense').map(r => [r.member, r.language]), [[10, 'en']]);
  // Nobody can hand a member of another household a browser: the household of a context is checked.
  assert.throws(() => root.forHousehold(2).push.subscribe(sub('phone_two'), ctxOf(1)), TypeError);
}));

test('a member keeps at most ten browsers: the eleventh pushes out the one that was heard from longest ago', () => withLedger(({ stores, db }) => {
  assert.equal(MAX_SUBSCRIPTIONS, 10);
  const made = Array.from({ length: 10 }, (_, i) => sub(`device_${i}`));
  made.forEach((item, i) => stores.push.subscribe(item, ctxOf(1, at(`2026-12-05T10:${String(i).padStart(2, '0')}:00Z`))));
  assert.equal(stores.push.count(1), 10);
  // The oldest has been heard from, the second oldest has not: the second goes.
  stores.push.record(rowsOf(db)[0], 'ok', at('2026-12-05T12:00:00Z'));
  const result = stores.push.subscribe(sub('eleventh'), ctxOf(1, at('2026-12-05T11:00:00Z')));
  assert.deepEqual(result, { devices: 10, took_over: false });
  const kept = rowsOf(db).map(row => row.endpoint);
  assert.ok(kept.includes(made[0].endpoint), 'the one with a good send stays');
  assert.ok(!kept.includes(made[1].endpoint), 'the one that never answered goes');
  assert.ok(kept.includes(sub('eleventh').endpoint));
  assert.equal(stores.push.count(2), 0, 'the limit is per member');
}));

test('unsubscribing removes the own browser only, and a browser of somebody else looks like none', () => withLedger(({ stores }) => {
  const mine = sub('mine');
  stores.push.subscribe(mine, ctxOf(1));
  assert.deepEqual(stores.push.unsubscribe(mine, ctxOf(2)), { removed: false, devices: 0 }, 'Mara cannot remove Luca\'s');
  assert.equal(stores.push.count(1), 1);
  assert.deepEqual(stores.push.unsubscribe(mine, ctxOf(1)), { removed: true, devices: 0 });
  assert.deepEqual(stores.push.unsubscribe(mine, ctxOf(1)), { removed: false, devices: 0 }, 'twice is harmless');
  assert.ok(thrown(() => stores.push.unsubscribe({ endpoint: 'https://evil.example.com/x' }, ctxOf(1))) instanceof ValidationError);
  assert.ok(thrown(() => stores.push.has({}, ctxOf(1))) instanceof ValidationError);
}));

test('who a notification reaches: active members with the kind on, with a browser, never the one who caused it', () => withLedger(({ stores, db }) => {
  stores.push.subscribe(sub('luca'), ctxOf(1));
  stores.push.subscribe(sub('mara'), ctxOf(2));
  stores.push.subscribe(sub('noah'), ctxOf(3));
  const members = kind => stores.push.recipients(kind).map(r => r.member);
  assert.deepEqual(members('expense'), [1, 2, 3]);
  assert.deepEqual(stores.push.recipients('expense', { exclude: 1 }).map(r => r.member), [2, 3], 'what a person does themselves does not notify them');
  assert.deepEqual(stores.push.recipients('expense', { only: [2] }).map(r => r.member), [2]);
  assert.deepEqual(members('list'), [], 'the list is off until somebody turns it on');
  stores.push.setKinds({ kinds: { list: true } }, ctxOf(3));
  assert.deepEqual(members('list'), [3]);
  stores.push.setKinds({ kinds: { expense: false } }, ctxOf(2));
  assert.deepEqual(members('expense'), [1, 3]);
  db.run('UPDATE member SET active = 0 WHERE id = 3');
  assert.deepEqual(members('expense'), [1], 'an inactive member gets nothing, even with a row left');
  const row = stores.push.recipients('expense')[0];
  assert.deepEqual(Object.keys(row), ['id', 'member', 'language', 'endpoint', 'p256dh', 'auth']);
  assert.equal(row.language, 'de');
  assert.throws(() => stores.push.recipients('bogus'), TypeError);
}, { people: 3 }));

test('a member who is set inactive loses their browsers in the same step, and keeps the kinds they chose', () => withLedger(({ stores, db }) => {
  stores.push.subscribe(sub('mara_phone'), ctxOf(2));
  stores.push.subscribe(sub('mara_laptop'), ctxOf(2));
  stores.push.subscribe(sub('luca_phone'), ctxOf(1));
  stores.push.setKinds({ kinds: { list: true } }, ctxOf(2));
  const version = stores.members.get(2).version;
  stores.members.setActive(2, { active: false, version }, ctxOf(1));
  assert.deepEqual(rowsOf(db).map(row => row.member_id), [1], 'only Luca\'s browser is left');
  assert.equal(stores.push.kinds(2).list, true);
  assert.deepEqual(stores.push.recipients('expense').map(r => r.member), [1]);
  // Setting her active again does not bring a browser back: she subscribes again.
  stores.members.setActive(2, { active: true, version: stores.members.get(2).version }, ctxOf(1));
  assert.equal(stores.push.count(2), 0);
}));

test('removing a member removes their browsers and kinds with them', () => withLedger(({ stores, db }) => {
  stores.members.add({ name: 'Lea', short: 'LE', language: 'en' }, ctxOf(1));
  const lea = db.get("SELECT id FROM member WHERE name = 'Lea'").id;
  stores.push.subscribe(sub('lea'), ctxOf(lea));
  stores.push.setKinds({ kinds: { list: true } }, ctxOf(lea));
  stores.members.remove(lea, ctxOf(1));
  assert.equal(db.get('SELECT COUNT(*) AS n FROM push_subscription').n, 0);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM push_kind').n, 0);
}));

test('a send that is good clears the failures; gone deletes the row; a failure counts', () => withLedger(({ stores, db }) => {
  stores.push.subscribe(sub('one'), ctxOf(1));
  stores.push.subscribe(sub('two'), ctxOf(1));
  const [one, two] = rowsOf(db);
  stores.push.record(one, 'failed', at('2026-12-05T10:00:00Z'));
  stores.push.record(one, 'failed', at('2026-12-05T11:00:00Z'));
  let row = db.get('SELECT failures, first_failure_at, last_ok_at FROM push_subscription WHERE id = ?', one.id);
  assert.deepEqual({ ...row }, { failures: 2, first_failure_at: '2026-12-05T10:00:00.000Z', last_ok_at: null }, 'the run began at the first failure');
  stores.push.record(one, 'ok', at('2026-12-05T12:00:00Z'));
  row = db.get('SELECT failures, first_failure_at, last_ok_at FROM push_subscription WHERE id = ?', one.id);
  assert.deepEqual({ ...row }, { failures: 0, first_failure_at: null, last_ok_at: '2026-12-05T12:00:00.000Z' });
  stores.push.record(two, 'gone', at('2026-12-05T12:00:00Z'));
  assert.deepEqual(rowsOf(db).map(r => r.id), [one.id]);
  stores.push.record({ ...one, id: 9999 }, 'gone', NOW);
  stores.push.record({ ...one, id: 9999 }, 'failed', NOW);
}));

test('a result belongs to the subscription it was sent to: a reused id or new keys under the same address is another one', () => withLedger(({ stores, db }) => {
  stores.push.subscribe(sub('old'), ctxOf(1));
  const [old] = rowsOf(db);
  // The row goes and a new browser gets the same id (SQLite reuses the highest one).
  db.run('DELETE FROM push_subscription WHERE id = ?', old.id);
  stores.push.subscribe(sub('new'), ctxOf(1));
  const [replaced] = rowsOf(db);
  assert.equal(replaced.id, old.id, 'the id was reused');
  stores.push.record(old, 'gone', NOW);
  stores.push.record(old, 'failed', NOW);
  assert.deepEqual(rowsOf(db).map(r => [r.id, r.failures]), [[old.id, 0]], 'the old result neither deleted nor counted against the new browser');
  // The same address registered again with other keys, while a send to the first keys waited.
  const again = { endpoint: replaced.endpoint, keys: sub('keys').keys };
  stores.push.subscribe(again, ctxOf(1));
  stores.push.record(replaced, 'gone', NOW);
  assert.equal(rowsOf(db).length, 1, 'the result of the old keys is dropped');
  stores.push.record(rowsOf(db)[0], 'gone', NOW);
  assert.equal(rowsOf(db).length, 0, 'the result for what is stored now still counts');
}));

test('current says whether a row seen earlier is still a valid recipient', () => withLedger(({ stores, db }) => {
  stores.push.subscribe(sub('mara'), ctxOf(2));
  const [row] = rowsOf(db);
  assert.equal(stores.push.current(row, 'expense').id, row.id);
  assert.equal(stores.push.current(row, 'list'), null, 'the list is off by default');
  stores.push.setKinds({ kinds: { expense: false } }, ctxOf(2));
  assert.equal(stores.push.current(row, 'expense'), null, 'switched off since');
  stores.push.setKinds({ kinds: { expense: true } }, ctxOf(2));
  stores.push.subscribe(sub('mara'), ctxOf(1));
  assert.equal(stores.push.current(row, 'expense'), null, 'taken over by Luca');
  assert.throws(() => stores.push.current(row, 'bogus'), TypeError);
  db.run('DELETE FROM push_subscription');
  assert.equal(stores.push.current(row, 'expense'), null, 'gone');
}));

test('only a long run of failures that reaches back days removes a browser: a burst does not, a slow trickle that is too short does not', () => withLedger(({ stores, db }) => {
  assert.equal(FAIL_LIMIT, 10);
  assert.equal(FAIL_DAYS, 3);
  stores.push.subscribe(sub('burst'), ctxOf(1));
  const [id] = rowsOf(db);
  // A push service that is down for an hour: many failures, no removal.
  for (let i = 0; i < 40; i += 1) stores.push.record(id, 'failed', at(`2026-12-05T10:${String(i).padStart(2, '0')}:00Z`));
  assert.equal(rowsOf(db).length, 1, '40 failures within an hour keep it');
  // The tenth failure on the day the run is three days old removes it; the ninth does not.
  stores.push.record(id, 'ok', at('2026-12-05T12:00:00Z'));
  for (let i = 0; i < 9; i += 1) stores.push.record(id, 'failed', at(`2026-12-0${6 + (i % 3)}T08:00:00Z`));
  assert.equal(rowsOf(db).length, 1, 'nine failures spread over days keep it');
  stores.push.record(id, 'failed', at('2026-12-09T08:00:00Z'));
  assert.equal(rowsOf(db).length, 0, 'ten failures, the first three days ago');
  // Ten failures that are only two days long are not enough.
  stores.push.subscribe(sub('short'), ctxOf(1));
  const next = rowsOf(db)[0];
  for (let i = 0; i < 12; i += 1) stores.push.record(next, 'failed', at(`2026-12-1${i % 3}T08:00:00Z`));
  assert.equal(rowsOf(db).length, 1);
}));

test('the database refuses a browser or a kind of a member of another household', () => withLedger(({ db }) => {
  db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (2, 'Example_Other', '2026-12', '2026-12', 'now')");
  const keys = sub('x').keys;
  const insert = (household, member) => db.run('INSERT INTO push_subscription (household_id, member_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)', household, member, `https://fcm.googleapis.com/x${household}${member}`, keys.p256dh, keys.auth, 'now');
  assert.throws(() => insert(2, 1), /crosses households/);
  assert.doesNotThrow(() => insert(1, 1));
  assert.throws(() => db.run('UPDATE push_subscription SET household_id = 2'), /crosses households/);
  assert.throws(() => db.run("INSERT INTO push_kind (household_id, member_id, kind, enabled) VALUES (2, 1, 'expense', 1)"), /crosses households/);
  db.run("INSERT INTO push_kind (household_id, member_id, kind, enabled) VALUES (1, 1, 'expense', 1)");
  assert.throws(() => db.run('UPDATE push_kind SET household_id = 2'), /crosses households/);
  db.run("INSERT INTO chore (id, household_id, name, start_week, created_at) VALUES (1, 1, 'Example_Dishes', '2026-11-30', 'now')");
  assert.throws(() => db.run("INSERT INTO push_due (household_id, chore_id, week, stage, sent_at) VALUES (2, 1, '2026-11-30', 'start', 'now')"), /crosses households/);
  assert.throws(() => db.run("INSERT INTO push_due (household_id, chore_id, week, stage, sent_at) VALUES (1, 1, '2026-12-01', 'start', 'now')"), /constraint/i, 'a week is a Monday');
  assert.throws(() => db.run("INSERT INTO push_due (household_id, chore_id, week, stage, sent_at) VALUES (1, 1, '2026-11-30', 'later', 'now')"), /constraint/i);
}));

// -- the clock: when a chore notification is due -----------------------------

/** A chore with Luca then Mara, starting in the week of `start` (a Monday), made on the Monday before it. */
function chore(stores, start, extra = {}) {
  const made = new Date(`${start}T10:00:00Z`);
  return stores.chores.create({ name: 'Example_Dishes', members: [1, 2], start_week: start, ...extra }, ctxOf(1, made));
}

const due = (stores, iso) => stores.push.dueChores(at(iso)).map(item => ({ week: item.week, stage: item.stage, member: item.member }));

test('Monday 08:00 in the household zone: nothing before, the start at that minute, and once only', () => withLedger(({ stores }) => {
  chore(stores, '2026-12-14');
  assert.deepEqual(due(stores, '2026-12-14T06:59:59Z'), [], 'Monday 07:59:59 in Zurich');
  assert.deepEqual(due(stores, '2026-12-14T07:00:00Z'), [{ week: '2026-12-14', stage: 'start', member: 1 }], 'Monday 08:00 in Zurich is 07:00 UTC in winter');
  assert.deepEqual(due(stores, '2026-12-14T07:00:00Z'), [], 'claimed');
  assert.deepEqual(due(stores, '2026-12-14T15:00:00Z'), [], 'later that day: nothing more');
}));

test('the Thursday 18:00 reminder comes once, for a chore that is still open, and not before', () => withLedger(({ stores }) => {
  const c = chore(stores, '2026-12-14');
  due(stores, '2026-12-14T07:00:00Z');
  assert.deepEqual(due(stores, '2026-12-17T16:59:59Z'), [], 'Thursday 17:59:59');
  assert.deepEqual(due(stores, '2026-12-17T17:00:00Z'), [{ week: '2026-12-14', stage: 'reminder', member: 1 }]);
  assert.deepEqual(due(stores, '2026-12-17T17:00:00Z'), []);
  assert.deepEqual(due(stores, '2026-12-19T12:00:00Z'), [], 'the weekend: nothing more this week');
  // The next Monday is the other person.
  assert.deepEqual(due(stores, '2026-12-21T07:00:00Z'), [{ week: '2026-12-21', stage: 'start', member: 2 }]);
  assert.equal(c.id, 1);
}));

test('a ticked, skipped or paused chore says nothing, and a hand-over moves the message to the one who has it now', () => withLedger(({ stores }) => {
  const done = chore(stores, '2026-12-14');
  const handed = chore(stores, '2026-12-14', { name: 'Example_Bins' });
  const skipped = chore(stores, '2026-12-14', { name: 'Example_Floor' });
  const paused = chore(stores, '2026-12-14', { name: 'Example_Windows' });
  const week = '2026-12-14';
  const wed = ctxOf(1, at('2026-12-16T10:00:00Z'));
  stores.chores.mark(done.id, { week, action: 'done', version: 0 }, wed);
  stores.chores.mark(handed.id, { week, action: 'handover', to: 2, version: 0 }, wed);
  stores.chores.mark(skipped.id, { week, action: 'skip', version: 0 }, wed);
  stores.chores.pause(paused.id, { version: 1 }, wed);
  assert.deepEqual(stores.push.dueChores(at('2026-12-17T17:00:00Z')).map(item => [item.name, item.stage, item.member]), [['Example_Bins', 'reminder', 2]]);
}));

test('a restart that comes after the reminder time sends the reminder only, and marks the start as passed', () => withLedger(({ stores, db }) => {
  chore(stores, '2026-12-14');
  assert.deepEqual(due(stores, '2026-12-18T09:00:00Z'), [{ week: '2026-12-14', stage: 'reminder', member: 1 }]);
  assert.deepEqual(db.all('SELECT stage FROM push_due ORDER BY stage').map(r => r.stage), ['reminder', 'start'], 'the start is marked, never sent late');
  assert.deepEqual(due(stores, '2026-12-18T10:00:00Z'), []);
}));

test('spring clock change: the Monday after 29 March 2026 is 08:00 summer time, 06:00 UTC', () => withLedger(({ stores }) => {
  chore(stores, '2026-03-23');
  // Sunday 29 March 2026, 02:00 becomes 03:00. The week of 23 March has ended on that Sunday evening.
  assert.deepEqual(due(stores, '2026-03-30T05:59:59Z'), [], 'before 08:00 summer time: the week is the new one, nothing yet');
  assert.deepEqual(due(stores, '2026-03-30T06:00:00Z'), [{ week: '2026-03-30', stage: 'start', member: 2 }]);
  // Thursday 2 April 18:00 summer time is 16:00 UTC (in winter it would be 17:00).
  assert.deepEqual(due(stores, '2026-04-02T15:59:59Z'), []);
  assert.deepEqual(due(stores, '2026-04-02T16:00:00Z'), [{ week: '2026-03-30', stage: 'reminder', member: 2 }]);
}));

test('autumn clock change: the Monday after 25 October 2026 is 08:00 winter time, 07:00 UTC', () => withLedger(({ stores }) => {
  chore(stores, '2026-10-19');
  assert.deepEqual(due(stores, '2026-10-26T06:59:59Z'), [], '07:59:59 winter time, which in summer time would already be 08:59');
  assert.deepEqual(due(stores, '2026-10-26T07:00:00Z'), [{ week: '2026-10-26', stage: 'start', member: 2 }]);
  assert.deepEqual(due(stores, '2026-10-29T16:59:59Z'), []);
  assert.deepEqual(due(stores, '2026-10-29T17:00:00Z'), [{ week: '2026-10-26', stage: 'reminder', member: 2 }]);
}));

test('week boundaries: Sunday evening belongs to the week that ends, midnight to the new one, in the household zone and not in UTC', () => withLedger(({ stores }) => {
  chore(stores, '2026-12-21');
  // Monday 28 December 00:30 in Zurich is still Sunday 27 December in UTC.
  assert.deepEqual(due(stores, '2026-12-27T23:30:00Z'), [], 'Monday 00:30 local: the new week, not yet 08:00');
  assert.deepEqual(due(stores, '2026-12-28T06:59:59Z'), []);
  assert.deepEqual(due(stores, '2026-12-28T07:00:00Z'), [{ week: '2026-12-28', stage: 'start', member: 2 }], '28 December is the 53rd ISO week of 2026');
  // Sunday 3 January 2027, 23:30 local, is the end of that week and not a new one.
  assert.deepEqual(due(stores, '2027-01-03T22:30:00Z'), [{ week: '2026-12-28', stage: 'reminder', member: 2 }]);
  assert.deepEqual(due(stores, '2027-01-03T22:59:59Z'), []);
  // The first Monday of 2027.
  assert.deepEqual(due(stores, '2027-01-04T07:00:00Z'), [{ week: '2027-01-04', stage: 'start', member: 1 }]);
}));

test('a chore that has not started, and a household with no chores, are quiet; claims older than eight weeks are cleaned up', () => withLedger(({ stores, db }) => {
  assert.deepEqual(due(stores, '2026-12-14T08:00:00Z'), []);
  chore(stores, '2027-01-04');
  assert.deepEqual(due(stores, '2026-12-14T08:00:00Z'), [], 'starts in January');
  chore(stores, '2026-12-14', { name: 'Example_Now' });
  due(stores, '2026-12-14T08:00:00Z');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM push_due').n, 1);
  due(stores, '2027-02-15T08:00:00Z');
  assert.deepEqual([...new Set(db.all('SELECT week FROM push_due ORDER BY week').map(r => r.week))], ['2027-02-15'], 'the claim of 14 December is gone, eight weeks on');
}));

test('the export of the kinds is one row per member and kind, the defaults where nothing was chosen, and holds no address and no key', () => withLedger(({ stores }) => {
  stores.push.subscribe(sub('secret'), ctxOf(1));
  stores.push.setKinds({ kinds: { list: true, chore: false } }, ctxOf(2));
  const rows = stores.push.exportKinds();
  assert.equal(rows.length, 8);
  assert.deepEqual(rows.filter(r => r.member === 2).map(r => [r.kind, r.enabled]), [['expense', true], ['settlement', true], ['list', true], ['chore', false]]);
  assert.ok(!JSON.stringify(stores.exporter.data()).includes('Example_secret'), 'no endpoint in the export');
  assert.deepEqual(stores.exporter.data().push_kinds, rows);
}));

test('detaching the last sign-in address of a member who stays removes their browsers, because nobody can switch them off any more', () => withLedger(({ stores, db }) => {
  const signIn = (member, email) => Number(db.run('INSERT INTO member_email (household_id, email, member_id) VALUES (1, ?, ?)', email, member).lastInsertRowid);
  signIn(1, 'luca@example.com');
  const first = signIn(2, 'mara@example.com');
  const second = signIn(2, 'mara.work@example.com');
  stores.push.subscribe(sub('mara_phone'), ctxOf(2));
  stores.push.subscribe(sub('luca_phone'), ctxOf(1));
  stores.members.detach(first, ctxOf(1));
  assert.equal(stores.push.count(2), 1, 'she can still sign in with the second address');
  stores.members.detach(second, ctxOf(1));
  assert.equal(stores.members.get(2).active, 1, 'she stays in the books');
  assert.equal(stores.push.count(2), 0);
  assert.deepEqual(stores.push.recipients('expense').map(r => r.member), [1]);
}));

test('a hand-over after the start was claimed gives the message to the new holder, once; the reminder goes to whoever has the chore then', () => withLedger(({ stores }) => {
  const c = chore(stores, '2026-12-14');
  assert.deepEqual(due(stores, '2026-12-14T07:00:00Z'), [{ week: '2026-12-14', stage: 'start', member: 1 }]);
  stores.chores.mark(c.id, { week: '2026-12-14', action: 'handover', to: 2, version: 0 }, ctxOf(1, at('2026-12-14T09:00:00Z')));
  assert.deepEqual(due(stores, '2026-12-14T10:00:00Z'), [{ week: '2026-12-14', stage: 'start', member: 2 }], 'Mara had no start message yet');
  assert.deepEqual(due(stores, '2026-12-14T11:00:00Z'), [], 'and gets it once');
  assert.deepEqual(due(stores, '2026-12-17T17:00:00Z'), [{ week: '2026-12-14', stage: 'reminder', member: 2 }]);
}));

test('a hand-over after the reminder was claimed sends the reminder to the new holder too', () => withLedger(({ stores }) => {
  const c = chore(stores, '2026-12-14');
  due(stores, '2026-12-14T07:00:00Z');
  assert.deepEqual(due(stores, '2026-12-17T17:00:00Z'), [{ week: '2026-12-14', stage: 'reminder', member: 1 }]);
  stores.chores.mark(c.id, { week: '2026-12-14', action: 'handover', to: 2, version: 0 }, ctxOf(1, at('2026-12-17T17:10:00Z')));
  assert.deepEqual(due(stores, '2026-12-17T18:00:00Z'), [{ week: '2026-12-14', stage: 'reminder', member: 2 }]);
  assert.deepEqual(due(stores, '2026-12-17T19:00:00Z'), []);
}));

test('a claim that could not be queued is given back, so the next tick sends it', () => withLedger(({ stores }) => {
  chore(stores, '2026-12-14');
  const [first] = stores.push.dueChores(at('2026-12-14T07:00:00Z'));
  assert.deepEqual(due(stores, '2026-12-14T07:05:00Z'), []);
  stores.push.release(first);
  assert.deepEqual(due(stores, '2026-12-14T07:10:00Z').map(i => i.stage), ['start']);
}));

test('a device that is on in another household is reported as elsewhere, never as on, and turning it on there is the takeover', () => withLedger(({ stores, root, db }) => {
  db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (2, 'Example_Other', '2026-12', '2026-12', 'now')");
  db.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (10, 2, 'Noah', 'NO', 'en', 'admin', 'now')");
  const device = sub('phone');
  stores.push.subscribe(device, ctxOf(1));
  const other = root.forHousehold(2).push;
  assert.deepEqual(other.has(device, ctxOf(10)), { subscribed: false, elsewhere: true });
  assert.deepEqual(stores.push.has(device, ctxOf(1)), { subscribed: true, elsewhere: false });
}));
