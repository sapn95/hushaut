// What a write or the clock turns into: who is told, what the message says,
// that the writer is not told, that the list is collapsed, and that none of it
// can delay, fail or fill up anything. The sender is a fake that records.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { toBase64Url } from '../src/push/crypto.mjs';
import { buildMessage } from '../src/push/messages.mjs';
import { createNotifier } from '../src/push/notifier.mjs';
import { triggerOf } from '../src/push/triggers.mjs';
import { NOW, ctxOf, withLedger } from './fixtures/ledger.mjs';

function sub(name) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { endpoint: `https://fcm.googleapis.com/fcm/send/Example_${name}`, keys: { p256dh: toBase64Url(ecdh.getPublicKey()), auth: toBase64Url(randomBytes(16)) } };
}

/** A sender that records what it was asked to send and answers `outcome` (a function of the subscription may too). */
function fakeSender(outcome = () => 'ok') {
  const sent = [];
  return {
    sent,
    send: async (subscription, message, options) => {
      sent.push({ endpoint: subscription.endpoint, message, options });
      const result = typeof outcome === 'function' ? outcome(subscription) : outcome;
      return { outcome: result, status: result === 'ok' ? 201 : result === 'gone' ? 410 : 503 };
    },
  };
}

/** What the dispatcher hands over after a write that was answered. */
const wrote = (stores, who, method, pattern, status, value) => ({
  method, pattern, answer: { kind: 'json', status, value }, member: { id: who, name: stores.members.get(who).name }, household: { id: 1 },
});

function setup(stores, { sender = fakeSender(), ...options } = {}) {
  const lines = [];
  let clock = NOW;
  const notifier = createNotifier({ stores: { householdIds: () => [1], forHousehold: () => stores }, sender, log: line => lines.push(line), now: () => clock, ...options });
  return { notifier, sender, lines, advance: ms => { clock = new Date(clock.getTime() + ms); }, setClock: date => { clock = date; } };
}

const expenseBy = (stores, who, overrides = {}) => stores.expenses.create({
  client_id: `Example_client_${Math.random().toString(16).slice(2, 10)}`, amount: 4580, purpose: 'Example_Shop', day: '2026-12-04', category: 'groceries', paid_by: who,
  split: { mode: 'equal', members: [1, 2] }, ...overrides,
}, ctxOf(who)).expense;

test('a new expense tells the others it concerns, in their language, with their own share only, and never the one who entered it', () => withLedger(async ({ stores }) => {
  for (const who of [1, 2, 3]) stores.push.subscribe(sub(`person_${who}`), ctxOf(who));
  stores.members.update(2, { name: 'Mara', short: 'MA', language: 'en', version: stores.members.get(2).version }, ctxOf(2));
  const { notifier, sender } = setup(stores);
  const expense = expenseBy(stores, 1);
  assert.equal(notifier.afterWrite(wrote(stores, 1, 'POST', '/api/expenses', 201, expense)), true);
  await notifier.idle();
  assert.equal(sender.sent.length, 1, 'Luca made it, Noah is not in it: only Mara hears');
  const [{ endpoint, message, options }] = sender.sent;
  assert.equal(endpoint, 'https://fcm.googleapis.com/fcm/send/Example_person_2');
  assert.deepEqual(message, { title: 'New expense', body: 'Luca: Example_Shop, your share CHF 22.90', path: `/h/1/expenses/${expense.id}`, tag: `expense-${expense.id}` });
  assert.deepEqual(options, { ttl: 86400, urgency: 'normal', topic: undefined });
}, { people: 3 }));

test('somebody who paid but has no share hears of it without an amount; somebody who is neither hears nothing', () => withLedger(async ({ stores }) => {
  for (const who of [1, 2, 3]) stores.push.subscribe(sub(`person_${who}`), ctxOf(who));
  const { notifier, sender } = setup(stores);
  // Noah paid for Luca and Mara, and Luca entered it.
  const expense = expenseBy(stores, 3, { paid_by: 3, split: { mode: 'equal', members: [1, 2] } });
  notifier.afterWrite(wrote(stores, 1, 'POST', '/api/expenses', 201, expense));
  await notifier.idle();
  const byEndpoint = Object.fromEntries(sender.sent.map(s => [s.endpoint.split('_').pop(), s.message.body]));
  assert.deepEqual(byEndpoint, { 2: 'Luca: Example_Shop, dein Anteil CHF 22.90', 3: 'Luca: Example_Shop' });
  // And a household where nobody else is concerned.
  sender.sent.length = 0;
  const alone = expenseBy(stores, 1, { split: { mode: 'equal', members: [1] } });
  notifier.afterWrite(wrote(stores, 1, 'POST', '/api/expenses', 201, alone));
  await notifier.idle();
  assert.deepEqual(sender.sent, []);
}, { people: 3 }));

test('a repeated request (200) and a failed write say nothing', () => withLedger(async ({ stores }) => {
  stores.push.subscribe(sub('mara'), ctxOf(2));
  const { notifier, sender } = setup(stores);
  const expense = expenseBy(stores, 1);
  assert.equal(notifier.afterWrite(wrote(stores, 1, 'POST', '/api/expenses', 200, expense)), false);
  assert.equal(notifier.afterWrite({ ...wrote(stores, 1, 'POST', '/api/expenses', 201, expense), answer: { kind: 'json', status: 409, value: {} } }), false);
  assert.equal(notifier.afterWrite({ ...wrote(stores, 1, 'POST', '/api/expenses', 201, expense), answer: { kind: 'page', status: 200, html: '' } }), false);
  assert.equal(notifier.afterWrite(wrote(stores, 1, 'PUT', '/api/expenses/:id', 200, expense)), false, 'a change is not a new expense');
  assert.equal(notifier.afterWrite(wrote(stores, 1, 'POST', '/api/budgets', 200, {})), false);
  await notifier.idle();
  assert.deepEqual(sender.sent, []);
}));

test('a payment tells the two people it is between, with the amount, and not a third member or the one who entered it', () => withLedger(async ({ stores, settlement }) => {
  for (const who of [1, 2, 3]) stores.push.subscribe(sub(`person_${who}`), ctxOf(who));
  const { notifier, sender } = setup(stores);
  // Noah enters that Mara paid Luca CHF 10.00.
  const paid = settlement({ from_member: 2, to_member: 1, amount: 1000 }, 3);
  notifier.afterWrite(wrote(stores, 3, 'POST', '/api/settlements', 201, paid));
  await notifier.idle();
  assert.deepEqual(sender.sent.map(s => s.endpoint.split('_').pop()).sort(), ['1', '2']);
  assert.deepEqual(sender.sent[0].message, { title: 'Ausgleich erfasst', body: 'Noah hat eine Zahlung von CHF 10.00 erfasst, die dich betrifft.', path: '/h/1/settle', tag: `settlement-${paid.id}` });
  // Mara enters her own payment: Luca hears, Mara does not.
  sender.sent.length = 0;
  const own = settlement({ amount: 250 }, 2);
  notifier.afterWrite(wrote(stores, 2, 'POST', '/api/settlements', 201, own));
  await notifier.idle();
  assert.deepEqual(sender.sent.map(s => s.endpoint.split('_').pop()), ['1']);
}, { people: 3 }));

test('the list: the first change is heard, the next ones within ten minutes are not, and one browser or three make no difference', () => withLedger(async ({ stores }) => {
  stores.push.setKinds({ kinds: { list: true } }, ctxOf(2));
  stores.push.subscribe(sub('mara_phone'), ctxOf(2));
  stores.push.subscribe(sub('mara_laptop'), ctxOf(2));
  stores.push.subscribe(sub('luca'), ctxOf(1));
  stores.push.setKinds({ kinds: { list: true } }, ctxOf(1));
  const { notifier, sender, advance } = setup(stores);
  const change = who => notifier.afterWrite(wrote(stores, who, 'POST', '/api/list', 201, { id: 1 }));
  change(1);
  await notifier.idle();
  assert.deepEqual(sender.sent.map(s => s.endpoint.split('_').slice(1).join('_')), ['mara_phone', 'mara_laptop'], 'both of Mara\'s browsers, not Luca, who changed it');
  assert.deepEqual(sender.sent[0].message, { title: 'Einkaufsliste', body: 'Luca hat die Liste geändert.', path: '/h/1/list', tag: 'list-1' });
  assert.deepEqual(sender.sent[0].options, { ttl: 3600, urgency: 'low', topic: 'list-1' });
  advance(9 * 60 * 1000 + 59_000);
  change(1);
  await notifier.idle();
  assert.equal(sender.sent.length, 2, 'nine minutes and fifty-nine seconds on: nothing');
  // Luca is a different member: Mara changing the list is heard by Luca at once.
  change(2);
  await notifier.idle();
  assert.deepEqual(sender.sent.slice(2).map(s => s.endpoint.split('_').pop()), ['luca']);
  advance(1000);
  change(1);
  await notifier.idle();
  assert.equal(sender.sent.length, 5, 'ten minutes after the first: Mara is told again, once per member');
  assert.equal(sender.sent.at(-1).message.tag, 'list-1', 'the same tag, so the new one replaces the old');
}));

test('every write to the shopping list counts as a change of it', () => withLedger(async ({ stores }) => {
  stores.push.setKinds({ kinds: { list: true } }, ctxOf(2));
  stores.push.subscribe(sub('mara'), ctxOf(2));
  const routes = [['POST', '/api/list'], ['POST', '/api/list/clear-done'], ['PUT', '/api/list/:id'], ['POST', '/api/list/:id/check'], ['POST', '/api/list/:id/uncheck'], ['POST', '/api/list/:id/remove'], ['POST', '/api/list/:id/restore']];
  for (const [method, pattern] of routes) {
    const { notifier, sender } = setup(stores);
    assert.equal(notifier.afterWrite(wrote(stores, 1, method, pattern, pattern.endsWith('list') ? 201 : 200, {})), true, `${method} ${pattern}`);
    await notifier.idle();
    assert.equal(sender.sent.length, 1, pattern);
  }
}));

test('an answer from the push service is recorded: gone removes the browser, a failure is counted, ok is noted', () => withLedger(async ({ stores, db }) => {
  stores.push.subscribe(sub('gone'), ctxOf(2));
  stores.push.subscribe(sub('slow'), ctxOf(2));
  stores.push.subscribe(sub('fine'), ctxOf(2));
  const sender = fakeSender(subscription => subscription.endpoint.endsWith('gone') ? 'gone' : subscription.endpoint.endsWith('slow') ? 'failed' : 'ok');
  const { notifier } = setup(stores, { sender });
  notifier.afterWrite(wrote(stores, 1, 'POST', '/api/expenses', 201, expenseBy(stores, 1)));
  await notifier.idle();
  const rows = db.all('SELECT endpoint, failures, last_ok_at FROM push_subscription ORDER BY id');
  assert.deepEqual(rows.map(r => [r.endpoint.split('_').pop(), r.failures, r.last_ok_at !== null]), [['slow', 1, false], ['fine', 0, true]]);
}));

/** A sender whose first send waits until `release()` and then answers `outcome`; the later ones answer at once. */
function pausedSender(outcome = 'ok') {
  const sent = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  return {
    sent,
    release: () => release(),
    send: async (subscription, message) => {
      sent.push({ endpoint: subscription.endpoint, message });
      if (sent.length === 1) await gate;
      return { outcome, status: outcome === 'ok' ? 201 : 410 };
    },
  };
}

test('a browser that another member takes over while an earlier send waits is skipped; without the takeover both of Mara\'s browsers hear', () => withLedger(async ({ stores }) => {
  for (const taken of [false, true]) {
    const db = stores;
    db.push.subscribe(sub(`phone_${taken}`), ctxOf(2));
    const laptop = sub(`laptop_${taken}`);
    db.push.subscribe(laptop, ctxOf(2));
    const sender = pausedSender();
    const { notifier } = setup(stores, { sender });
    notifier.afterWrite(wrote(stores, 1, 'POST', '/api/expenses', 201, expenseBy(stores, 1)));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(sender.sent.length, 1, 'the first send is waiting');
    if (taken) db.push.subscribe(laptop, ctxOf(3));
    sender.release();
    await notifier.idle();
    assert.deepEqual(sender.sent.map(s => s.endpoint.split('_')[1]), taken ? ['phone'] : ['phone', 'laptop'], taken ? 'Noah has the laptop now' : 'both of Mara\'s');
    stores.push.unsubscribe(laptop, ctxOf(taken ? 3 : 2));
    stores.push.unsubscribe({ endpoint: `https://fcm.googleapis.com/fcm/send/Example_phone_${taken}` }, ctxOf(2));
  }
}, { people: 3 }));

test('a member who is set inactive while an earlier send waits gets nothing, and the one who stays still does', () => withLedger(async ({ stores, db }) => {
  stores.push.subscribe(sub('mara'), ctxOf(2));
  stores.push.subscribe(sub('noah'), ctxOf(3));
  const sender = pausedSender();
  const { notifier } = setup(stores, { sender });
  const expense = expenseBy(stores, 1, { split: { mode: 'equal', members: [1, 2, 3] } });
  notifier.afterWrite(wrote(stores, 1, 'POST', '/api/expenses', 201, expense));
  await new Promise(resolve => setTimeout(resolve, 20));
  stores.members.setActive(3, { active: false, version: stores.members.get(3).version }, ctxOf(1));
  sender.release();
  await notifier.idle();
  assert.deepEqual(sender.sent.map(s => s.endpoint.split('_').pop()), ['mara']);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM push_subscription').n, 1);
}, { people: 3 }));

test('a kind switched off while an earlier send waits is respected', () => withLedger(async ({ stores }) => {
  stores.push.subscribe(sub('mara'), ctxOf(2));
  stores.push.subscribe(sub('noah'), ctxOf(3));
  const sender = pausedSender();
  const { notifier } = setup(stores, { sender });
  notifier.afterWrite(wrote(stores, 1, 'POST', '/api/expenses', 201, expenseBy(stores, 1, { split: { mode: 'equal', members: [1, 2, 3] } })));
  await new Promise(resolve => setTimeout(resolve, 20));
  stores.push.setKinds({ kinds: { expense: false } }, ctxOf(3));
  sender.release();
  await notifier.idle();
  assert.deepEqual(sender.sent.map(s => s.endpoint.split('_').pop()), ['mara']);
}, { people: 3 }));

test('a gone answer for a browser that was registered again with new keys while it waited does not delete the new one', () => withLedger(async ({ stores, db }) => {
  const first = sub('mara');
  stores.push.subscribe(first, ctxOf(2));
  const sender = pausedSender('gone');
  const { notifier } = setup(stores, { sender });
  notifier.afterWrite(wrote(stores, 1, 'POST', '/api/expenses', 201, expenseBy(stores, 1)));
  await new Promise(resolve => setTimeout(resolve, 20));
  stores.push.subscribe({ endpoint: first.endpoint, keys: sub('other').keys }, ctxOf(2));
  sender.release();
  await notifier.idle();
  assert.equal(db.get('SELECT COUNT(*) AS n FROM push_subscription').n, 1, 'the old keys were told gone, the new ones are not');
}, { people: 3 }));

test('sending never holds the write: afterWrite returns at once even when the push service never answers, and the answer does not change', () => withLedger(async ({ stores }) => {
  stores.push.subscribe(sub('mara'), ctxOf(2));
  let release;
  const stuck = new Promise(resolve => { release = resolve; });
  const sender = { send: () => stuck.then(() => ({ outcome: 'ok', status: 201 })) };
  const { notifier } = setup(stores, { sender });
  const started = Date.now();
  const queued = notifier.afterWrite(wrote(stores, 1, 'POST', '/api/expenses', 201, expenseBy(stores, 1)));
  assert.equal(queued, true);
  assert.ok(Date.now() - started < 50, 'it returned');
  let idle = false;
  notifier.idle().then(() => { idle = true; });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(idle, false, 'the send is still waiting, and nothing else is');
  release();
  await notifier.idle();
  assert.equal(idle, true);
}));

test('a job that throws is one lost notification, logged with a fixed label, and the next job still runs', () => withLedger(async ({ stores }) => {
  stores.push.subscribe(sub('mara'), ctxOf(2));
  let calls = 0;
  const sender = { send: async () => { calls += 1; if (calls === 1) throw new Error('boom Example_endpoint'); return { outcome: 'ok', status: 201 }; } };
  const { notifier, lines } = setup(stores, { sender });
  notifier.afterWrite(wrote(stores, 1, 'POST', '/api/expenses', 201, expenseBy(stores, 1)));
  notifier.afterWrite(wrote(stores, 1, 'POST', '/api/expenses', 201, expenseBy(stores, 1, { purpose: 'Example_Again' })));
  await notifier.idle();
  assert.equal(calls, 2);
  assert.deepEqual(lines, ['push: job failed']);
}));

test('the queue is bounded: past its limit a message is dropped, once in the log, and the ones queued still go', () => withLedger(async ({ stores }) => {
  stores.push.subscribe(sub('mara'), ctxOf(2));
  const { notifier, sender, lines } = setup(stores, { queueMax: 3 });
  const results = Array.from({ length: 6 }, () => notifier.afterWrite(wrote(stores, 1, 'POST', '/api/expenses', 201, expenseBy(stores, 1))));
  assert.deepEqual(results, [true, true, true, false, false, false]);
  assert.deepEqual(lines, ['push: queue full, messages dropped'], 'one line, not one per message');
  await notifier.idle();
  assert.equal(sender.sent.length, 3);
  // The queue is free again.
  assert.equal(notifier.afterWrite(wrote(stores, 1, 'POST', '/api/expenses', 201, expenseBy(stores, 1))), true);
  await notifier.idle();
  assert.equal(sender.sent.length, 4);
}));

test('a household that is gone, or a trigger that cannot be read, costs nothing and throws nothing', () => withLedger(async ({ stores }) => {
  const lines = [];
  const notifier = createNotifier({ stores: { householdIds: () => [1], forHousehold: () => { throw new Error('no household'); } }, sender: fakeSender(), log: line => lines.push(line) });
  assert.equal(notifier.afterWrite(wrote(stores, 1, 'POST', '/api/list', 201, {})), true);
  await notifier.idle();
  assert.deepEqual(lines, []);
  assert.equal(notifier.afterWrite(null), false, 'a malformed call');
  assert.deepEqual(lines, ['push: trigger failed']);
  assert.equal(notifier.tick(NOW), 0, 'the tick of a household that fails is skipped');
  assert.deepEqual(lines, ['push: trigger failed', 'push: tick failed for a household']);
}));

test('the clock: the holder hears of the chore on Monday, and the reminder on Thursday, once each, with the name of the chore', () => withLedger(async ({ stores }) => {
  stores.push.subscribe(sub('luca'), ctxOf(1));
  stores.push.subscribe(sub('mara'), ctxOf(2));
  stores.chores.create({ name: 'Example_Dishes', members: [1, 2], start_week: '2026-12-14' }, ctxOf(1, new Date('2026-12-14T10:00:00Z')));
  stores.push.setKinds({ kinds: { chore: false } }, ctxOf(2));
  const { notifier, sender } = setup(stores);
  assert.equal(notifier.tick(new Date('2026-12-14T06:59:00Z')), 0, 'before 08:00');
  assert.equal(notifier.tick(new Date('2026-12-14T07:00:00Z')), 1);
  await notifier.idle();
  assert.equal(notifier.tick(new Date('2026-12-14T08:00:00Z')), 0, 'not twice');
  assert.deepEqual(sender.sent.map(s => [s.endpoint.split('_').pop(), s.message.title, s.message.body]), [['luca', 'Aufgabe fällig', 'Example_Dishes ist diese Woche bei dir.']]);
  assert.equal(sender.sent[0].message.path, '/h/1/chores');
  assert.equal(notifier.tick(new Date('2026-12-17T17:00:00Z')), 1);
  await notifier.idle();
  assert.equal(sender.sent[1].message.body, 'Erinnerung: Example_Dishes ist noch offen.');
  // The next week is Mara's, and she has switched the kind off.
  assert.equal(notifier.tick(new Date('2026-12-21T07:00:00Z')), 1);
  await notifier.idle();
  assert.equal(sender.sent.length, 2, 'she hears nothing, and the claim is still made');
}));

test('the messages: cut to size with an ellipsis, in either language, and an unknown kind is a bug', () => {
  const spec = { kind: 'expense', household: 4, entity: 9, name: 'Luca', purpose: `Example_${'x'.repeat(100)}`, shares: new Map([[2, 5]]) };
  const message = buildMessage(spec, { member: 2, language: 'en' });
  assert.equal(message.body, `Luca: Example_${'x'.repeat(51)}\u2026, your share CHF 0.05`);
  assert.equal([...message.body.split(': ')[1].split(', your')[0]].length, 60);
  assert.equal(message.path, '/h/4/expenses/9');
  assert.equal(buildMessage({ ...spec, purpose: 'Example_Käse' }, { member: 3, language: 'de' }).body, 'Luca: Example_Käse');
  assert.throws(() => buildMessage({ kind: 'bogus' }, { member: 1, language: 'en' }), TypeError);
  // Whatever the household notes hold never gets near a message: no spec carries them.
  assert.ok(!JSON.stringify(buildMessage({ kind: 'list', household: 1, name: 'Luca' }, { member: 1, language: 'en' })).includes('wifi'));
});

test('triggerOf reads a write and says nothing for what is not one of the four', () => {
  const base = { member: { id: 1, name: 'Luca' }, household: { id: 7 } };
  const json = (status, value) => ({ kind: 'json', status, value });
  assert.equal(triggerOf({ ...base, method: 'GET', pattern: '/api/list', answer: json(200, {}) }), null);
  assert.equal(triggerOf({ ...base, method: 'POST', pattern: '/api/expenses', answer: json(201, { purpose: 'x' }) }), null, 'an answer without an id');
  assert.equal(triggerOf({ ...base, method: 'POST', pattern: '/api/settlements', answer: json(201, { id: 3, amount: 'x' }) }), null);
  assert.deepEqual(triggerOf({ ...base, method: 'POST', pattern: '/api/settlements', answer: json(201, { id: 3, amount: 500, from_member: 2, to_member: 1 }) }), { household: 7, actor: 1, name: 'Luca', kind: 'settlement', entity: 3, amount: 500, audience: [2, 1] });
  const spec = triggerOf({ ...base, method: 'POST', pattern: '/api/expenses', answer: json(201, { id: 4, purpose: 'Example_Shop', paid_by: 1, shares: [{ member: 2, amount: 100 }] }) });
  assert.deepEqual([spec.kind, spec.audience, spec.shares.get(2)], ['expense', [2, 1], 100]);
});

test('a chore message that finds the queue full is not lost: its claim is given back and the next tick sends it', () => withLedger(async ({ stores }) => {
  stores.push.subscribe(sub('luca'), ctxOf(1));
  stores.chores.create({ name: 'Example_Dishes', members: [1, 2], start_week: '2026-12-14' }, ctxOf(1, new Date('2026-12-14T10:00:00Z')));
  const { notifier, sender } = setup(stores, { queueMax: 1 });
  assert.equal(notifier.afterWrite(wrote(stores, 2, 'POST', '/api/expenses', 201, expenseBy(stores, 2))), true, 'the queue is now full');
  assert.equal(notifier.tick(new Date('2026-12-14T07:00:00Z')), 0, 'dropped');
  await notifier.idle();
  assert.equal(notifier.tick(new Date('2026-12-14T07:05:00Z')), 1, 'the claim was given back');
  await notifier.idle();
  assert.deepEqual(sender.sent.map(s => s.message.body).filter(b => b.includes('Example_Dishes')), ['Example_Dishes ist diese Woche bei dir.']);
}));
