import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { decryptMessage, fromBase64Url, generateVapidKeys, importVapidKeys, toBase64Url } from '../src/push/crypto.mjs';
import { classify, createSender } from '../src/push/sender.mjs';

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/Example_endpoint_token';
const SECRET_MARK = 'Example_endpoint_token';

/** A browser: its keys as the page would send them, and what it needs to open a message. */
function browser() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    subscription: { endpoint: ENDPOINT, p256dh: toBase64Url(ecdh.getPublicKey()), auth: toBase64Url(auth) },
    open: body => JSON.parse(decryptMessage({ body, uaPrivate: ecdh.getPrivateKey(), authSecret: auth }).toString('utf8')),
  };
}

function setup({ answer = () => ({ status: 201 }), timeoutMs } = {}) {
  const pair = generateVapidKeys();
  const vapid = { ...importVapidKeys(pair.publicKey, pair.privateKey), subject: 'mailto:admin@example.com' };
  const seen = [];
  const lines = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    const result = answer(url, init);
    if (result instanceof Error) throw result;
    return { status: result.status, body: { cancel: async () => { seen.at(-1).cancelled = true; } } };
  };
  const sender = createSender({ vapid, fetchImpl, log: line => lines.push(line), now: () => 1_800_000_000_000, ...(timeoutMs ? { timeoutMs } : {}) });
  return { sender, seen, lines, pair };
}

const MESSAGE = { title: 'Neue Ausgabe', body: 'Luca: Example_Shop', path: '/h/1/expenses/7', tag: 'expense-7' };

test('a message goes out as one POST: encrypted, with the VAPID header, TTL, urgency and topic, no redirect and no credentials', async () => {
  const { sender, seen, lines, pair } = setup();
  const device = browser();
  const result = await sender.send(device.subscription, MESSAGE, { ttl: 86400, urgency: 'low', topic: 'list-1' });
  assert.deepEqual(result, { outcome: 'ok', status: 201 });
  assert.equal(seen.length, 1);
  const { url, init } = seen[0];
  assert.equal(url, ENDPOINT);
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'manual');
  assert.equal(init.credentials, 'omit');
  assert.ok(init.signal instanceof AbortSignal, 'a timeout is set');
  assert.equal(init.headers['content-encoding'], 'aes128gcm');
  assert.equal(init.headers['content-type'], 'application/octet-stream');
  assert.equal(init.headers.ttl, '86400');
  assert.equal(init.headers.urgency, 'low');
  assert.equal(init.headers.topic, 'list-1');
  assert.match(init.headers.authorization, new RegExp(`^vapid t=[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+, k=${pair.publicKey}$`));
  const claims = JSON.parse(fromBase64Url(init.headers.authorization.split('t=')[1].split('.')[1]));
  assert.deepEqual(claims, { aud: 'https://fcm.googleapis.com', exp: 1_800_000_000 + 43_200, sub: 'mailto:admin@example.com' });
  assert.deepEqual(device.open(init.body), MESSAGE, 'the browser reads the title, the line, the path and the tag, and nothing else');
  assert.ok(init.body.length < 600, 'a small message');
  assert.equal(seen[0].cancelled, true, 'the answer body is let go and never read');
  assert.deepEqual(lines, [], 'a good send logs nothing');
});

test('defaults: urgency normal, an hour of TTL, no topic; a bad urgency or topic is not sent', async () => {
  const { sender, seen } = setup();
  const device = browser();
  await sender.send(device.subscription, MESSAGE);
  assert.equal(seen[0].init.headers.urgency, 'normal');
  assert.equal(seen[0].init.headers.ttl, '3600');
  assert.ok(!('topic' in seen[0].init.headers));
  await sender.send(device.subscription, MESSAGE, { urgency: 'urgent!', topic: 'not a valid topic because it has spaces', ttl: -5 });
  assert.equal(seen[1].init.headers.urgency, 'normal');
  assert.ok(!('topic' in seen[1].init.headers));
  assert.equal(seen[1].init.headers.ttl, '0');
});

test('the texts are cut, so a long purpose cannot grow the message', async () => {
  const { sender, seen } = setup();
  const device = browser();
  await sender.send(device.subscription, { ...MESSAGE, title: 'T'.repeat(500), body: 'B'.repeat(5000) });
  const shown = device.open(seen[0].init.body);
  assert.equal(shown.title.length, 80);
  assert.equal(shown.body.length, 160);
});

test('an address that is not on the allow list is never requested, whatever is stored', async () => {
  const { sender, seen, lines } = setup();
  const device = browser();
  for (const endpoint of ['https://evil.example.com/x', 'http://fcm.googleapis.com/x', 'https://127.0.0.1/x', undefined]) {
    assert.deepEqual(await sender.send({ ...device.subscription, endpoint }, MESSAGE), { outcome: 'failed', status: 0 });
  }
  assert.equal(seen.length, 0, 'no request left');
  assert.deepEqual(lines, []);
});

test('a bad key pair builds no message and sends nothing', async () => {
  const { sender, seen, lines } = setup();
  const device = browser();
  const result = await sender.send({ ...device.subscription, p256dh: toBase64Url(randomBytes(65)) }, MESSAGE);
  assert.deepEqual(result, { outcome: 'failed', status: 0 });
  assert.equal(seen.length, 0);
  assert.deepEqual(lines, ['push: message not built']);
});

test('a redirect is not followed: it is one request and a failure', async () => {
  const { sender, seen, lines } = setup({ answer: () => ({ status: 307 }) });
  const result = await sender.send(browser().subscription, MESSAGE);
  assert.deepEqual(result, { outcome: 'failed', status: 307 });
  assert.equal(seen.length, 1, 'the Location was not asked for');
  assert.deepEqual(lines, ['push: send failed (3xx)']);
});

test('404 and 410 say the subscription is gone; 2xx is good; every other status is a failure', () => {
  for (const status of [201, 200, 202]) assert.equal(classify(status), 'ok', String(status));
  for (const status of [404, 410]) assert.equal(classify(status), 'gone', String(status));
  for (const status of [0, 301, 400, 401, 403, 413, 429, 500, 502, 503]) assert.equal(classify(status), 'failed', String(status));
});

test('a failure is one line with a fixed label and the class of the status, and never the address, key or text', async () => {
  const lines = [];
  for (const [status, expected] of [[410, 'push: subscription gone (4xx)'], [429, 'push: send failed (4xx)'], [503, 'push: send failed (5xx)']]) {
    const { sender, lines: made } = setup({ answer: () => ({ status }) });
    const device = browser();
    const result = await sender.send(device.subscription, MESSAGE);
    assert.equal(result.status, status);
    assert.deepEqual(made, [expected]);
    lines.push(...made);
  }
  const { sender, lines: network } = setup({ answer: () => new TypeError(`fetch failed for ${ENDPOINT}`) });
  assert.deepEqual(await sender.send(browser().subscription, MESSAGE), { outcome: 'failed', status: 0 });
  assert.deepEqual(network, ['push: send failed (no answer)'], 'the error text, which may hold the address, is not logged');
  lines.push(...network);
  for (const line of lines) {
    for (const secret of [SECRET_MARK, 'fcm.googleapis.com', 'Example_Shop', MESSAGE.title]) assert.ok(!line.includes(secret), line);
  }
});

test('a request that takes too long is cut off by the timeout and counts as no answer', async () => {
  const pair = generateVapidKeys();
  const vapid = { ...importVapidKeys(pair.publicKey, pair.privateKey), subject: 'mailto:admin@example.com' };
  const lines = [];
  const fetchImpl = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const sender = createSender({ vapid, fetchImpl, log: line => lines.push(line), timeoutMs: 20 });
  const started = Date.now();
  // The timer of AbortSignal.timeout does not hold the event loop. In the app
  // the server does; here this timer does, or Node 22 ends the run mid-test.
  const hold = setTimeout(() => {}, 5000);
  try {
    assert.deepEqual(await sender.send(browser().subscription, MESSAGE), { outcome: 'failed', status: 0 });
  } finally {
    clearTimeout(hold);
  }
  assert.ok(Date.now() - started < 2000);
  assert.deepEqual(lines, ['push: send failed (no answer)']);
});

test('a cut never splits a character: an emoji at the limit is whole or gone, and the payload has no lone surrogate', async () => {
  const { sender, seen } = setup();
  const device = browser();
  await sender.send(device.subscription, { ...MESSAGE, title: `${'T'.repeat(79)}\u{1F600}x`, body: `${'B'.repeat(159)}\u{1F600}x` });
  const shown = device.open(seen[0].init.body);
  assert.equal(shown.title, `${'T'.repeat(79)}\u{1F600}`);
  assert.equal(shown.body, `${'B'.repeat(159)}\u{1F600}`);
  assert.ok(![shown.title, shown.body].some(text => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text)));
});
