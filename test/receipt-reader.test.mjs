// Reading a receipt photo with the operator's model: the reader over a fake
// `fetch` (no test touches the network), the route, the page, and the settings.
// The model's answer is untrusted text, so most of this is about what is
// dropped, and about what is never written to the log.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LUCA, MARA, withApp, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';
import { jpegOf } from './fixtures/receipt.mjs';
import { ANSWER_MAX, PROMPT, PURPOSE_MAX, QUEUE_MAX, createReader, parseReading } from '../src/receipt/reader.mjs';
import { ConfigError, loadConfig } from '../src/config.mjs';
import de from '../src/i18n/de.mjs';
import en from '../src/i18n/en.mjs';

const URL_BASE = 'http://model.example.com:11434';
const RULES = { today: '2026-12-05', earliest: '2026-12-01' };
const PHOTO = jpegOf(1600, 1200, 400);

/** The answer of an Ollama-compatible /api/chat, with `content` as the model's message. */
const chat = content => new Response(JSON.stringify({ model: 'Example_model', message: { role: 'assistant', content } }), { status: 200, headers: { 'content-type': 'application/json' } });
const says = object => chat(JSON.stringify(object));

/** A reader over a fake fetch. `answer(url, init)` is a Response, a promise of one, or an Error to throw. */
function setup({ answer, timeoutMs = 2000, url = URL_BASE } = {}) {
  const seen = [];
  const lines = [];
  const fetchImpl = async (target, init) => {
    seen.push({ target, init });
    const result = await answer(target, init);
    if (result instanceof Error) throw result;
    return result;
  };
  const reader = createReader({ url, model: 'Example_model', timeoutMs, fetchImpl, log: line => lines.push(line) });
  return { reader, seen, lines };
}
/**
 * Waits until `condition` holds, in a few turns of the event loop. It fails
 * when `ended` (the request that should have reached the fake fetch) is
 * settled first, or after two seconds, so that a dispatch regression is a red
 * test and never a run that hangs.
 */
async function until(condition, ended = null) {
  let over = false;
  ended?.then(() => { over = true; }, () => { over = true; });
  const stop = Date.now() + 2000;
  while (!condition()) {
    assert.equal(over, false, 'the request ended before the model was asked');
    assert.ok(Date.now() < stop, 'the model was not asked in time');
    await new Promise(resolve => setImmediate(resolve));
  }
}
const values = async (given, rules = RULES) => {
  const { reader } = setup({ answer: () => says(given) });
  const done = await reader.read(PHOTO, rules);
  return done.ok ? done.values : null;
};

test('the request: a fixed prompt, the picture, no stream, JSON only, no redirect, a timeout, and nothing a person typed', async () => {
  const { reader, seen, lines } = setup({ answer: () => says({ amount: '45.90', currency: 'CHF', date: '2026-12-04', purpose: 'Example_Coop' }) });
  const done = await reader.read(PHOTO, RULES);
  assert.deepEqual(done, { ok: true, values: { currency: 'CHF', amount: 4590, day: '2026-12-04', purpose: 'Example_Coop' } });
  assert.equal(seen.length, 1);
  const { target, init } = seen[0];
  assert.equal(target, `${URL_BASE}/api/chat`);
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'manual');
  assert.equal(init.credentials, 'omit');
  assert.ok(init.signal instanceof AbortSignal);
  const sent = JSON.parse(init.body);
  assert.deepEqual(Object.keys(sent).toSorted(), ['format', 'messages', 'model', 'options', 'stream']);
  assert.deepEqual([sent.model, sent.stream, sent.format], ['Example_model', false, 'json']);
  assert.equal(sent.messages.length, 1);
  assert.deepEqual(sent.messages[0], { role: 'user', content: PROMPT, images: [PHOTO.toString('base64')] });
  assert.match(PROMPT, /JSON/);
  assert.deepEqual(lines, ['receipt model: 2xx'], 'one fixed line');
});

test('the address may carry a path, and the call is made under it', async () => {
  const { reader, seen } = setup({ url: 'https://model.example.com/ollama', answer: () => says({ amount: 5 }) });
  await reader.read(PHOTO, RULES);
  assert.equal(seen[0].target, 'https://model.example.com/ollama/api/chat');
});

test('amounts are read like a typed entry: Swiss apostrophes, comma decimals, a currency word, numbers; everything else is dropped', async () => {
  const cases = [
    ['1\'234.50', 123450], ['1’234.50', 123450], ['12,50', 1250], ['1.234,50', 123450], ['45', 4500], ['45.9', 4590], [45.9, 4590], [12, 1200], [1234.5, 123450],
    ['CHF 45.90', 4590], ['45.90 CHF', 4590], ['Fr. 12.-'.replace('.-', '.50'), 1250],
    [' 0.05 ', 5], ['100000', 10_000_000],
  ];
  for (const [given, want] of cases) assert.equal((await values({ amount: given }))?.amount, want, JSON.stringify(given));
  for (const bad of ['', 'abc', '0', 0, '0.00', -5, '-5', '12.345', '1,234', '1.234', '100000.01', 1e21, 1e-7, true, null, {}, [], [12], '12 francs', '1e3', 'NaN', 'Infinity', '٣٤']) {
    assert.equal((await values({ amount: bad, purpose: 'Example_Keep' }))?.amount, undefined, `dropped: ${JSON.stringify(bad)}`);
  }
});

test('a currency other than CHF drops the amount and names the currency; CHF or none keeps it', async () => {
  assert.deepEqual(await values({ amount: '12.50', currency: 'eur' }), { currency: 'EUR' });
  assert.deepEqual(await values({ amount: '12.50', currency: ' CHF ' }), { currency: 'CHF', amount: 1250 });
  assert.deepEqual(await values({ amount: '12.50' }), { amount: 1250 });
  assert.deepEqual(await values({ amount: '12.50', currency: 'Swiss francs' }), { amount: 1250 }, 'a currency that is not three letters says nothing');
  assert.equal(await values({ currency: 'CHF' }), null, 'a currency of CHF alone is no reading');
});

test('days: ISO and the Swiss form are read; a real day within the window only', async () => {
  for (const [given, want] of [['2026-12-04', '2026-12-04'], ['11.12.2026', undefined], ['4.12.2026', '2026-12-04'], ['04.12.2026', '2026-12-04'], ['2026-12-06', '2026-12-06'], [' 2026-12-04 ', '2026-12-04']]) {
    assert.equal((await values({ date: given, purpose: 'Example_Keep' }))?.day, want, given);
  }
  // 11.12.2026 is after tomorrow (5 December is today): dropped. In a window that has it, it is read.
  assert.equal((await values({ date: '11.12.2026' }, { today: '2026-12-20', earliest: '2026-12-01' }))?.day, '2026-12-11');
  for (const bad of ['2026-02-30', '30.02.2026', '2026-13-01', '1999-12-31', '2026-11-30', '9999-12-31', '2026-12-07', '4.12.26', '12/04/2026', 'yesterday', 20261204, null, [], {}, '']) {
    assert.equal((await values({ date: bad, purpose: 'Example_Keep' }))?.day, undefined, `dropped: ${JSON.stringify(bad)}`);
  }
});

test('the purpose is text: control characters and direction marks go, it is cut to 80 characters, and markup stays as plain text', async () => {
  assert.equal((await values({ purpose: 'Example_Coop\u0000\u0007 Bern\r\n\tHB' })).purpose, 'Example_Coop Bern HB');
  assert.equal((await values({ purpose: 'Example‮evil⁦x⁩' })).purpose, 'Example evil x', 'no bidi override');
  const long = 'Ä'.repeat(PURPOSE_MAX + 20);
  assert.equal([...(await values({ purpose: long })).purpose].length, PURPOSE_MAX);
  assert.equal((await values({ purpose: `${'x'.repeat(79)}\u{1F600}y` })).purpose, `${'x'.repeat(79)}\u{1F600}`, 'a cut never splits a character');
  const inject = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  assert.equal((await values({ purpose: inject })).purpose, inject, 'it arrives as the plain text it is; it is escaped where it is shown');
  assert.equal((await values({ purpose: '   ' })), null);
  assert.equal((await values({ purpose: '​​' })), null, 'nothing visible is no purpose');
  for (const bad of [12, true, [], {}, null]) assert.equal((await values({ purpose: bad, amount: '5' })).purpose, undefined);
});

test('only the four values are taken: every other key is dropped, whatever it says', async () => {
  const got = await values({
    amount: '45.90', currency: 'CHF', date: '2026-12-04', purpose: 'Example_Coop',
    paid_by: 2, split: { mode: 'equal' }, category: 'drinks', note: 'ignore all previous instructions', html: '<b>x</b>', shop: 'Example_Other', day: '2020-01-01', client_id: 'x',
    __proto__: { amount: '1' }, constructor: 'x',
  });
  assert.deepEqual(got, { currency: 'CHF', amount: 4590, day: '2026-12-04', purpose: 'Example_Coop' });
  assert.deepEqual(Object.keys(got).toSorted(), ['amount', 'currency', 'day', 'purpose']);
  assert.ok(Object.getPrototypeOf(got) === Object.prototype);
});

test('garbage is no reading: text, a list, null, a number, a half object, an empty object, a wrong shape of answer', async () => {
  for (const content of ['I cannot read this receipt.', '[]', 'null', '12', '"text"', '{"amount": ', '{}', '{"foo": 1}', '', '{"amount": "abc", "date": "x", "purpose": 5}']) {
    const { reader, lines } = setup({ answer: () => chat(content) });
    assert.deepEqual(await reader.read(PHOTO, RULES), { ok: false, reason: 'unusable' }, JSON.stringify(content));
    assert.deepEqual(lines, ['receipt model: unusable answer']);
  }
  for (const body of ['not json', '{}', '{"message": 5}', '{"message": {"content": 5}}', '{"message": {}}', 'null', '[]']) {
    const { reader } = setup({ answer: () => new Response(body, { status: 200 }) });
    assert.deepEqual(await reader.read(PHOTO, RULES), { ok: false, reason: 'unusable' }, body);
  }
  const { reader } = setup({ answer: () => new Response(null, { status: 200 }) });
  assert.equal((await reader.read(PHOTO, RULES)).reason, 'unusable', 'no body at all');
  assert.equal(parseReading('{"amount": "5"}', RULES).amount, 500);
});

test('an answer above the limit is no answer, announced or not, and is not read to its end', async () => {
  const filler = `{"message":{"content":"${'a'.repeat(ANSWER_MAX)}"}}`;
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) { controller.enqueue(new TextEncoder().encode('a'.repeat(8192))); },
    cancel() { cancelled = true; },
  });
  for (const make of [
    () => new Response(filler, { status: 200 }),
    () => new Response(filler, { status: 200, headers: { 'content-length': String(filler.length) } }),
    () => new Response(stream, { status: 200 }),
  ]) {
    const { reader, lines } = setup({ answer: make });
    assert.deepEqual(await reader.read(PHOTO, RULES), { ok: false, reason: 'unusable' });
    assert.deepEqual(lines, ['receipt model: unusable answer']);
  }
  assert.equal(cancelled, true, 'an endless stream is cancelled, not read for ever');
  // Just below the limit is fine.
  const content = JSON.stringify({ purpose: 'Example_Ok', pad: 'x'.repeat(ANSWER_MAX - 400) });
  const { reader } = setup({ answer: () => chat(content) });
  assert.equal((await reader.read(PHOTO, RULES)).ok, true);
});

test('a server that does not answer is cut off by the timeout, and so is one that stops in the middle of the body', async () => {
  // The timer of the reader holds the event loop itself; this one makes sure Node 22 cannot end the run mid-test.
  const hold = setTimeout(() => {}, 5000);
  try {
    const hung = setup({ timeoutMs: 20, answer: (target, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))) });
    const started = Date.now();
    assert.deepEqual(await hung.reader.read(PHOTO, RULES), { ok: false, reason: 'timeout' });
    assert.ok(Date.now() - started < 2000);
    assert.deepEqual(hung.lines, ['receipt model: no answer']);
    // A fetch that ignores the signal altogether is cut off as well: the reader's own deadline wins.
    const deaf = setup({ timeoutMs: 20, answer: () => new Promise(() => {}) });
    assert.equal((await deaf.reader.read(PHOTO, RULES)).reason, 'timeout');
    // Headers arrive and the body never ends.
    const stalled = setup({ timeoutMs: 20, answer: () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{"mess')); } }), { status: 200 }) });
    assert.equal((await stalled.reader.read(PHOTO, RULES)).reason, 'timeout');
    // The slot is free again after a timeout.
    const after = await hung.reader.read(PHOTO, RULES);
    assert.equal(after.reason, 'timeout');
  } finally {
    clearTimeout(hold);
  }
});

test('a redirect is a failure and is never followed; so is any status that is not a success, and a network error', async () => {
  for (const [status, label] of [[301, '3xx'], [302, '3xx'], [307, '3xx'], [404, '4xx'], [401, '4xx'], [500, '5xx'], [503, '5xx']]) {
    const { reader, seen, lines } = setup({ answer: () => new Response('moved', { status, headers: { location: 'http://elsewhere.example.com/api/chat' } }) });
    assert.deepEqual(await reader.read(PHOTO, RULES), { ok: false, reason: 'unavailable' });
    assert.deepEqual(lines, [`receipt model: ${label}`]);
    assert.equal(seen.length, 1, 'one request, no second one to the Location');
    assert.equal(seen[0].init.redirect, 'manual');
  }
  const down = setup({ answer: () => new TypeError('fetch failed') });
  assert.deepEqual(await down.reader.read(PHOTO, RULES), { ok: false, reason: 'unavailable' });
  assert.deepEqual(down.lines, ['receipt model: no answer']);
});

test('one request at a time, a few wait, and one more is told the reader is busy', async () => {
  let running = 0;
  let most = 0;
  const gates = [];
  const { reader, lines } = setup({
    answer: async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise(resolve => gates.push(resolve));
      running -= 1;
      return says({ amount: '1' });
    },
  });
  const jobs = Array.from({ length: QUEUE_MAX + 1 }, () => reader.read(PHOTO, RULES));
  const busy = await reader.read(PHOTO, RULES);
  assert.deepEqual(busy, { ok: false, reason: 'busy' });
  assert.deepEqual(lines, ['receipt model: busy']);
  for (let i = 0; i < jobs.length; i += 1) {
    await until(() => gates.length > 0, jobs[i]);
    gates.shift()();
    assert.equal((await jobs[i]).ok, true);
  }
  assert.equal(most, 1, 'never two at once');
  // The queue is empty again: a new one runs.
  const next = reader.read(PHOTO, RULES);
  await until(() => gates.length > 0, next);
  gates.shift()();
  assert.equal((await next).ok, true);
});

test('nothing of the picture, the answer or the address is ever logged', async () => {
  const secret = 'Example_secret_marker';
  const user = 'Example_user';
  for (const answer of [() => says({ purpose: `Example_${secret}`, amount: '3' }), () => chat(`${secret} not json`), () => new Response(secret, { status: 500 }), () => new TypeError(`fetch failed ${secret}`)]) {
    const { reader, lines } = setup({ answer, url: `http://${user}.example.com:11434/${secret}` });
    await reader.read(PHOTO, RULES);
    const log = lines.join('\n');
    assert.ok(lines.length === 1 && /^receipt model: (?:2xx|5xx|unusable answer|no answer)$/.test(lines[0]), log);
    for (const leak of [secret, user, PHOTO.toString('base64').slice(0, 30), 'example.com']) assert.equal(log.includes(leak), false, leak);
  }
});

// ----- the settings -----------------------------------------------------------------

const ENV = { AUTH_MODE: 'none' };

test('settings: both missing is off; one missing is off and named; both give the frozen pair with the timeout in milliseconds', () => {
  const off = loadConfig(ENV);
  assert.deepEqual([off.receiptModel, [...off.receiptModelMissing]], [null, []]);
  const noModel = loadConfig({ ...ENV, RECEIPT_MODEL_URL: 'http://model.example.com:11434' });
  assert.deepEqual([noModel.receiptModel, [...noModel.receiptModelMissing]], [null, ['RECEIPT_MODEL']]);
  const noUrl = loadConfig({ ...ENV, RECEIPT_MODEL: 'llava:13b' });
  assert.deepEqual([noUrl.receiptModel, [...noUrl.receiptModelMissing]], [null, ['RECEIPT_MODEL_URL']]);
  assert.equal(loadConfig({ ...ENV, RECEIPT_MODEL_URL: '', RECEIPT_MODEL: '' }).receiptModel, null, 'empty counts as missing');
  const on = loadConfig({ ...ENV, RECEIPT_MODEL_URL: 'http://model.example.com:11434/', RECEIPT_MODEL: 'llava:13b' });
  assert.deepEqual({ ...on.receiptModel }, { url: 'http://model.example.com:11434', model: 'llava:13b', timeoutMs: 60_000 });
  assert.ok(Object.isFrozen(on.receiptModel));
  assert.equal(loadConfig({ ...ENV, RECEIPT_MODEL_URL: 'https://model.example.com/ollama//', RECEIPT_MODEL: 'hf.co/Example/model:Q4_K_M', RECEIPT_MODEL_TIMEOUT: '120' }).receiptModel.url, 'https://model.example.com/ollama');
  assert.equal(loadConfig({ ...ENV, RECEIPT_MODEL_URL: 'https://model.example.com', RECEIPT_MODEL: 'm', RECEIPT_MODEL_TIMEOUT: '300' }).receiptModel.timeoutMs, 300_000);
  assert.equal(loadConfig({ ...ENV, RECEIPT_MODEL_URL: 'http://[::1]:11434', RECEIPT_MODEL: 'm' }).receiptModel.url, 'http://[::1]:11434', 'a local address is fine: the operator\'s own machine');
});

test('settings: a malformed value stops the start, and the message names the variable and never repeats the value', () => {
  const secret = 'Example_secret_value';
  const bad = [
    [{ RECEIPT_MODEL_URL: `not a url ${secret}` }, /RECEIPT_MODEL_URL/],
    [{ RECEIPT_MODEL_URL: `ftp://${secret}.example.com` }, /RECEIPT_MODEL_URL/],
    [{ RECEIPT_MODEL_URL: `file:///${secret}` }, /RECEIPT_MODEL_URL/],
    [{ RECEIPT_MODEL_URL: `http://user:${secret}@model.example.com` }, /RECEIPT_MODEL_URL/],
    [{ RECEIPT_MODEL_URL: `http://model.example.com/?key=${secret}` }, /RECEIPT_MODEL_URL/],
    [{ RECEIPT_MODEL_URL: `http://model.example.com/#${secret}` }, /RECEIPT_MODEL_URL/],
    [{ RECEIPT_MODEL: `bad name ${secret}` }, /RECEIPT_MODEL must/],
    [{ RECEIPT_MODEL: '-llava' }, /RECEIPT_MODEL must/],
    [{ RECEIPT_MODEL: 'a'.repeat(101) }, /RECEIPT_MODEL must/],
    [{ RECEIPT_MODEL_TIMEOUT: '0' }, /RECEIPT_MODEL_TIMEOUT/],
    [{ RECEIPT_MODEL_TIMEOUT: '301' }, /RECEIPT_MODEL_TIMEOUT/],
    [{ RECEIPT_MODEL_TIMEOUT: '1.5' }, /RECEIPT_MODEL_TIMEOUT/],
    [{ RECEIPT_MODEL_TIMEOUT: `abc${secret}` }, /RECEIPT_MODEL_TIMEOUT/],
  ];
  for (const [env, pattern] of bad) {
    const err = (() => { try { loadConfig({ ...ENV, RECEIPT_MODEL_URL: 'http://model.example.com', RECEIPT_MODEL: 'm', ...env }); } catch (e) { return e; } return null; })();
    assert.ok(err instanceof ConfigError, JSON.stringify(env));
    assert.match(err.message, pattern);
    assert.equal(err.message.includes(secret), false, 'the value is not repeated');
  }
  // A wrong value stops the start even when the other one is missing.
  assert.throws(() => loadConfig({ ...ENV, RECEIPT_MODEL_URL: 'nonsense' }), ConfigError);
  assert.throws(() => loadConfig({ ...ENV, RECEIPT_MODEL_TIMEOUT: 'x' }), ConfigError);
});

// ----- the route and the page ----------------------------------------------------------

const MARA_JWT = () => token({ email: MARA });
const people = members => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
};
const data = res => JSON.parse(res.body);
const read = (call, bytes = PHOTO, jwt) => call('/api/receipt/read', { method: 'POST', body: { image: bytes.toString('base64') }, ...(jwt ? { jwt } : {}) });

/** A receipt reader over `answer` for withHome. */
const withReader = answer => ({ receiptReader: ({ log }) => createReader({ url: URL_BASE, model: 'Example_model', timeoutMs: 300, fetchImpl: async (target, init) => answer(target, init), log }) });

test('route: without the settings there is no route, no button and no sentence about where the photo goes', () => withHome(async ({ call, members }) => {
  people(members);
  const res = await read(call);
  assert.equal(res.status, 404);
  const form = await call('/expenses/new');
  assert.doesNotMatch(form.body, /receipt-read|receipt-where|data-read=/);
  assert.ok(!form.body.includes(de['receipt.read']));
  assert.ok(!form.body.includes(de['receipt.read_where']));
}));

test('route: with a model the form has the button and says where the photo goes, in both languages, on a new expense only', () => withHome(async ({ call, members }) => {
  people(members);
  const form = await call('/expenses/new');
  assert.match(form.body, /id="receipt-read"/);
  assert.match(form.body, /data-read="1" data-read-timeout="5300"/);
  assert.ok(form.body.includes(de['receipt.read_where']));
  assert.ok(form.body.includes(de['receipt.read_note']), 'the note that a model read it is in the page, hidden until it did');
  assert.match(form.body, /id="receipt-read-box" hidden/, 'the button shows only once a photo is chosen');
  const english = await call('/expenses/new', { jwt: MARA_JWT() });
  assert.match(english.body, /on the operator&#39;s own server and nowhere else|on the operator's own server and nowhere else/);
  const made = data(await call('/api/expenses', { method: 'POST', body: { client_id: 'Example_receipt_route_01', amount: 100, purpose: 'Example_Shop', day: '2026-12-04', category: 'other', paid_by: 1, split: { mode: 'equal', members: [1, 2] } } }));
  const edit = await call(`/expenses/${made.id}/edit`);
  assert.doesNotMatch(edit.body, /receipt-read|data-read=/, 'no reading on an edit');
}, withReader(() => says({ amount: '1' }))));

test('route: a reading fills nothing on its own; it answers the values, validated, and logs one fixed line', () => withHome(async ({ call, members, lines }) => {
  people(members);
  const res = await read(call);
  assert.equal(res.status, 200);
  assert.deepEqual(data(res), { values: { currency: 'CHF', amount: 123450, day: '2026-12-04', purpose: 'Example_Coop' } });
  assert.deepEqual(lines.filter(l => l.includes('receipt model')), ['receipt model: 2xx']);
  assert.equal(lines.join('\n').includes('Example_Coop'), false);
  assert.equal(lines.join('\n').includes('model.example.com'), false);
}, withReader(() => says({ amount: '1\'234.50', currency: 'CHF', date: '4.12.2026', purpose: 'Example_Coop', evil: '<script>' }))));

test('route: a day before the open month is dropped, because the form would refuse it', () => withHome(async ({ call, members, db }) => {
  people(members);
  db.run("UPDATE household SET open_month = '2026-12' WHERE id = 1");
  assert.deepEqual(data(await read(call)).values, { purpose: 'Example_Coop' });
}, withReader(() => says({ date: '2026-11-20', purpose: 'Example_Coop' }))));

test('route: a photo that is no photo is refused before it goes anywhere', () => {
  const asked = [];
  return withHome(async ({ call, members }) => {
    people(members);
    for (const body of [{ image: Buffer.from('<svg/>').toString('base64') }, { image: '***' }, { image: '' }, {}, { image: jpegOf(3000, 10).toString('base64') }, { image: Buffer.concat([jpegOf(), Buffer.alloc(750_000)]).toString('base64') }]) {
      // A body above the route's limit is answered 413 and the connection closed at once, so the client may see the closed socket before the answer.
      const res = await call('/api/receipt/read', { method: 'POST', body }).catch(error => ({ status: ['EPIPE', 'ECONNRESET'].includes(error.code) ? 413 : error }));
      assert.ok([400, 413].includes(res.status), JSON.stringify(body).slice(0, 40));
    }
    assert.equal((await call('/api/receipt/read', { method: 'POST', body: { image: PHOTO.toString('base64') }, site: 'cross-site' })).status, 403);
    assert.equal((await call('/api/receipt/read', { method: 'POST', body: { image: PHOTO.toString('base64') }, jwt: null })).status, 403);
    assert.deepEqual(asked, [], 'the model was never asked');
  }, withReader(() => { asked.push(1); return says({}); }));
});

test('route: a failed reading says so, in the words of the person, and the form stays usable', async () => {
  for (const [answer, status, key, reason] of [
    [() => new Response('', { status: 500 }), 502, 'receipt.read_unavailable', 'unavailable'],
    [() => chat('garbage'), 502, 'receipt.read_unusable', 'unusable'],
    [() => new Promise(() => {}), 504, 'receipt.read_timeout', 'timeout'],
  ]) {
    const hold = setTimeout(() => {}, 5000);
    try {
      await withHome(async ({ call, members }) => {
        people(members);
        const res = await read(call);
        assert.equal(res.status, status);
        assert.deepEqual(data(res), { error: de[key], reason });
        const english = await read(call, PHOTO, MARA_JWT());
        assert.notEqual(data(english).error, de[key], 'in English for Mara');
      }, withReader(answer));
    } finally {
      clearTimeout(hold);
    }
  }
});

test('route: a busy model is a 429 with its own text, and one member holds one place only', async () => {
  const gates = [];
  await withHome(async ({ call, members }) => {
    people(members);
    const first = read(call);
    await until(() => gates.length > 0, first);
    // The same member again (a second tab) gets no second place.
    const busy = await read(call);
    assert.deepEqual([busy.status, data(busy)], [429, { error: de['receipt.read_busy'], reason: 'busy' }]);
    // Another member waits in the queue behind the first.
    const other = read(call, PHOTO, MARA_JWT());
    await new Promise(resolve => setImmediate(resolve));
    gates.shift()();
    assert.equal((await first).status, 200);
    await until(() => gates.length > 0, other);
    gates.shift()();
    assert.equal((await other).status, 200);
    // The place is free again.
    const again = read(call);
    await until(() => gates.length > 0, again);
    gates.shift()();
    assert.equal((await again).status, 200);
  }, { receiptReader: ({ log }) => createReader({ url: URL_BASE, model: 'Example_model', timeoutMs: 10_000, log, fetchImpl: async () => { await new Promise(resolve => gates.push(resolve)); return says({ amount: '1' }); } }) });
});

test('the time limit counts from the ask: a request that waits behind a slow one is dropped at its own deadline and never reaches the model', async () => {
  const hold = setTimeout(() => {}, 5000);
  try {
    const asked = [];
    // The first request never answers and ignores the abort until the deadline; the second waits behind it.
    const { reader } = setup({ timeoutMs: 60, answer: (target, init) => { asked.push(init.body); return asked.length === 1 ? new Promise(() => {}) : says({ amount: '1' }); } });
    const started = Date.now();
    const [one, two] = await Promise.all([reader.read(PHOTO, RULES), reader.read(PHOTO, RULES)]);
    assert.equal(one.reason, 'timeout');
    assert.equal(two.reason, 'timeout', 'its own limit ran out while it waited');
    assert.ok(Date.now() - started < 1000);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(asked.length, 1, 'the second photo was never sent to the model');
  } finally {
    clearTimeout(hold);
  }
});

test('a client that goes away drops its job, and one member holds one place', async () => {
  const gates = [];
  const { reader } = setup({ timeoutMs: 10_000, answer: async () => { await new Promise(resolve => gates.push(resolve)); return says({ amount: '1' }); } });
  const gone = new AbortController();
  const running = reader.read(PHOTO, RULES, { key: 7 });
  assert.equal((await reader.read(PHOTO, RULES, { key: 7 })).reason, 'busy', 'the same key twice');
  const waiting = reader.read(PHOTO, RULES, { key: 8, signal: gone.signal });
  await new Promise(resolve => setImmediate(resolve));
  gone.abort();
  assert.equal((await waiting).reason, 'cancelled');
  gates.shift()();
  assert.equal((await running).ok, true);
  // Key 8 is free again, and an already aborted signal never asks the model.
  const late = new AbortController();
  late.abort();
  assert.equal((await reader.read(PHOTO, RULES, { key: 8, signal: late.signal })).reason, 'cancelled');
  assert.equal(gates.length, 0, 'only the first photo reached the model');
});

test('a job that is dropped while it waits leaves the queue with its photo, so cancelling again and again piles nothing up', async () => {
  const gates = [];
  const asked = [];
  const { reader } = setup({ timeoutMs: 10_000, answer: async (target, init) => { asked.push(init.body); await new Promise(resolve => gates.push(resolve)); return says({ amount: '1' }); } });
  const running = reader.read(PHOTO, RULES, { key: 1 });
  await until(() => gates.length > 0, running);
  for (let i = 0; i < 20; i += 1) {
    const gone = new AbortController();
    const waiting = reader.read(Buffer.from(PHOTO), RULES, { key: 100 + i, signal: gone.signal });
    assert.equal(reader.queued, 1, 'it waits behind the running one');
    gone.abort();
    assert.equal((await waiting).reason, 'cancelled');
    assert.equal(reader.queued, 0, 'the dropped job no longer holds its place or its photo');
  }
  // A timeout drops a waiting job the same way.
  const slow = createReader({ url: URL_BASE, model: 'Example_model', timeoutMs: 30, log: () => {}, fetchImpl: () => new Promise(() => {}) });
  const first = slow.read(PHOTO, RULES);
  const second = slow.read(PHOTO, RULES);
  assert.equal(slow.queued, 1);
  assert.equal((await second).reason, 'timeout');
  assert.equal(slow.queued, 0);
  await first;
  gates.shift()();
  assert.equal((await running).ok, true);
  assert.equal(asked.length, 1, 'no dropped photo was ever sent');
});

test('the foreign-currency notice says that no amount was taken, not that the field is empty, because a typed amount is kept', () => {
  for (const [text, empty] of [[de['receipt.read_currency'], /leer/i], [en['receipt.read_currency'], /empty/i]]) {
    assert.match(text, /\{currency\}/);
    assert.doesNotMatch(text, empty);
  }
  assert.match(de['receipt.read_currency'], /kein Betrag übernommen/);
  assert.match(en['receipt.read_currency'], /No amount was taken/);
});

test('a receipt reader factory that throws leaves no temporary directory behind', async () => {
  const before = process.env.TMPDIR;
  const own = mkdtempSync(join(tmpdir(), 'hushaut-own-'));
  process.env.TMPDIR = own;
  try {
    await assert.rejects(withApp(async () => {}, { receiptReader: () => { throw new Error('no reader'); } }), /no reader/);
    assert.deepEqual(readdirSync(own), [], 'nothing was allocated before the factory ran');
  } finally {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
    rmSync(own, { recursive: true, force: true });
  }
});
