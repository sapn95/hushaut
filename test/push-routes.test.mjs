// Web Push over HTTP: the page in each state, the API (the same write rules as
// every other write), what an inactive member or a stranger can do, and the
// whole way from a write to a request at a fake push service.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { decryptMessage, fromBase64Url, generateVapidKeys, importVapidKeys, toBase64Url } from '../src/push/crypto.mjs';
import { createNotifier } from '../src/push/notifier.mjs';
import { createSender } from '../src/push/sender.mjs';
import { LUCA, MARA, NORA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';

const json = res => JSON.parse(res.body);
const MARA_JWT = () => token({ email: MARA });
const NORA_JWT = () => token({ email: NORA });
const people = members => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
};

/** A browser of the tests: its keys, the body of the subscribe call and a way to read what it was sent. */
function browser(name) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/Example_${name}`,
    body: { endpoint: `https://fcm.googleapis.com/fcm/send/Example_${name}`, keys: { p256dh: toBase64Url(ecdh.getPublicKey()), auth: toBase64Url(auth) } },
    open: body => JSON.parse(decryptMessage({ body, uaPrivate: ecdh.getPrivateKey(), authSecret: auth }).toString('utf8')),
  };
}

/** The `push` option of `withHome`: the real notifier and sender over a fake `fetch` that records and answers `status`. */
function pushOption({ status = 201, hang = false } = {}) {
  const pair = generateVapidKeys();
  const requests = [];
  const made = { requests, pair };
  made.option = ({ stores, log }) => {
    const vapid = { ...importVapidKeys(pair.publicKey, pair.privateKey), subject: 'mailto:admin@example.com' };
    const fetchImpl = (url, init) => {
      requests.push({ url, init });
      return hang ? new Promise(() => {}) : Promise.resolve({ status, body: null });
    };
    const notifier = createNotifier({ stores, sender: createSender({ vapid, fetchImpl, log, timeoutMs: 5000 }), log });
    made.notifier = notifier;
    return { publicKey: pair.publicKey, notifier };
  };
  return made;
}

/** `withHome` with Web Push on, over a fake push service. The body also gets `made`: its requests, its key pair and its notifier. `settings` are for `pushOption`. */
function withPush(body, settings) {
  const made = pushOption(settings);
  return withHome(env => body({ ...env, made }), { push: made.option });
}

const subscribe = (call, browserBody, jwt) => call('/api/push/subscription', { method: 'POST', body: browserBody, ...(jwt ? { jwt } : {}) });

test('without keys on the server the page says so, and nothing else about push is offered', () => withHome(async ({ call, members }) => {
  people(members);
  const html = (await call('/more/notifications', { language: 'en' })).body;
  const en = (await call('/more/notifications', { jwt: MARA_JWT() })).body;
  assert.match(html, /<title>Mitteilungen · hushaut<\/title>/, 'Luca reads German');
  assert.match(en, /Notifications are not set up on this server/);
  assert.doesNotMatch(en, /id="push-device"|id="push-on"|data-key=/);
  assert.doesNotMatch(en, /id="push-kinds"|type="checkbox"/, 'nothing can arrive, so there is nothing to choose');
  assert.doesNotMatch(en, /What a notification shows/);
  const status = await call('/api/push');
  assert.deepEqual(json(status), { on: false, devices: 0, kinds: { expense: true, settlement: true, list: false, chore: true } });
  const refused = await subscribe(call, browser('x').body);
  assert.equal(refused.status, 409);
  assert.deepEqual([json(refused).field, json(refused).error], ['push', 'Mitteilungen sind auf diesem Server nicht eingerichtet.']);
  // Taking a browser away works with or without keys.
  assert.equal((await call('/api/push/subscription', { method: 'DELETE', body: { endpoint: browser('x').endpoint } })).status, 200);
}));

test('with keys the page carries the public key, every state as a hidden block, and the script', () => withPush(async ({ made, call, members }) => {
  people(members);
  const html = (await call('/more/notifications', { jwt: MARA_JWT() })).body;
  assert.match(html, new RegExp(`id="push-device" data-key="${made.pair.publicKey}" data-devices="0"`));
  for (const state of ['checking', 'no_service_worker', 'no_push', 'ios_install', 'denied', 'refused', 'elsewhere', 'off', 'on', 'failed']) assert.match(html, new RegExp(`<div data-state="${state}" hidden>`), state);
  assert.match(html, /<button class="btn btn-primary" type="button" id="push-on" hidden>Turn on for this device<\/button>/);
  assert.match(html, /<button class="btn btn-secondary" type="button" id="push-off" hidden>Turn off for this device<\/button>/);
  assert.match(html, /On an iPhone or iPad, notifications work only for the app on the home screen/);
  assert.match(html, /<script[^>]* src="[^"]*push\.js"/);
  assert.doesNotMatch(html, /\sonclick=|\sonsubmit=|\sstyle=|<script>/, 'the page allows no inline script or style');
  assert.doesNotMatch(html, /error\.|undefined|\{[a-z]+\}/);
  assert.match(html, /<input type="checkbox" id="push-kind-list" name="list" aria-describedby="push-kind-list-hint">/, 'the list is off by default');
  assert.match(html, /<input type="checkbox" id="push-kind-expense" name="expense" aria-describedby="push-kind-expense-hint" checked>/);
  for (const kind of ['expense', 'settlement', 'list', 'chore']) {
    assert.match(html, new RegExp(`<p class="hint" id="push-kind-${kind}-hint">`), `${kind}: the hint can be found by its switch`);
    assert.match(html, new RegExp(`for="push-kind-${kind}">[^<]*</label><span class="push-saved" role="status" aria-live="polite"></span>`), `${kind}: the answer sits in the row of its switch`);
  }
  assert.ok(html.indexOf('id="push-kinds"') < html.indexOf('What a notification shows') && html.indexOf('id="push-device"') < html.indexOf('id="push-kinds"'), 'device, then the switches, then what a notification shows');
  assert.match(html, /payment that concerns you/, 'the amount of a payment is said before it shows on a lock screen');
  assert.doesNotMatch(html, /service worker|Service Worker|push keys/i);
  // The private key is nowhere.
  assert.ok(!html.includes(made.pair.privateKey));
}));

test('the link on the More page is there, and nobody else\'s kinds are on the page', () => withPush(async ({ call, members }) => {
  people(members);
  assert.match((await call('/more')).body, /<a class="menu-row" href="\/h\/1\/more\/notifications"><span class="menu-label">Mitteilungen<\/span>/);
  await call('/api/push/kinds', { method: 'PUT', body: { kinds: { list: true } }, jwt: MARA_JWT() });
  assert.match((await call('/more/notifications')).body, /name="list" aria-describedby/, 'Luca still has the list off');
  assert.doesNotMatch((await call('/more/notifications')).body, /name="list" aria-describedby="push-kind-list-hint" checked/);
}));

test('subscribe, check, list the state, and take the browser away again', () => withPush(async ({ call, members, db }) => {
  people(members);
  const phone = browser('phone');
  const saved = await subscribe(call, phone.body);
  assert.equal(saved.status, 200);
  assert.equal(saved.headers['cache-control'], 'no-store');
  assert.deepEqual(json(saved), { devices: 1, took_over: false });
  assert.deepEqual(json(await call('/api/push/check', { method: 'POST', body: { endpoint: phone.endpoint } })), { subscribed: true, elsewhere: false });
  assert.deepEqual(json(await call('/api/push/check', { method: 'POST', body: { endpoint: phone.endpoint }, jwt: MARA_JWT() })), { subscribed: false, elsewhere: true }, 'a browser of somebody else is not Mara\'s, and she is told it is held elsewhere');
  assert.equal(json(await call('/api/push')).devices, 1);
  assert.match((await call('/more/notifications')).body, /data-devices="1"/);
  assert.deepEqual(json(await call('/api/push/subscription', { method: 'DELETE', body: { endpoint: phone.endpoint }, jwt: MARA_JWT() })), { removed: false, devices: 0 }, 'Mara cannot drop Luca\'s browser');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM push_subscription').n, 1);
  assert.deepEqual(json(await call('/api/push/subscription', { method: 'DELETE', body: { endpoint: phone.endpoint } })), { removed: true, devices: 0 });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM push_subscription').n, 0);
}));

test('a browser that Mara takes over is no longer Luca\'s', () => withPush(async ({ call, members, db }) => {
  people(members);
  const shared = browser('shared');
  await subscribe(call, shared.body);
  assert.deepEqual(json(await subscribe(call, shared.body, MARA_JWT())), { devices: 1, took_over: true });
  assert.deepEqual(db.all('SELECT member_id FROM push_subscription').map(r => r.member_id), [2]);
  assert.deepEqual(json(await call('/api/push/check', { method: 'POST', body: { endpoint: shared.endpoint } })), { subscribed: false, elsewhere: true });
}));

test('what is refused: a bad address, bad keys, bad kinds, and every write without the headers of this site', () => withPush(async ({ call, members, db }) => {
  people(members);
  const good = browser('good');
  const bad = await subscribe(call, { ...good.body, endpoint: 'https://evil.example.com/x' });
  assert.deepEqual([bad.status, json(bad).field], [400, 'endpoint']);
  const keys = await subscribe(call, { endpoint: good.endpoint, keys: { p256dh: 'x', auth: 'y' } });
  assert.deepEqual([keys.status, json(keys).field], [400, 'keys']);
  assert.equal((await call('/api/push/kinds', { method: 'PUT', body: { kinds: { nonsense: true } } })).status, 400);
  assert.equal((await call('/api/push/kinds', { method: 'PUT', body: {} })).status, 400);
  assert.equal((await call('/api/push/check', { method: 'POST', body: {} })).status, 400);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM push_subscription').n, 0);
  for (const [method, path, body] of [['POST', '/api/push/subscription', good.body], ['PUT', '/api/push/kinds', { kinds: { list: true } }], ['DELETE', '/api/push/subscription', { endpoint: good.endpoint }], ['POST', '/api/push/check', { endpoint: good.endpoint }]]) {
    assert.equal((await call(path, { method, body, xhr: false })).status, 403, `${method} ${path} without X-Requested-With`);
    assert.equal((await call(path, { method, body, site: 'cross-site' })).status, 403, `${method} ${path} from another site`);
  }
  assert.equal(db.get('SELECT COUNT(*) AS n FROM push_subscription').n, 0);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM push_kind').n, 0);
  assert.equal((await call('/api/push', { method: 'POST', body: {} })).status, 405);
}));

test('kinds are saved per member and come back on the page and in the API', () => withPush(async ({ call, members }) => {
  people(members);
  const saved = await call('/api/push/kinds', { method: 'PUT', body: { kinds: { list: true, expense: false } }, jwt: MARA_JWT() });
  assert.deepEqual(json(saved), { kinds: { expense: false, settlement: true, list: true, chore: true } });
  assert.deepEqual(json(await call('/api/push', { jwt: MARA_JWT() })).kinds, { expense: false, settlement: true, list: true, chore: true });
  assert.deepEqual(json(await call('/api/push')).kinds, { expense: true, settlement: true, list: false, chore: true });
  const page = (await call('/more/notifications', { jwt: MARA_JWT() })).body;
  assert.match(page, /name="list" aria-describedby="push-kind-list-hint" checked>/);
  assert.match(page, /name="expense" aria-describedby="push-kind-expense-hint">/);
}));

test('a stranger, a member who is switched off and another household get nothing and change nothing', () => withPush(async ({ call, bare, members, stores, db }) => {
  people(members);
  const phone = browser('phone');
  await subscribe(call, phone.body, MARA_JWT());
  // A stranger sees a household that does not exist.
  assert.equal((await call('/api/push', { jwt: NORA_JWT() })).status, 404);
  assert.equal((await subscribe(call, browser('nora').body, NORA_JWT())).status, 404);
  assert.equal((await bare('/h/2/api/push', { jwt: token() })).status, 404, 'no household 2');
  // Luca switches Mara off: her browser goes with it, and she can write nothing.
  stores.members.setActive(2, { active: false, version: stores.members.get(2).version }, { by: 1, now: new Date('2026-12-05T14:05:09Z') });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM push_subscription').n, 0, 'her browser went in the same step');
  assert.equal((await subscribe(call, browser('again').body, MARA_JWT())).status, 404);
  assert.equal((await call('/api/push/kinds', { method: 'PUT', body: { kinds: { list: true } }, jwt: MARA_JWT() })).status, 404);
  assert.equal((await call('/more/notifications', { jwt: MARA_JWT() })).status, 404);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM push_subscription').n, 0);
}));

test('from a write to the push service: Mara\'s browser is sent one request, Luca\'s is not, and nothing but the message is in it', () => withPush(async ({ made, call, members, lines }) => {
  people(members);
  const lucaPhone = browser('luca_phone');
  const maraPhone = browser('mara_phone');
  await subscribe(call, lucaPhone.body);
  await subscribe(call, maraPhone.body, MARA_JWT());
  const created = await call('/api/expenses', {
    method: 'POST',
    body: { client_id: 'Example_client_00000001', amount: 4580, purpose: 'Example_Shop', day: '2026-12-04', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] } },
  });
  assert.equal(created.status, 201);
  await made.notifier.idle();
  assert.equal(made.requests.length, 1, 'Luca made it, so only Mara is told');
  const [{ url, init }] = made.requests;
  assert.equal(url, maraPhone.endpoint);
  assert.deepEqual(maraPhone.open(init.body), { title: 'New expense', body: 'Luca: Example_Shop, your share CHF 22.90', path: `/h/1/expenses/${json(created).id}`, tag: `expense-${json(created).id}` });
  assert.match(init.headers.authorization, new RegExp(`^vapid t=.+, k=${made.pair.publicKey}$`));
  // A repeated request is no new expense.
  const again = await call('/api/expenses', {
    method: 'POST',
    body: { client_id: 'Example_client_00000001', amount: 4580, purpose: 'Example_Shop', day: '2026-12-04', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] } },
  });
  assert.equal(again.status, 200);
  await made.notifier.idle();
  assert.equal(made.requests.length, 1);
  // The log has no address, no key and no text of the message.
  for (const line of lines) for (const secret of [maraPhone.endpoint, 'Example_mara_phone', 'Example_Shop', 'fcm.googleapis.com', made.pair.publicKey]) assert.ok(!line.includes(secret), line);
}));

test('a push service that never answers does not slow or change the write that caused the message', () => withPush(async ({ made, call, members }) => {
  people(members);
  await subscribe(call, browser('mara').body, MARA_JWT());
  const started = Date.now();
  const created = await call('/api/expenses', {
    method: 'POST',
    body: { client_id: 'Example_client_00000002', amount: 1000, purpose: 'Example_Bread', day: '2026-12-04', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] } },
  });
  assert.equal(created.status, 201);
  assert.ok(Date.now() - started < 3000, 'the answer did not wait for the push service');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(made.requests.length, 1, 'the request was made, and is still waiting');
}, { hang: true }));

test('a 410 from the push service removes that browser and no other', () => withPush(async ({ made, call, members, db }) => {
  people(members);
  await subscribe(call, browser('mara').body, MARA_JWT());
  await subscribe(call, browser('luca').body);
  await call('/api/expenses', {
    method: 'POST',
    body: { client_id: 'Example_client_00000003', amount: 1000, purpose: 'Example_Bread', day: '2026-12-04', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] } },
  });
  await made.notifier.idle();
  assert.deepEqual(db.all('SELECT member_id FROM push_subscription').map(r => r.member_id), [1]);
}, { status: 410 }));

test('the JSON export holds the kinds of each member, and no address or key of a browser', () => withPush(async ({ call, members }) => {
  people(members);
  const phone = browser('export_phone');
  await subscribe(call, phone.body);
  await call('/api/push/kinds', { method: 'PUT', body: { kinds: { list: true } }, jwt: MARA_JWT() });
  const body = (await call('/export/hushaut.json')).body;
  const data = JSON.parse(body);
  assert.deepEqual(data.push_kinds.filter(r => r.kind === 'list'), [{ member: 1, kind: 'list', enabled: false }, { member: 2, kind: 'list', enabled: true }]);
  for (const secret of [phone.endpoint, 'Example_export_phone', phone.body.keys.p256dh, phone.body.keys.auth]) assert.ok(!body.includes(secret));
  assert.ok(!(await call('/export/expenses.csv')).body.includes('Example_export_phone'));
}));

test('the key the page hands the browser is the public one and decodes to a P-256 point', () => withPush(async ({ made, call, members }) => {
  people(members);
  const key = /data-key="([^"]+)"/.exec((await call('/more/notifications')).body)[1];
  assert.equal(fromBase64Url(key).length, 65);
  assert.equal(key, made.pair.publicKey);
}));
